// フォームの受け口: POST /api/form
// 資料請求・問い合わせのフォームは、Netlify Forms ではなくここに送る。Netlify Forms は迷惑メールと判定した送信では
// submission-created も通知も動かさず、本物の送信が消えるため（本番で確認済み）、判定に左右されない1本の道にする。
// 流れ：①お客様の画面を先に「ありがとうございました」のページへ移す（303）→ ②そのあと、CRM の受付窓口に送る
// （届かなければ予備の Slack）と、Netlify のフォームにも同じ内容を送る（Netlify の画面に記録を残すだけ。迷惑判定されても構わない）。
// 迷惑対策の隠し欄（bot-field）に値があるものは機械なので、受付窓口にも Slack にも送らない（記録にだけ残す）。
// ただし資料ページの PDF の入力（crm-doc-pdf・partner-doc-pdf・shigyo-app-pdf）は、ブラウザの自動入力が隠し欄に値を入れた本物の送信があったので（2026-12-10）、
// 隠し欄に値があってもふつうに送る（その旨を記録に残す）。
// 移し先は、フォームごとに決まった表だけ（要求から取らない＝外部への転送に使えない）。
// 鍵は受付窓口の INTAKE_URL・INTAKE_KEY と Slack の SLACK_WEBHOOK_URL（Netlify の環境変数）だけで、新しい鍵はない。
// 記録に残すのは、出来事の名前と状態の番号だけ（入力された値・メール・鍵は残さない）
import { randomUUID } from 'node:crypto';
import { sameOrigin, rateLimited } from '../booking/common.mjs';
import { buildNewLeadMessage } from '../notify/new-lead-message.mjs';
import { postToSlack } from '../notify/slack.mjs';
import { sendToIntake } from '../notify/intake.mjs';
import { requestSeminarMail } from '../notify/seminar-mail.mjs';
import { checkSeminarDate } from '../seminar/schedule.mjs';

export const FORM_INTAKE_TIMEOUT_MS = 6000;
export const FORM_FALLBACK_SLACK_TIMEOUT_MS = 3000;
export const FORM_RECORD_TIMEOUT_MS = 3000;
// 同じ接続元から10分に10回まで（実行環境ごとのメモリで数える目安の歯止め）
export const FORM_RATE_LIMIT = 10;
export const FORM_RATE_WINDOW_MS = 10 * 60 * 1000;
export const FORM_MAX_BODY_BYTES = 64 * 1024;
export const FORM_MAX_FIELDS = 100;
// 毎週セミナーの申込メール（Apps Script）を待つ上限。申込者は先に完了ページへ移っているので、待ち時間は申込者に見えない
export const SEMINAR_MAIL_TIMEOUT_MS = 20000;

const SITE = 'https://ai.naus.co.jp/';
// フォーム名 → ありがとうございました のページ（各フォームの、これまでの action と同じ）。null は画面を移さない（fetch で送るので 204）
export const THANKS = {
  'document-download': '/thanks.html',
  contact: '/contact-thanks.html',
  'shigyo-download': '/shigyo/thanks/',
  'shigyo-contact': '/shigyo/contact-thanks/',
  'crm-download': '/crm/thanks/',
  'crm-contact': '/crm/contact-thanks/',
  'crm-doc-pdf': null,
  'partner-doc-pdf': null,
  'shigyo-app-pdf': null,
  'seminar-video': '/seminar-video-thanks.html',
  'seminar-weekly': '/crm/seminar-thanks/',
};
// 隠し欄に値があっても、受付窓口・Slack に送るフォーム（入力画面を JS で作る資料ページの PDF の入力）
export const HP_TOLERANT = new Set(['crm-doc-pdf', 'partner-doc-pdf', 'shigyo-app-pdf']);
// Netlify のフォームに記録するだけで、受付窓口・Slack には送らないフォーム
export const RECORD_ONLY = new Set([]);
// 受付窓口（CRM）には送らず、申込メール（Apps Script）を頼んで、その結果と一緒に Slack に直接知らせるフォーム
export const SEMINAR_FORMS = new Set(['seminar-weekly']);
// 受付窓口に送らない項目（ここで足す印・迷惑対策の欄・Netlify が足す項目）
const NOT_FORWARDED = new Set(['bot-field', 'ip', 'user_agent', 'referrer', 'via']);

function reply(status, headers = {}) {
  return new Response(null, { status, headers: { 'Cache-Control': 'no-store', ...headers } });
}

// 読めない送信（形が違う・大きすぎる・知らないフォーム）には、白い画面ではなく、短い案内のページを返す。入力された値は載せない
const CONTACT_ADDRESS = 'info@naus.co.jp';
function failPage(status) {
  const html = `<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>送信できませんでした</title></head><body style="font-family:sans-serif;max-width:32em;margin:3em auto;padding:0 1em;line-height:1.8"><h1 style="font-size:1.3em">送信できませんでした</h1><p>お手数ですが、前のページに戻ってもう一度お試しいただくか、${CONTACT_ADDRESS} までご連絡ください。</p></body></html>`;
  return new Response(html, { status, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } });
}

