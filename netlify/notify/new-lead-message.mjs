// フォームの送信（資料請求・問い合わせ）と、無料相談の予約を Slack に知らせる文を作る。
// 載せるのは、フォーム・予約の画面で受け取った項目すべて（取引先・取引先責任者・メール・電話・内容と、そのほかの項目）、受け付けた日時、
// 送信・予約したページ（この LP のページのときだけ）。予約は、何経由かと予約の日時も載せる。流入元（UTM など）は、そのほかの項目として載る。
// フォームの送信で流入元の7項目がすべて空なら、送信したページの URL から utm と landing_page を埋め、「（ページの URL から）」と印を付ける。
// IP アドレスとブラウザの種類は載せない（IS の対応には使わない個人の手がかりのため）
import { seminarLabel } from '../seminar/schedule.mjs';

// どのフォームか（form-name）→ 見出しと、取引先（会社名・事務所名）と電話の欄の名前
export const FORMS = {
  'document-download': { title: '新しい資料請求（通常 LP）', company: 'company', phone: 'phone' },
  contact: { title: '新しい問い合わせ（通常 LP）', company: 'company', phone: 'phone' },
  'shigyo-download': { title: '新しい資料請求（士業 LP）', company: 'office', phone: 'tel' },
  'shigyo-contact': { title: '新しい問い合わせ（士業 LP）', company: 'office', phone: 'tel' },
  'crm-download': { title: '新しい資料請求（CRM構築 LP）', company: 'office', phone: 'tel' },
  'crm-contact': { title: '新しい問い合わせ（CRM構築 LP）', company: 'office', phone: 'tel' },
  // 資料ページ(/crm-doc/)の「PDF で保存」。電話の欄はない
  'crm-doc-pdf': { title: '新しい資料請求（CRM 見直しの資料ページ）', company: 'company', phone: 'phone' },
  // パートナー向けの資料ページ(/partner-doc/)の「PDF で保存」。company は組織名。電話の欄はない
  'partner-doc-pdf': { title: '新しい資料請求（協業の資料ページ・パートナー）', company: 'company', phone: 'phone' },
  // 士業の事務所への営業の資料ページ(/shigyo-app/)の「資料ダウンロード」。company は事務所名。電話の欄はない
  'shigyo-app-pdf': { title: '新しい資料請求（士業向けの営業の資料ページ）', company: 'company', phone: 'phone' },
  // セミナー録画のフォーム（通常 LP・CRM 構築 LP の両方に同じフォームがある）
  'seminar-video': { title: '新しい動画視聴の登録（セミナー録画）', company: 'company', phone: 'phone' },
  // 毎週セミナーの申込（CRM構築 LP）。CRM の受付窓口には送らず、受け口から Slack に直接知らせる
  'seminar-weekly': { title: '新しいセミナー申込（CRM構築 LP・毎週セミナー）', company: 'office', phone: 'tel' },
};

const MAX_FIELD = 200;
const MAX_MESSAGE = 1000;
const EMPTY = '（未記入）';
const SITE = 'https://ai.naus.co.jp/';
// 「そのほかの項目」に出さないもの（決まった行に出す項目と、Netlify が足す項目）
const KNOWN = new Set(['form-name', 'bot-field', 'company', 'office', 'name', 'email', 'phone', 'tel', 'message', 'ip', 'user_agent', 'referrer', 'seminar_date']);

