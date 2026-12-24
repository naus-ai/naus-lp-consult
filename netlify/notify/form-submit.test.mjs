// フォームの受け口（form-submit: POST /api/form）と、その記録用の送信を見分ける submission-created、資料ページの PDF の送り先を確かめる。
// 本物の受付窓口・Slack・Netlify には送らない（fetch を差し替える）。データはすべて架空。
// netlify/functions の中にテストを置くと関数として公開されてしまうため、ここに置く。使い方：node --test netlify/notify/*.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import formSubmit, { FORM_RATE_LIMIT, THANKS, RECORD_ONLY, SEMINAR_FORMS } from '../functions/form-submit.mjs';
import submissionCreated from '../functions/submission-created.mjs';

const SITE = 'https://ai.naus.co.jp';
const SLACK = 'https://hooks.slack.com/services/test/test/test';
const INTAKE = 'https://intake.example.test';
let counter = 0;
const nextIp = () => `203.0.113.${(counter += 1)}`; // 接続元は毎回変える（連続送信の制限に当たらないように）
const FIELDS = { 'form-name': 'contact', company: '架空株式会社', name: '架空 太郎', email: 'taro@example.test', phone: '03-0000-0000', message: 'テストです。', utm_source: 'test', 'bot-field': '', ip: '9.9.9.9', via: 'spoof' };

function post(fields = FIELDS, { headers = {}, body } = {}) {
  return new Request(`${SITE}/api/form`, {
    method: 'POST',
    headers: { Origin: SITE, Referer: `${SITE}/contact/`, 'Content-Type': 'application/x-www-form-urlencoded', ...headers },
    body: body ?? new URLSearchParams(fields).toString(),
  });
}
const ctx = (extra = {}) => ({ ip: nextIp(), ...extra });

function setup(t, { intake = 201, delayMs = 0 } = {}) {
  const saved = { SLACK_WEBHOOK_URL: process.env.SLACK_WEBHOOK_URL, INTAKE_URL: process.env.INTAKE_URL, INTAKE_KEY: process.env.INTAKE_KEY };
  Object.assign(process.env, { SLACK_WEBHOOK_URL: SLACK, INTAKE_URL: INTAKE, INTAKE_KEY: 'test-intake-key' });
  t.after(() => { for (const [k, v] of Object.entries(saved)) (v === undefined ? delete process.env[k] : (process.env[k] = v)); });
  t.mock.method(console, 'error', () => {});
  const log = { intake: [], slack: [], record: [], finished: 0 };
  t.mock.method(globalThis, 'fetch', async (input, init = {}) => {
    const url = new URL(String(input));
    if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
    log.finished += 1;
    if (url.origin === INTAKE) {
      log.intake.push(JSON.parse(init.body));
      if (intake === 'down') throw new TypeError('fetch failed');
      return new Response('{}', { status: intake });
    }
    if (url.origin === 'https://hooks.slack.com') {
      log.slack.push(JSON.parse(init.body));
      return new Response('ok');
    }
    log.record.push({ url: String(input), init, params: new URLSearchParams(String(init.body)) });
    return new Response(null, { status: 303 });
  });
  return log;
}

test('受け口：POST 以外は 405', async (t) => {
  setup(t);
  assert.equal((await formSubmit(new Request(`${SITE}/api/form`), ctx())).status, 405);
});

