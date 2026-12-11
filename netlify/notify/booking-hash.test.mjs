// 予約画面（assets/booking/booking.js）を、URLの末尾の #booking で開くページのテスト。
// ブラウザ用のファイルを node:vm でそのまま（全体を）動かす。document・location・localStorage などは、このファイルの中の最小の偽物
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const SOURCE_JS = readFileSync(new URL('../../assets/source-fields/source-fields.js', import.meta.url), 'utf8');
const BOOKING_JS = readFileSync(new URL('../../assets/booking/booking.js', import.meta.url), 'utf8');
const CRM_HTML = readFileSync(new URL('../../crm/index.html', import.meta.url), 'utf8');
const SITE = 'https://lp.example.test';
// /crm/ の予約ボタンの行き先（Googleカレンダーの予約ページ）。予約画面が使えないときに案内する
const CRM_CALENDAR = /href="(https:\/\/calendar\.app\.google\/[^"]+)"/.exec(CRM_HTML)[1];
const NOTE_QUERY = '?utm_source=note&utm_campaign=note_crm&utm_content=article01';

// 保存領域の偽物
function fakeStorage(init = {}) {
  const data = { ...init };
  return {
    data,
    getItem(k) { return k in data ? data[k] : null; },
    setItem(k, v) { data[k] = String(v); },
    removeItem(k) { delete data[k]; },
  };
}

// 要素の偽物。予約画面を組み立てるのに使う操作だけを持つ
function fakeElement(doc, tag) {
  const listeners = {};
  const classes = new Set();
  return {
    tagName: tag.toUpperCase(),
    childNodes: [],
    parentNode: null,
    style: {},
    attrs: {},
    hidden: false,
    textContent: '',
    get className() { return [...classes].join(' '); },
    set className(v) { classes.clear(); String(v).split(/\s+/).filter(Boolean).forEach((c) => classes.add(c)); },
    classList: {
      add: (c) => classes.add(c),
      remove: (c) => classes.delete(c),
      toggle: (c, on) => ((on ?? !classes.has(c)) ? classes.add(c) : classes.delete(c)),
      contains: (c) => classes.has(c),
    },
    get firstChild() { return this.childNodes[0] || null; },
    appendChild(c) { this.childNodes.push(c); c.parentNode = this; return c; },
    insertBefore(c, ref) { const i = this.childNodes.indexOf(ref); this.childNodes.splice(i < 0 ? this.childNodes.length : i, 0, c); c.parentNode = this; return c; },
    removeChild(c) { this.childNodes.splice(this.childNodes.indexOf(c), 1); c.parentNode = null; return c; },
    setAttribute(k, v) { this.attrs[k] = String(v); },
    getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; },
    addEventListener(type, fn) { (listeners[type] ||= []).push(fn); },
    focus() { doc.activeElement = this; },
    querySelectorAll() { return []; },
    querySelector() { return null; },
    getBoundingClientRect() { return { top: 0, left: 0, width: 0, height: 0 }; },
    scrollIntoView() {},
  };
}

// 要素の下の文字をすべてつなげる（画面に出ている文言の確認用）
function textOf(node) {
  return (node.textContent || '') + node.childNodes.map(textOf).join('');
}
function findAll(node, pred, out = []) {
  if (pred(node)) out.push(node);
  node.childNodes.forEach((c) => findAll(c, pred, out));
  return out;
}

// ページを1回開く。/crm/index.html と同じく、source-fields.js → booking.js の順に動かす（どちらも defer なので、書いた順に動く）
// calendar: ページの中の Googleカレンダーの予約リンク（無いページは null）
// slots: 空き枠の取得の結果。'pending' は返事が来ないまま、'fail' は取得できない
function load(url, { storage = fakeStorage(), referrer = '', calendar = CRM_CALENDAR, slots = 'pending' } = {}) {
  const u = new URL(url, SITE);
  const docListeners = {};
  const document = {
    referrer,
    activeElement: null,
    addEventListener(type, fn) { (docListeners[type] ||= []).push(fn); },
    createElement: (tag) => fakeElement(document, tag),
    getElementById: () => null,
    querySelector(sel) {
      if (sel === 'a[href^="https://calendar.app.google/"]' && calendar) {
        const a = fakeElement(document, 'a');
        a.setAttribute('href', calendar);
        return a;
      }
      return null; // フォーム・.dv-cta-btn・.dv-float-btn・[data-booking-inline] は無いページとして扱う
    },
  };
  document.body = fakeElement(document, 'body');
  document.activeElement = document.body;
  const fetchCalls = [];
  const replaced = [];
  const window = {
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    addEventListener() {},
  };
  const ctx = vm.createContext({
    window,
    document,
    location: { href: u.href, origin: u.origin, host: u.host, pathname: u.pathname, search: u.search, hash: u.hash },
    history: { replaceState: (s, t, next) => replaced.push(next) },
    localStorage: storage,
    sessionStorage: fakeStorage(),
    fetch: (path) => {
      fetchCalls.push(path);
      return slots === 'fail' ? Promise.reject(new Error('offline')) : new Promise(() => {});
    },
    URL,
    URLSearchParams,
    JSON,
    Date,
    Promise,
  });
  vm.runInContext(SOURCE_JS, ctx);
  vm.runInContext(BOOKING_JS, ctx);
  const overlay = document.body.childNodes.find((n) => n.classList.contains('bk-overlay')) || null;
  return {
    storage,
    fetchCalls,
    replaced,
    overlay,
    opened: !!overlay && !overlay.hidden,
    // vm の中で作られたオブジェクトは Object が別物なので、JSON を通して普通のオブジェクトにそろえる
    events: () => JSON.parse(JSON.stringify(window.dataLayer || [])),
    key: (key) => { for (const fn of docListeners.keydown || []) fn({ key, preventDefault() {} }); },
  };
}

