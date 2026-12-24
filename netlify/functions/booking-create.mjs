// 予約作成API: POST /api/booking/create
// 登録の直前に「枠がまだ空いているか」「締め切りを過ぎていないか」をサーバー側で確認し直してから、
// Googleカレンダーに予定を作る(Google Meetを自動発行し、申込者に招待メールを送る)
// 予約が確定したら、Slack の #new-leads にも知らせる(社内向け。カレンダーの予定には入れない)
// 予約の種類(source)：consult・shigyo ＝ 無料相談(30分)、meeting ＝ お打ち合わせ(45分。/meeting/ のページ。
// 無料相談とは別のカレンダーに入れ、決まった人も招待する。google.mjs の readEnv)、
// shigyo_app ＝ 士業の事務所への営業の無料相談(1時間。/shigyo-app/ と /shigyo-yoyaku/。専用のカレンダー)
import { randomUUID } from 'node:crypto';
import {
  decideMode, json, sameOrigin, rateLimited, validateBooking, availableSlots, mockBook, BOOKING,
} from '../booking/common.mjs';
import { TITLES, TITLE_VARIANTS, DESCRIPTION_INTROS, COMPANY_LABELS, MESSAGE_LABELS, ROUTE_MEMOS, bookingConfig } from '../booking/config.mjs';
import { toIso } from '../booking/slots.mjs';
import { insertEvent, listEvents, deleteEvent, getEvent, meetUrl } from '../booking/google.mjs';
import { buildBookingMessage } from '../notify/new-lead-message.mjs';
import { postToSlack } from '../notify/slack.mjs';
import { sendToIntake } from '../notify/intake.mjs';

const MIN = 60 * 1000;

// 予約はお客様が返事を待つので、受付窓口も予備の Slack も4秒で諦める（フォームより短い）
const BOOKING_INTAKE_TIMEOUT_MS = 4000;
const BOOKING_FALLBACK_SLACK_TIMEOUT_MS = 4000;

// 予約が入ったことを、CRM の受付窓口に送る。届かなかったときだけ、Slack の #new-leads に直接知らせる（先頭に「⚠」）。
// 何経由か・予約したページは、要求の Referer(この LP のページのときだけ)から決める。
// 知らせに失敗しても、お客様への返事(予約の結果)は変えない。記録に個人の情報は残さない
const SOURCE_KEYS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term', 'landing_page', 'referrer_host', 'doc_code'];

async function notifyIntake(v, slot, route, created, referrer, receivedAt) {
  try {
    const fields = {
      source: v.source,
      start: toIso(slot.start),
      end: toIso(slot.end),
      route,
      name: v.name,
      company: v.company,
      email: v.email,
      phone: v.phone,
      message: v.message,
    };
    for (const key of SOURCE_KEYS) fields[key] = v[key];
    if (v.deck_code) fields.deck_code = v.deck_code; // 士業の資料リンクの符号(shigyo_app だけ)
    const delivered = await sendToIntake({ kind: 'booking', id: String(created.id), page: referrer || '', fields }, process.env, fetch, Date.now, BOOKING_INTAKE_TIMEOUT_MS);
    if (delivered) return;
    await postToSlack(buildBookingMessage({ ...v, start: slot.start, end: slot.end, referrer }, receivedAt, {
      fallback: true,
      mentions: v.source === 'shigyo_app' ? process.env.SHIGYO_APP_SLACK_MENTIONS : '',
    }), BOOKING_FALLBACK_SLACK_TIMEOUT_MS);
  } catch {
    console.error('予約の知らせを送れませんでした');
  }
}

// guests：予約した人のほかに招待する人（お打ち合わせの MEETING_GUEST_EMAILS。無料相談はいない）
// titleVariant：予定タイトルだけを変えるページの区別(通常のLPの予約のときだけ効く)
function buildEvent(v, start, end, memo, guests = [], titleVariant = '') {
  const template = v.source === 'consult' && titleVariant ? TITLE_VARIANTS[titleVariant] : TITLES[v.source];
  const title = template.replace('{company}', v.company).replace('{name}', v.name);
  const intro = v.source === 'consult' && titleVariant ? DESCRIPTION_INTROS[titleVariant] : '';
  const lines = [
    ...(intro ? [intro, ''] : []),
    `氏名: ${v.name}`,
    `${COMPANY_LABELS[v.source]}: ${v.company}`,
    `メールアドレス: ${v.email}`,
    `電話番号: ${v.phone}`,
    '',
    `${MESSAGE_LABELS[v.source] || '相談内容'}:`,
    v.message || '(記入なし)',
  ];
  if (memo) lines.push('', memo);
  const description = lines.join('\n');
  return {
    summary: title,
    description,
    start: { dateTime: toIso(start), timeZone: BOOKING.timeZone },
    end: { dateTime: toIso(end), timeZone: BOOKING.timeZone },
    attendees: [{ email: v.email, displayName: v.name }, ...guests.filter((g) => g !== v.email).map((email) => ({ email }))],
    conferenceData: {
      createRequest: { requestId: randomUUID(), conferenceSolutionKey: { type: 'hangoutsMeet' } },
    },
  };
}

