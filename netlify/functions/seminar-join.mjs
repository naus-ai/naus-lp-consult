// 毎週セミナーの申込完了ページが、参加URLと「Googleカレンダーに追加」のリンクを受け取る口：GET /api/seminar-join?d=YYYY-MM-DD
// 参加URLは公開のリポジトリに置かず、Netlify の環境変数 SEMINAR_JOIN_URL（Google Meet の URL）から返す。
// d が開催日（火・水・木で、祝日・年末年始のお休みでない日）のときだけ返す。環境変数が無い・Meet の URL でない・d が違うときは 404（URL は返さない）。
// 返事は保存させず（no-store）、検索にも出さない（noindex）。記録に URL・日付は残さない
import { isSeminarDay } from '../seminar/schedule.mjs';
import { calendarUrl } from '../seminar/calendar.mjs';

const MEET_PREFIX = 'https://meet.google.com/';
const HEADERS = { 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' };

function notFound() {
  return new Response(null, { status: 404, headers: HEADERS });
}

export default async (req) => {
  if (req.method !== 'GET') return new Response(null, { status: 405, headers: { ...HEADERS, Allow: 'GET' } });
  const d = new URL(req.url).searchParams.get('d') ?? '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || !isSeminarDay(d)) return notFound();
  const url = (process.env.SEMINAR_JOIN_URL ?? '').trim();
  if (!url.startsWith(MEET_PREFIX) || /\s/.test(url)) {
    console.error('seminar-join: SEMINAR_JOIN_URL が未設定か、Google Meet の URL ではありません');
    return notFound();
  }
  return new Response(JSON.stringify({ url, calendar: calendarUrl(d, url) }), {
    status: 200,
    headers: { ...HEADERS, 'Content-Type': 'application/json; charset=utf-8' },
  });
};

export const config = { path: '/api/seminar-join' };
