// Netlify の関数から Slack に知らせる流れを確かめる（フォームの送信・無料相談の予約）。
// 本物の Slack・Google には送らない（fetch を差し替えて受け止める）。データはすべて架空
// （netlify/functions の中にテストを置くと、関数として公開されてしまうため、ここに置く）
// 使い方：node --test netlify/notify/*.test.mjs
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import submissionCreated from '../functions/submission-created.mjs';
import bookingCreate from '../functions/booking-create.mjs';
import bookingSlots from '../functions/booking-slots.mjs';
import { mockBusy, validateBooking } from '../booking/common.mjs';
import { bookingConfig } from '../booking/config.mjs';
import { computeSlots, toIso } from '../booking/slots.mjs';
import { readEnv } from '../booking/google.mjs';
import { buildNewLeadMessage, formatJst } from './new-lead-message.mjs';

const BOOKING_SRC = readFileSync(new URL('../../assets/booking/booking.js', import.meta.url), 'utf8');

const SITE = 'https://ai.naus.co.jp';
const SLACK = 'https://hooks.slack.com/services/test/test/test'; // 架空の送り先（形だけ Slack の URL）
const GOOGLE = {
  GOOGLE_CLIENT_ID: 'test-client-id',
  GOOGLE_CLIENT_SECRET: 'test-client-secret',
  GOOGLE_REFRESH_TOKEN: 'test-refresh-token',
  BOOKING_CALENDAR_ID: 'calendar@example.test',
  MEETING_CALENDAR_ID: 'meeting-host@example.test',
  MEETING_GUEST_EMAILS: 'meeting-guest@example.test',
};
const INTAKE_ENV = { INTAKE_URL: 'https://intake.example.test', INTAKE_KEY: 'test-intake-key' }; // 架空の受付窓口
const NO_GOOGLE = Object.fromEntries(Object.keys(GOOGLE).map((key) => [key, undefined]));