test('受け口：決まりに合わない送信（別のサイトの Origin・Origin がない・回数超え）は、捨てずに via なしで Netlify に送り直し、受付窓口・Slack には送らず、お客様には 303', async (t) => {
  const log = setup(t);
  const noOrigin = new Request(`${SITE}/api/form`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(FIELDS).toString() });
  const cases = [
    post(FIELDS, { headers: { Origin: 'https://evil.example' } }),
    noOrigin,
  ];
  for (const req of cases) {
    const res = await formSubmit(req, ctx());
    assert.equal(res.status, 303);
    assert.equal(res.headers.get('location'), '/contact-thanks.html');
  }
  const c = { ip: nextIp() };
  for (let i = 0; i < FORM_RATE_LIMIT; i += 1) await formSubmit(post(), c);
  const before = log.record.length;
  const over = await formSubmit(post(), c);
  assert.equal(over.status, 303);
  assert.equal(over.headers.get('location'), '/contact-thanks.html');
  assert.equal(log.record.length, before + 1);
  assert.equal(log.intake.length, FORM_RATE_LIMIT); // 受付窓口へは、決まりに合った分だけ
  assert.equal(log.slack.length, 0);
  // 断った3件は via なし（送られてきた via=form-submit も消す）。email などはそのまま
  for (const rec of [log.record[0], log.record[1], log.record.at(-1)]) {
    assert.equal(rec.params.has('via'), false);
    assert.equal(rec.params.get('email'), 'taro@example.test');
  }
  const spoof = await formSubmit(post({ ...FIELDS, via: 'form-submit' }, { headers: { Origin: 'https://evil.example' } }), ctx());
  assert.equal(spoof.status, 303);
  assert.equal(log.record.at(-1).params.has('via'), false);
  assert.equal(log.intake.length, FORM_RATE_LIMIT);
});

test('受け口：crm-doc-pdf が決まりに合わず断られたときも、捨てずに via なしで Netlify に送り、204 を返す', async (t) => {
  const log = setup(t);
  const c = { ip: nextIp() };
  for (let i = 0; i < FORM_RATE_LIMIT; i += 1) await formSubmit(post(), c);
  const before = log.record.length;
  const res = await formSubmit(post({ 'form-name': 'crm-doc-pdf', company: '架空株式会社', name: '架空 太郎', email: 'taro@example.test' }), c);
  assert.equal(res.status, 204);
  assert.equal(log.record.length, before + 1);
  assert.equal(log.record.at(-1).params.has('via'), false);
});

test('受け口：読めない送信（urlencoded 以外・大きすぎる・知らない／ないフォーム名）は、短い日本語の案内のページ（HTML）を返す。入力値は載せない', async (t) => {
  const log = setup(t);
  const cases = [
    [post(FIELDS, { headers: { 'Content-Type': 'application/json' }, body: '{}' }), 415],
    [post(FIELDS, { headers: { 'Content-Type': 'multipart/form-data; boundary=x' }, body: 'x' }), 415],
    [post(FIELDS, { body: 'form-name=contact&message=' + 'a'.repeat(70000) }), 413],
    [post({ ...FIELDS, 'form-name': 'newsletter' }), 400],
    [post(FIELDS, { body: 'message=x' }), 400],
    [post(FIELDS, { body: 'form-name=__proto__' }), 400],
  ];
  for (const [req, status] of cases) {
    const res = await formSubmit(req, ctx());
    assert.equal(res.status, status);
    assert.match(res.headers.get('content-type'), /^text\/html/);
    const html = await res.text();
    assert.ok(html.includes('送信できませんでした') && html.includes('info@naus.co.jp'));
    assert.ok(!html.includes('架空'));
  }
  assert.equal(log.finished, 0);
});

test('受け口：接続元（context.ip）が分からないときは、全員を1つに数えず、回数の制限をしない', async (t) => {
  const log = setup(t);
  for (let i = 0; i < FORM_RATE_LIMIT + 5; i += 1) assert.equal((await formSubmit(post(), {})).status, 303);
  assert.equal((await formSubmit(post(), undefined)).status, 303);
  assert.equal(log.intake.length, FORM_RATE_LIMIT + 6); // 全部、受付窓口に届く
});

test('受け口：同じ接続元から決まった回数を超えたら、その送信は Netlify の道に回る（別の接続元は受付窓口に届く）', async (t) => {
  const log = setup(t);
  const c = { ip: nextIp() };
  for (let i = 0; i < FORM_RATE_LIMIT + 1; i += 1) assert.equal((await formSubmit(post(), c)).status, 303);
  assert.equal(log.intake.length, FORM_RATE_LIMIT);
  await formSubmit(post(), ctx());
  assert.equal(log.intake.length, FORM_RATE_LIMIT + 1);
});

