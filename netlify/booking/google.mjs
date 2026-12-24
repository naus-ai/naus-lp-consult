// Googleカレンダーとの通信(認証・空き状況・祝日・予定の作成)
// 認証情報はNetlifyの環境変数から読む。コードには一切書かない
import { BOOKING } from './config.mjs';

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const API = 'https://www.googleapis.com/calendar/v3';

export class GoogleError extends Error {
  constructor(message, status, reason = '') {
    super(message);
    this.status = status;
    this.reason = reason; // Googleが返したエラー名(invalid_grant / notFound など。秘密の値は含まない)
  }
}

// エラー名だけを取り出す。英字と記号の短い名前だけを通し、それ以外(説明文・IDなど)はログに出さない
function safeName(v) {
  return typeof v === 'string' && /^[A-Za-z_.]{1,60}$/.test(v) ? v : '';
}

// Googleのエラー応答から、エラー名と理由だけを取り出す
async function errorReason(res) {
  try {
    const b = await res.json();
    if (typeof b.error === 'string') return safeName(b.error); // 合鍵の確認: invalid_grant / invalid_client など
    const e = b.error || {};
    const reasons = (e.errors || []).map((x) => safeName(x.reason)).filter(Boolean);
    return [safeName(e.status)].concat(reasons).filter(Boolean).join(',') || 'unknown';
  } catch {
    return 'unknown';
  }
}

// 一緒に招待する人のメールアドレス（カンマ区切り）。形の合わないものは使わない。多くても5人
const GUEST_EMAIL = /^[^\s@<>()"',;:\\]+@[^\s@<>()"',;:\\]+\.[^\s@<>()"',;:\\]{2,}$/;
function guestEmails(v) {
  return String(v || '').split(',').map((s) => s.trim()).filter((s) => GUEST_EMAIL.test(s)).slice(0, 5);
}

// calendar：予約の種類ごとのカレンダーの区別（config.mjs の KIND_SETTINGS の calendar）。
//  ''      … 無料相談。BOOKING_CALENDAR_ID の空きを見て、予定もそこに入れる
//  meeting … お打ち合わせ。MEETING_CALENDAR_ID と MEETING_GUEST_EMAILS の人が全員空いている枠だけ出し、
//            予定は MEETING_CALENDAR_ID に入れて、MEETING_GUEST_EMAILS の人も招待する。
//            MEETING_CALENDAR_ID が無ければ、無料相談のカレンダーには入れず、鍵がないのと同じに扱う
//  shigyo_app … 士業の事務所への営業の無料相談。SHIGYO_APP_CALENDAR_ID と SHIGYO_APP_GUEST_EMAILS で、meeting と同じ決まり
// calendarIds：空きを見るカレンダー（予定を入れるカレンダーと、一緒に招待する人）
const OWN_CALENDARS = {
  meeting: ['MEETING_CALENDAR_ID', 'MEETING_GUEST_EMAILS'],
  shigyo_app: ['SHIGYO_APP_CALENDAR_ID', 'SHIGYO_APP_GUEST_EMAILS'],
};
export function readEnv(env = process.env, calendar = '') {
  const keys = {
    clientId: env.GOOGLE_CLIENT_ID || '',
    clientSecret: env.GOOGLE_CLIENT_SECRET || '',
    refreshToken: env.GOOGLE_REFRESH_TOKEN || '',
  };
  if (Object.hasOwn(OWN_CALENDARS, calendar)) {
    const [idKey, guestsKey] = OWN_CALENDARS[calendar];
    const calendarId = env[idKey] || '';
    const guests = guestEmails(env[guestsKey]).filter((g) => g !== calendarId);
    return { ...keys, calendarId, guests, calendarIds: calendarId ? [calendarId, ...guests] : [] };
  }
  const calendarId = env.BOOKING_CALENDAR_ID || '';
  return { ...keys, calendarId, guests: [], calendarIds: calendarId ? [calendarId] : [] };
}

export function hasCredentials(e) {
  return Boolean(e.clientId && e.clientSecret && e.refreshToken && e.calendarId);
}

// アクセストークンは1時間ほど有効。同じ実行環境の中では使い回す
let cached = { token: '', exp: 0 };

async function accessToken(e) {
  if (cached.token && Date.now() < cached.exp - 60 * 1000) return cached.token;
  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: e.clientId,
      client_secret: e.clientSecret,
      refresh_token: e.refreshToken,
      grant_type: 'refresh_token',
    }),
  });
  if (!res.ok) throw new GoogleError('token', res.status, await errorReason(res));
  const data = await res.json();
  cached = { token: data.access_token, exp: Date.now() + (data.expires_in || 3600) * 1000 };
  return cached.token;
}