// 環境変数を書き換える（undefined は消す）
function applyEnv(vars) {
  for (const [key, value] of Object.entries(vars)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

// 環境変数を、そのテストのあいだだけ書き換える（テストが終わったら元に戻す）
function setEnv(t, vars) {
  const saved = Object.fromEntries(Object.keys(vars).map((key) => [key, process.env[key]]));
  applyEnv(vars);
  t.after(() => applyEnv(saved));
}

// 記録（console.error）に出たものを、1つの文字列にまとめる
const logged = (errors) => JSON.stringify(errors.mock.calls.map((call) => call.arguments));

// ---- フォームの送信（submission-created）：Slack に送る部分を共通にしても、動きが変わらないこと ----

const payload = {
  form_name: 'contact',
  created_at: '2026-10-25T12:30:00.000Z',
  data: { company: 'test株式会社', name: 'test', email: 'test@example.test', phone: '03-0000-0000', message: 'テストです。' },
};
const formRequest = (body) => new Request(`${SITE}/.netlify/functions/submission-created`, { method: 'POST', body });

const formPayload = { ...payload, id: 'sub-1', data: { ...payload.data, 'form-name': 'contact', referrer: `${SITE}/contact/`, ip: '203.0.113.9', user_agent: 'x', 'bot-field': '' } };

// 受付窓口と Slack の偽物。受付窓口の返事は status（番号か 'down'）、Slack は常に 200
function formServices(t, intake) {
  setEnv(t, { SLACK_WEBHOOK_URL: SLACK, ...INTAKE_ENV });
  const log = { intake: [], slack: [] };
  const fetch = t.mock.method(globalThis, 'fetch', async (input, init) => {
    const url = new URL(String(input));
    if (url.origin === 'https://intake.example.test') {
      log.intake.push({ url: String(input), init, body: JSON.parse(init.body) });
      if (intake === 'down') throw new TypeError('fetch failed');
      return new Response('{}', { status: intake });
    }
    log.slack.push({ url: String(input), init, body: JSON.parse(init.body) });
    return new Response('ok');
  });
  return { log, fetch };
}

test('フォームの送信：受付窓口が 201（重複の 200 も）なら、Slack には送らず ok を返す。送る中身は id・page・form-name 付き', async (t) => {
  for (const status of [201, 200]) {
    const { log } = formServices(t, status);
    const res = await submissionCreated(formRequest(JSON.stringify({ payload: formPayload })));
    assert.equal(res.status, 200);
    assert.equal(await res.text(), 'ok');
    assert.equal(log.slack.length, 0);
    const sent = log.intake.at(-1).body;
    assert.equal(sent.kind, 'form');
    assert.equal(sent.id, 'sub-1');
    assert.equal(sent.page, `${SITE}/contact/`);
    assert.equal(sent.fields['form-name'], 'contact');
    assert.equal(sent.fields.company, 'test株式会社');
    for (const dropped of ['ip', 'user_agent', 'bot-field', 'referrer']) assert.ok(!(dropped in sent.fields), dropped);
    t.mock.restoreAll();
  }
});

for (const [label, intake] of [['500 を返す', 500], ['つながらない', 'down']]) {
  test(`フォームの送信：受付窓口が${label}なら、先頭に「⚠」を付けて Slack に1通だけ知らせる`, async (t) => {
    t.mock.method(console, 'error', () => {});
    const { log } = formServices(t, intake);
    const res = await submissionCreated(formRequest(JSON.stringify({ payload: formPayload })));
    assert.equal(await res.text(), 'ok');
    assert.equal(log.intake.length, 1);
    assert.equal(log.slack.length, 1);
    assert.equal(log.slack[0].url, SLACK);
    assert.deepEqual(log.slack[0].body, buildNewLeadMessage(formPayload, { fallback: true }));
    assert.ok(log.slack[0].body.text.startsWith('⚠ CRM に送れなかったため、LP から直接知らせています\n*新しい問い合わせ（通常 LP）*'));
    assert.ok(log.slack[0].init.signal instanceof AbortSignal);
  });
}

test('フォームの送信：受付窓口は6秒・予備の Slack は3秒で諦める（フォームはお客様が待たないので、予約より長く待つ。6＋3＝9秒で上限10秒に収まる）', async (t) => {
  t.mock.method(console, 'error', () => {});
  const timeout = t.mock.method(AbortSignal, 'timeout');
  formServices(t, 500);
  await submissionCreated(formRequest(JSON.stringify({ payload: formPayload })));
  assert.deepEqual(timeout.mock.calls.map((c) => c.arguments), [[6000], [3000]]);
});

test('フォームの送信：受付窓口の設定がないときも、予備の Slack に送る。Slack も送れなくても ok を返し、記録に中身や URL を残さない', async (t) => {
  setEnv(t, { SLACK_WEBHOOK_URL: SLACK, INTAKE_URL: undefined, INTAKE_KEY: undefined });
  const errors = t.mock.method(console, 'error', () => {});
  const fetch = t.mock.method(globalThis, 'fetch', async () => {
    throw new TypeError('fetch failed');
  });
  assert.equal(await (await submissionCreated(formRequest(JSON.stringify({ payload: formPayload })))).text(), 'ok');
  applyEnv({ SLACK_WEBHOOK_URL: 'https://evil.example/' });
  assert.equal(await (await submissionCreated(formRequest(JSON.stringify({ payload: formPayload })))).text(), 'ok');
  assert.equal(fetch.mock.callCount(), 1); // 受付窓口は設定がなく送らない。Slack は1回目だけ送り、2回目は Slack の URL でないので送らない
  const log = logged(errors);
  for (const secret of ['test株式会社', 'evil.example', 'hooks.slack.com']) assert.ok(!log.includes(secret), secret);
});

test('フォームの送信：資料ページの PDF（crm-doc-pdf）も受付窓口に送る。届かなければ、見出し付きで Slack に出る', async (t) => {
  t.mock.method(console, 'error', () => {});
  const pdf = { id: 'sub-pdf', form_name: 'crm-doc-pdf', created_at: '2026-10-25T12:30:00.000Z', data: { 'form-name': 'crm-doc-pdf', company: '架空株式会社', name: '架空 太郎', email: 'taro@example.test', doc_code: 'C0012', referrer: `${SITE}/crm-doc/` } };
  const ok = formServices(t, 201);
  await submissionCreated(formRequest(JSON.stringify({ payload: pdf })));
  assert.equal(ok.log.intake[0].body.fields['form-name'], 'crm-doc-pdf');
  assert.equal(ok.log.slack.length, 0);
  t.mock.restoreAll();
  t.mock.method(console, 'error', () => {});
  const ng = formServices(t, 500);
  await submissionCreated(formRequest(JSON.stringify({ payload: pdf })));
  const text = ng.log.slack[0].body.text;
  assert.match(text, /^⚠ CRM に送れなかったため[^\n]*\n\*新しい資料請求（CRM 見直しの資料ページ）\*\n取引先：架空株式会社\n/);
  assert.match(text, /\ndoc_code：C0012\n/);
});

test('フォームの送信：知らせないフォーム・読めない中身なら、送らずに ok を返す', async (t) => {
  setEnv(t, { SLACK_WEBHOOK_URL: SLACK });
  const errors = t.mock.method(console, 'error', () => {});
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response('ok'));
  const other = await submissionCreated(formRequest(JSON.stringify({ payload: { form_name: 'newsletter', data: {} } })));
  assert.equal(await other.text(), 'ok');
  assert.equal(await (await submissionCreated(formRequest('not json'))).text(), 'ok');
  assert.equal(fetch.mock.callCount(), 0);
  assert.deepEqual(errors.mock.calls.map((call) => call.arguments), [['フォームの送信の中身を読めませんでした']]);
});

// ---- 無料相談の予約（booking-create）：予約が確定したときだけ、Slack に知らせる ----

// 本物の Google カレンダーと Slack の代わり。作った予定・取り消した数・Slack に送った文を記録する
//  busy：埋まっている時間帯 / earlier：ほぼ同時に別の予約が先に入った / insertFails：予定を作るときに Google がエラー
//  slack：Slack の返事（200・500 などの番号か、'down' ＝つながらない）
//  intake：CRM の受付窓口の返事（201・500 などの番号か、'down' ＝つながらない）。既定は 500（届かない）＝予備の Slack に出る
//  busyErrors：空きを読めないカレンダー（{ カレンダーID: 'notFound' など }）
//  log.slack は先頭の「⚠」の行を除いた知らせ、log.slackRaw は送った知らせそのまま、log.intake は受付窓口に送った中身
//  log.freeBusy は空きを問い合わせた中身、log.eventCalendars は予定を作ったカレンダー
function fakeServices(t, { busy = [], busyErrors = {}, earlier = false, insertFails = false, slack = 200, intake = 500, noMeet = false, getEventFails = false, listFails = false, delayMs = 0 } = {}) {
  setEnv(t, INTAKE_ENV);
  const log = { events: [], deleted: 0, slack: [], slackRaw: [], intake: [], freeBusy: [], eventCalendars: [] };
  let created = null;
  t.mock.method(globalThis, 'fetch', async (input, init = {}) => {
    const url = new URL(String(input));
    const method = init.method ?? 'GET';
    if (delayMs && (url.origin === 'https://hooks.slack.com' || url.origin === 'https://intake.example.test')) await new Promise((r) => setTimeout(r, delayMs));
    if (url.origin === 'https://hooks.slack.com') {
      const sent = JSON.parse(init.body);
      log.slackRaw.push(sent);
      log.slack.push({ ...sent, text: sent.text.replace(/^⚠ [^\n]*\n/, '') });
      if (slack === 'down') throw new TypeError('fetch failed');
      return new Response('', { status: slack });
    }
    if (url.origin === 'https://intake.example.test') {
      log.intake.push({ url: String(input), init, body: JSON.parse(init.body) });
      if (intake === 'down') throw new TypeError('fetch failed');
      return new Response('{}', { status: intake });
    }
    if (url.origin === 'https://oauth2.googleapis.com') return Response.json({ access_token: 'test-token', expires_in: 3600 });
    if (url.pathname.endsWith('/freeBusy')) {
      const asked = JSON.parse(init.body);
      log.freeBusy.push(asked);
      const calendars = {};
      for (const { id } of asked.items) calendars[id] = busyErrors[id] ? { errors: [{ domain: 'global', reason: busyErrors[id] }] } : { busy };
      return Response.json({ calendars });
    }
    if (url.pathname.includes('holiday')) return Response.json({ items: [] });
    if (method === 'DELETE') {
      log.deleted += 1;
      return new Response(null, { status: 204 });
    }
    if (method === 'POST') {
      if (insertFails) return Response.json({ error: { status: 'INTERNAL' } }, { status: 500 });
      const event = JSON.parse(init.body);
      log.events.push(event);
      log.eventCalendars.push(decodeURIComponent(url.pathname.split('/calendars/')[1].split('/')[0]));
      created = { ...event, id: 'test-event', created: new Date().toISOString(), ...(noMeet ? {} : { hangoutLink: 'https://meet.google.com/test' }) };
      return Response.json(created);
    }
    // Meet の取り直し（予定の番号を指定した取得）
    if (/\/events\/test-event$/.test(url.pathname)) {
      if (getEventFails) return Response.json({ error: { status: 'INTERNAL' } }, { status: 500 });
      return Response.json({ ...created, hangoutLink: 'https://meet.google.com/retried' });
    }
    // 予定を作ったあとの、前後の予定の確かめ
    if (listFails && created) return Response.json({ error: { status: 'INTERNAL' } }, { status: 500 });
    const items = created ? [created] : [];
    if (earlier && created) items.push({ id: 'other-event', created: '2000-01-01T00:00:00Z', start: created.start, end: created.end });
    return Response.json({ items });
  });
  return log;
}

// 予約の画面からの呼び出し（同じサイトから）。接続元は毎回変える（連続送信の制限に当たらないように）
let callCount = 0;
function bookingCall(body, { referer, deploy = 'production' } = {}) {
  const headers = { origin: SITE, 'content-type': 'application/json' };
  if (referer) headers.referer = referer;
  callCount += 1;
  return bookingCreate(
    new Request(`${SITE}/api/booking/create`, { method: 'POST', headers, body: JSON.stringify(body) }),
    { ip: `198.51.100.${callCount}`, deploy: { context: deploy } },
  );
}

// いま予約できる枠のうち、いちばん先のもの（締め切りの境目で結果が揺れないように）
function farSlot(busy = []) {
  const slots = computeSlots({ now: Date.now(), busy });
  return slots[slots.length - 1];
}

// 流入元の8項目（フォームの隠し項目・assets/source-fields/source-fields.js と同じ名前と順番）
const SOURCE_FIELDS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term', 'landing_page', 'referrer_host', 'doc_code'];
const NO_SOURCE = SOURCE_FIELDS.map((key) => `${key}：（未記入）`);

const lead = (slot, extra = {}) => ({
  source: 'consult',
  start: toIso(slot.start),
  name: '架空 太郎',
  company: '架空株式会社',
  email: 'taro@example.test',
  phone: '03-0000-0000',
  message: '相談したいです。',
  website: '',
  ...extra,
});

test('予約：本物の予定ができたら、Slack に1回だけ知らせる（経由と予約したページ付き）。カレンダーの予定の中身は変えない', async (t) => {
  setEnv(t, { ...GOOGLE, SLACK_WEBHOOK_URL: SLACK });
  const log = fakeServices(t);
  const slot = farSlot();
  const res = await bookingCall(lead(slot), { referer: `${SITE}/thanks.html?utm_source=test` });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), {
    ok: true,
    start: toIso(slot.start),
    end: toIso(slot.end),
    meetUrl: 'https://meet.google.com/test',
  });
  // カレンダーの予定（お客様に招待が届く）には、経由もページも入れない
  assert.equal(log.events.length, 1);
  assert.equal(log.events[0].summary, '【ゼロからAI Academy無料相談】架空株式会社 架空 太郎様');
  assert.equal(
    log.events[0].description,
    ['氏名: 架空 太郎', '会社名: 架空株式会社', 'メールアドレス: taro@example.test', '電話番号: 03-0000-0000', '', '相談内容:', '相談したいです。'].join('\n'),
  );
  // Slack には1回だけ
  assert.equal(log.slack.length, 1);
  const [message] = log.slack;
  assert.equal(message.unfurl_links, false);
  assert.equal(message.unfurl_media, false);
  const lines = message.text.split('\n');
  assert.deepEqual(lines.slice(0, 7), [
    '*新しい無料相談の予約（通常 LP）*',
    '経由：資料請求のあと',
    '取引先：架空株式会社',
    '取引先責任者：架空 太郎さん',
    'メール：taro@example.test',
    '電話：03-0000-0000',
    `予約の日時：${formatJst(slot.start)}〜${formatJst(slot.end).split(' ')[1]}`,
  ]);
  assert.match(lines[7], /^受付：\d{4}\/\d{2}\/\d{2} \d{2}:\d{2}$/);
  // 流入元（UTM など）が届いていなければ、フォームの知らせと同じく、7つとも（未記入）で載せる
  assert.deepEqual(lines.slice(8), [
    '内容：相談したいです。',
    ...NO_SOURCE,
    `ページ：${SITE}/thanks.html?utm_source=test`,
  ]);
});

