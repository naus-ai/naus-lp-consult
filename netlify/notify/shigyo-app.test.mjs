// 士業の事務所への営業の予約（shigyo_app。1時間・/shigyo-app/ と /shigyo-yoyaku/）のテスト。名前・メールはすべて架空
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import bookingCreate from '../functions/booking-create.mjs';
import bookingSlots from '../functions/booking-slots.mjs';
import { validateBooking } from '../booking/common.mjs';
import { bookingConfig } from '../booking/config.mjs';
import { readEnv } from '../booking/google.mjs';
import { computeSlots, toIso } from '../booking/slots.mjs';
import { buildBookingMessage, buildNewLeadMessage } from './new-lead-message.mjs';

const SITE = 'https://ai.naus.co.jp';
const CFG = bookingConfig('shigyo_app');
const ENV = {
  GOOGLE_CLIENT_ID: 'id', GOOGLE_CLIENT_SECRET: 'secret', GOOGLE_REFRESH_TOKEN: 'token',
  BOOKING_CALENDAR_ID: 'consult@example.test',
  MEETING_CALENDAR_ID: 'meeting-host@example.test', MEETING_GUEST_EMAILS: 'meeting-guest@example.test',
  SHIGYO_APP_CALENDAR_ID: 'host@example.test', SHIGYO_APP_GUEST_EMAILS: 'guest@example.test',
  SHIGYO_APP_SLACK_MENTIONS: 'U0000AAA,U0000BBB',
  SLACK_WEBHOOK_URL: 'https://hooks.slack.com/services/test/test/test',
  INTAKE_URL: 'https://intake.example.test', INTAKE_KEY: 'key',
};
let calls = 0;
const at = (s) => Date.parse(`${s}+09:00`);
const starts = (slots, day) => slots.map((s) => toIso(s.start)).filter((s) => s.startsWith(day)).map((s) => s.slice(11, 16));

function setEnv(t, vars) {
  const saved = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  const apply = (v) => { for (const [k, x] of Object.entries(v)) { if (x === undefined) delete process.env[k]; else process.env[k] = x; } };
  apply(vars);
  t.after(() => apply(saved));
}

// Google・受付窓口・Slack の偽物。busy：カレンダーごとの埋まり
function services(t, { intake = 201, busy = {}, unreadable = '' } = {}) {
  const log = { asked: new Set(), inserted: [], intake: [], slack: [] };
  t.mock.method(globalThis, 'fetch', async (input, init = {}) => {
    const url = new URL(String(input));
    if (url.host === 'oauth2.googleapis.com') return Response.json({ access_token: 't', expires_in: 3600 });
    if (url.host === 'intake.example.test') { log.intake.push(JSON.parse(init.body)); return new Response('{}', { status: intake }); }
    if (url.host === 'hooks.slack.com') { log.slack.push(JSON.parse(init.body).text); return new Response('ok'); }
    if (url.pathname.endsWith('/freeBusy')) {
      const calendars = {};
      for (const { id } of JSON.parse(init.body).items) {
        log.asked.add(id);
        calendars[id] = id === unreadable ? { errors: [{ reason: 'notFound' }] } : { busy: busy[id] || [] };
      }
      return Response.json({ calendars });
    }
    if (init.method === 'POST') {
      log.inserted.push({ path: decodeURIComponent(url.pathname), updates: url.searchParams.get('sendUpdates'), event: JSON.parse(init.body) });
      return Response.json({ id: 'ev-1', created: new Date().toISOString(), hangoutLink: 'https://meet.google.com/test' });
    }
    return Response.json({ items: [] });
  });
  return log;
}
const slotsCall = (query) => { calls += 1; return bookingSlots(new Request(`${SITE}/api/booking/slots${query}`), { ip: `203.0.113.${calls}`, deploy: { context: 'production' } }); };
function book(slot, extra = {}) {
  calls += 1;
  return bookingCreate(new Request(`${SITE}/api/booking/create`, {
    method: 'POST', headers: { origin: SITE, referer: `${SITE}/shigyo-app/k7mq/` },
    body: JSON.stringify({ source: 'shigyo_app', start: toIso(slot.start), name: '架空 太郎', company: '架空税理士事務所', email: 'taro@example.test', phone: '03-0000-0000', message: '', deck_code: 'K7MQ', ...extra }),
  }), { ip: `203.0.113.${calls}`, deploy: { context: 'production' } });
}
const lastSlot = () => computeSlots({ now: Date.now(), cfg: CFG }).at(-1);

