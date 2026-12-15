/*
 * 毎週セミナーの申込フォーム(/crm/)
 * - 「参加希望日」の選択肢(select[name="seminar_date"])に、申し込める開催日を入れる。
 *   表示は「12/15(火) 12:00〜12:30」、送る値は「2026-12-15」
 * - 開催日の決まりは、受け口の netlify/seminar/schedule.mjs と同じ。読み込みの仕組みが違うため、関数は共有せず両方に書いてある
 *   (食い違いはテスト netlify/notify/seminar-schedule.test.mjs が見つける)。最終的な判定は受け口が届いた時刻で行う
 *   - 開催: 火・水・木 12:00〜12:30(日本時間)。祝日・年末年始のお休みは開催しない
 *   - 締め切り: 当日 11:00(日本時間)。選べるのは今日から21日先まで
 *   - 祝日の出典: 内閣府「国民の祝日について」 https://www8.cao.go.jp/chosei/shukujitsu/gaiyou.html
 * - 時刻はこの端末の時計を使い、日本時間に直して数える(端末の時差の設定に左右されない)
 * - [data-sw-open] のボタンは、右下の案内と同じ申込のモーダルを開く
 */
(function () {
  var HOLIDAYS = [
    '2027-01-01', '2027-01-11', '2027-02-11', '2027-02-23', '2027-03-21', '2027-03-22',
    '2027-04-29', '2027-05-03', '2027-05-04', '2027-05-05', '2027-07-19', '2027-08-11',
    '2027-09-20', '2027-09-23', '2027-10-11', '2027-11-03', '2027-11-23'
  ];
  var YEAR_END_BREAK = { from: '2026-12-25', to: '2027-01-04' };
  var LIST_UNTIL = '2027-12-31';
  var WINDOW_DAYS = 21;
  var DEADLINE_HOUR = 11;
  var JST_MS = 9 * 60 * 60 * 1000;
  var DAY_MS = 24 * 60 * 60 * 1000;
  var WEEKDAY_LABELS = ['日', '月', '火', '水', '木', '金', '土'];

  function pad(n) { return (n < 10 ? '0' : '') + n; }
  // 日本時間での日付 'YYYY-MM-DD'
  function jstYmd(ms) {
    var j = new Date(ms + JST_MS);
    return j.getUTCFullYear() + '-' + pad(j.getUTCMonth() + 1) + '-' + pad(j.getUTCDate());
  }
  // 'YYYY-MM-DD' → その日の 0:00(日本時間)のミリ秒
  function dayStartMs(ymd) {
    var p = ymd.split('-');
    return Date.UTC(Number(p[0]), Number(p[1]) - 1, Number(p[2])) - JST_MS;
  }
  function weekdayOf(ymd) {
    return new Date(dayStartMs(ymd) + JST_MS).getUTCDay();
  }
  function isSeminarDay(ymd) {
    var w = weekdayOf(ymd);
    if (w < 2 || w > 4) return false;
    if (HOLIDAYS.indexOf(ymd) !== -1) return false;
    if (ymd >= YEAR_END_BREAK.from && ymd <= YEAR_END_BREAK.to) return false;
    return true;
  }
  // 申し込める開催日の一覧(締め切り前のもの。今日から21日先まで)
  function availableDates(nowMs) {
    var today = jstYmd(nowMs);
    var start = dayStartMs(today);
    var list = [];
    for (var i = 0; i <= WINDOW_DAYS; i++) {
      var ymd = jstYmd(start + i * DAY_MS);
      if (ymd > LIST_UNTIL) break;
      if (isSeminarDay(ymd) && nowMs < dayStartMs(ymd) + DEADLINE_HOUR * 60 * 60 * 1000) list.push(ymd);
    }
    return list;
  }
  function label(ymd) {
    var p = ymd.split('-');
    return Number(p[1]) + '/' + Number(p[2]) + '(' + WEEKDAY_LABELS[weekdayOf(ymd)] + ') 12:00〜12:30';
  }
  window.nausSeminarWeekly = { availableDates: availableDates, label: label, isSeminarDay: isSeminarDay };

  // ---- 選択肢を入れる ----
  var selects = document.querySelectorAll('select[name="seminar_date"]');
  var dates = availableDates(Date.now());
  for (var s = 0; s < selects.length; s++) {
    for (var d = 0; d < dates.length; d++) {
      var opt = document.createElement('option');
      opt.value = dates[d];
      opt.textContent = label(dates[d]);
      selects[s].appendChild(opt);
    }
  }

  // ---- 申込のモーダル(/crm/)は本文が長いので、開いたら先頭(サムネイル)から見せる ----
  // 入力欄に移る前に内容を読めるよう、フォーカスはモーダル自体に置く(Tab で閉じるボタン・入力欄へ進める)
  var overlay = document.getElementById('sv-overlay');
  var longDialog = overlay && overlay.querySelector ? overlay.querySelector('.sv-dialog.sp-dialog') : null;
  var longOpen = document.getElementById('sv-pop-open');
  if (longDialog && longOpen) {
    longOpen.addEventListener('click', function () {
      longDialog.scrollTop = 0;
      try { longDialog.focus({ preventScroll: true }); } catch (e) { longDialog.focus(); }
    });
  }

  // ---- 開催予定のカードのボタンから、申込のモーダルを開く ----
  var openBtn = document.getElementById('sv-pop-open');
  var triggers = document.querySelectorAll('[data-sw-open]');
  for (var t = 0; t < triggers.length; t++) {
    triggers[t].addEventListener('click', function () {
      if (openBtn) openBtn.click();
    });
  }
})();
