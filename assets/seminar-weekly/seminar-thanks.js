/*
 * 毎週セミナーの申込完了ページ(/crm/seminar-thanks/)
 * - URL の d(参加日 YYYY-MM-DD)を読み、開催日として正しいときだけ「ご参加日時」を出す。値は文字として入れる(HTML にしない)
 * - 参加URLと「Googleカレンダーに追加」のリンクは /api/seminar-join から受け取る(公開のリポジトリに参加URLを置かないため)。
 *   受け取れなければ(未設定・通信の失敗)、リンクの欄は出さず「参加方法はメールでご案内します」に切り替える
 * - d が無い・正しくないときは何も出さない(もとの文面のまま)
 * - 開催日の決まりは seminar-weekly.js(先に読み込む)のものを使う
 */
(function () {
  var box = document.getElementById('sw-join');
  var api = window.nausSeminarWeekly;
  if (!box || !api) return;
  var d = '';
  try { d = new URLSearchParams(location.search).get('d') || ''; } catch (e) { d = ''; }
  var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d);
  if (!m) return;
  var check = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  if (check.getUTCFullYear() !== Number(m[1]) || check.getUTCMonth() !== Number(m[2]) - 1 || check.getUTCDate() !== Number(m[3])) return;
  if (!api.isSeminarDay(d)) return;

  document.getElementById('sw-join-date').textContent = api.label(d);
  box.hidden = false;

  function fallback() {
    document.getElementById('sw-join-links').hidden = true;
    document.getElementById('sw-join-mail').hidden = false;
  }
  function isHttps(u, prefix) { return typeof u === 'string' && u.indexOf(prefix) === 0; }

  window.nausSeminarThanks = fetch('/api/seminar-join?d=' + encodeURIComponent(d), { cache: 'no-store' })
    .then(function (res) { return res.ok ? res.json() : null; })
    .then(function (data) {
      if (!data || !isHttps(data.url, 'https://meet.google.com/') || !isHttps(data.calendar, 'https://calendar.google.com/')) { fallback(); return; }
      document.getElementById('sw-join-url').href = data.url;
      document.getElementById('sw-join-cal').href = data.calendar;
      document.getElementById('sw-join-links').hidden = false;
    })
    .catch(fallback);
})();
