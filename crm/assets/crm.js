(function () {
  // ---- お問い合わせのタブ切替 ----
  var tabs = document.querySelectorAll('.tab[data-tab]');
  var forms = document.querySelectorAll('.cform[data-panel]');
  function setTab(name) {
    for (var i = 0; i < tabs.length; i++) {
      var on = tabs[i].getAttribute('data-tab') === name;
      tabs[i].classList.toggle('is-active', on);
      tabs[i].setAttribute('aria-selected', on ? 'true' : 'false');
    }
    for (var j = 0; j < forms.length; j++) {
      forms[j].hidden = forms[j].getAttribute('data-panel') !== name;
    }
  }
  for (var i = 0; i < tabs.length; i++) {
    tabs[i].addEventListener('click', function () { setTab(this.getAttribute('data-tab')); });
  }

  // ---- スマホのメニュー ----
  var menuBtn = document.getElementById('menu-btn');
  var spNav = document.getElementById('sp-nav');
  function setMenu(open) {
    if (!menuBtn || !spNav) return;
    spNav.hidden = !open;
    menuBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
    menuBtn.classList.toggle('is-open', open);
  }
  if (menuBtn && spNav) {
    menuBtn.addEventListener('click', function () { setMenu(spNav.hidden); });
    var spLinks = spNav.querySelectorAll('a');
    for (var m = 0; m < spLinks.length; m++) spLinks[m].addEventListener('click', function () { setMenu(false); });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape') setMenu(false); });
  }

  // ---- 「資料を見る」「問い合わせ」: お問い合わせ欄へスクロールしてタブを選ぶ ----
  var contact = document.getElementById('contact');
  var headerInner = document.querySelector('.header-inner');
  var gos = document.querySelectorAll('[data-go]');
  for (var k = 0; k < gos.length; k++) {
    gos[k].addEventListener('click', function (e) {
      e.preventDefault();
      setTab(this.getAttribute('data-go'));
      var svBand = document.getElementById('sv-band');
      if (contact) window.scrollTo({ top: contact.getBoundingClientRect().top + window.scrollY - (headerInner ? headerInner.offsetHeight : 72) - (svBand && !svBand.hidden ? svBand.offsetHeight : 0), behavior: 'smooth' });
    });
  }

  // ---- 下部固定バー: ヒーローを過ぎたら表示、お問い合わせ欄が見えている間は隠す ----
  var bar = document.getElementById('fbar');
  var hero = document.getElementById('hero');
  function onScroll() {
    if (!bar) return;
    var past = hero ? hero.getBoundingClientRect().bottom < 0 : window.scrollY > 600;
    var inContact = false;
    if (contact) {
      var r = contact.getBoundingClientRect();
      inContact = r.top < window.innerHeight && r.bottom > 0;
    }
    bar.classList.toggle('is-show', past && !inContact);
  }
  window.addEventListener('scroll', onScroll, { passive: true });
  window.addEventListener('resize', onScroll);
  onScroll();

  // ---- 費用の簡易試算 ----
  var seats = document.getElementById('sim-seats');
  var price = document.getElementById('sim-price');
  function fmt(n) { return Math.round(n).toLocaleString('ja-JP'); }
  function setText(id, v) { var el = document.getElementById(id); if (el) el.textContent = v; }
  // 見直し後の年額(万円)。人数に応じて切り替える
  function afterCost(s) { return s <= 15 ? 10 : (s <= 50 ? 25 : 32); }
  function setBar(id, ratio) { var el = document.getElementById(id); if (el) el.style.width = Math.max(2, Math.min(100, ratio * 100)) + '%'; }
  function calc() {
    if (!seats || !price) return;
    var s = +seats.value, p = +price.value;
    var nowY = s * p * 12 / 10000;
    var after = afterCost(s);
    var save = Math.max(0, nowY - after);
    var top = Math.max(nowY, after);
    setText('sim-seats-v', String(s));
    setText('sim-price-v', p.toLocaleString('ja-JP'));
    setText('sim-now', fmt(nowY));
    setText('sim-after', String(after));
    setText('sim-save', fmt(save));
    setText('sim-save-m', fmt(save / 12));
    setBar('sim-now-bar', nowY / top);
    setBar('sim-after-bar', after / top);
  }
  if (seats) seats.addEventListener('input', calc);
  if (price) price.addEventListener('input', calc);
  calc();
})();

(function () {
  // ---- セミナー告知: 開催日の翌日0:00(日本時間)以降は表示しない ----
  var pop = document.getElementById('sem-pop');
  if (!pop) return;
  var END = Date.UTC(2026, 10, 13, 15, 0, 0);
  if (Date.now() >= END) { pop.parentNode.removeChild(pop); return; }

  var bar = document.getElementById('fbar');
  var seminar = document.getElementById('seminar');
  var closeBtn = document.getElementById('sem-pop-close');

  function update() {
    var barShown = !!bar && bar.classList.contains('is-show');
    if (bar) {
      pop.style.setProperty('--fbar-h', bar.offsetHeight + 'px');
      pop.classList.toggle('is-lift', barShown);
    }
    var inSeminar = false;
    if (seminar) {
      var r = seminar.getBoundingClientRect();
      inSeminar = r.top < window.innerHeight && r.bottom > 0;
    }
    // 下部固定バーと同じ条件で表示する(ヒーローを過ぎたら表示・お問い合わせ欄が見えている間は隠す)
    pop.classList.toggle('is-off', !barShown || inSeminar);
  }

  if (closeBtn) {
    closeBtn.addEventListener('click', function () {
      pop.hidden = true;
      window.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
    });
  }
  window.addEventListener('scroll', update, { passive: true });
  window.addEventListener('resize', update);
  if (bar && window.MutationObserver) {
    new MutationObserver(update).observe(bar, { attributes: true, attributeFilter: ['class'] });
  }
  pop.hidden = false;
  update();
})();
