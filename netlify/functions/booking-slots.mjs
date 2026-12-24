// 空き枠取得API: GET /api/booking/slots（お打ち合わせは GET /api/booking/slots?kind=meeting）
// 担当者カレンダーの埋まり状況と祝日から、予約できる枠を計算して返す。
// 枠の長さ・刻み・受付時間は、予約の種類ごとの設定（booking/config.mjs の bookingConfig）で決める。
// kind は決まった値（meeting・shigyo_app）だけを受け付け、それ以外や無いときは無料相談の枠を返す
import { decideMode, json, rateLimited, availableSlots, BOOKING } from '../booking/common.mjs';
import { bookingConfig } from '../booking/config.mjs';
import { toIso } from '../booking/slots.mjs';

const KINDS = ['meeting', 'shigyo_app'];

export default async (req, context) => {
  if (req.method !== 'GET') return json(405, { error: 'method_not_allowed' });
  if (rateLimited('slots:' + ((context && context.ip) || ''), 60, 60 * 1000)) return json(429, { error: 'rate_limited' });

  let kind = '';
  let variant = '';
  try {
    const params = new URL(req.url).searchParams;
    const asked = params.get('kind');
    if (KINDS.includes(asked)) kind = asked;
    // 予約できる先の日付だけを変えるページの目印(?variant=crm_doc。知らない値は bookingConfig が無視する)
    variant = params.get('variant') || '';
  } catch {
    kind = '';
    variant = '';
  }
  const cfg = bookingConfig(kind, variant);

  // 見るカレンダーは種類ごとに違う（お打ち合わせは無料相談とは別のカレンダー）
  const m = decideMode(context, process.env, cfg.calendar);
  if (m.mode === 'unavailable') return json(503, { error: 'unavailable' });

  try {
    const slots = await availableSlots(m, Date.now(), cfg);
    return json(200, {
      mock: m.mode === 'mock',
      timeZone: BOOKING.timeZone,
      slots: slots.map((s) => ({ start: toIso(s.start), end: toIso(s.end) })),
    });
  } catch (err) {
    // 個人情報は記録しない(エラーの種類だけ)
    console.error('booking-slots failed:', err && err.message, err && err.status, (err && err.reason) || '');
    return json(503, { error: 'unavailable' });
  }
};

export const config = { path: '/api/booking/slots' };
