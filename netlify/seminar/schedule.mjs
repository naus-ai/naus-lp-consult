// 毎週セミナー（/crm/）の開催日の決まり。申込の受け口（form-submit）が、届いた参加希望日を確かめるのに使う。
// 開催：毎週 火・水・木 12:00〜12:30（日本時間）。祝日と年末年始のお休みは開催しない。
// 締め切り：その日の 11:00（日本時間）。選べるのは、今日から WINDOW_DAYS 日先までの開催日。
// 画面の選択肢（assets/seminar-weekly/seminar-weekly.js）も同じ決まりで作る。読み込みの仕組みが違うため、関数は共有せず両方に書いてある
// （食い違いはテスト netlify/notify/seminar-schedule.test.mjs が見つける）。
// 時刻：Netlify の実行環境は世界標準時なので、日本時間は「+9時間」で計算する（日本は夏時間がない）。

// 祝日（出典：内閣府「国民の祝日について」 https://www8.cao.go.jp/chosei/shukujitsu/gaiyou.html の令和9年（2027年）の一覧。
// 2026年12月は祝日がない）。祝日の追加・変更があったら、ここと画面用のファイルの両方を直す
export const HOLIDAYS = [
  '2027-01-01', '2027-01-11', '2027-02-11', '2027-02-23', '2027-03-21', '2027-03-22',
  '2027-04-29', '2027-05-03', '2027-05-04', '2027-05-05', '2027-07-19', '2027-08-11',
  '2027-09-20', '2027-09-23', '2027-10-11', '2027-11-03', '2027-11-23',
];
// 年末年始のお休み（この間は開催しない。両端を含む）
export const YEAR_END_BREAK = { from: '2026-12-25', to: '2027-01-04' };
// 祝日の一覧がある最後の日。これより先の日は出さない（受け付けない）
export const LIST_UNTIL = '2027-12-31';
// 今日から何日先まで選べるか（今日を0日目として、21日目まで）
export const WINDOW_DAYS = 21;
// 締め切り（日本時間の時・分）
export const DEADLINE_HOUR = 11;
const JST_MS = 9 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const SEMINAR_WEEKDAYS = new Set([2, 3, 4]); // 火・水・木
const WEEKDAY_LABELS = ['日', '月', '火', '水', '木', '金', '土'];
const YMD = /^(\d{4})-(\d{2})-(\d{2})$/;

// 'YYYY-MM-DD' → その日の 0:00（日本時間）を世界標準時で表したミリ秒。実在しない日付は null
function dayStartMs(ymd) {
  const m = typeof ymd === 'string' ? YMD.exec(ymd) : null;
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const utc = Date.UTC(y, mo - 1, d);
  const back = new Date(utc);
  if (back.getUTCFullYear() !== y || back.getUTCMonth() !== mo - 1 || back.getUTCDate() !== d) return null;
  return utc - JST_MS;
}

// 日本時間での日付 'YYYY-MM-DD'
export function jstYmd(date) {
  const j = new Date(date.getTime() + JST_MS);
  const p = (n) => String(n).padStart(2, '0');
  return `${j.getUTCFullYear()}-${p(j.getUTCMonth() + 1)}-${p(j.getUTCDate())}`;
}

// 曜日（0=日〜6=土）
function weekdayOf(ymd) {
  return new Date(dayStartMs(ymd) + JST_MS).getUTCDay();
}

// 開催日か（火・水・木で、祝日でなく、年末年始のお休みでない）
export function isSeminarDay(ymd) {
  if (dayStartMs(ymd) === null) return false;
  if (!SEMINAR_WEEKDAYS.has(weekdayOf(ymd))) return false;
  if (HOLIDAYS.includes(ymd)) return false;
  if (ymd >= YEAR_END_BREAK.from && ymd <= YEAR_END_BREAK.to) return false;
  return true;
}

// その回の締め切り（当日 11:00 日本時間）
export function deadlineOf(ymd) {
  return new Date(dayStartMs(ymd) + DEADLINE_HOUR * 60 * 60 * 1000);
}

// 選べる最後の日（今日から WINDOW_DAYS 日先。LIST_UNTIL より先にはしない）
function lastDay(now) {
  const last = jstYmd(new Date(dayStartMs(jstYmd(now)) + WINDOW_DAYS * DAY_MS));
  return last < LIST_UNTIL ? last : LIST_UNTIL;
}

// 申し込める開催日の一覧（締め切り前のもの。今日から WINDOW_DAYS 日先まで）
export function availableDates(now) {
  const today = jstYmd(now);
  const until = lastDay(now);
  const list = [];
  for (let i = 0; i <= WINDOW_DAYS; i += 1) {
    const ymd = jstYmd(new Date(dayStartMs(today) + i * DAY_MS));
    if (ymd > until) break;
    if (isSeminarDay(ymd) && now.getTime() < deadlineOf(ymd).getTime()) list.push(ymd);
  }
  return list;
}

// 届いた参加希望日を確かめる。
// 'ok'：申し込める / 'closed'：開催日だが締め切り（当日 11:00）を過ぎた /
// 'invalid'：形が違う・実在しない日付・開催日でない・今日より前・選べる範囲より先
export function checkSeminarDate(value, now) {
  if (typeof value !== 'string' || dayStartMs(value) === null) return 'invalid';
  if (!isSeminarDay(value)) return 'invalid';
  if (value < jstYmd(now) || value > lastDay(now)) return 'invalid';
  if (now.getTime() >= deadlineOf(value).getTime()) return 'closed';
  return 'ok';
}

// 表示用「12/15(火) 12:00〜12:30」（形が違う値は null）
export function seminarLabel(ymd) {
  if (dayStartMs(ymd) === null) return null;
  const [, , mo, d] = YMD.exec(ymd);
  return `${Number(mo)}/${Number(d)}(${WEEKDAY_LABELS[weekdayOf(ymd)]}) 12:00〜12:30`;
}