test('予約：資料ページに目印付きで来て予約したら、流入元の項目を「項目名：値」で知らせる。カレンダーの予定には入れない', async (t) => {
  setEnv(t, { ...GOOGLE, SLACK_WEBHOOK_URL: SLACK });
  const log = fakeServices(t);
  const source = {
    utm_source: 'note',
    utm_medium: 'social',
    utm_campaign: 'note_crm',
    utm_content: '',
    utm_term: '',
    landing_page: '/crm-doc/',
    referrer_host: 'note.com',
  };
  const res = await bookingCall(lead(farSlot(), source), { referer: `${SITE}/crm-doc/?utm_source=note&utm_medium=social&utm_campaign=note_crm` });
  assert.equal(res.status, 200);
  assert.equal(log.slack.length, 1);
  const lines = log.slack[0].text.split('\n');
  assert.equal(lines[1], '経由：CRM 運用見直しの資料ページ');
  assert.deepEqual(lines.slice(8), [
    '内容：相談したいです。',
    'utm_source：note',
    'utm_medium：social',
    'utm_campaign：note_crm',
    'utm_content：（未記入）',
    'utm_term：（未記入）',
    'landing_page：/crm-doc/',
    'referrer_host：note.com',
    'doc_code：（未記入）',
    // & は Slack の書き方で &amp; にする（Slack では & と表示される）
    `ページ：${SITE}/crm-doc/?utm_source=note&amp;utm_medium=social&amp;utm_campaign=note_crm`,
  ]);
  assert.equal(log.events.length, 1);
  const event = JSON.stringify(log.events[0]);
  for (const value of ['note_crm', 'note.com', 'utm_', 'landing_page', 'referrer_host']) assert.ok(!event.includes(value), value);
});

test('予約：流入元の項目は形で空にせず、届いたとおりに載せる。長すぎる・文字でないものだけ空にする', async (t) => {
  setEnv(t, { ...GOOGLE, SLACK_WEBHOOK_URL: SLACK });
  const log = fakeServices(t);
  const res = await bookingCall(
    lead(farSlot(), {
      utm_source: 'x'.repeat(201), // 長すぎる
      utm_medium: { nested: 'object' }, // 文字でない
      utm_campaign: '  note\ncrm\u0007 ', // 改行・制御文字は、ほかの1行の欄と同じくならす
      utm_content: 42, // 文字でない
      utm_term: 'x'.repeat(200), // ちょうど200文字は載せる
      landing_page: 'shigyo', // 形が違っても、届いたとおり
      referrer_host: 'note.com/<!channel>', // 形が違っても、届いたとおり（Slack には逃がして出る）
      doc_code: 'C0012', // 資料リンクの記号（予備の Slack には、そのほかの項目として出る）
      ip: '203.0.113.9',
      user_agent: 'Mozilla/5.0 test',
      extra: 'not-allowed', // 決まった項目のほかは受け取らない
    }),
  );
  assert.equal(res.status, 200);
  assert.equal(log.slack.length, 1);
  const lines = log.slack[0].text.split('\n');
  assert.deepEqual(lines.slice(8), [
    '内容：相談したいです。',
    'utm_source：（未記入）',
    'utm_medium：（未記入）',
    'utm_campaign：note crm',
    'utm_content：（未記入）',
    `utm_term：${'x'.repeat(200)}`,
    'landing_page：shigyo',
    'referrer_host：note.com/&lt;!channel&gt;',
    'doc_code：C0012',
  ]);
});

test('予約：流入元のパスが // で始まっても、そのまま載せる。値の < > & は逃がす', async (t) => {
  setEnv(t, { ...GOOGLE, SLACK_WEBHOOK_URL: SLACK });
  const log = fakeServices(t);
  const res = await bookingCall(
    lead(farSlot(), { utm_source: '<!channel>&', landing_page: '//evil.example/x', referrer_host: 'NOTE.com' }),
  );
  assert.equal(res.status, 200);
  const { text } = log.slack[0];
  assert.match(text, /\nutm_source：&lt;!channel&gt;&amp;\n/);
  assert.match(text, /\nlanding_page：\/\/evil\.example\/x\n/);
  assert.match(text, /\nreferrer_host：NOTE\.com\ndoc_code：（未記入）$/);
});

test('予約の検証：流入元の8項目は届いたとおりに残る（空白入り・/ なし・日本語のホスト）。201文字は空、制御文字は除く', () => {
  const base = { source: 'consult', start: new Date(Date.now() + 5 * 86400000).toISOString(), name: '架空 太郎', company: '架空株式会社', email: 'taro@example.test', phone: '03-0000-0000', message: '' };
  const { value } = validateBooking({
    ...base,
    utm_campaign: '士業 ネイビー',
    landing_page: 'shigyo',
    referrer_host: '例.jp',
    utm_source: 'x'.repeat(201),
    utm_medium: 'a\u0007b\u0000c',
    doc_code: 'C0012',
  });
  assert.equal(value.utm_campaign, '士業 ネイビー');
  assert.equal(value.landing_page, 'shigyo');
  assert.equal(value.referrer_host, '例.jp');
  assert.equal(value.utm_source, '');
  assert.equal(value.utm_medium, 'abc');
  assert.equal(value.doc_code, 'C0012');
  assert.equal(validateBooking({ ...base, doc_code: 'y'.repeat(201) }).value.doc_code, '');
  assert.equal(validateBooking(base).value.doc_code, '');
});

