// 毎週セミナーの申込完了ページ：参加URLを返す関数（seminar-join）と、完了ページの JS（assets/seminar-weekly/seminar-thanks.js）を確かめる。
// 参加URLはすべて架空。使い方：node --test netlify/notify/*.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';
import seminarJoin from '../functions/seminar-join.mjs';
import { calendarUrl, EVENT_TITLE } from '../seminar/calendar.mjs';

const SITE = 'https://ai.naus.co.jp';
const MEET = 'https://meet.google.com/aaa-bbbb-ccc'; // 架空
const WEEKLY_JS = readFileSync(new URL('../../assets/seminar-weekly/seminar-weekly.js', import.meta.url), 'utf8');
const THANKS_JS = readFileSync(new URL('../../assets/seminar-weekly/seminar-thanks.js', import.meta.url), 'utf8');
const THANKS_HTML = readFileSync(new URL('../../crm/seminar-thanks/index.html', import.meta.url), 'utf8');

function withEnv(t, value) {
  const saved = process.env.SEMINAR_JOIN_URL;
  if (value === undefined) delete process.env.SEMINAR_JOIN_URL; else process.env.SEMINAR_JOIN_URL = value;
  t.after(() => (saved === undefined ? delete process.env.SEMINAR_JOIN_URL : (process.env.SEMINAR_JOIN_URL = saved)));
  t.mock.method(console, 'error', () => {});
}
const get = (q, method = 'GET') => seminarJoin(new Request(`${SITE}/api/seminar-join${q}`, { method }));

test('参加URL：開催日なら 200 で参加URLとカレンダーのリンクを返す。保存させず、検索に出さない', async (t) => {
  withEnv(t, MEET);
  const res = await get('?d=2026-12-15');
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.equal(res.headers.get('x-robots-tag'), 'noindex');
  const data = await res.json();
  assert.deepEqual(Object.keys(data).sort(), ['calendar', 'url']);
  assert.equal(data.url, MEET);
  assert.equal(data.calendar, calendarUrl('2026-12-15', MEET));
});

test('参加URL：開催日でない・形が違う・実在しない・d なしは 404（URL を返さない）。GET 以外は 405', async (t) => {
  withEnv(t, MEET);
  for (const q of ['', '?d=', '?d=2026-12-18', '?d=2026-12-25', '?d=2027-02-11', '?d=2027-02-30', '?d=2026-12-15x', '?d=<script>', '?d=2026/12/15']) {
    const res = await get(q);
    assert.equal(res.status, 404, q);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.equal(res.headers.get('x-robots-tag'), 'noindex');
    assert.equal(await res.text(), '');
  }
  assert.equal((await get('?d=2026-12-15', 'POST')).status, 405);
});

test('参加URL：環境変数 SEMINAR_JOIN_URL が無い・Meet の URL でないときは 404', async (t) => {
  for (const value of [undefined, '', 'https://evil.example/x', 'http://meet.google.com/x', 'https://meet.google.com/a b']) {
    await t.test(String(value), async (tt) => {
      withEnv(tt, value);
      assert.equal((await get('?d=2026-12-15')).status, 404);
    });
  }
});

test('カレンダーのリンク：題名・12:00〜12:30（日本時間）を世界標準時で・説明欄に参加URL・Asia/Tokyo', () => {
  assert.equal(EVENT_TITLE, 'CRM構築ご紹介セミナー/ゼロからAI Academy');
  const u = new URL(calendarUrl('2027-01-05', MEET));
  assert.equal(u.origin + u.pathname, 'https://calendar.google.com/calendar/render');
  assert.equal(u.searchParams.get('action'), 'TEMPLATE');
  assert.equal(u.searchParams.get('text'), EVENT_TITLE);
  assert.equal(u.searchParams.get('dates'), '20270105T030000Z/20270105T033000Z');
  assert.equal(u.searchParams.get('details'), `参加URL: ${MEET}`);
  assert.equal(u.searchParams.get('location'), MEET);
  assert.equal(u.searchParams.get('ctz'), 'Asia/Tokyo');
});