test('枠：1時間・30分ごと・最後は 17:00〜18:00。前後のあけ時間なし', () => {
  const now = at('2027-01-04T00:00:00');
  const busy = [{ start: at('2027-01-06T12:00:00'), end: at('2027-01-06T13:00:00') }];
  const slots = computeSlots({ now, busy, cfg: CFG });
  assert.ok(slots.every((s) => s.end - s.start === 60 * 60 * 1000));
  const day = starts(slots, '2027-01-06');
  assert.deepEqual([day[0], day.at(-1)], ['10:00', '17:00']);
  for (const x of ['11:00', '13:00']) assert.ok(day.includes(x), x);
  for (const x of ['11:30', '12:00', '12:30']) assert.ok(!day.includes(x), x);
});

test('枠：12/29〜1/3 は出さない。24時間前で締め切り・60日先まで。ほかの種類は年末も今のまま', () => {
  const now = at('2026-12-25T12:00:00');
  const slots = computeSlots({ now, cfg: CFG });
  assert.equal(toIso(slots[0].start), '2026-12-28T10:00:00+09:00');
  assert.equal(toIso(slots.at(-1).start), '2027-02-23T17:00:00+09:00');
  const days = new Set(slots.map((s) => toIso(s.start).slice(0, 10)));
  for (const d of ['2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01']) assert.ok(!days.has(d), d);
  assert.ok(days.has('2026-12-28') && days.has('2027-01-04'));
  for (const kind of ['', 'shigyo', 'meeting']) assert.ok(starts(computeSlots({ now, cfg: bookingConfig(kind) }), '2026-12-30').length > 0, kind);
});

test('カレンダー：専用の2人だけを見る。打ち合わせ・無料相談の設定は変わらない。設定が無ければ使えない', () => {
  assert.deepEqual(readEnv(ENV, 'shigyo_app').calendarIds, ['host@example.test', 'guest@example.test']);
  assert.deepEqual(readEnv(ENV, 'meeting').calendarIds, ['meeting-host@example.test', 'meeting-guest@example.test']);
  assert.deepEqual(readEnv(ENV).calendarIds, ['consult@example.test']);
  assert.deepEqual(readEnv({ ...ENV, SHIGYO_APP_CALENDAR_ID: '' }, 'shigyo_app').calendarIds, []);
});

test('空き枠の API：どちらかの予定が入っている枠は出さない。1人でも読めなければ 503', async (t) => {
  setEnv(t, ENV);
  const slot = lastSlot();
  const iso = { start: toIso(slot.start), end: toIso(slot.end) };
  for (const who of ['host@example.test', 'guest@example.test']) {
    const log = services(t, { busy: { [who]: [iso] } });
    const body = await (await slotsCall('?kind=shigyo_app')).json();
    assert.deepEqual([...log.asked].sort(), ['guest@example.test', 'host@example.test']);
    assert.ok(body.slots.length > 0);
    assert.ok(!body.slots.some((s) => s.start === iso.start), who);
    t.mock.restoreAll();
  }
  t.mock.method(console, 'error', () => {});
  services(t, { unreadable: 'guest@example.test' });
  assert.equal((await slotsCall('?kind=shigyo_app')).status, 503);
});

test('予約：専用のカレンダーに入り、もう1人と相手に案内が届く。受付窓口に種類・符号・目印を送る', async (t) => {
  setEnv(t, ENV);
  const log = services(t);
  const slot = lastSlot();
  assert.equal((await book(slot, { utm_campaign: 'other' })).status, 200);
  const { path, updates, event } = log.inserted[0];
  assert.ok(path.includes('/calendars/host@example.test/events'));
  assert.equal(updates, 'all');
  assert.equal(event.summary, '【naus】無料相談 架空税理士事務所 架空 太郎様');
  assert.deepEqual(event.attendees.map((a) => a.email), ['taro@example.test', 'guest@example.test']);
  assert.equal(Date.parse(event.end.dateTime) - Date.parse(event.start.dateTime), 60 * 60 * 1000);
  assert.ok(!event.description.includes('k7mq'));
  const { fields } = log.intake[0];
  assert.deepEqual([fields.source, fields.deck_code, fields.utm_campaign], ['shigyo_app', 'k7mq', 'shigyo_eigyo']);
  assert.equal(log.slack.length, 0);
});

