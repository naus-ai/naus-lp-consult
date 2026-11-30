/*
 * セミナー録画の案内カード(画面右下)と、登録フォームのモーダル
 * - カードは開いて3秒後に表示。閉じたら、このタブを閉じるまで出さない(sessionStorage)
 * - 画面下部の固定ボタン帯(data-avoid で指定した要素を含む position:fixed の帯)が見えている間は、その上に出す
 * - カードのボタンでモーダルを開く。×・背景クリック・Esc で閉じ、開いている間はフォーカスをモーダル内に留める
 */
(function () {
  var pop = document.getElementById('sv-pop');
  var overlay = document.getElementById('sv-overlay');
  if (!pop || !overlay) return;
  var dialog = overlay.querySelector('.sv-dialog');
  var openBtn = document.getElementById('sv-pop-open');
  var closePop = document.getElementById('sv-pop-close');
  var closeModal = document.getElementById('sv-close');
  var KEY = 'naus_sv_pop_closed';
  var DELAY = 3000;

  function closedBefore() {
    try { return sessionStorage.getItem(KEY) === '1'; } catch (e) { return false; }
  }
  function rememberClosed() {
    try { sessionStorage.setItem(KEY, '1'); } catch (e) {}
  }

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
    pop.style.setProperty('--sv-lift', lift + 'px');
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
  window.addEventListener('scroll', place, { passive: true });
  window.addEventListener('resize', place);
  if (bar && window.MutationObserver) {
    new MutationObserver(function () { placeFor(400); }).observe(bar, { attributes: true, attributeFilter: ['class', 'style'] });
  }

  // ---- カードの表示 ----
  if (!closedBefore()) {
    setTimeout(function () {
      if (closedBefore()) return;
      place();
      pop.hidden = false;
      // 表示状態にしてから1フレーム後にクラスを付け、ふわっと出す
      requestAnimationFrame(function () {
        requestAnimationFrame(function () { pop.classList.add('is-in'); });
      });
    }, DELAY);
  }
  if (closePop) {
    closePop.addEventListener('click', function () {
      rememberClosed();
      pop.hidden = true;
      pop.classList.remove('is-in');
    });
  }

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