test('受け口：迷惑対策の欄に値があれば、受付窓口にも Slack にも送らず、記録だけ Netlify に送って 303', async (t) => {
  const log = setup(t);
  const res = await formSubmit(post({ ...FIELDS, 'bot-field': 'spam' }), ctx());
  assert.equal(res.status, 303);
  assert.equal(res.headers.get('location'), '/contact-thanks.html');
  assert.equal(log.intake.length, 0);
  assert.equal(log.slack.length, 0);
  assert.equal(log.record.length, 1);
  assert.equal(log.record[0].params.get('via'), 'form-submit');
});

test('受け口：ふつうの送信は、決まったありがとうのページへ 303。受付窓口には id・page・項目（ip などは除く）を送り、Netlify には via=form-submit 付きで記録する', async (t) => {
  const log = setup(t);
  for (const [name, path] of Object.entries(THANKS)) {
    if (!path || RECORD_ONLY.has(name) || SEMINAR_FORMS.has(name)) continue; // 毎週セミナーは受付窓口に送らない（別のテスト）
    const res = await formSubmit(post({ ...FIELDS, 'form-name': name }), ctx());
    assert.equal(res.status, 303);
    assert.equal(res.headers.get('location'), path);
  }
  assert.equal(log.intake.length, 7);
  const sent = log.intake[0];
  assert.equal(sent.kind, 'form');
  assert.match(sent.id, /^[0-9a-f-]{36}$/);
  assert.equal(sent.page, `${SITE}/contact/`);
  assert.equal(sent.fields['form-name'], 'document-download');
  assert.equal(sent.fields.company, '架空株式会社');
  assert.equal(sent.fields.utm_source, 'test');
  for (const dropped of ['ip', 'user_agent', 'referrer', 'bot-field', 'via']) assert.ok(!(dropped in sent.fields), dropped);
  assert.equal(log.slack.length, 0);
  assert.equal(log.record.length, 7);
  assert.equal(log.record[0].url, `${SITE}/`);
  assert.equal(log.record[0].params.get('via'), 'form-submit'); // 送られてきた via は上書き
  assert.equal(log.record[0].params.get('email'), 'taro@example.test');
  assert.equal(new Set(log.intake.map((i) => i.id)).size, 7);
});

test('受け口：セミナー録画（seminar-video）は、送信後のページへ 303。ほかのフォームと同じく、受付窓口に送り、Netlify には via=form-submit 付きで記録する。届けば Slack には送らない', async (t) => {
  const log = setup(t);
  assert.ok(!RECORD_ONLY.has('seminar-video'));
  const res = await formSubmit(post({ ...FIELDS, 'form-name': 'seminar-video' }, { headers: { Referer: `${SITE}/crm/` } }), ctx());
  assert.equal(res.status, 303);
  assert.equal(res.headers.get('location'), '/seminar-video-thanks.html');
  assert.equal(log.intake.length, 1);
  const sent = log.intake[0];
  assert.equal(sent.fields['form-name'], 'seminar-video');
  assert.equal(sent.page, `${SITE}/crm/`);
  for (const key of ['company', 'name', 'email', 'phone']) assert.ok(key in sent.fields, key);
  for (const dropped of ['ip', 'bot-field', 'via']) assert.ok(!(dropped in sent.fields), dropped);
  assert.equal(log.slack.length, 0);
  assert.equal(log.record.length, 1);
  assert.equal(log.record[0].params.get('form-name'), 'seminar-video');
  assert.equal(log.record[0].params.get('via'), 'form-submit');
});

for (const [label, intake] of [['500 を返す', 500], ['つながらない', 'down']]) {
  test(`受け口：セミナー録画（seminar-video）で受付窓口が${label}なら、先頭に「⚠」と見出しを付けて Slack に1通だけ知らせ、お客様には 303`, async (t) => {
    const log = setup(t, { intake });
    const res = await formSubmit(post({ ...FIELDS, 'form-name': 'seminar-video' }), ctx());
    assert.equal(res.status, 303);
    assert.equal(res.headers.get('location'), '/seminar-video-thanks.html');
    assert.equal(log.slack.length, 1);
    assert.ok(log.slack[0].text.startsWith('⚠ CRM に送れなかったため、LP から直接知らせています\n*新しい動画視聴の登録（セミナー録画）*'));
    assert.ok(log.slack[0].text.includes('取引先：架空株式会社'));
    assert.ok(log.slack[0].text.includes('電話：03-0000-0000'));
    assert.equal(log.record.length, 1);
  });
}