test('予備の Slack：この予約だけ2人にメンションする。ほかの予約には付けない', async (t) => {
  setEnv(t, ENV);
  t.mock.method(console, 'error', () => {});
  const log = services(t, { intake: 500 });
  assert.equal((await book(lastSlot())).status, 200);
  assert.ok(log.slack[0].startsWith('<@U0000AAA> <@U0000BBB> ⚠'));
  assert.match(log.slack[0], /\*新しい無料相談の予約（士業向けの営業）\*\n経由：士業向けの営業\n/);
  assert.match(log.slack[0], /\n資料リンクの符号：k7mq\n/);
  const other = computeSlots({ now: Date.now(), cfg: bookingConfig('meeting') }).at(-1);
  assert.equal((await book(other, { source: 'meeting' })).status, 200);
  assert.ok(!log.slack[1].includes('<@'));
  assert.ok(!log.slack[1].includes('符号'));
  assert.ok(!buildBookingMessage({ source: 'shigyo_app' }, 0, { fallback: true, mentions: '<!channel>,@name' }).text.includes('<'));
});

test('検証：符号は英数字4文字だけ。ほかの種類には符号も目印も付けない', () => {
  const v = (extra) => validateBooking({ source: 'shigyo_app', ...extra }).value;
  assert.equal(v({ deck_code: ' K7mq ' }).deck_code, 'k7mq');
  for (const bad of ['k7m', 'k7mqq', '<@U1', 4, undefined]) assert.ok(!('deck_code' in v({ deck_code: bad })));
  const consult = v({ source: 'consult', deck_code: 'k7mq' });
  assert.ok(!('deck_code' in consult));
  assert.equal(consult.utm_campaign, '');
});

test('画面：ページごとの予約の種類・符号・流入元の保存先', () => {
  const js = readFileSync(new URL('../../assets/booking/booking.js', import.meta.url), 'utf8');
  const sf = readFileSync(new URL('../../assets/source-fields/source-fields.js', import.meta.url), 'utf8');
  const head = js.slice(js.indexOf('  var IS_MEETING='), js.indexOf('  // フォーム営業用の資料ページ'));
  const deck = js.slice(js.indexOf('  function deckCode(){'), js.indexOf('  // 計測: GTMへ送るイベント'));
  const key = sf.slice(sf.indexOf('  function sourceKey(path)'), sf.indexOf('  window.nausSourceKey'));
  const open = (pathname, search = '') => vm.runInNewContext(`var API_SLOTS='';${head}${deck}${key}[SOURCE,API_SLOTS,deckCode(),sourceKey(location.pathname)].join(' ')`, { location: { pathname, search } });
  assert.equal(open('/shigyo-app/k7mq/'), 'shigyo_app ?kind=shigyo_app k7mq naus_source_shigyo_app');
  assert.equal(open('/shigyo-yoyaku/', '?d=k7mq'), 'shigyo_app ?kind=shigyo_app k7mq naus_source_shigyo_app');
  assert.equal(open('/shigyo-yoyaku/'), 'shigyo_app ?kind=shigyo_app  naus_source_shigyo_app');
  assert.equal(open('/shigyo/'), 'shigyo   naus_source_shigyo');
  assert.equal(open('/shigyo/material/'), 'shigyo   naus_source_shigyo');
  assert.equal(open('/meeting/'), 'meeting ?kind=meeting  naus_source_meeting');
  assert.equal(open('/'), 'consult   naus_source_consult');
});

// ---- 「資料ダウンロード」（shigyo-app-pdf。協業の資料と同じ流れ） ----
test('資料ダウンロード：ページに入力画面の印と隠しフォームがあり、入力なしの保存リンクが無い', () => {
  const html = readFileSync(new URL('../../shigyo-app/sr01/index.html', import.meta.url), 'utf8');
  assert.match(html, /<a [^>]*id="pdf-download"[^>]*data-pdf-form="shigyo"[^>]*href="\/shigyo-app\/files\/naus-sr\.pdf"/);
  assert.equal(html.match(/href="[^"]*\.pdf"/g).length, 1);
  const form = /<form name="shigyo-app-pdf"[^>]*>([\s\S]*?)<\/form>/.exec(html);
  assert.match(form[0], /data-netlify="true"[^>]*netlify-honeypot="bot-field"[^>]*hidden>/);
  assert.deepEqual([...form[1].matchAll(/name="([^"]+)"/g)].map((x) => x[1]), ['form-name', 'company', 'name', 'email', 'deck_code', 'utm_campaign', 'via', 'bot-field']);
});

test('資料ダウンロード：予備の Slack の知らせに、事務所名と符号が載る', () => {
  const { text } = buildNewLeadMessage({ form_name: 'shigyo-app-pdf', data: { company: '架空社労士事務所', name: '架空 花子', email: 'hanako@example.test', deck_code: 'k7mq' } }, { fallback: true });
  assert.match(text, /\*新しい資料請求（士業向けの営業の資料ページ）\*/);
  assert.match(text, /取引先：架空社労士事務所/);
  assert.match(text, /k7mq/);
});