// 完了ページの JS を偽の document・fetch で動かす
function runThanks(search, respond) {
  const els = {};
  for (const id of ['sw-join', 'sw-join-date', 'sw-join-links', 'sw-join-url', 'sw-join-cal', 'sw-join-mail']) {
    els[id] = { id, hidden: id === 'sw-join' || id === 'sw-join-links' || id === 'sw-join-mail', textContent: '', href: '#', innerHTML: '' };
  }
  const calls = [];
  const window = {};
  const context = {
    window,
    location: { search },
    URLSearchParams,
    document: { getElementById: (id) => els[id] ?? null, querySelectorAll: () => [] },
    fetch: async (url, init) => { calls.push({ url, init }); return respond(url); },
    Date,
  };
  vm.runInNewContext(WEEKLY_JS, context);
  vm.runInNewContext(THANKS_JS, context);
  return { els, calls, done: window.nausSeminarThanks ?? Promise.resolve() };
}
const ok = (body) => new Response(JSON.stringify(body), { status: 200 });

test('完了ページ：正しい d なら「ご参加日時」を文字として出し、参加URL・カレンダーのボタンにリンクを入れる', async () => {
  const cal = calendarUrl('2026-12-15', MEET);
  const page = runThanks('?d=2026-12-15', () => ok({ url: MEET, calendar: cal }));
  await page.done;
  assert.equal(page.els['sw-join'].hidden, false);
  assert.equal(page.els['sw-join-date'].textContent, '12/15(火) 12:00〜12:30');
  assert.equal(page.els['sw-join-date'].innerHTML, '');
  assert.equal(page.calls[0].url, '/api/seminar-join?d=2026-12-15');
  assert.equal(page.els['sw-join-links'].hidden, false);
  assert.equal(page.els['sw-join-url'].href, MEET);
  assert.equal(page.els['sw-join-cal'].href, cal);
  assert.equal(page.els['sw-join-mail'].hidden, true);
});

test('完了ページ：d が無い・形が違う・実在しない・開催日でない・文字の混入なら、何も出さず関数も呼ばない', async () => {
  for (const search of ['', '?d=', '?d=2026-12-18', '?d=2027-02-30', '?d=2026-12-25', '?d=%3Cb%3E2026-12-15', '?d=2026-12-15%3Cb%3E', '?x=1']) {
    const page = runThanks(search, () => ok({}));
    await page.done;
    assert.equal(page.els['sw-join'].hidden, true, search);
    assert.equal(page.calls.length, 0, search);
    assert.equal(page.els['sw-join-date'].textContent, '');
  }
});

test('完了ページ：参加URLが取れない（404・通信の失敗・形の違う応答）ときは、日時だけ出し、リンクの欄の代わりに「参加方法はメールでご案内します」', async () => {
  const cases = [
    () => new Response(null, { status: 404 }),
    () => { throw new TypeError('fetch failed'); },
    () => ok({ url: 'javascript:alert(1)', calendar: 'https://calendar.google.com/x' }),
    () => ok({ url: MEET, calendar: 'https://evil.example/' }),
    () => new Response('not json', { status: 200 }),
  ];
  for (const respond of cases) {
    const page = runThanks('?d=2026-12-15', respond);
    await page.done;
    assert.equal(page.els['sw-join'].hidden, false);
    assert.equal(page.els['sw-join-date'].textContent, '12/15(火) 12:00〜12:30');
    assert.equal(page.els['sw-join-links'].hidden, true);
    assert.equal(page.els['sw-join-mail'].hidden, false);
    assert.equal(page.els['sw-join-url'].href, '#');
  }
});

test('完了ページの HTML：欄は最初は隠し、参加URLの値を持たない。noindex のまま。禁止の言葉を使わない', () => {
  assert.match(THANKS_HTML, /<div class="sw-join" id="sw-join" hidden>/);
  assert.match(THANKS_HTML, /id="sw-join-links" hidden/);
  assert.match(THANKS_HTML, /id="sw-join-mail" hidden>参加方法はメールでご案内します</);
  assert.ok(!THANKS_HTML.includes('meet.google.com'));
  assert.ok(THANKS_HTML.includes('<meta name="robots" content="noindex, nofollow">'));
  assert.ok(THANKS_HTML.indexOf('seminar-weekly.js') < THANKS_HTML.indexOf('seminar-thanks.js'));
  for (const word of ['録画', '収録', '事前収録', 'ライブ', '生配信', 'リアルタイム', '質疑応答', 'チャット', '質問できます', '御社']) assert.ok(!THANKS_HTML.includes(word), word);
});