test('受け口：この LP 以外のページから来た Referer は page に入れない', async (t) => {
  const log = setup(t);
  await formSubmit(post(FIELDS, { headers: { Referer: 'https://evil.example/x' } }), ctx());
  assert.equal(log.intake[0].page, '');
});

test('受け口：資料ページの PDF（crm-doc-pdf）は画面を移さず 204。同じ流れで受付窓口に送る', async (t) => {
  const log = setup(t);
  const res = await formSubmit(post({ 'form-name': 'crm-doc-pdf', company: '架空株式会社', name: '架空 太郎', email: 'taro@example.test', doc_code: 'C0012', 'bot-field': '' }, { headers: { Referer: `${SITE}/crm-doc/` } }), ctx());
  assert.equal(res.status, 204);
  assert.equal(res.headers.get('location'), null);
  assert.equal(log.intake[0].fields['form-name'], 'crm-doc-pdf');
  assert.equal(log.record.length, 1);
});

test('受け口：パートナー向けの資料ページの PDF（partner-doc-pdf）も画面を移さず 204。同じ流れで受付窓口に送る', async (t) => {
  const log = setup(t);
  const res = await formSubmit(post({ 'form-name': 'partner-doc-pdf', company: '架空商工会議所', name: '架空 花子', email: 'hanako@example.test', 'bot-field': '' }, { headers: { Referer: `${SITE}/partner-doc/` } }), ctx());
  assert.equal(res.status, 204);
  assert.equal(res.headers.get('location'), null);
  assert.equal(log.intake[0].fields['form-name'], 'partner-doc-pdf');
  assert.equal(log.intake[0].fields.company, '架空商工会議所');
  assert.equal(log.record.length, 1);
});

for (const [label, intake] of [['500 を返す', 500], ['つながらない', 'down']]) {
  test(`受け口：受付窓口が${label}なら、先頭に「⚠」を付けて Slack に1通だけ知らせ、お客様には 303`, async (t) => {
    const log = setup(t, { intake });
    const res = await formSubmit(post(), ctx());
    assert.equal(res.status, 303);
    assert.equal(log.slack.length, 1);
    assert.ok(log.slack[0].text.startsWith('⚠ CRM に送れなかったため、LP から直接知らせています\n*新しい問い合わせ（通常 LP）*'));
    assert.ok(log.slack[0].text.includes('架空株式会社'));
    assert.equal(log.record.length, 1);
  });
}

test('受け口：context.waitUntil があれば、返事を先に返し、知らせは返事のあとに続ける。なければ返事の前に済ませる', async (t) => {
  const log = setup(t, { delayMs: 40 });
  let pending;
  const res = await formSubmit(post(), { ip: nextIp(), waitUntil: (p) => { pending = p; } });
  assert.equal(res.status, 303);
  assert.equal(log.finished, 0); // 返事の時点では、送信は終わっていない
  await pending;
  assert.equal(log.intake.length, 1);
  assert.equal(log.record.length, 1);
  const before = log.finished;
  const res2 = await formSubmit(post(), ctx());
  assert.equal(res2.status, 303);
  assert.equal(log.finished, before + 2);
});

test('受け口：知らせに使う時間の上限は、受付窓口6秒・予備の Slack 3秒・Netlify への記録3秒', async (t) => {
  setup(t, { intake: 500 });
  const timeout = t.mock.method(AbortSignal, 'timeout');
  await formSubmit(post(), ctx());
  assert.deepEqual(timeout.mock.calls.map((c) => c.arguments[0]).sort(), [3000, 3000, 6000]);
});