// 毎週セミナーで、選んだ回の締め切りを過ぎていたときの案内のページ。入力された値は載せない
function closedPage() {
  const html = `<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>受付を締め切りました</title></head><body style="font-family:sans-serif;max-width:32em;margin:3em auto;padding:0 1em;line-height:1.8"><h1 style="font-size:1.3em">この回の受付は締め切りました</h1><p>別の日をお選びください。</p><p><a href="/crm/#seminar">日程を選び直す</a></p></body></html>`;
  return new Response(html, { status: 409, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } });
}

// 上限を超えたら null（大きな本文を最後まで読まない）
async function readLimited(req, max) {
  const declared = Number(req.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > max) return null;
  if (!req.body) return '';
  const reader = req.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

// この LP のページのときだけ、送信したページとして残す
function ourPage(value) {
  const page = typeof value === 'string' ? value.trim() : '';
  return page.startsWith(SITE) ? page : '';
}

// Netlify のフォームに記録だけ残す（投げない）。via=form-submit は「ここで処理済み」の印で、submission-created が見て何もしない
// handled が false のとき（こちらの決まりで断った送信）は via を付けない＝前の作りと同じ道（Netlify の迷惑判定 → submission-created → 受付窓口／Slack）に乗せる
async function recordToNetlify(origin, fields, handled = true) {
  try {
    const sent = { ...fields };
    delete sent.via;
    if (handled) sent.via = 'form-submit';
    const body = new URLSearchParams(sent);
    const res = await fetch(`${origin}/`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
      redirect: 'manual',
      signal: AbortSignal.timeout(FORM_RECORD_TIMEOUT_MS),
    });
    if (res.status >= 400) console.error('form-submit: Netlify への記録に失敗しました', res.status);
  } catch (error) {
    console.error('form-submit: Netlify への記録に失敗しました', error?.name ?? 'unknown');
  }
}

// 受付窓口に送り、届かなかったときだけ Slack に直接知らせる（先頭に「⚠」）。投げない
async function notify(id, formName, fields, page) {
  try {
    const sent = {};
    for (const [key, value] of Object.entries(fields)) if (!NOT_FORWARDED.has(key)) sent[key] = value;
    sent['form-name'] = formName;
    const delivered = await sendToIntake({ kind: 'form', id, page, fields: sent }, process.env, fetch, Date.now, FORM_INTAKE_TIMEOUT_MS);
    if (delivered) return;
    const payload = { id, form_name: formName, created_at: new Date().toISOString(), data: { ...sent, referrer: page } };
    const message = buildNewLeadMessage(payload, { fallback: true });
    if (message) await postToSlack(message, FORM_FALLBACK_SLACK_TIMEOUT_MS);
  } catch {
    console.error('form-submit: 知らせを送れませんでした');
  }
}

// 申込メールの結果 → Slack の文に足す行（notes：見出しの前、details：参加希望日のあと）
const FAIL_REASONS = {
  bad_key: '合言葉が合いません',
  bad_request: '項目の形が合いません',
  disabled: '自動メールを止めています',
  not_ready: '自動メールの設定が足りません',
  busy: '混み合っていました',
  send_failed: '送信の失敗',
  error: 'そのほかのエラー',
  bad_response: '応答が読めません。公開の設定を確かめてください',
  http: '応答の状態番号の異常',
};
const SENDER_LABELS = { alias: '設定した別名のアドレス', default: '自動メールを公開したアカウントのアドレス' };
export function seminarMailLines(result, test) {
  const notes = [];
  const details = [];
  const sender = result.sender ? `（送信元：${SENDER_LABELS[result.sender]}）` : '';
  if (result.state === 'sent') details.push(`申込メール：送信済み${sender}`);
  else if (result.state === 'test_sent') details.push(`申込メール：試験用のアドレスに送信済み${sender}`);
  else if (result.state === 'duplicate') notes.push('同じ方・同じ日の2回目の申込のため、メールは送っていません');
  else if (result.state === 'not_configured') notes.push('⚠ 申込メール未送信（自動メールの設定がありません）。手で参加URLを送ってください');
  else if (result.state === 'unknown') notes.push('⚠ 申込メールが送れたか不明（応答がありません）。自動メールを公開したアカウントの「送信済み」を確かめてから、無ければ手で送ってください');
  else notes.push(`⚠ 申込メール未送信（理由：${FAIL_REASONS[result.reason] ?? FAIL_REASONS.error}）。手で参加URLを送ってください`);
  if (result.warning === 'sheet') details.push('（名簿への追記に失敗。メールは送信済み）');
  if (test) notes.unshift('【テスト】');
  return { notes, details };
}