test('予約：受付窓口は4秒・予備の Slack も4秒で諦める（お客様が待つので、フォームより短い）', async (t) => {
  setEnv(t, { ...GOOGLE, SLACK_WEBHOOK_URL: SLACK });
  t.mock.method(console, 'error', () => {});
  const timeout = t.mock.method(AbortSignal, 'timeout');
  fakeServices(t, { intake: 500 });
  const res = await bookingCall(lead(farSlot()));
  assert.equal(res.status, 200);
  assert.deepEqual(timeout.mock.calls.map((c) => c.arguments).filter(([ms]) => ms === 4000 || ms === 6000 || ms === 3000), [[4000], [4000]]);
});

test('予約：知らせ（受付窓口→予備の Slack）と Meet の取り直しは同時に走る。合計時間は長いほう（足し算にならない）。返事の中身は変わらない', async (t) => {
  setEnv(t, { ...GOOGLE, SLACK_WEBHOOK_URL: SLACK });
  t.mock.method(console, 'error', () => {});
  // 知らせ：受付窓口 800ms（500）＋予備の Slack 800ms＝約1.6秒。Meet の取り直し：1.5秒待ち＋取得。足し算なら約3.1秒
  const log = fakeServices(t, { intake: 500, noMeet: true, delayMs: 800 });
  const slot = farSlot();
  const before = Date.now();
  const res = await bookingCall(lead(slot));
  const elapsed = Date.now() - before;
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true, start: toIso(slot.start), end: toIso(slot.end), meetUrl: 'https://meet.google.com/retried' });
  assert.equal(log.intake.length, 1);
  assert.equal(log.slackRaw.length, 1);
  assert.ok(elapsed < 2500, `同時に走っていない（${elapsed}ms）`);
});

test('予約：Meet の取り直しが失敗しても、知らせは必ず出て、お客様には予約できたと返す（Meet の住所は空。招待メールに入っている）', async (t) => {
  setEnv(t, { ...GOOGLE, SLACK_WEBHOOK_URL: SLACK });
  t.mock.method(console, 'error', () => {});
  const log = fakeServices(t, { intake: 201, noMeet: true, getEventFails: true });
  const res = await bookingCall(lead(farSlot()));
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.meetUrl, '');
  assert.equal(log.intake.length, 1);
  assert.equal(log.deleted, 0);
});

test('予約：予定を作ったあとの重なりの確かめで Google がエラーを返しても、予約を活かし、知らせを出し、お客様には予約できたと返す', async (t) => {
  setEnv(t, { ...GOOGLE, SLACK_WEBHOOK_URL: SLACK });
  t.mock.method(console, 'error', () => {});
  const log = fakeServices(t, { intake: 201, listFails: true });
  const res = await bookingCall(lead(farSlot()));
  assert.equal(res.status, 200);
  assert.equal((await res.json()).ok, true);
  assert.equal(log.events.length, 1);
  assert.equal(log.deleted, 0);
  assert.equal(log.intake.length, 1);
});

test('予約：受付窓口が 201 なら Slack には送らず、中身（予定の番号・経由・確かめた値・8項目）を署名付きで送る。返事は変わらない', async (t) => {
  setEnv(t, { ...GOOGLE, SLACK_WEBHOOK_URL: SLACK });
  const log = fakeServices(t, { intake: 201 });
  const slot = farSlot();
  const res = await bookingCall(
    lead(slot, { route: 'crm_seminar', utm_source: 'note', landing_page: '/crm-doc/', doc_code: 'C0012', ip: '203.0.113.9', website: '' }),
    { referer: `${SITE}/crm/seminar/` },
  );
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true, start: toIso(slot.start), end: toIso(slot.end), meetUrl: 'https://meet.google.com/test' });
  assert.equal(log.slack.length, 0);
  assert.equal(log.intake.length, 1);
  const { url, init, body } = log.intake[0];
  assert.equal(url, 'https://intake.example.test/v1/submit');
  assert.equal(init.headers['X-Naus-Sender'], 'lp');
  assert.match(init.headers['X-Naus-Signature'], /^v1=[0-9a-f]{64}$/);
  assert.equal(body.kind, 'booking');
  assert.equal(body.id, 'test-event');
  assert.equal(body.page, `${SITE}/crm/seminar/`);
  assert.deepEqual(body.fields, {
    source: 'consult', start: toIso(slot.start), end: toIso(slot.end), route: 'crm_seminar',
    name: '架空 太郎', company: '架空株式会社', email: 'taro@example.test', phone: '03-0000-0000', message: '相談したいです。',
    utm_source: 'note', utm_medium: '', utm_campaign: '', utm_content: '', utm_term: '',
    landing_page: '/crm-doc/', referrer_host: '', doc_code: 'C0012',
  });
});

// ---- 予定の題だけを /crm-doc/ の予約で変える（title_variant: 'crm_doc'）。ほかのページ・Slack・CRM の受付は変えない ----

test('予定の題：/crm-doc/ の予約（title_variant=crm_doc）だけ「【CRM無料相談】」になる。説明欄・CRM の受付・Slack の中身は付けない場合と同じ', async (t) => {
  setEnv(t, { ...GOOGLE, SLACK_WEBHOOK_URL: SLACK });
  const log = fakeServices(t, { intake: 201 });
  const slot = farSlot();
  const res = await bookingCall(lead(slot, { title_variant: 'crm_doc' }), { referer: `${SITE}/crm-doc/` });
  assert.equal(res.status, 200);
  assert.equal(log.events[0].summary, '【CRM無料相談】架空株式会社 架空 太郎様');
  assert.equal(
    log.events[0].description,
    ['CRM(顧客管理ツール)の切り替え・費用削減についての無料相談です。', '', '氏名: 架空 太郎', '会社名: 架空株式会社', 'メールアドレス: taro@example.test', '電話番号: 03-0000-0000', '', '相談内容:', '相談したいです。'].join('\n'),
  );
  // CRM の受付に送る中身は、title_variant を付けない場合と同じ（source は consult のまま・route は空・title_variant は入らない）
  assert.deepEqual(log.intake[0].body.fields, {
    source: 'consult', start: toIso(slot.start), end: toIso(slot.end), route: '',
    name: '架空 太郎', company: '架空株式会社', email: 'taro@example.test', phone: '03-0000-0000', message: '相談したいです。',
    utm_source: '', utm_medium: '', utm_campaign: '', utm_content: '', utm_term: '',
    landing_page: '', referrer_host: '', doc_code: '',
  });
  assert.equal(log.slack.length, 0);
});

test('予定の題：Slack の知らせ（受付窓口が届かないとき）は、title_variant の有無で文面が変わらない', async (t) => {
  setEnv(t, { ...GOOGLE, SLACK_WEBHOOK_URL: SLACK });
  t.mock.method(console, 'error', () => {});
  const texts = [];
  for (const extra of [{}, { title_variant: 'crm_doc' }]) {
    const log = fakeServices(t, { intake: 500 });
    assert.equal((await bookingCall(lead(farSlot(), extra), { referer: `${SITE}/crm-doc/` })).status, 200);
    texts.push(log.slack[0].text);
  }
  assert.equal(texts[0], texts[1]);
});