test('受け口：記録に入力された値・メール・鍵を残さない', async (t) => {
  setup(t, { intake: 500 });
  const errors = console.error.mock;
  await formSubmit(post({ ...FIELDS, 'bot-field': 'spam' }), ctx());
  await formSubmit(post(), ctx());
  const log = JSON.stringify(errors.calls.map((c) => c.arguments));
  for (const secret of ['架空', 'taro@example.test', 'test-intake-key', 'hooks.slack.com', 'intake.example.test']) assert.ok(!log.includes(secret), secret);
});

test('submission-created：via=form-submit（受け口で処理済みの記録用）は、何もしない。via がない送信は、これまでどおり受付窓口に送る', async (t) => {
  const log = setup(t);
  const request = (data) => new Request(`${SITE}/.netlify/functions/submission-created`, { method: 'POST', body: JSON.stringify({ payload: { id: 'sub-1', form_name: 'contact', data: { ...FIELDS, via: undefined, ...data, referrer: `${SITE}/contact/` } } }) });
  assert.equal(await (await submissionCreated(request({ via: 'form-submit' }))).text(), 'ok');
  assert.equal(log.intake.length, 0);
  assert.equal(log.slack.length, 0);
  assert.equal(await (await submissionCreated(request({ via: '' }))).text(), 'ok');
  assert.equal(log.intake.length, 1);
  assert.equal(log.intake[0].id, 'sub-1');
});

test('PDF フォーム（pdf-form.js）：Netlify 向けの送信先は /api/form（keepalive）。Apps Script への送信は変えない', () => {
  const js = readFileSync(new URL('../../assets/pdf-form/pdf-form.js', import.meta.url), 'utf8');
  assert.match(js, /fetch\('\/api\/form',\{method:'POST',headers:\{'Content-Type':'application\/x-www-form-urlencoded'\},body:formParams\([^)]*\)[^}]*,keepalive:true\}\)/);
  assert.ok(!js.includes("fetch('/',"));
  assert.ok(js.includes("fetch(ENDPOINT,{method:'POST',mode:'no-cors'"));
});

test('HTML：6つのフォームと資料ページの隠しフォームに via 欄があり、フォームの action は /api/form', () => {
  for (const file of ['index.html', 'shigyo/index.html', 'crm/index.html', 'crm-doc/index.html']) {
    const html = readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8');
    const forms = html.match(/<form [^>]*data-netlify="true"[\s\S]*?<\/form>/g) ?? [];
    assert.ok(forms.length > 0, file);
    for (const form of forms) {
      assert.ok(form.includes('<input type="hidden" name="via" value="">'), file);
      if (!file.startsWith('crm-doc')) assert.match(form, /action="\/api\/form"/);
    }
  }
});

for (const formName of ['crm-doc-pdf', 'partner-doc-pdf', 'shigyo-app-pdf']) {
  test(`受け口：資料ページの PDF の入力（${formName}）は、隠し欄に値があっても（ブラウザの自動入力）受付窓口に送る`, async (t) => {
    const log = setup(t);
    const res = await formSubmit(post({ 'form-name': formName, company: '架空株式会社', name: '架空 太郎', email: 'taro@example.test', 'bot-field': '自動入力の値' }, { headers: { Referer: `${SITE}/crm-doc/` } }), ctx());
    assert.equal(res.status, 204);
    assert.equal(log.intake.length, 1);
    assert.ok(!('bot-field' in log.intake[0].fields));
    assert.equal(log.record.length, 1);
  });
}

// ---- 毎週セミナーの申込（seminar-weekly）。時刻は 2026-12-14 21:00（日本時間）に固定 ----
const GAS = 'https://script.google.com/macros/s/test-deploy/exec'; // 架空
const NOW = Date.parse('2026-12-14T21:00:00+09:00');
const WEEKLY = { 'form-name': 'seminar-weekly', seminar_date: '2026-12-15', office: '架空株式会社', name: '架空 太郎', email: 'taro@example.test', tel: '03-0000-0000', message: 'テストです。', utm_source: 'test', 'bot-field': '', via: '' };