// 毎週セミナーの申込：申込メールを頼み、その結果を1行足して Slack に1通知らせる（CRM の受付窓口には送らない）。投げない
async function seminarNotify(id, formName, fields, page, test) {
  try {
    const sent = {};
    for (const [key, value] of Object.entries(fields)) if (!NOT_FORWARDED.has(key)) sent[key] = value;
    sent['form-name'] = formName;
    const result = await requestSeminarMail(
      { id, name: sent.name, email: sent.email, company: sent.office, date: sent.seminar_date, test },
      process.env, fetch, SEMINAR_MAIL_TIMEOUT_MS,
    );
    console.log('form-submit: セミナー申込のメール', result.state, test ? 'test' : 'production');
    const payload = { id, form_name: formName, created_at: new Date().toISOString(), data: { ...sent, referrer: page } };
    const message = buildNewLeadMessage(payload, seminarMailLines(result, test));
    if (message) await postToSlack(message, FORM_FALLBACK_SLACK_TIMEOUT_MS);
  } catch {
    console.error('form-submit: セミナー申込の知らせを送れませんでした');
  }
}

export default async (req, context) => {
  if (req.method !== 'POST') return reply(405, { Allow: 'POST' });
  // 決まりに合わない送信（別のサイトの Origin・Origin がない・回数が多い）でも、捨てない。via なしで Netlify に送り、前の作りと同じ道に乗せる（受付窓口には直接送らない）
  let refused = '';
  if (!sameOrigin(req)) refused = 'origin';
  if (!(req.headers.get('content-type') || '').toLowerCase().startsWith('application/x-www-form-urlencoded')) {
    console.error('form-submit: 読めない形の送信です（形式）');
    return failPage(415);
  }
  // 接続元が分からないときは、全員を1つに数えないよう、回数の制限をしない
  if (context && context.ip && rateLimited('form:' + context.ip, FORM_RATE_LIMIT, FORM_RATE_WINDOW_MS) && !refused) refused = 'rate';

  let raw;
  try {
    raw = await readLimited(req, FORM_MAX_BODY_BYTES);
  } catch {
    raw = null;
  }
  if (raw === null) {
    console.error('form-submit: 読めない形の送信です（大きすぎる・読めない）');
    return failPage(413);
  }

  const fields = {};
  let tooMany = false;
  for (const [key, value] of new URLSearchParams(raw)) {
    if (Object.hasOwn(fields, key)) continue; // 同じ名前が重なったら最初の値
    if (Object.keys(fields).length >= FORM_MAX_FIELDS) {
      tooMany = true;
      break;
    }
    fields[key] = value;
  }
  const formName = fields['form-name'];
  if (tooMany || typeof formName !== 'string' || !Object.hasOwn(THANKS, formName)) {
    console.error('form-submit: 読めない形の送信です（フォーム名・項目数）');
    return failPage(400);
  }

  // 毎週セミナーは、届いた時刻で参加希望日を確かめる（選択肢にない値は 400、締め切り後は案内のページ）
  if (SEMINAR_FORMS.has(formName)) {
    const checked = checkSeminarDate(fields.seminar_date, new Date());
    if (checked === 'invalid') {
      console.error('form-submit: 読めない形の送信です（参加希望日）');
      return failPage(400);
    }
    if (checked === 'closed') {
      console.error('form-submit: 締め切りを過ぎた回への申込です');
      return closedPage();
    }
  }

  const hpFilled = typeof fields['bot-field'] === 'string' && fields['bot-field'].trim() !== '';
  const robot = hpFilled && !HP_TOLERANT.has(formName);
  if (hpFilled && !robot) console.error('form-submit: 隠し欄に値がありますが、資料ページの PDF の入力なので送ります');
  const origin = new URL(req.url).origin;
  const work = async () => {
    if (robot) {
      console.error('form-submit: 迷惑対策の欄に値があるため、受付窓口には送りません');
      await recordToNetlify(origin, fields, true);
    } else if (RECORD_ONLY.has(formName)) {
      await recordToNetlify(origin, fields, !refused);
    } else if (refused) {
      console.error('form-submit: 決まりに合わない送信を、Netlify に送り直します', refused);
      await recordToNetlify(origin, fields, false);
    } else if (SEMINAR_FORMS.has(formName)) {
      // 本番のサイト以外（デプロイプレビュー・ローカル）からの申込は、テストとして試験用のアドレスに送ってもらう
      const test = context?.deploy?.context !== 'production';
      await Promise.allSettled([recordToNetlify(origin, fields, true), seminarNotify(randomUUID(), formName, fields, ourPage(req.headers.get('referer')), test)]);
    } else {
      await Promise.allSettled([recordToNetlify(origin, fields, true), notify(randomUUID(), formName, fields, ourPage(req.headers.get('referer')))]);
    }
  };

  // 毎週セミナーは、完了ページに参加日を渡す（確かめ済みの YYYY-MM-DD だけ）
  const thanks = SEMINAR_FORMS.has(formName) ? `${THANKS[formName]}?d=${fields.seminar_date}` : THANKS[formName];
  const response = thanks ? reply(303, { Location: thanks }) : reply(204);
  // お客様への返事を先に返し、知らせは返事のあとに続ける（context.waitUntil がなければ、返事の前に済ませる）
  if (context && typeof context.waitUntil === 'function') context.waitUntil(work());
  else await work();
  return response;
};

export const config = { path: '/api/form' };