test('予定の題：title_variant が無い・知らない値・文字列でないときは、今までの題のまま', async (t) => {
  setEnv(t, { ...GOOGLE, SLACK_WEBHOOK_URL: SLACK });
  for (const extra of [{}, { title_variant: '' }, { title_variant: 'other' }, { title_variant: ['crm_doc'] }, { title_variant: 'toString' }]) {
    const log = fakeServices(t, { intake: 201 });
    assert.equal((await bookingCall(lead(farSlot(), extra))).status, 200);
    assert.equal(log.events[0].summary, '【ゼロからAI Academy無料相談】架空株式会社 架空 太郎様');
    assert.ok(log.events[0].description.startsWith('氏名: '));
  }
});

test('予定の題：士業・お打ち合わせの予約は、title_variant=crm_doc が付いても題を変えない', async (t) => {
  setEnv(t, { ...GOOGLE, SLACK_WEBHOOK_URL: SLACK });
  let log = fakeServices(t, { intake: 201 });
  assert.equal((await bookingCall(lead(farSlot(), { source: 'shigyo', title_variant: 'crm_doc' }))).status, 200);
  assert.equal(log.events[0].summary, '【ゼロからAI Academy無料相談】架空株式会社 架空 太郎様');
  assert.ok(log.events[0].description.startsWith('氏名: '));
  log = fakeServices(t, { intake: 201 });
  assert.equal((await bookingCall(meetingLead(farMeetingSlot(), { title_variant: 'crm_doc' }))).status, 200);
  assert.equal(log.events[0].summary, '【naus】お打ち合わせ 架空市 産業振興課 架空 太郎様');
  assert.ok(log.events[0].description.startsWith('氏名: '));
});

test('予定の題：CRM セミナー（route=crm_seminar）の予約も題は【CRM無料相談】。説明欄の目印・CRM 受付の route は今までのまま', async (t) => {
  setEnv(t, { ...GOOGLE, SLACK_WEBHOOK_URL: SLACK });
  const log = fakeServices(t, { intake: 201 });
  assert.equal((await bookingCall(lead(farSlot(), { route: 'crm_seminar', title_variant: 'crm_doc' }), { referer: `${SITE}/crm/seminar/` })).status, 200);
  assert.equal(log.events[0].summary, '【CRM無料相談】架空株式会社 架空 太郎様');
  assert.ok(log.events[0].description.endsWith('※メモ：CRMセミナー'));
  assert.ok(log.events[0].description.startsWith('CRM(顧客管理ツール)の切り替え・費用削減についての無料相談です。\n\n氏名: 架空 太郎\n'));
  assert.equal(log.intake[0].body.fields.route, 'crm_seminar');
  assert.equal(log.intake[0].body.fields.source, 'consult');
  assert.ok(!('title_variant' in log.intake[0].body.fields));
});

test('予定の題：画面が目印(title_variant)を送るのは /crm/ 以下と /crm-doc/ だけ。通常LP・士業・お打ち合わせでは送らない', () => {
  const line = BOOKING_SRC.split('\n').find((l) => l.includes("data.title_variant='crm_doc'"));
  assert.ok(line, '目印を付ける行がある');
  const isCrm = new RegExp(BOOKING_SRC.match(/var IS_CRM=\/(.+)\/\.test\(location\.pathname\);/)[1]);
  const doc = new RegExp(line.match(/IS_CRM\|\|\/(.+)\/\.test\(location\.pathname\)\)data/)[1]);
  const sends = (p) => isCrm.test(p) || doc.test(p);
  for (const p of ['/crm/', '/crm/seminar/', '/crm/thanks.html', '/crm-doc/']) assert.ok(sends(p), p);
  for (const p of ['/', '/thanks.html', '/shigyo/', '/shigyo/material/', '/meeting/', '/document/', '/crm', '/crm-docx/']) assert.ok(!sends(p), p);
});

for (const [label, intake] of [['500 を返す', 500], ['つながらない', 'down']]) {
  test(`予約：受付窓口が${label}なら、先頭に「⚠」を付けて Slack に1通だけ知らせる。予約の返事は変わらない`, async (t) => {
    setEnv(t, { ...GOOGLE, SLACK_WEBHOOK_URL: SLACK });
    t.mock.method(console, 'error', () => {});
    const log = fakeServices(t, { intake });
    const slot = farSlot();
    const res = await bookingCall(lead(slot, { doc_code: 'C0012' }), { referer: `${SITE}/crm-doc/` });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { ok: true, start: toIso(slot.start), end: toIso(slot.end), meetUrl: 'https://meet.google.com/test' });
    assert.equal(log.slackRaw.length, 1);
    assert.ok(log.slackRaw[0].text.startsWith('⚠ CRM に送れなかったため、LP から直接知らせています\n*新しい無料相談の予約'));
    // 記号は、手で登録できるよう、そのほかの項目として出る
    assert.match(log.slackRaw[0].text, /\ndoc_code：C0012\n/);
  });
}

test('予約：受付窓口が 201 の予約でも、枠が埋まっていたら（409）受付窓口にも Slack にも送らない', async (t) => {
  setEnv(t, { ...GOOGLE, SLACK_WEBHOOK_URL: SLACK });
  const slot = farSlot();
  const log = fakeServices(t, { intake: 201, busy: [{ start: toIso(slot.start), end: toIso(slot.end) }] });
  assert.equal((await bookingCall(lead(slot))).status, 409);
  assert.equal(log.intake.length, 0);
  assert.equal(log.slackRaw.length, 0);
});

test('予約：予約したページ（Referer）がなければ、ページの行を出さない（経由は LP の呼び名）', async (t) => {
  setEnv(t, { ...GOOGLE, SLACK_WEBHOOK_URL: SLACK });
  const log = fakeServices(t);
  const res = await bookingCall(lead(farSlot(), { source: 'shigyo' }));
  assert.equal(res.status, 200);
  assert.equal(log.slack.length, 1);
  const { text } = log.slack[0];
  assert.match(text, /^\*新しい無料相談の予約（士業 LP）\*\n経由：士業 LP\n/);
  assert.ok(!text.includes('ページ：'));
});

for (const [label, slack] of [['つながらない', 'down'], ['エラーが返る', 500]]) {
  test(`予約：受付窓口にも Slack にも送れなくても（${label}）、予約の結果は変わらない。記録に個人の情報を残さない`, async (t) => {
    setEnv(t, { ...GOOGLE, SLACK_WEBHOOK_URL: SLACK });
    const errors = t.mock.method(console, 'error', () => {});
    const log = fakeServices(t, { slack, intake: 500 });
    const slot = farSlot();
    const res = await bookingCall(lead(slot));
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), {
      ok: true,
      start: toIso(slot.start),
      end: toIso(slot.end),
      meetUrl: 'https://meet.google.com/test',
    });
    assert.equal(log.slack.length, 1);
    assert.equal(log.deleted, 0);
    assert.equal(errors.mock.callCount(), 2); // 受付窓口と Slack の両方に送れなかった記録
    for (const personal of ['架空', 'taro@example.test', '03-0000-0000', '相談したいです']) {
      assert.ok(!logged(errors).includes(personal), personal);
    }
  });
}