// gas：Apps Script の応答（JSON の中身、'down'＝つながらない、'html'＝JSON でない）。env：false なら URL・合言葉を消す
function setupWeekly(t, { gas = { ok: true, status: 'sent', sender: 'alias' }, env = true, now = NOW } = {}) {
  const keys = ['SLACK_WEBHOOK_URL', 'INTAKE_URL', 'INTAKE_KEY', 'SEMINAR_MAIL_URL', 'SEMINAR_MAIL_KEY'];
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  Object.assign(process.env, { SLACK_WEBHOOK_URL: SLACK, INTAKE_URL: INTAKE, INTAKE_KEY: 'test-intake-key' });
  if (env) Object.assign(process.env, { SEMINAR_MAIL_URL: GAS, SEMINAR_MAIL_KEY: 'test-mail-key' });
  else { delete process.env.SEMINAR_MAIL_URL; delete process.env.SEMINAR_MAIL_KEY; }
  t.after(() => { for (const [k, v] of Object.entries(saved)) (v === undefined ? delete process.env[k] : (process.env[k] = v)); });
  t.mock.timers.enable({ apis: ['Date'], now });
  t.mock.method(console, 'error', () => {});
  t.mock.method(console, 'log', () => {});
  const log = { intake: [], slack: [], record: [], gas: [] };
  t.mock.method(globalThis, 'fetch', async (input, init = {}) => {
    const url = String(input);
    if (url.startsWith(INTAKE)) { log.intake.push(JSON.parse(init.body)); return new Response('{}', { status: 201 }); }
    if (url.startsWith('https://hooks.slack.com')) { log.slack.push(JSON.parse(init.body)); return new Response('ok'); }
    if (url.startsWith(GAS)) {
      log.gas.push({ init, body: JSON.parse(init.body) });
      if (gas === 'down') throw new TypeError('fetch failed');
      if (gas === 'html') return new Response('<html>Sign in</html>', { status: 200 });
      return new Response(JSON.stringify(gas), { status: 200 });
    }
    log.record.push({ url, params: new URLSearchParams(String(init.body)) });
    return new Response(null, { status: 303 });
  });
  return log;
}
const prod = () => ctx({ deploy: { context: 'production' } });

test('毎週セミナー：完了ページ /crm/seminar-thanks/ へ 303。CRM の受付窓口には送らず、申込メールを頼み、Slack に1通。Netlify には via=form-submit 付きで全項目を記録', async (t) => {
  const log = setupWeekly(t);
  const res = await formSubmit(post(WEEKLY, { headers: { Referer: `${SITE}/crm/` } }), prod());
  assert.equal(res.status, 303);
  assert.equal(res.headers.get('location'), '/crm/seminar-thanks/?d=2026-12-15');
  assert.equal(log.intake.length, 0);
  assert.equal(log.gas.length, 1);
  const body = log.gas[0].body;
  assert.deepEqual(Object.keys(body).sort(), ['company', 'date', 'email', 'id', 'key', 'name', 'test']);
  assert.deepEqual([body.company, body.name, body.email, body.date, body.test, body.key], ['架空株式会社', '架空 太郎', 'taro@example.test', '2026-12-15', false, 'test-mail-key']);
  assert.match(body.id, /^[0-9a-f-]{36}$/);
  assert.equal(log.gas[0].init.redirect, 'follow');
  assert.equal(log.slack.length, 1);
  const text = log.slack[0].text;
  assert.ok(text.startsWith('*新しいセミナー申込（CRM構築 LP・毎週セミナー）*\n参加希望日：12/15(火) 12:00〜12:30\n申込メール：送信済み（送信元：設定した別名のアドレス）\n取引先：架空株式会社'), text);
  assert.ok(!text.includes('⚠') && !text.includes('【テスト】') && !text.includes('seminar_date'));
  assert.ok(text.includes('電話：03-0000-0000') && text.includes('内容：テストです。') && text.includes(`ページ：${SITE}/crm/`));
  assert.equal(log.record.length, 1);
  assert.equal(log.record[0].params.get('via'), 'form-submit');
  assert.equal(log.record[0].params.get('seminar_date'), '2026-12-15');
  assert.equal(log.record[0].params.get('tel'), '03-0000-0000');
});

