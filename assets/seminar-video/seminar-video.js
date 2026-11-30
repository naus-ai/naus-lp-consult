/*
 * セミナー録画の案内カード(画面右下)と、登録フォームのモーダル
 * - カードは開いて3秒後に表示
 * - ×を押したとき: PC幅(ハンバーガーメニューが出ていない幅)は右下の小さなタブに縮小、
 *   スマホ幅(ハンバーガーメニューが出ている幅)はカードを消し、ヘッダーに小さなボタンを出す
 *   (ロゴと重なる・ヘッダーの高さが変わる幅では出さない)
 * - 閉じた後の再表示: 問い合わせ欄が画面に入ったとき・閉じてから3分後(それぞれ1回だけ)。
 *   カードが開いているとき・フォームのモーダルが開いているときは何もしない
 * - 状態はこのタブの中だけ保存する(sessionStorage)。使えない環境でも動くよう読み書きは try/catch
 * - 画面下部の固定ボタン帯(data-avoid で指定した要素を含む position:fixed の帯)が見えている間は、その上に出す
 * - カードのボタンでモーダルを開く。×・背景クリック・Esc で閉じ、開いている間はフォーカスをモーダル内に留める
 */
(function () {
  var pop = document.getElementById('sv-pop');
  var overlay = document.getElementById('sv-overlay');
  if (!pop || !overlay) return;
  var root = pop.parentNode;
  var dialog = overlay.querySelector('.sv-dialog');
  var openBtn = document.getElementById('sv-pop-open');
  var closePop = document.getElementById('sv-pop-close');
  var closeModal = document.getElementById('sv-close');
  var tab = document.getElementById('sv-tab');
  var hdBtn = document.getElementById('sv-hd-btn');
  var menuToggle = document.querySelector(pop.getAttribute('data-menu-toggle') || '#none');
  var contact = document.querySelector(pop.getAttribute('data-contact') || '#none');
  var KEY = 'naus_sv_pop';
  var DELAY = 3000;
  var REOPEN_MS = 180000;

  // ---- 状態(open: カードを出している / closed: ×で閉じた) ----
  var st = { s: 'open', at: 0, c: false, t: false };
  try {
    var saved = JSON.parse(sessionStorage.getItem(KEY) || 'null');
    if (saved && saved.s === 'closed' && typeof saved.at === 'number') st = { s: 'closed', at: saved.at, c: !!saved.c, t: !!saved.t };
  } catch (e) {}
  function save() {
    try { sessionStorage.setItem(KEY, JSON.stringify(st)); } catch (e) {}
  }

  function isMobile() {
    return !!menuToggle && getComputedStyle(menuToggle).display !== 'none';
  }
  function modalOpen() { return !overlay.hidden; }
  function cardShown() { return !pop.hidden; }

  // ---- 固定ボタン帯を避ける ----
  var bar = null;
  var avoid = pop.getAttribute('data-avoid');
  if (avoid) {
    var el = document.querySelector(avoid);
    while (el && el !== document.body) {
      if (getComputedStyle(el).position === 'fixed') { bar = el; break; }
      el = el.parentElement;
    }
  }
  function place() {
    var lift = 0;
    if (bar) {
      var cs = getComputedStyle(bar);
      if (cs.display !== 'none' && cs.visibility !== 'hidden' && parseFloat(cs.opacity) > 0) {
        var top = bar.getBoundingClientRect().top;
        lift = Math.max(0, Math.round(window.innerHeight - top));
      }
    }
    root.style.setProperty('--sv-lift', lift + 'px');
  }
  var raf = 0;
  function placeFor(ms) {
    // 帯の出入りのアニメーション中も追いかける
    var end = Date.now() + ms;
    cancelAnimationFrame(raf);
    (function step() {
      place();
      if (Date.now() < end) raf = requestAnimationFrame(step);
    })();
  }
  if (bar && window.MutationObserver) {
    new MutationObserver(function () { placeFor(400); }).observe(bar, { attributes: true, attributeFilter: ['class', 'style'] });
  }
  // 読み込み時点で帯がすでに動いている途中のこともあるので、動き終わりにも測り直す
  if (bar) bar.addEventListener('transitionend', place);

  // ---- 表示の切り替え ----
  function showCard() {
    place();
    if (tab) tab.hidden = true;
    if (hdBtn) hdBtn.hidden = true;
    pop.classList.remove('is-in');
    pop.hidden = false;
    // 表示状態にしてから1フレーム後にクラスを付け、ふわっと出す
    requestAnimationFrame(function () {
      requestAnimationFrame(function () { pop.classList.add('is-in'); });
    });
  }
  // 閉じた状態の見た目(PC幅はタブ、スマホ幅はヘッダーのボタン)
  function renderClosed() {
    if (st.s !== 'closed') return;
    pop.hidden = true;
    pop.classList.remove('is-in');
    var mobile = isMobile();
    if (tab) tab.hidden = mobile;
    showHeaderButton(mobile);
    place();
  }
  // ヘッダーのボタン: 出してみて、ロゴの文字と重なる・ヘッダーやロゴの高さが変わる・メニューのボタンが画面からはみ出すなら出さない
  function showHeaderButton(mobile) {
    if (!hdBtn) return;
    if (!mobile) { hdBtn.hidden = true; return; }
    var header = hdBtn.closest('header');
    var logo = header ? header.querySelector('a') : null;
    if (!header || !logo) { hdBtn.hidden = false; return; }
    hdBtn.hidden = true;
    var before = header.getBoundingClientRect().height, logoBefore = logo.getBoundingClientRect().height;
    hdBtn.hidden = false;
    var right = 0;
    var spans = logo.querySelectorAll('span');
    for (var i = 0; i < spans.length; i++) right = Math.max(right, spans[i].getBoundingClientRect().right);
    var fits = hdBtn.getBoundingClientRect().left - right >= 6 && Math.abs(header.getBoundingClientRect().height - before) < 0.5 && Math.abs(logo.getBoundingClientRect().height - logoBefore) < 0.5
      && (!menuToggle || menuToggle.getBoundingClientRect().right <= document.documentElement.clientWidth + 0.5);
    if (!fits) hdBtn.hidden = true;
  }
  function reopen() {
    st.s = 'open';
    save();
    clearTimeout(timer);
    showCard();
  }

  // ---- 閉じてから3分後の再表示 ----
  var timer = 0;
  function armTimer() {
    clearTimeout(timer);
    if (st.s !== 'closed' || st.t) return;
    var wait = Math.max(0, REOPEN_MS - (Date.now() - st.at));
    timer = setTimeout(function () {
      if (st.s !== 'closed' || st.t) return;
      if (modalOpen() || cardShown()) return; // 何もしない(次に閉じたときに数え直す)
      st.t = true;
      reopen();
    }, wait);
  }

  // ---- 問い合わせ欄が画面に入ったときの再表示 ----
  var wasInContact = null;
  function checkContact() {
    if (!contact) return;
    var r = contact.getBoundingClientRect();
    var inView = r.top < window.innerHeight && r.bottom > 0;
    var entered = inView && wasInContact === false;
    wasInContact = inView;
    if (!entered || st.s !== 'closed' || st.c) return;
    if (modalOpen() || cardShown()) return;
    st.c = true;
    reopen();
  }

  window.addEventListener('scroll', function () { place(); checkContact(); }, { passive: true });
  window.addEventListener('resize', function () { place(); renderClosed(); });

  // ---- 最初の表示 ----
  checkContact();
  if (st.s === 'closed') {
    renderClosed();
    armTimer();
  } else {
    setTimeout(function () {
      if (st.s !== 'open' || cardShown()) return;
      showCard();
    }, DELAY);
  }

  if (closePop) {
    closePop.addEventListener('click', function () {
      st.s = 'closed';
      st.at = Date.now();
      save();
      renderClosed();
      armTimer();
      if (tab && !tab.hidden) tab.focus();
    });
  }
  if (tab) tab.addEventListener('click', reopen);
  if (hdBtn) hdBtn.addEventListener('click', reopen);

  // ---- モーダル ----
  var lastFocus = null;
  var prevOverflow = '';
  function focusables() {
    return Array.prototype.slice.call(dialog.querySelectorAll('a[href],button:not([disabled]),input:not([type="hidden"]):not([disabled]),textarea:not([disabled]),select:not([disabled])'))
      .filter(function (n) { return n.offsetParent !== null; });
  }
  function openModal() {
    lastFocus = document.activeElement;
    prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    overlay.hidden = false;
    dialog.scrollTop = 0;
    var first = dialog.querySelector('.sv-field');
    if (first && first.offsetParent !== null) first.focus(); else dialog.focus();
  }
  function hideModal() {
    if (overlay.hidden) return;
    overlay.hidden = true;
    document.body.style.overflow = prevOverflow;
    if (lastFocus && lastFocus.focus && document.contains(lastFocus)) lastFocus.focus();
  }
  if (openBtn) openBtn.addEventListener('click', openModal);
  if (closeModal) closeModal.addEventListener('click', hideModal);
  overlay.addEventListener('click', function (e) { if (e.target === overlay) hideModal(); });
  document.addEventListener('keydown', function (e) {
    if (overlay.hidden) return;
    if (e.key === 'Escape' || e.key === 'Esc') { e.preventDefault(); hideModal(); return; }
    if (e.key === 'Tab') {
      var f = focusables();
      if (!f.length) { e.preventDefault(); dialog.focus(); return; }
      var first = f[0], last = f[f.length - 1];
      var a = document.activeElement;
      if (e.shiftKey && (a === first || !dialog.contains(a))) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && (a === last || !dialog.contains(a))) { e.preventDefault(); first.focus(); }
    }
  });
  // ブラウザの「戻る」で戻ったときは閉じた状態に戻す
  window.addEventListener('pageshow', function (e) { if (e.persisted) hideModal(); });
})();