test('予約：送り先が未設定でも、予約の結果は変わらない', async (t) => {
  setEnv(t, { ...GOOGLE, SLACK_WEBHOOK_URL: undefined });
  t.mock.method(console, 'error', () => {});
  const log = fakeServices(t);
  const res = await bookingCall(lead(farSlot()));
  assert.equal(res.status, 200);
  assert.equal((await res.json()).ok, true);
  assert.equal(log.slack.length, 0);
});

test('予約：枠がもう埋まっていたら（409）、予定を作らず、知らせない', async (t) => {
  setEnv(t, { ...GOOGLE, SLACK_WEBHOOK_URL: SLACK });
  const slot = farSlot();
  const log = fakeServices(t, { busy: [{ start: toIso(slot.start), end: toIso(slot.end) }] });
  const res = await bookingCall(lead(slot));
  assert.equal(res.status, 409);
  assert.equal(log.events.length, 0);
  assert.equal(log.slack.length, 0);
});

test('予約：ほぼ同時の別の予約に負けたら（409）、作った予定を取り消し、知らせない', async (t) => {
  setEnv(t, { ...GOOGLE, SLACK_WEBHOOK_URL: SLACK });
  const log = fakeServices(t, { earlier: true });
  const res = await bookingCall(lead(farSlot()));
  assert.equal(res.status, 409);
  assert.equal(log.events.length, 1);
  assert.equal(log.deleted, 1);
  assert.equal(log.slack.length, 0);
});

test('予約：Google がエラーを返したら（503）、知らせない', async (t) => {
  setEnv(t, { ...GOOGLE, SLACK_WEBHOOK_URL: SLACK });
  t.mock.method(console, 'error', () => {});
  const log = fakeServices(t, { insertFails: true });
  const res = await bookingCall(lead(farSlot()));
  assert.equal(res.status, 503);
  assert.equal(log.slack.length, 0);
});

test('予約：入力の不備（400）では、知らせない', async (t) => {
  setEnv(t, { ...GOOGLE, SLACK_WEBHOOK_URL: SLACK });
  const log = fakeServices(t);
  const res = await bookingCall(lead(farSlot(), { email: 'not-an-email' }));
  assert.equal(res.status, 400);
  assert.equal(log.events.length, 0);
  assert.equal(log.slack.length, 0);
});

test('予約：仮の予約（デプロイプレビューで、Google の鍵がない）では、知らせない', async (t) => {
  setEnv(t, { ...NO_GOOGLE, SLACK_WEBHOOK_URL: SLACK });
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response('ok'));
  const slot = farSlot(mockBusy(Date.now()));
  const res = await bookingCall(lead(slot), { deploy: 'deploy-preview', referer: `${SITE}/` });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).mock, true);
  assert.equal(fetch.mock.callCount(), 0);
});

// ---- パートナーとのお打ち合わせ（/meeting/。45分・平日10:00〜18:00）----

const MEETING_CFG = bookingConfig('meeting');
const meetingLead = (slot, extra = {}) => lead(slot, {
  source: 'meeting', company: '架空市 産業振興課', message: '連携の進め方を話したいです。', ...extra,
});
// お打ち合わせの枠のうち、いちばん先のもの
function farMeetingSlot(busy = []) {
  const slots = computeSlots({ now: Date.now(), busy, cfg: MEETING_CFG });
  return slots[slots.length - 1];
}

function slotsCall(query = '', { deploy = 'production' } = {}) {
  callCount += 1;
  return bookingSlots(new Request(`${SITE}/api/booking/slots${query}`), { ip: `198.51.100.${callCount}`, deploy: { context: deploy } });
}

test('お打ち合わせ：枠は45分・始まりは30分ごと・最後は 17:00〜17:45。無料相談の枠は変わらない', () => {
  const now = Date.parse('2026-12-14T00:00:00+09:00'); // 月曜の0時
  const day = computeSlots({ now, cfg: MEETING_CFG }).filter((s) => toIso(s.start).startsWith('2026-12-15'));
  assert.equal(day.length, 15);
  assert.equal(toIso(day[0].start), '2026-12-15T10:00:00+09:00');
  assert.equal(toIso(day[0].end), '2026-12-15T10:45:00+09:00');
  assert.equal(toIso(day[1].start), '2026-12-15T10:30:00+09:00');
  assert.equal(toIso(day.at(-1).start), '2026-12-15T17:00:00+09:00');
  assert.equal(toIso(day.at(-1).end), '2026-12-15T17:45:00+09:00');
  const consult = computeSlots({ now }).filter((s) => toIso(s.start).startsWith('2026-12-15'));
  assert.equal(consult.length, 18);
  assert.equal(toIso(consult.at(-1).end), '2026-12-15T19:00:00+09:00');
  // 前後のあけ時間はなし：12:00〜13:00 が埋まっていたら、11:00〜11:45 と 13:00 始まりは取れて、11:30・12:00・12:30 始まりは取れない
  const lunch = [{ start: Date.parse('2026-12-15T12:00:00+09:00'), end: Date.parse('2026-12-15T13:00:00+09:00') }];
  const starts = computeSlots({ now, busy: lunch, cfg: MEETING_CFG })
    .filter((s) => toIso(s.start).startsWith('2026-12-15')).map((s) => toIso(s.start).slice(11, 16));
  assert.ok(starts.includes('11:00'));
  for (const t of ['11:30', '12:00', '12:30']) assert.ok(!starts.includes(t), t);
  assert.ok(starts.includes('13:00'));
  // 無料相談は前後15分あけたまま：12:00〜13:00 が埋まっていたら、13:00 始まりは取れない
  const consultStarts = computeSlots({ now, busy: lunch })
    .filter((s) => toIso(s.start).startsWith('2026-12-15')).map((s) => toIso(s.start).slice(11, 16));
  assert.ok(!consultStarts.includes('13:00'));
  assert.ok(consultStarts.includes('13:30'));
});

test('お打ち合わせ：24時間前で締め切り、60日先まで予約できる。無料相談は12時間前・14日先のまま', () => {
  const now = Date.parse('2026-12-14T21:00:00+09:00'); // 月曜の21時
  const meeting = computeSlots({ now, cfg: MEETING_CFG });
  assert.equal(toIso(meeting[0].start), '2026-12-16T10:00:00+09:00'); // 火曜の朝は24時間を切っている
  assert.equal(toIso(meeting.at(-1).start), '2027-02-12T17:00:00+09:00'); // 60日後（金曜）の最後の枠まで
  const consult = computeSlots({ now });
  assert.equal(toIso(consult[0].start), '2026-12-15T10:00:00+09:00');
  assert.equal(toIso(consult.at(-1).start), '2026-12-28T18:30:00+09:00'); // 14日後まで
});

test('お打ち合わせ：空き枠の API は ?kind=meeting のときだけ45分の枠を返す。知らない kind は無料相談の枠', async (t) => {
  setEnv(t, { ...NO_GOOGLE });
  const meeting = await (await slotsCall('?kind=meeting', { deploy: 'deploy-preview' })).json();
  assert.equal(meeting.mock, true);
  assert.ok(meeting.slots.length > 0);
  for (const s of meeting.slots) assert.equal(Date.parse(s.end) - Date.parse(s.start), 45 * 60 * 1000);
  assert.ok(meeting.slots.every((s) => s.end.slice(11, 16) <= '17:45'));
  for (const query of ['', '?kind=consult', '?kind=%3Cscript%3E']) {
    const body = await (await slotsCall(query, { deploy: 'deploy-preview' })).json();
    for (const s of body.slots) assert.equal(Date.parse(s.end) - Date.parse(s.start), 30 * 60 * 1000, query);
  }
});

