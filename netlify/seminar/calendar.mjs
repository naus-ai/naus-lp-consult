// 毎週セミナーの「Googleカレンダーに追加」のリンクを作る（申込完了ページ用。seminar-join が返す）。
// 題名・日時の組み立ては、申込メール（Apps Script）の calendarUrl_ と同じ。説明欄は参加URLだけ
// 時刻は 12:00〜12:30（日本時間）。日本時間は世界標準時の +9時間（夏時間なし）
export const EVENT_TITLE = 'CRM構築ご紹介セミナー/ゼロからAI Academy';

function stamp(date) {
  const p = (n) => String(n).padStart(2, '0');
  return `${date.getUTCFullYear()}${p(date.getUTCMonth() + 1)}${p(date.getUTCDate())}T${p(date.getUTCHours())}${p(date.getUTCMinutes())}${p(date.getUTCSeconds())}Z`;
}

// ymd：'YYYY-MM-DD'（確かめ済みの開催日）。meetUrl：参加URL
export function calendarUrl(ymd, meetUrl) {
  const [y, mo, d] = ymd.split('-').map(Number);
  const start = new Date(Date.UTC(y, mo - 1, d, 12, 0) - 9 * 60 * 60 * 1000);
  const end = new Date(start.getTime() + 30 * 60 * 1000);
  return 'https://calendar.google.com/calendar/render?action=TEMPLATE' +
    `&text=${encodeURIComponent(EVENT_TITLE)}` +
    `&dates=${stamp(start)}/${stamp(end)}` +
    `&details=${encodeURIComponent(`参加URL: ${meetUrl}`)}` +
    `&location=${encodeURIComponent(meetUrl)}` +
    '&ctz=Asia/Tokyo';
}
