// 毎週セミナーの申込者に、参加方法のメールを送ってもらう（Google Apps Script のウェブアプリを呼ぶ）。
// 送り先の URL と合言葉は、Netlify の環境変数 SEMINAR_MAIL_URL・SEMINAR_MAIL_KEY に置き、コードには置かない。
// 渡すのは、メールに使う項目だけ（申込ID・氏名・メール・会社名・参加日・テストかどうか）。電話と自由記述は渡さない。
// 投げない。結果の種類（state）を返す：
//   sent / test_sent / duplicate … ウェブアプリが受け付けた（本文の ok が true）
//   not_configured … 環境変数が無い・URL の形が違う（送っていない）
//   failed … ウェブアプリが断った・応答が読めない（reason に種類）
//   unknown … 時間切れ・通信できない（ウェブアプリ側では送れている場合がある）
// 記録に残すのは、結果の種類と状態の番号だけ（URL・合言葉・入力された値は残さない）
const GAS_PREFIX = 'https://script.google.com/macros/s/';
const OK_STATES = new Set(['sent', 'test_sent', 'duplicate']);
const SENDERS = new Set(['alias', 'default']);

export async function requestSeminarMail(item, env = process.env, fetchImpl = fetch, timeoutMs = 20000) {
  const url = env.SEMINAR_MAIL_URL ?? '';
  const key = env.SEMINAR_MAIL_KEY ?? '';
  // Apps Script のウェブアプリの URL のときだけ送る（設定の間違いで、ほかの送り先に個人の情報を送らないように）
  if (!url.startsWith(GAS_PREFIX) || !key) return { state: 'not_configured' };
  const body = JSON.stringify({
    key,
    id: item.id,
    name: item.name,
    email: item.email,
    company: item.company,
    date: item.date,
    test: item.test === true,
  });
  let res;
  try {
    // Apps Script の応答は、別の URL（script.googleusercontent.com）へ転送されて返るので、転送をたどる
    res = await fetchImpl(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
      redirect: 'follow',
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    console.error('seminar-mail: 応答がありません', error?.name ?? 'unknown');
    return { state: 'unknown' };
  }
  let data;
  try {
    data = JSON.parse(await res.text());
  } catch {
    console.error('seminar-mail: 応答が読めません', res.status);
    return { state: 'failed', reason: 'bad_response' };
  }
  if (!res.ok) {
    console.error('seminar-mail: 応答の状態番号が成功ではありません', res.status);
    return { state: 'failed', reason: 'http' };
  }
  if (data && data.ok === true && OK_STATES.has(data.status)) {
    const result = { state: data.status };
    if (data.warning === 'sheet') result.warning = 'sheet';
    if (SENDERS.has(data.sender)) result.sender = data.sender;
    return result;
  }
  const code = data && typeof data.code === 'string' && /^[a-z_]{1,30}$/.test(data.code) ? data.code : 'bad_response';
  console.error('seminar-mail: 送れませんでした', code);
  return { state: 'failed', reason: code };
}