// ---- 予約できる先の日付を /crm/ 以下と /crm-doc/ の予約だけ45日にする（目印は予定の題と同じ crm_doc）。ほかの予約は変えない ----

const CRM_CFG = bookingConfig('', 'crm_doc');

test('CRMの予約期間：crm_doc の目印があるときだけ45日先まで。通常LP・士業は14日、お打ち合わせは60日のまま', () => {
  const now = Date.parse('2026-12-14T21:00:00+09:00'); // 月曜の21時
  const crm = computeSlots({ now, cfg: CRM_CFG });
  assert.equal(toIso(crm[0].start), '2026-12-15T10:00:00+09:00'); // 締め切り(12時間前)・受付時間は通常と同じ
  assert.equal(toIso(crm.at(-1).start), '2027-01-28T18:30:00+09:00'); // 45日後（木曜）の最後の枠まで
  assert.equal(toIso(computeSlots({ now }).at(-1).start), '2026-12-28T18:30:00+09:00'); // 通常は14日後まで
  assert.equal(bookingConfig('consult', 'crm_doc').maxDaysAhead, 45);
  for (const [kind, variant, days] of [
    ['', '', 14], ['consult', '', 14], ['', 'other', 14], ['', 'toString', 14], ['', ['crm_doc'], 14],
    ['shigyo', 'crm_doc', 14], ['meeting', 'crm_doc', 60], ['meeting', '', 60],
  ]) assert.equal(bookingConfig(kind, variant).maxDaysAhead, days, `${kind}/${variant}`);
  // 期間以外の値は通常の無料相談と同じ
  const { maxDaysAhead, ...rest } = CRM_CFG;
  const { maxDaysAhead: _d, ...base } = bookingConfig('');
  assert.deepEqual(rest, base);
});

test('CRMの予約期間：空き枠の API は ?variant=crm_doc のときだけ45日先まで返す。お打ち合わせ・知らない値は今のまま', async (t) => {
  setEnv(t, { ...NO_GOOGLE });
  const lastDay = async (query) => {
    const body = await (await slotsCall(query, { deploy: 'deploy-preview' })).json();
    return body.slots.at(-1).start.slice(0, 10);
  };
  const expected = (cfg) => toIso(computeSlots({ now: Date.now(), cfg }).at(-1).start).slice(0, 10);
  assert.equal(await lastDay('?variant=crm_doc'), expected(CRM_CFG));
  for (const query of ['', '?variant=other', '?variant=', '?kind=consult&variant=x']) assert.equal(await lastDay(query), expected(bookingConfig('')), query);
  assert.equal(await lastDay('?kind=meeting&variant=crm_doc'), expected(MEETING_CFG));
  assert.ok(expected(CRM_CFG) > expected(bookingConfig('')));
});

test('CRMの予約期間：受付処理も同じ期間で確かめる。CRMの目印付きなら15日より先の枠を予約でき、目印なし・士業では断る', async (t) => {
  setEnv(t, { ...GOOGLE, SLACK_WEBHOOK_URL: SLACK });
  const far = computeSlots({ now: Date.now(), cfg: CRM_CFG }).at(-1); // 45日後あたり（通常の14日より先）
  let log = fakeServices(t, { intake: 201 });
  assert.equal((await bookingCall(lead(far, { title_variant: 'crm_doc' }), { referer: `${SITE}/crm/` })).status, 200);
  assert.equal(log.events.length, 1);
  assert.equal(log.events[0].summary, '【CRM無料相談】架空株式会社 架空 太郎様');
  for (const extra of [{}, { title_variant: 'other' }, { source: 'shigyo', title_variant: 'crm_doc' }]) {
    log = fakeServices(t, { intake: 201 });
    const res = await bookingCall(lead(far, extra));
    assert.equal(res.status, 409, JSON.stringify(extra));
    assert.equal(log.events.length, 0);
  }
});

test('CRMの予約期間：画面が ?variant=crm_doc を付けるのは /crm/ 以下と /crm-doc/ だけ（予定の題の目印と同じページ）', () => {
  const line = BOOKING_SRC.split('\n').find((l) => l.includes("API_SLOTS+='?variant=crm_doc'"));
  assert.ok(line, '目印を付ける行がある');
  const isCrm = new RegExp(BOOKING_SRC.match(/var IS_CRM=\/(.+)\/\.test\(location\.pathname\);/)[1]);
  const doc = new RegExp(line.match(/IS_CRM\|\|\/(.+)\/\.test\(location\.pathname\)\)API_SLOTS/)[1]);
  const sends = (p) => isCrm.test(p) || doc.test(p);
  for (const p of ['/crm/', '/crm/seminar/', '/crm/thanks/', '/crm/contact-thanks/', '/crm/document/', '/crm-doc/']) assert.ok(sends(p), p);
  for (const p of ['/', '/thanks.html', '/shigyo/', '/shigyo/material/', '/meeting/', '/document/', '/crm', '/crm-docx/', '/partner-doc/']) assert.ok(!sends(p), p);
});

test('お打ち合わせ：予定の題は「【naus】お打ち合わせ」、欄は「組織名」「お打ち合わせで話したいこと」。受付窓口には今と同じ形で送る（source は meeting）', async (t) => {
  setEnv(t, { ...GOOGLE, SLACK_WEBHOOK_URL: SLACK });
  const log = fakeServices(t, { intake: 201 });
  const slot = farMeetingSlot();
  const res = await bookingCall(meetingLead(slot, { doc_code: 'C0021' }), { referer: `${SITE}/meeting/?c=C0021` });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true, start: toIso(slot.start), end: toIso(slot.end), meetUrl: 'https://meet.google.com/test' });
  assert.equal(log.events.length, 1);
  assert.equal(log.events[0].summary, '【naus】お打ち合わせ 架空市 産業振興課 架空 太郎様');
  assert.equal(
    log.events[0].description,
    ['氏名: 架空 太郎', '組織名: 架空市 産業振興課', 'メールアドレス: taro@example.test', '電話番号: 03-0000-0000', '', 'お打ち合わせで話したいこと:', '連携の進め方を話したいです。'].join('\n'),
  );
  assert.equal(log.events[0].end.dateTime, toIso(slot.start + 45 * 60 * 1000));
  assert.equal(log.slack.length, 0);
  assert.equal(log.intake.length, 1);
  const { body } = log.intake[0];
  assert.equal(body.kind, 'booking');
  assert.equal(body.page, `${SITE}/meeting/?c=C0021`);
  assert.deepEqual(body.fields, {
    source: 'meeting', start: toIso(slot.start), end: toIso(slot.end), route: '',
    name: '架空 太郎', company: '架空市 産業振興課', email: 'taro@example.test', phone: '03-0000-0000', message: '連携の進め方を話したいです。',
    utm_source: '', utm_medium: '', utm_campaign: '', utm_content: '', utm_term: '',
    landing_page: '', referrer_host: '', doc_code: 'C0021',
  });
});

