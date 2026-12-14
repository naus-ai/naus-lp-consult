// 毎週セミナーの申込メール（Apps Script のウェブアプリを呼ぶ notify/seminar-mail.mjs）を確かめる。
// 本物の Apps Script には送らない（fetch を差し替える）。URL・合言葉・データはすべて架空。使い方：node --test netlify/notify/*.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { requestSeminarMail } from './seminar-mail.mjs';

const ENV = { SEMINAR_MAIL_URL: 'https://script.google.com/macros/s/test-deploy/exec', SEMINAR_MAIL_KEY: 'test-key' };
const ITEM = { id: 'id-1', name: '架空 太郎', email: 'taro@example.test', company: '架空株式会社', date: '2026-12-15', test: true, tel: '03-0000-0000', message: 'メモ' };

function fakeFetch(respond) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url, init, body: JSON.parse(init.body) });
    return respond(url, init);
  };
  fn.calls = calls;
  return fn;
}
const json = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json' } });

test('申込メール：URL・合言葉が無い、URL が Apps Script の形でないときは送らない（not_configured）', async (t) => {
  t.mock.method(console, 'error', () => {});
  for (const env of [{}, { SEMINAR_MAIL_URL: ENV.SEMINAR_MAIL_URL }, { SEMINAR_MAIL_KEY: 'k' }, { ...ENV, SEMINAR_MAIL_URL: 'https://evil.example/macros/s/x/exec' }, { ...ENV, SEMINAR_MAIL_URL: 'http://script.google.com/macros/s/x/exec' }]) {
    const f = fakeFetch(() => json({ ok: true, status: 'sent' }));
    assert.deepEqual(await requestSeminarMail(ITEM, env, f), { state: 'not_configured' });
    assert.equal(f.calls.length, 0);
  }
});

test('申込メール：POST・JSON・転送をたどる。本文は合言葉と6項目だけで、電話・自由記述は入らない', async (t) => {
  t.mock.method(console, 'error', () => {});
  const f = fakeFetch(() => json({ ok: true, status: 'test_sent', sender: 'alias' }));
  const result = await requestSeminarMail(ITEM, ENV, f);
  assert.deepEqual(result, { state: 'test_sent', sender: 'alias' });
  const call = f.calls[0];
  assert.equal(call.url, ENV.SEMINAR_MAIL_URL);
  assert.equal(call.init.method, 'POST');
  assert.equal(call.init.redirect, 'follow');
  assert.equal(call.init.headers['Content-Type'], 'application/json');
  assert.deepEqual(Object.keys(call.body).sort(), ['company', 'date', 'email', 'id', 'key', 'name', 'test']);
  assert.equal(call.body.key, 'test-key');
  assert.equal(call.body.test, true);
  assert.ok(!call.init.body.includes('03-0000-0000') && !call.init.body.includes('メモ'));
});

test('申込メール：応答の本文で成否を読む（sent・duplicate・名簿の追記失敗・送信元の種類）', async (t) => {
  t.mock.method(console, 'error', () => {});
  const cases = [
    [{ ok: true, status: 'sent', sender: 'default' }, { state: 'sent', sender: 'default' }],
    [{ ok: true, status: 'duplicate' }, { state: 'duplicate' }],
    [{ ok: true, status: 'sent', warning: 'sheet', sender: 'alias' }, { state: 'sent', warning: 'sheet', sender: 'alias' }],
    [{ ok: true, status: 'sent', sender: 'someone@example.test' }, { state: 'sent' }], // 決まった種類以外の送信元は捨てる
    [{ ok: false, code: 'bad_key' }, { state: 'failed', reason: 'bad_key' }],
    [{ ok: false, code: 'send_failed' }, { state: 'failed', reason: 'send_failed' }],
    [{ ok: false, code: '<b>x</b>' }, { state: 'failed', reason: 'bad_response' }],
    [{ ok: true, status: 'weird' }, { state: 'failed', reason: 'bad_response' }],
  ];
  for (const [body, expected] of cases) {
    assert.deepEqual(await requestSeminarMail(ITEM, ENV, fakeFetch(() => json(body))), expected, JSON.stringify(body));
  }
});

test('申込メール：JSON でない応答（ログイン画面の HTML など）は failed / bad_response、成功でない状態番号は failed / http', async (t) => {
  t.mock.method(console, 'error', () => {});
  const html = fakeFetch(() => new Response('<!doctype html><title>Sign in</title>', { status: 200, headers: { 'Content-Type': 'text/html' } }));
  assert.deepEqual(await requestSeminarMail(ITEM, ENV, html), { state: 'failed', reason: 'bad_response' });
  const err = fakeFetch(() => json({ ok: true, status: 'sent' }, 500));
  assert.deepEqual(await requestSeminarMail(ITEM, ENV, err), { state: 'failed', reason: 'http' });
});

test('申込メール：時間切れ・通信できないときは unknown（送れたか分からない）。記録に URL・合言葉・入力値を残さない', async (t) => {
  const logs = [];
  t.mock.method(console, 'error', (...args) => logs.push(args.join(' ')));
  const down = fakeFetch(() => { throw new TypeError('fetch failed'); });
  assert.deepEqual(await requestSeminarMail(ITEM, ENV, down), { state: 'unknown' });
  const slow = async (url, init) => new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason)));
  const started = Date.now();
  assert.deepEqual(await requestSeminarMail(ITEM, ENV, slow, 50), { state: 'unknown' });
  assert.ok(Date.now() - started < 2000);
  const all = logs.join('\n');
  for (const secret of ['test-deploy', 'test-key', 'taro@example.test', '架空']) assert.ok(!all.includes(secret), secret);
});
