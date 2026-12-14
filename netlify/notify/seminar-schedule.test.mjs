// 毎週セミナーの開催日の決まり（netlify/seminar/schedule.mjs）と、画面の選択肢（assets/seminar-weekly/seminar-weekly.js）が
// 同じ一覧を作ることを確かめる。時刻はすべて固定（日本時間で書き、世界標準時に直して渡す）。
// 使い方：node --test netlify/notify/*.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';
import {
  HOLIDAYS, LIST_UNTIL, WINDOW_DAYS, availableDates, checkSeminarDate, deadlineOf, isSeminarDay, seminarLabel,
} from '../seminar/schedule.mjs';

const WEEKLY_JS = readFileSync(new URL('../../assets/seminar-weekly/seminar-weekly.js', import.meta.url), 'utf8');
const CRM_HTML = readFileSync(new URL('../../crm/index.html', import.meta.url), 'utf8');
const TOP_HTML = readFileSync(new URL('../../index.html', import.meta.url), 'utf8');
const THANKS_HTML = readFileSync(new URL('../../crm/seminar-thanks/index.html', import.meta.url), 'utf8');

// 日本時間の「2026-12-15 10:59:59」→ Date
const jst = (text) => new Date(`${text.replace(' ', 'T')}+09:00`);

test('開催日：火・水・木に当たる2027年の祝日9日は開催しない（内閣府の一覧17日のうち9日）', () => {
  assert.equal(HOLIDAYS.length, 17);
  const midweek = ['2027-02-11', '2027-02-23', '2027-04-29', '2027-05-04', '2027-05-05', '2027-08-11', '2027-09-23', '2027-11-03', '2027-11-23'];
  const found = HOLIDAYS.filter((d) => [2, 3, 4].includes(new Date(`${d}T12:00:00+09:00`).getUTCDay()));
  assert.deepEqual(found, midweek);
  for (const d of midweek) assert.equal(isSeminarDay(d), false, d);
  // 祝日の前後の同じ曜日は開催する
  assert.equal(isSeminarDay('2027-02-10'), true);
  assert.equal(isSeminarDay('2027-02-24'), true);
});

test('開催日：火・水・木だけ。月・金・土・日は開催しない', () => {
  assert.deepEqual(
    ['2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18', '2026-12-19', '2026-12-20'].map(isSeminarDay),
    [false, true, true, true, false, false, false],
  );
});

test('年末年始：12/24(木)が年内最後、12/25〜1/4は開催せず、次は 1/5(火)', () => {
  assert.equal(isSeminarDay('2026-12-24'), true);
  for (let d = 25; d <= 31; d += 1) assert.equal(isSeminarDay(`2026-12-${d}`), false);
  for (let d = 1; d <= 4; d += 1) assert.equal(isSeminarDay(`2027-01-0${d}`), false);
  assert.equal(isSeminarDay('2027-01-05'), true);
  assert.deepEqual(availableDates(jst('2026-12-24 12:00')), ['2027-01-05', '2027-01-06', '2027-01-07', '2027-01-12', '2027-01-13', '2027-01-14']);
});

test('一覧：今夜（12/14 21:00）は 12/15〜12/24 の6回。21日先（1/4）まではお休み', () => {
  assert.equal(WINDOW_DAYS, 21);
  assert.deepEqual(availableDates(jst('2026-12-14 21:00')), ['2026-12-15', '2026-12-16', '2026-12-17', '2026-12-22', '2026-12-23', '2026-12-24']);
});

test('締め切り：当日 10:59:59 は選べて受け付ける、11:00:00 からは出さず「締め切り」', () => {
  assert.equal(deadlineOf('2026-12-15').toISOString(), '2026-12-15T02:00:00.000Z');
  const before = jst('2026-12-15 10:59:59');
  const after = jst('2026-12-15 11:00:00');
  assert.equal(availableDates(before)[0], '2026-12-15');
  assert.equal(checkSeminarDate('2026-12-15', before), 'ok');
  assert.equal(availableDates(after)[0], '2026-12-16');
  assert.equal(checkSeminarDate('2026-12-15', after), 'closed');
  assert.equal(checkSeminarDate('2026-12-15', jst('2026-12-15 23:59')), 'closed');
});