export default async (req, context) => {
  if (req.method !== 'POST') return json(405, { error: 'method_not_allowed' });
  if (!sameOrigin(req)) return json(403, { error: 'forbidden' });
  if (rateLimited('create:' + ((context && context.ip) || ''), 5, 10 * MIN)) return json(429, { error: 'rate_limited' });

  let body;
  try {
    const raw = await req.text();
    if (raw.length > 10000) return json(413, { error: 'too_large' });
    body = JSON.parse(raw);
  } catch {
    return json(400, { error: 'invalid_json' });
  }
  // スパム対策: 人には見えない入力欄に値が入っていたら受け付けない
  if (body && typeof body.website === 'string' && body.website.trim() !== '') return json(400, { error: 'invalid' });

  const check = validateBooking(body);
  if (!check.ok) return json(400, { error: 'validation', fields: check.errors });
  const v = check.value;
  // 予約したページの目印: 決まった値のときだけ、決まった文言にする(それ以外の値は無視する)
  const route = typeof body.route === 'string' && Object.hasOwn(ROUTE_MEMOS, body.route) ? body.route : '';
  const memo = route ? ROUTE_MEMOS[route] : '';
  // 予定のタイトルだけを変えるページの目印: 決まった値のときだけ使う(それ以外の値は無視する)。CRM の受付・Slack には送らない
  const titleVariant = typeof body.title_variant === 'string' && Object.hasOwn(TITLE_VARIANTS, body.title_variant) ? body.title_variant : '';

  // 枠の長さ・受付時間・カレンダーは、予約の種類（source）ごとの設定で決める（お打ち合わせは45分・別のカレンダー）
  // 予約できる先の日付は、予定の題と同じ目印(title_variant)で変える(/crm/ 以下と /crm-doc/ の無料相談だけ。空き枠の API と同じ値になる)
  const cfg = bookingConfig(v.source, titleVariant);

  const m = decideMode(context, process.env, cfg.calendar);
  if (m.mode === 'unavailable') return json(503, { error: 'unavailable' });

  try {
    // 枠がまだ空いているか・締め切り前か・受付時間内か を、最新の状態で確認し直す
    const now = Date.now();
    const slots = await availableSlots(m, now, cfg);
    const slot = slots.find((s) => s.start === v.start);
    if (!slot) return json(409, { error: 'slot_unavailable' });

    if (m.mode === 'mock') {
      mockBook(slot.start, slot.end);
      return json(200, { ok: true, mock: true, start: toIso(slot.start), end: toIso(slot.end), meetUrl: '' });
    }

    const created = await insertEvent(m.env, buildEvent(v, slot.start, slot.end, memo, m.env.guests, titleVariant));

    // ほぼ同時に同じ枠へ別の予約が入った場合に備え、登録後にもう一度重なりを確認する。
    // 自分より先に作られた予定と重なっていたら、自分の予定を取り消してエラーを返す
    const buffer = cfg.bufferMinutes * MIN;
    // この確かめで Google がエラーを返したら、予約を活かして先に進む（予定と招待メールはもうできている。
    // ここで止めると、お客様には失敗と出るのに、だれにも知らせが届かない。まれな二重の予約より、見落としを避ける）
    let around = [];
    try {
      around = await listEvents(m.env, slot.start - buffer, slot.end + buffer);
    } catch (err) {
      console.error('booking-create: 重なりの確かめに失敗（予約は活かす）:', err && err.status, (err && err.reason) || '');
    }
    const earlier = around.some((ev) => {
      if (ev.id === created.id) return false;
      const s = Date.parse((ev.start && (ev.start.dateTime || ev.start.date)) || '');
      const e = Date.parse((ev.end && (ev.end.dateTime || ev.end.date)) || '');
      const overlaps = s < slot.end + buffer && e > slot.start - buffer;
      return overlaps && Date.parse(ev.created || 0) <= Date.parse(created.created || 0);
    });
    if (earlier) {
      await deleteEvent(m.env, created.id);
      return json(409, { error: 'slot_unavailable' });
    }

    // 予約が確定した(本物の予定ができ、ほかの予約とも重ならなかった)ので、CRM の受付窓口に送る(届かなければ Slack)。
    // 仮の予約・入力の不備・枠が埋まっていたときは、ここまで来ないので知らせない。
    // Meetの発行が少し遅れることがあるため、無ければ一度だけ取り直す。
    // 知らせと取り直しは同時に走らせる(待ち時間が足し算にならない)。取り直しが失敗しても、知らせは必ず出る(notifyIntake は投げない)
    const retryMeet = async () => {
      let found = meetUrl(created);
      if (!found) {
        await new Promise((r) => setTimeout(r, 1500));
        found = meetUrl(await getEvent(m.env, created.id));
      }
      return found;
    };
    const [, meet] = await Promise.allSettled([
      notifyIntake(v, slot, route, created, req.headers.get('referer'), now),
      retryMeet(),
    ]);
    // Meet の住所が取れなくても、予約はできている（住所は招待メールにも入っている）。お客様には予約できたと返し、住所は空にする
    let url = '';
    if (meet.status === 'fulfilled') {
      url = meet.value || '';
    } else {
      const reason = meet.reason;
      console.error('booking-create: Meet の取り直しに失敗（予約はできている）:', reason && reason.status, (reason && reason.reason) || '');
    }
    return json(200, { ok: true, start: toIso(slot.start), end: toIso(slot.end), meetUrl: url });
  } catch (err) {
    console.error('booking-create failed:', err && err.message, err && err.status, (err && err.reason) || '');
    return json(503, { error: 'unavailable' });
  }
};

export const config = { path: '/api/booking/create' };