// ---- #booking で開くページ・開かないページ ----
const OPENS = [
  // 今回足したもの: CRM構築LPのトップ
  '/crm/',
  '/crm/index.html',
  // 前からのもの（動きは変えない）
  '/document/',
  '/shigyo/document/',
  '/crm/document/',
  '/shigyo/material/',
  '/crm-doc/',
];
const STAYS = [
  // /crm/ の下のページは入れない
  '/crm/seminar/',
  '/crm/thanks/',
  '/crm/contact-thanks/',
  '/crm/assets/',
  // ほかの LP のトップも入れない
  '/',
  '/index.html',
  '/shigyo/',
  '/crmx/',
];

for (const path of OPENS) {
  test(`#booking：${path}#booking を開くと、読み込み後に予約画面が開く`, () => {
    const p = load(`${path}#booking`);
    assert.equal(p.opened, true);
    // /crm/ 以下と /crm-doc/ は、先の日付まで選べる目印を付けて空き枠を聞く
    const crm = /^\/crm(\/|-doc(\/|$))/.test(path);
    assert.deepEqual(p.fetchCalls, [crm ? '/api/booking/slots?variant=crm_doc' : '/api/booking/slots']);
    const open = p.events().filter((e) => e.event === 'booking_ui_open');
    assert.equal(open.length, 1);
    assert.equal(open[0].open_source, 'hash');
  });
  test(`#booking：${path} は #booking が無ければ開かない`, () => {
    for (const hash of ['', '#contact', '#booking-x']) {
      const p = load(`${path}${hash}`);
      assert.equal(p.opened, false, hash);
      assert.deepEqual(p.fetchCalls, [], hash);
    }
  });
}

for (const path of STAYS) {
  test(`#booking：${path}#booking では開かない`, () => {
    const p = load(`${path}#booking`);
    assert.equal(p.opened, false);
    assert.deepEqual(p.fetchCalls, []);
    assert.deepEqual(p.events().filter((e) => e.event === 'booking_ui_open'), []);
  });
}

// ---- note の記事・プロフィールのリンクから来たとき ----
test('note：/crm/?utm_source=note…#booking で開くと、予約画面が開き、noteの目印を CRM のまとまりに覚える', () => {
  const p = load(`/crm/${NOTE_QUERY}#booking`, { referrer: 'https://note.com/naus/n/abc' });
  assert.equal(p.opened, true);
  assert.ok(textOf(p.overlay).includes('無料相談(30分・オンライン)のご予約'));
  assert.ok(textOf(p.overlay).includes('空き状況を確認しています…'));
  // 計測は CRM構築LP のトップから、#booking で開いたものとして送る
  const open = p.events().find((e) => e.event === 'booking_ui_open');
  assert.deepEqual(open, { event: 'booking_ui_open', lp_type: 'crm', page_type: 'lp', open_source: 'hash' });
  // 目印は URL の ? 以降から覚える（# は関係しない）。予約画面は送るときにこの記録を読む
  assert.deepEqual(Object.keys(p.storage.data), ['naus_source_crm']);
  const rec = JSON.parse(p.storage.data.naus_source_crm).d;
  assert.equal(rec.utm_source, 'note');
  assert.equal(rec.utm_campaign, 'note_crm');
  assert.equal(rec.utm_content, 'article01');
  assert.equal(rec.landing_page, '/crm/');
  assert.equal(rec.referrer_host, 'note.com');
});

test('note：プロフィールのリンク（utm_content=profile）でも同じく開いて覚える', () => {
  const p = load('/crm/?utm_source=note&utm_campaign=note_crm&utm_content=profile#booking');
  assert.equal(p.opened, true);
  assert.equal(JSON.parse(p.storage.data.naus_source_crm).d.utm_content, 'profile');
});

test('note：予約画面を閉じると、URLから #booking だけを外す（目印の ? 以降は残す）', () => {
  const p = load(`/crm/${NOTE_QUERY}#booking`);
  p.key('Escape');
  assert.equal(p.overlay.hidden, true);
  assert.deepEqual(p.replaced, [`/crm/${NOTE_QUERY}`]);
});

test('note：/crm/ で空き枠が取れないときは、ページの予約ボタンと同じ Googleカレンダーの予約ページを案内する', async () => {
  const p = load(`/crm/${NOTE_QUERY}#booking`, { slots: 'fail' });
  await new Promise((r) => setImmediate(r));
  const links = findAll(p.overlay, (n) => n.tagName === 'A' && n.href);
  assert.deepEqual(links.map((a) => a.href), [CRM_CALENDAR]);
  assert.equal(p.events().find((e) => e.event === 'booking_error').error_type, 'slots_unavailable');
});

test('note：/crm/index.html は source-fields.js を booking.js より先に読み込む（どちらも defer）', () => {
  const sf = CRM_HTML.indexOf('<script src="/assets/source-fields/source-fields.js" defer></script>');
  const bk = CRM_HTML.indexOf('<script src="/assets/booking/booking.js" defer></script>');
  assert.ok(sf > 0, 'source-fields.js が見つからない');
  assert.ok(bk > sf, 'booking.js が source-fields.js より前にある');
  // /crm/ には id="booking" の場所が無い（#booking で開いても、ページは先頭のまま予約画面だけが開く）
  assert.ok(!/id="booking"/.test(CRM_HTML));
});
// 予約を送るときに、覚えた目印を読んで一緒に送ることは source-fields.test.mjs（「note：…#booking で来た記録を…」）で確かめる