test('毎週セミナー：本番以外（デプロイプレビュー・ローカル）からの申込は test: true で頼み、Slack の先頭に【テスト】', async (t) => {
  const log = setupWeekly(t, { gas: { ok: true, status: 'test_sent', sender: 'default' } });
  for (const c of [ctx(), ctx({ deploy: { context: 'deploy-preview' } }), ctx({ deploy: { context: 'branch-deploy' } })]) {
    await formSubmit(post(WEEKLY), c);
  }
  assert.deepEqual(log.gas.map((g) => g.body.test), [true, true, true]);
  for (const m of log.slack) {
    assert.ok(m.text.startsWith('【テスト】\n*新しいセミナー申込'), m.text);
    assert.ok(m.text.includes('申込メール：試験用のアドレスに送信済み（送信元：自動メールを公開したアカウントのアドレス）'));
  }
});

for (const [label, opts, first] of [
  ['自動メールの環境変数が無い', { env: false }, '⚠ 申込メール未送信（自動メールの設定がありません）。手で参加URLを送ってください'],
  ['Apps Script が送信に失敗した', { gas: { ok: false, code: 'send_failed' } }, '⚠ 申込メール未送信（理由：送信の失敗）。手で参加URLを送ってください'],
  ['Apps Script を止めている', { gas: { ok: false, code: 'disabled' } }, '⚠ 申込メール未送信（理由：自動メールを止めています）。手で参加URLを送ってください'],
  ['応答が JSON でない', { gas: 'html' }, '⚠ 申込メール未送信（理由：応答が読めません。公開の設定を確かめてください）。手で参加URLを送ってください'],
  ['つながらない', { gas: 'down' }, '⚠ 申込メールが送れたか不明（応答がありません）。自動メールを公開したアカウントの「送信済み」を確かめてから、無ければ手で送ってください'],
  ['同じ方・同じ日の2回目', { gas: { ok: true, status: 'duplicate' } }, '同じ方・同じ日の2回目の申込のため、メールは送っていません'],
]) {
  test(`毎週セミナー：${label}ときも、申込は受け付け（303）、Slack に先頭の1行付きで1通だけ`, async (t) => {
    const log = setupWeekly(t, opts);
    const res = await formSubmit(post(WEEKLY), prod());
    assert.equal(res.status, 303);
    assert.equal(res.headers.get('location'), '/crm/seminar-thanks/?d=2026-12-15');
    assert.equal(log.intake.length, 0);
    assert.equal(log.slack.length, 1);
    assert.ok(log.slack[0].text.startsWith(`${first}\n*新しいセミナー申込`), log.slack[0].text);
    assert.ok(!log.slack[0].text.includes('CRM に送れなかった'));
    assert.equal(log.record.length, 1);
  });
}

test('毎週セミナー：名簿への追記に失敗したときは、その1行を足す（⚠ は付けない）', async (t) => {
  const log = setupWeekly(t, { gas: { ok: true, status: 'sent', warning: 'sheet', sender: 'alias' } });
  await formSubmit(post(WEEKLY), prod());
  assert.ok(log.slack[0].text.includes('申込メール：送信済み（送信元：設定した別名のアドレス）\n（名簿への追記に失敗。メールは送信済み）'));
  assert.ok(!log.slack[0].text.includes('⚠'));
});

test('毎週セミナー：選択肢にあり得ない参加希望日（形が違う・開催日でない・範囲外・過去・なし）は 400。メールも Slack も記録もしない', async (t) => {
  const log = setupWeekly(t);
  for (const date of ['', '2026-12-18', '2026-12-25', '2027-01-05', '2026-12-08', '2026-12-15T12:00', 'x']) {
    const res = await formSubmit(post({ ...WEEKLY, seminar_date: date }), prod());
    assert.equal(res.status, 400, date);
    assert.ok((await res.text()).includes('送信できませんでした'));
  }
  const { seminar_date: _, ...noDate } = WEEKLY;
  assert.equal((await formSubmit(post(noDate), prod())).status, 400);
  assert.equal(log.gas.length + log.slack.length + log.record.length + log.intake.length, 0);
});