async function call(e, path, { method = 'GET', query, body } = {}) {
  const token = await accessToken(e);
  const url = new URL(API + path);
  if (query) for (const [k, v] of Object.entries(query)) url.searchParams.set(k, String(v));
  const res = await fetch(url, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (res.status === 204) return null;
  if (!res.ok) throw new GoogleError(`${method} ${path.split('/')[1]}`, res.status, await errorReason(res));
  return res.json();
}

// 一度に問い合わせる期間の上限（長い期間は分けて問い合わせる）
const FREEBUSY_CHUNK_MS = 30 * 24 * 60 * 60 * 1000;

// 担当者カレンダーの埋まっている時間帯（空きを見るカレンダーすべての分をまとめる）。
// どれか1つでも空きが読めなければ、エラーにする（読めない人の予定と重なる枠を出さないため）
export async function getBusy(e, startMs, endMs) {
  const ids = e.calendarIds && e.calendarIds.length ? e.calendarIds : [e.calendarId];
  const busy = [];
  for (let from = startMs; from < endMs; from += FREEBUSY_CHUNK_MS) {
    const to = Math.min(from + FREEBUSY_CHUNK_MS, endMs);
    const data = await call(e, '/freeBusy', {
      method: 'POST',
      body: {
        timeMin: new Date(from).toISOString(),
        timeMax: new Date(to).toISOString(),
        timeZone: BOOKING.timeZone,
        items: ids.map((id) => ({ id })),
      },
    });
    for (const id of ids) {
      const cal = data.calendars && data.calendars[id];
      if (!cal) throw new GoogleError('freeBusy calendar', 502, 'calendar_missing_in_response');
      if (cal.errors && cal.errors.length) {
        throw new GoogleError('freeBusy calendar', 502, cal.errors.map((x) => safeName(x.reason)).filter(Boolean).join(',') || 'unknown');
      }
      for (const b of cal.busy || []) busy.push({ start: Date.parse(b.start), end: Date.parse(b.end) });
    }
  }
  return busy;
}

// Googleの「日本の祝日」カレンダーの予定が、国民の祝日(振替休日を含む)かどうか
// 説明欄の1行目が「祝日」なら祝日、「祭日」なら記念日(七五三・クリスマス・節分など)。
// 記念日の説明欄の2行目には「…[日本の祝日] に移動してください」と「祝日」の文字が入るため、1行目だけで判定する。
// 説明欄が無い場合は、予約を誤って受けないよう祝日として扱う
export function isPublicHoliday(ev) {
  const d = (ev && ev.description) || '';
  if (!d.trim()) return true;
  return d.split(/\r?\n|\\n/)[0].trim() === '祝日';
}

// 期間内の祝日('YYYY-MM-DD'の集合)
export async function getHolidays(e, startMs, endMs) {
  const data = await call(e, `/calendars/${encodeURIComponent(BOOKING.holidayCalendarId)}/events`, {
    query: {
      timeMin: new Date(startMs).toISOString(),
      timeMax: new Date(endMs).toISOString(),
      singleEvents: 'true',
      maxResults: 100,
    },
  });
  const set = new Set();
  for (const ev of data.items || []) {
    if (isPublicHoliday(ev) && ev.start && ev.start.date) set.add(ev.start.date);
  }
  return set;
}

// 指定した時間帯に入っている予定(キャンセル済み・「空き時間」扱いの予定は除く)
export async function listEvents(e, startMs, endMs) {
  const data = await call(e, `/calendars/${encodeURIComponent(e.calendarId)}/events`, {
    query: {
      timeMin: new Date(startMs).toISOString(),
      timeMax: new Date(endMs).toISOString(),
      singleEvents: 'true',
      maxResults: 50,
    },
  });
  return (data.items || []).filter((ev) => ev.status !== 'cancelled' && ev.transparency !== 'transparent');
}

// 予定を作る(Google Meetを自動発行し、参加者に招待メールを送る)
export async function insertEvent(e, event) {
  return call(e, `/calendars/${encodeURIComponent(e.calendarId)}/events`, {
    method: 'POST',
    query: { conferenceDataVersion: 1, sendUpdates: 'all' },
    body: event,
  });
}

export async function getEvent(e, id) {
  return call(e, `/calendars/${encodeURIComponent(e.calendarId)}/events/${encodeURIComponent(id)}`);
}

export async function deleteEvent(e, id) {
  return call(e, `/calendars/${encodeURIComponent(e.calendarId)}/events/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    query: { sendUpdates: 'all' },
  });
}

// 予定に付いたMeetのURL
export function meetUrl(ev) {
  if (!ev) return '';
  if (ev.hangoutLink) return ev.hangoutLink;
  const ep = ev.conferenceData && (ev.conferenceData.entryPoints || []).find((p) => p.entryPointType === 'video');
  return ep ? ep.uri : '';
}