test('お打ち合わせ：受付窓口に届かなければ、Slack の見出しは「新しいお打ち合わせの予約」、経由は「お打ち合わせの予約ページ」', async (t) => {
  setEnv(t, { ...GOOGLE, SLACK_WEBHOOK_URL: SLACK });
  t.mock.method(console, 'error', () => {});
  const log = fakeServices(t, { intake: 500 });
  const slot = farMeetingSlot();
  assert.equal((await bookingCall(meetingLead(slot), { referer: `${SITE}/meeting/` })).status, 200);
  assert.equal(log.slack.length, 1);
  const lines = log.slack[0].text.split('\n');
  assert.deepEqual(lines.slice(0, 7), [
    '*新しいお打ち合わせの予約*',
    '経由：お打ち合わせの予約ページ',
    '取引先：架空市 産業振興課',
    '取引先責任者：架空 太郎さん',
    'メール：taro@example.test',
    '電話：03-0000-0000',
    `予約の日時：${formatJst(slot.start)}〜${formatJst(slot.end).split(' ')[1]}`,
  ]);
  assert.ok(lines.includes(`ページ：${SITE}/meeting/`));
});

test('お打ち合わせ：予約したページが分からなくても、Slack の経由は「お打ち合わせの予約ページ」', async (t) => {
  setEnv(t, { ...GOOGLE, SLACK_WEBHOOK_URL: SLACK });
  t.mock.method(console, 'error', () => {});
  const log = fakeServices(t, { intake: 500 });
  assert.equal((await bookingCall(meetingLead(farMeetingSlot()))).status, 200);
  assert.match(log.slack[0].text, /^\*新しいお打ち合わせの予約\*\n経由：お打ち合わせの予約ページ\n/);
  assert.ok(!log.slack[0].text.includes('ページ：'));
});

test('お打ち合わせ：無料相談の枠（30分・18:30 始まりなど）では予約できない（409）。無料相談に meeting の枠は使えない', async (t) => {
  setEnv(t, { ...GOOGLE, SLACK_WEBHOOK_URL: SLACK });
  const log = fakeServices(t, { intake: 201 });
  const consultLast = farSlot(); // 18:30〜19:00
  assert.equal((await bookingCall(meetingLead(consultLast))).status, 409);
  // 45分の枠の始まりが無料相談の枠と同じ時刻なら、無料相談としては30分で入る（種類は source で決まる）。
  // お打ち合わせは60日先まで出るので、無料相談の14日の中にある 17:00 始まりの枠で確かめる
  const meetingStarts = new Set(computeSlots({ now: Date.now(), cfg: MEETING_CFG }).map((s) => s.start));
  const sameStart = computeSlots({ now: Date.now() }).filter((s) => meetingStarts.has(s.start)).at(-1);
  const res = await bookingCall(lead(sameStart));
  assert.equal(res.status, 200);
  assert.equal(Date.parse((await res.json()).end) - sameStart.start, 30 * 60 * 1000);
  assert.equal(log.events.length, 1);
  assert.equal(log.events[0].summary, '【ゼロからAI Academy無料相談】架空株式会社 架空 太郎様');
  assert.deepEqual(log.eventCalendars, ['calendar@example.test']);
});

test('お打ち合わせ：source に決まった値以外が来たら、無料相談として扱う', () => {
  assert.equal(validateBooking({ source: 'meeting' }).value.source, 'meeting');
  assert.equal(validateBooking({ source: 'partner' }).value.source, 'consult');
  assert.equal(validateBooking({ source: ['meeting'] }).value.source, 'consult');
});

// ---- お打ち合わせのカレンダー：無料相談とは別（MEETING_CALENDAR_ID に入れ、MEETING_GUEST_EMAILS の人も招待する） ----

test('お打ち合わせ：空きは予定を入れるカレンダーと一緒に招待する人の両方で見て、予定は MEETING_CALENDAR_ID に入れ、その人も招待する。無料相談のカレンダーは使わない', async (t) => {
  setEnv(t, { ...GOOGLE, SLACK_WEBHOOK_URL: SLACK });
  const log = fakeServices(t, { intake: 201 });
  const slot = farMeetingSlot();
  assert.equal((await bookingCall(meetingLead(slot), { referer: `${SITE}/meeting/` })).status, 200);
  assert.deepEqual(log.eventCalendars, ['meeting-host@example.test']);
  assert.deepEqual(log.events[0].attendees, [
    { email: 'taro@example.test', displayName: '架空 太郎' },
    { email: 'meeting-guest@example.test' },
  ]);
  // 60日分の空きは、30日ずつに分けて問い合わせる。どの問い合わせも2人分
  assert.ok(log.freeBusy.length >= 3);
  for (const asked of log.freeBusy) {
    assert.deepEqual(asked.items, [{ id: 'meeting-host@example.test' }, { id: 'meeting-guest@example.test' }]);
    assert.ok(Date.parse(asked.timeMax) - Date.parse(asked.timeMin) <= 30 * 24 * 60 * 60 * 1000);
  }
  // 無料相談は今までどおり：BOOKING_CALENDAR_ID だけを見て、そこに入れ、予約した人だけを招待する
  log.freeBusy.length = 0;
  assert.equal((await bookingCall(lead(farSlot()))).status, 200);
  assert.deepEqual(log.eventCalendars, ['meeting-host@example.test', 'calendar@example.test']);
  assert.deepEqual(log.events[1].attendees, [{ email: 'taro@example.test', displayName: '架空 太郎' }]);
  assert.equal(log.freeBusy.length, 1);
  assert.deepEqual(log.freeBusy[0].items, [{ id: 'calendar@example.test' }]);
});

test('お打ち合わせ：一緒に招待する人の空きが読めなければ、枠を出さず（503）、予約もしない', async (t) => {
  setEnv(t, { ...GOOGLE, SLACK_WEBHOOK_URL: SLACK });
  t.mock.method(console, 'error', () => {});
  const log = fakeServices(t, { intake: 201, busyErrors: { 'meeting-guest@example.test': 'notFound' } });
  assert.equal((await slotsCall('?kind=meeting')).status, 503);
  assert.equal((await bookingCall(meetingLead(farMeetingSlot()))).status, 503);
  assert.equal(log.events.length, 0);
  assert.equal(log.intake.length + log.slack.length, 0);
});

test('お打ち合わせ：MEETING_CALENDAR_ID が無ければ、本番では予約できない（503）。無料相談のカレンダーには入れない。無料相談は変わらない', async (t) => {
  setEnv(t, { ...GOOGLE, MEETING_CALENDAR_ID: undefined, SLACK_WEBHOOK_URL: SLACK });
  const log = fakeServices(t, { intake: 201 });
  assert.equal((await slotsCall('?kind=meeting')).status, 503);
  assert.equal((await bookingCall(meetingLead(farMeetingSlot()))).status, 503);
  assert.equal(log.freeBusy.length, 0);
  assert.equal(log.events.length, 0);
  assert.equal((await slotsCall('')).status, 200);
  // デプロイプレビューでは、仮の空き枠になる（本物のカレンダーには入らない）
  assert.equal((await (await slotsCall('?kind=meeting', { deploy: 'deploy-preview' })).json()).mock, true);
});

test('お打ち合わせ：一緒に招待する人はカンマ区切り。形の合わないもの・予定を入れるカレンダーと同じ人は使わない', () => {
  const e = readEnv({ ...GOOGLE, MEETING_GUEST_EMAILS: ' a@example.test, 名前だけ ,meeting-host@example.test,b@example.test ' }, 'meeting');
  assert.equal(e.calendarId, 'meeting-host@example.test');
  assert.deepEqual(e.guests, ['a@example.test', 'b@example.test']);
  assert.deepEqual(e.calendarIds, ['meeting-host@example.test', 'a@example.test', 'b@example.test']);
  const consult = readEnv(GOOGLE);
  assert.deepEqual(consult.calendarIds, ['calendar@example.test']);
  assert.deepEqual(consult.guests, []);
});