test('毎週セミナー：当日 11:00 を過ぎた回は 409 の「締め切りました」の案内（日程を選び直すリンク付き）。10:59 は受け付ける', async (t) => {
  const log = setupWeekly(t, { now: Date.parse('2026-12-15T11:00:00+09:00') });
  const res = await formSubmit(post(WEEKLY), prod());
  assert.equal(res.status, 409);
  const html = await res.text();
  assert.ok(html.includes('この回の受付は締め切りました') && html.includes('別の日をお選びください') && html.includes('href="/crm/#seminar"'));
  assert.ok(!html.includes('架空'));
  assert.equal(log.gas.length + log.slack.length + log.record.length, 0);
  t.mock.timers.setTime(Date.parse('2026-12-15T10:59:59+09:00'));
  assert.equal((await formSubmit(post(WEEKLY), prod())).status, 303);
  assert.equal(log.gas.length, 1);
});

test('毎週セミナー：迷惑対策の欄に値があれば、記録だけ（申込メールも Slack も出さない）', async (t) => {
  const log = setupWeekly(t);
  const res = await formSubmit(post({ ...WEEKLY, 'bot-field': 'spam' }), prod());
  assert.equal(res.status, 303);
  assert.equal(log.gas.length + log.slack.length + log.intake.length, 0);
  assert.equal(log.record.length, 1);
});

test('毎週セミナー：決まりに合わない送信（別のサイトの Origin）は、申込メールを頼まず、via なしで Netlify に送り直すだけ', async (t) => {
  const log = setupWeekly(t);
  const res = await formSubmit(post(WEEKLY, { headers: { Origin: 'https://evil.example' } }), prod());
  assert.equal(res.status, 303);
  assert.equal(log.gas.length + log.slack.length + log.intake.length, 0);
  assert.equal(log.record.length, 1);
  assert.equal(log.record[0].params.has('via'), false);
});

test('毎週セミナー：記録（console）に入力値・URL・合言葉を残さない', async (t) => {
  setupWeekly(t, { gas: { ok: false, code: 'send_failed' } });
  const logs = [];
  console.error.mock.mockImplementation((...a) => logs.push(a.join(' ')));
  console.log.mock.mockImplementation((...a) => logs.push(a.join(' ')));
  await formSubmit(post(WEEKLY), prod());
  const all = logs.join('\n');
  assert.ok(all.includes('send_failed') || all.includes('failed'));
  for (const s of ['taro@example.test', '架空', 'test-deploy', 'test-mail-key', '2026-12-15']) assert.ok(!all.includes(s), s);
});

test('submission-created：受け口の確かめを通らなかった毎週セミナーの申込は、CRM に送らず、Slack に「⚠」付きで1通', async (t) => {
  const log = setupWeekly(t);
  const req = new Request(`${SITE}/.netlify/functions/submission-created`, {
    method: 'POST',
    body: JSON.stringify({ payload: { id: 'x', form_name: 'seminar-weekly', created_at: '2026-12-14T12:00:00Z', data: { ...WEEKLY, via: '' } } }),
  });
  assert.equal(await (await submissionCreated(req)).text(), 'ok');
  assert.equal(log.intake.length, 0);
  assert.equal(log.gas.length, 0);
  assert.equal(log.slack.length, 1);
  assert.ok(log.slack[0].text.startsWith('⚠ 申込メール未送信（受け口の確認を通らなかった申込。内容を確かめてから手で送ってください）\n*新しいセミナー申込（CRM構築 LP・毎週セミナー）*\n参加希望日：12/15(火) 12:00〜12:30'));
  // 受け口で処理済み（via=form-submit）なら何もしない
  const handled = new Request(`${SITE}/.netlify/functions/submission-created`, { method: 'POST', body: JSON.stringify({ payload: { form_name: 'seminar-weekly', data: { ...WEEKLY, via: 'form-submit' } } }) });
  await submissionCreated(handled);
  assert.equal(log.slack.length, 1);
});