test('21日先の端：12/15 に入ると 1/5 が選べる。12/14 のうちは 1/5 は範囲外', () => {
  assert.equal(checkSeminarDate('2027-01-05', jst('2026-12-14 23:59:59')), 'invalid');
  assert.ok(!availableDates(jst('2026-12-14 23:59:59')).includes('2027-01-05'));
  assert.equal(checkSeminarDate('2027-01-05', jst('2026-12-15 00:00:00')), 'ok');
  assert.equal(availableDates(jst('2026-12-15 00:00:00')).at(-1), '2027-01-05');
  // 21日先ちょうどが開催日：2027-01-12(火) は 2026-12-22 から選べる、12-21 では選べない
  assert.equal(checkSeminarDate('2027-01-12', jst('2026-12-22 08:00')), 'ok');
  assert.equal(checkSeminarDate('2027-01-12', jst('2026-12-21 23:00')), 'invalid');
});

test('祝日の一覧の終わり（2027-12-31）より先は出さず、受け付けない', () => {
  assert.equal(LIST_UNTIL, '2027-12-31');
  const list = availableDates(jst('2027-12-20 12:00'));
  assert.equal(list.at(-1), '2027-12-30');
  assert.equal(checkSeminarDate('2028-01-04', jst('2027-12-20 12:00')), 'invalid');
  assert.deepEqual(availableDates(jst('2028-01-01 09:00')), []);
});

test('受け付けない値：形が違う・実在しない・開催日でない・過去・数字以外', () => {
  const now = jst('2026-12-14 21:00');
  for (const value of ['', '2026-12-16x', '2026/12/16', '2026-2-3', '2027-02-30', '2026-12-18', '2026-12-08', '2026-12-14', '2027-02-11', '2026-12-25', undefined, null, 20261216]) {
    assert.equal(checkSeminarDate(value, now), 'invalid', String(value));
  }
  assert.equal(checkSeminarDate('2026-12-16', now), 'ok');
});

test('表示：「12/15(火) 12:00〜12:30」。形が違う値は null', () => {
  assert.equal(seminarLabel('2026-12-15'), '12/15(火) 12:00〜12:30');
  assert.equal(seminarLabel('2027-01-07'), '1/7(木) 12:00〜12:30');
  assert.equal(seminarLabel('x'), null);
});

// 画面用のファイルを node:vm で読み、同じ時刻で同じ一覧になるか（決まりの食い違いの検出）
function loadWeekly(nowMs) {
  const options = [];
  const select = { appendChild: (o) => options.push(o) };
  const listeners = [];
  const trigger = { addEventListener: (type, fn) => listeners.push([type, fn]) };
  let clicked = 0;
  const openBtn = { click: () => { clicked += 1; } };
  const FakeDate = class extends Date {
    static now() { return nowMs; }
  };
  const window = {};
  const document = {
    querySelectorAll: (sel) => (sel === 'select[name="seminar_date"]' ? [select] : sel === '[data-sw-open]' ? [trigger] : []),
    getElementById: (id) => (id === 'sv-pop-open' ? openBtn : null),
    createElement: () => ({ value: '', textContent: '' }),
  };
  vm.runInNewContext(WEEKLY_JS, { window, document, Date: FakeDate });
  return { window, options, fire: () => listeners.forEach(([, fn]) => fn()), clicked: () => clicked };
}