// Slack の書き方で意味を持つ文字を逃がす（名前などに <!channel> や <https://…|…> を入れられても、メンションやリンクにしない）
export function escapeSlack(text) {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

function clip(text, max) {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

// 1行の欄（空白をならす）
function line(data, key) {
  const value = typeof data?.[key] === 'string' ? data[key].replace(/\s+/g, ' ').trim() : '';
  return value ? escapeSlack(clip(value, MAX_FIELD)) : EMPTY;
}

// 内容（改行は残す）
function body(data) {
  const value = typeof data?.message === 'string' ? data.message.replace(/\r\n?/g, '\n').trim() : '';
  return value ? escapeSlack(clip(value, MAX_MESSAGE)) : EMPTY;
}

// そのほかの項目の行（あとでフォーム・予約の画面に足した項目も、ここに出る）。
// recovered：送信したページの URL から埋めた流入元（項目名 → 値）。その項目は値に印を付けて出す
function otherLines(data, known, recovered = {}) {
  const lines = [];
  for (const key of Object.keys(data)) {
    if (known.has(key) || typeof data[key] !== 'string') continue;
    const value = Object.hasOwn(recovered, key) ? `${line(recovered, key)}${FROM_PAGE}` : line(data, key);
    lines.push(`${escapeSlack(clip(key, 50))}：${value}`);
  }
  return lines;
}

// ---- 流入元をページの URL から埋める ----
// スマホのアプリの中のブラウザ（Instagram・Facebook）では、ページの URL に utm があっても、
// 流入元の隠し項目（assets/source-fields/source-fields.js が入れる）が空のまま届くことがある（2026-11-05 から）。
// そのときだけ、送信したページ（Referer）の URL から utm の5項目と landing_page（パス）を読み取る。
// referrer_host は URL からは分からないので埋めない。値は誰でも作れる URL から来るので、ほかの欄と同じく逃がして切る

const SOURCE_KEYS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term', 'landing_page', 'referrer_host'];
const UTM_KEYS = SOURCE_KEYS.slice(0, 5);
const FROM_PAGE = '（ページの URL から）';

function isBlank(value) {
  return typeof value !== 'string' || value.trim() === '';
}

// 埋める値（項目名 → 値）。埋めないときは {}
function sourceFromPage(data) {
  if (!SOURCE_KEYS.every((key) => isBlank(data[key]))) return {};
  const page = ourPage(data.referrer);
  if (!page) return {};
  let url;
  try {
    url = new URL(page);
  } catch {
    return {};
  }
  const found = {};
  for (const key of UTM_KEYS) {
    const value = url.searchParams.get(key);
    if (!isBlank(value)) found[key] = value;
  }
  if (Object.keys(found).length === 0) return {};
  found.landing_page = url.pathname;
  // 隠し項目のある形の送信（項目名が届いているもの）だけを埋める
  return Object.fromEntries(Object.entries(found).filter(([key]) => Object.hasOwn(data, key)));
}

// この LP のページの URL（? のあとも残す）。ほかのサイトのものや、ないときは ''
function ourPage(value) {
  const page = typeof value === 'string' ? value.trim() : '';
  return page.startsWith(SITE) ? page : '';
}

// 送信・予約したページの行（この LP のページのときだけ）
function pageLines(value) {
  const page = ourPage(value);
  return page ? [`ページ：${escapeSlack(clip(page, MAX_FIELD))}`] : [];
}

// 受け付けた日時を日本時間の「2026/10/25 21:30」にする（読めないときは null）
export function formatJst(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('ja-JP', {
      timeZone: 'Asia/Tokyo',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(date)
      .map((p) => [p.type, p.value]),
  );
  return `${parts.year}/${parts.month}/${parts.day} ${parts.hour}:${parts.minute}`;
}

// CRM の受付窓口に送れなかったときの予備の知らせの先頭の行（先頭に付けて、CRM からの知らせと見分ける）
export const FALLBACK_NOTE = '⚠ CRM に送れなかったため、LP から直接知らせています';

// 参加希望日の行（seminar_date があるときだけ）。'YYYY-MM-DD' なら「12/15(火) 12:00〜12:30」、それ以外は逃がしてそのまま
function seminarDateLines(data) {
  if (typeof data?.seminar_date !== 'string') return [];
  const label = seminarLabel(data.seminar_date);
  return [`参加希望日：${label ?? line(data, 'seminar_date')}`];
}

// Netlify の送信の中身（payload）から、Slack に送る文を作る。知らせないフォームなら null
// fallback: true のときは、先頭に予備の知らせの印を付ける
// notes：見出しの前に足す行（⚠ など）。details：参加希望日の行のあとに足す行（メールの送信結果など）。どちらもこちらで作った文だけを渡す
export function buildNewLeadMessage(payload, { fallback = false, notes = [], details = [] } = {}) {
  const formName = payload?.form_name ?? payload?.data?.['form-name'];
  const form = FORMS[formName];
  if (!form) return null;
  const data = payload.data ?? {};
  const name = line(data, 'name');
  const lines = [
    ...(fallback ? [FALLBACK_NOTE] : []),
    ...notes,
    `*${form.title}*`,
    ...seminarDateLines(data),
    ...details,
    `取引先：${line(data, form.company)}`,
    `取引先責任者：${name === EMPTY ? EMPTY : `${name}さん`}`,
    `メール：${line(data, 'email')}`,
    `電話：${line(data, form.phone)}`,
  ];
  const at = formatJst(payload.created_at);
  if (at) lines.push(`受付：${at}`);
  lines.push(`内容：${body(data)}`);
  lines.push(...otherLines(data, KNOWN, sourceFromPage(data)));
  lines.push(...pageLines(data.referrer));
  // リンクの下見（プレビュー）は出さない
  return { text: lines.join('\n'), unfurl_links: false, unfurl_media: false };
}

// ---- 無料相談の予約 ----

// 予約の画面がどの LP のものか（予約の API が決める source。booking/config.mjs の TITLES と同じ分け方）→ 呼び名
const LPS = { consult: '通常 LP', shigyo: '士業 LP' };

// 何経由か：予約したページのパス → 呼び名。予約の画面の計測（assets/booking/booking.js の page_type）と同じ分け方・同じ順番。
// どれにも当たらないページ（LP）は、LP の呼び名にする
const ROUTES = [
  [/^\/meeting(\/|$)/, 'お打ち合わせの予約ページ'],
  [/\/crm-doc/, 'CRM 運用見直しの資料ページ'],
  [/\/shigyo\/material/, 'フォーム営業用の資料ページ'],
  [/contact-thanks/, '問い合わせのあと'],
  [/\/thanks/, '資料請求のあと'],
  [/\/document/, '資料ページ'],
];
const UNKNOWN = '（不明）';

// CRM構築 LP（/crm/ 以下のページ）は、予約の API の source では通常 LP と同じ（consult）になるため、
// 予約したページ（Referer）のパスで見分けて、LP の呼び名を CRM構築 LP にする。/crm-doc/ は含まない（別の資料ページ）
const CRM_LP = 'CRM構築 LP';
function isCrmPage(referrer) {
  const page = ourPage(referrer);
  if (!page) return false;
  try {
    return new URL(page).pathname.startsWith('/crm/');
  } catch {
    return false;
  }
}

// 予約の「そのほかの項目」に出さないもの（決まった行に出す項目と、迷惑対策の隠し欄、IP とブラウザの種類）
const BOOKING_KNOWN = new Set([
  'source', 'start', 'end', 'name', 'company', 'email', 'phone', 'message', 'referrer', 'website', 'ip', 'user_agent', 'deck_code',
]);

// 日時（ミリ秒か ISO の文字列）を、日本時間の「2026/10/25 21:30」にする（それ以外や、読めないときは null）
function jst(value) {
  return typeof value === 'number' || typeof value === 'string' ? formatJst(value) : null;
}

// 予約の日時を「2026/10/27 10:00〜10:30」にする（0時をまたぐときは、終わりにも日付を付ける）
function slotText(start, end) {
  const from = jst(start);
  if (!from) return EMPTY;
  const to = jst(end);
  if (!to) return from;
  const [fromDay] = from.split(' ');
  const [toDay, toTime] = to.split(' ');
  return `${from}〜${toDay === fromDay ? toTime : to}`;
}

// 何経由か（予約したページから決める。分からないときは LP の呼び名、それも分からなければ受け取った source を逃がして出す）
function route(booking, lp) {
  const page = ourPage(booking.referrer);
  if (page) {
    let path = '';
    try {
      path = new URL(page).pathname;
    } catch {
      path = '';
    }
    const hit = ROUTES.find(([pattern]) => pattern.test(path));
    if (hit) return hit[1];
  }
  if (lp) return lp;
  if (booking.source === 'meeting') return 'お打ち合わせの予約ページ';
  if (booking.source === 'shigyo_app') return '士業向けの営業';
  const raw = line(booking, 'source');
  return raw === EMPTY ? UNKNOWN : raw;
}

// 予約の種類（source）ごとの見出し。ここに無い種類は無料相談
const BOOKING_TITLES = { meeting: '新しいお打ち合わせの予約', shigyo_app: '新しい無料相談の予約（士業向けの営業）' };

// メンションする人（Slack のメンバーIDのカンマ区切り）を、文の先頭に付ける形にする。形が違うものは付けない。多くても10人
function mentionPrefix(value) {
  const ids = String(value || '').split(',').map((s) => s.trim()).filter((s) => /^[UW][A-Z0-9]{2,20}$/.test(s));
  return [...new Set(ids)].slice(0, 10).map((id) => `<@${id}> `).join('');
}

// 無料相談・お打ち合わせの予約から、Slack に送る文を作る。
// booking：予約の API で確かめた値（source・name・company・email・phone・message と、流入元の7項目）と、予約の枠の始まりと終わり
//   （start・end。ミリ秒か ISO の文字列）、予約したページ（referrer。要求の Referer）
// receivedAt：受け付けた日時（ミリ秒か ISO の文字列）。mentions：メンションする人（士業向けの営業の予約だけ）
export function buildBookingMessage(booking, receivedAt, { fallback = false, mentions = '' } = {}) {
  const data = booking && typeof booking === 'object' ? booking : {};
  const lp = isCrmPage(data.referrer) ? CRM_LP : Object.hasOwn(LPS, data.source) ? LPS[data.source] : '';
  const name = line(data, 'name');
  const lines = [
    ...(fallback ? [`${mentionPrefix(mentions)}${FALLBACK_NOTE}`] : []),
    Object.hasOwn(BOOKING_TITLES, data.source) ? `*${BOOKING_TITLES[data.source]}*` : `*新しい無料相談の予約${lp ? `（${lp}）` : ''}*`,
    `経由：${route(data, lp)}`,
    `取引先：${line(data, 'company')}`,
    `取引先責任者：${name === EMPTY ? EMPTY : `${name}さん`}`,
    `メール：${line(data, 'email')}`,
    `電話：${line(data, 'phone')}`,
    `予約の日時：${slotText(data.start, data.end)}`,
  ];
  const at = jst(receivedAt);
  if (at) lines.push(`受付：${at}`);
  lines.push(`内容：${body(data)}`);
  if (typeof data.deck_code === 'string') lines.push(`資料リンクの符号：${line(data, 'deck_code')}`);
  lines.push(...otherLines(data, BOOKING_KNOWN));
  lines.push(...pageLines(data.referrer));
  // リンクの下見（プレビュー）は出さない
  return { text: lines.join('\n'), unfurl_links: false, unfurl_media: false };
}