test('画面の選択肢：受け口と同じ一覧・同じ表示になる（2026-12-14 から 2028-01-03 まで、3時間ごと＋締め切りの前後）', () => {
  const start = jst('2026-12-14 00:00').getTime();
  const end = jst('2028-01-03 00:00').getTime();
  const { window } = loadWeekly(start);
  let checked = 0;
  for (let ms = start; ms <= end; ms += 3 * 60 * 60 * 1000) {
    for (const t of [ms, ms + 2 * 60 * 60 * 1000 - 1]) { // 9時・11時の境目の直前（10:59:59.999）も見る
      assert.deepEqual([...window.nausSeminarWeekly.availableDates(t)], availableDates(new Date(t)), new Date(t).toISOString());
      checked += 1;
    }
  }
  assert.ok(checked > 6000);
  for (const d of availableDates(jst('2026-12-14 21:00'))) assert.equal(window.nausSeminarWeekly.label(d), seminarLabel(d));
});

test('画面の選択肢：読み込むと select に、値は YYYY-MM-DD・表示は「12/15(火) 12:00〜12:30」で入る。開催予定のボタンは申込のモーダルを開く', () => {
  const page = loadWeekly(jst('2026-12-14 21:00').getTime());
  assert.deepEqual(page.options.map((o) => o.value), availableDates(jst('2026-12-14 21:00')));
  assert.equal(page.options[0].textContent, '12/15(火) 12:00〜12:30');
  page.fire();
  assert.equal(page.clicked(), 1);
});

test('/crm/：申込フォーム seminar-weekly は HTML にそのまま書かれ、参加希望日の欄と資料DLと同じ名前の欄を持つ。記憶の名前を分ける', () => {
  const form = CRM_HTML.slice(CRM_HTML.indexOf('<form name="seminar-weekly"'), CRM_HTML.indexOf('</form>', CRM_HTML.indexOf('<form name="seminar-weekly"')));
  assert.ok(form.includes('action="/api/form" data-netlify="true" netlify-honeypot="bot-field"'));
  assert.ok(form.includes('<input type="hidden" name="form-name" value="seminar-weekly">'));
  assert.match(form, /<select [^>]*name="seminar_date" required/);
  for (const name of ['office', 'name', 'email', 'tel']) assert.match(form, new RegExp(`name="${name}" [^>]*required`), name);
  assert.match(form, /<textarea [^>]*name="message"/);
  assert.ok(!/name="message"[^>]*required/.test(form));
  assert.ok(CRM_HTML.includes('data-store-key="naus_sw_pop"'));
  // 通常 LP の動画カードは記憶の名前を変えない（属性なし＝これまでの naus_sv_pop）
  assert.ok(!TOP_HTML.includes('data-store-key'));
  assert.ok(TOP_HTML.includes('<form name="seminar-video"'));
  // /crm/ には動画のフォームが残っていない
  assert.ok(!CRM_HTML.includes('name="seminar-video"'));
});

test('文面：新しい文面に禁止の言葉（録画・収録・ライブ・質疑応答 など）と「御社」を使わない。完了ページは検索に出さない', () => {
  const block = CRM_HTML.slice(CRM_HTML.indexOf('<!-- ===== 毎週セミナーの申込 ===== -->'), CRM_HTML.indexOf('<script src="/assets/seminar-video/seminar-video.js"'));
  const upcoming = CRM_HTML.slice(CRM_HTML.indexOf('開催予定のセミナー'), CRM_HTML.indexOf('開催したセミナー'));
  const band = CRM_HTML.match(/<button type="button" class="sv-band"[^>]*>([^<]*)</)[1];
  for (const text of [block, upcoming, band, THANKS_HTML]) {
    for (const word of ['録画', '収録', '事前収録', 'ライブ', '生配信', 'リアルタイム', '質疑応答', 'チャット', '質問できます', '御社']) {
      assert.ok(!text.includes(word), word);
    }
  }
  assert.ok(THANKS_HTML.includes('<meta name="robots" content="noindex, nofollow">'));
  assert.ok(!/https:\/\/meet\.google\.com/.test(THANKS_HTML + CRM_HTML));
});
