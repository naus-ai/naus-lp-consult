// 予約の設定値(ここだけを書き換えれば、空き枠の出し方が変わる)。BOOKING は無料相談の値で、ほかの種類は KIND_SETTINGS で一部だけ変える
// 時刻はすべて日本時間(Asia/Tokyo)で考える
export const BOOKING = {
  timeZone: 'Asia/Tokyo',
  utcOffsetMinutes: 9 * 60, // 日本時間はUTC+9(夏時間なし)
  slotMinutes: 30,          // 1枠の長さ(分)
  stepMinutes: 30,          // 枠の刻み(分)
  dayStart: '10:00',        // 受付開始(最初の枠の開始時刻)
  dayEnd: '19:00',          // 受付終了(最後の枠はこの時刻に終わる=18:30〜19:00)
  weekdays: [1, 2, 3, 4, 5], // 受付する曜日(0=日 1=月 … 6=土)。祝日は別途除外
  bufferMinutes: 15,        // 既存の予定の前後に空ける時間(分)
  minLeadHours: 12,         // 枠の開始時刻の何時間前で締め切るか
  maxDaysAhead: 14,         // 今日から何日後の日付まで予約できるか
  // 祝日の判定に使う、Google公開の「日本の祝日」カレンダー
  holidayCalendarId: 'ja.japanese#holiday@group.v.calendar.google.com',
};

// 予約の種類ごとに、上の BOOKING から変える値。ここに無い種類・無い値は BOOKING のまま
//  meeting … お打ち合わせ（/meeting/ のページ）。45分・始まりは30分ごと・最後の枠は 17:00〜17:45。
//            前後のあけ時間なし・24時間前で締め切り・60日先まで。
//            calendar: 'meeting' … 無料相談とは別のカレンダーを使う（環境変数 MEETING_CALENDAR_ID・MEETING_GUEST_EMAILS。google.mjs の readEnv）
export const KIND_SETTINGS = {
  meeting: { slotMinutes: 45, stepMinutes: 30, dayEnd: '18:00', bufferMinutes: 0, minLeadHours: 24, maxDaysAhead: 60, calendar: 'meeting' },
  // shigyo_app … 士業の事務所への営業（資料 /shigyo-app/ と予約ページ /shigyo-yoyaku/）の無料相談。1時間・始まりは30分ごと・最後の枠は 17:00〜18:00。
  //              前後のあけ時間なし・24時間前で締め切り・60日先まで・年末年始は休み。カレンダーは専用（SHIGYO_APP_CALENDAR_ID・SHIGYO_APP_GUEST_EMAILS）
  shigyo_app: {
    slotMinutes: 60, stepMinutes: 30, dayEnd: '18:00', bufferMinutes: 0, minLeadHours: 24, maxDaysAhead: 60, calendar: 'shigyo_app',
    closedDays: ['12-29', '12-30', '12-31', '01-01', '01-02', '01-03'], // 毎年休む日（月-日）
  },
};

// 士業の事務所への営業の予約に付ける目印。CRM のキャンペーン「士業向けの営業」の utm_campaign と同じ値にする
export const SHIGYO_APP_CAMPAIGN = 'shigyo_eigyo';

// 予約できる先の日付(maxDaysAhead)だけを変えるページの区別。目印は予定の題と同じ(TITLE_VARIANTS の crm_doc = /crm/ 以下と /crm-doc/)。
// 通常のLPの無料相談(consult。空き枠の API では kind なし)のときだけ使う。ここにある値だけを受け付け、無ければ BOOKING のまま
export const DAYS_AHEAD_VARIANTS = {
  crm_doc: 45, // 今日から45日後(約1.5か月)まで
};

// 種類（予約の API が決める source）ごとの設定値。variant は上の DAYS_AHEAD_VARIANTS の目印
export function bookingConfig(kind, variant = '') {
  const cfg = Object.hasOwn(KIND_SETTINGS, kind) ? { ...BOOKING, ...KIND_SETTINGS[kind] } : BOOKING;
  const consult = kind === '' || kind === undefined || kind === 'consult';
  if (consult && typeof variant === 'string' && Object.hasOwn(DAYS_AHEAD_VARIANTS, variant)) {
    return { ...cfg, maxDaysAhead: DAYS_AHEAD_VARIANTS[variant] };
  }
  return cfg;
}

// LPごとの予定タイトル。{company}{name} に入力値が入る
export const TITLES = {
  consult: '【ゼロからAI Academy無料相談】{company} {name}様',
  shigyo: '【ゼロからAI Academy無料相談】{company} {name}様',
  meeting: '【naus】お打ち合わせ {company} {name}様',
  shigyo_app: '【naus】無料相談 {company} {name}様',
};

// 予定タイトルだけを変えるページの区別(通常のLPの予約=consult のときだけ使う。ここにある値だけを受け付け、無ければ上の TITLES のまま)。
// 予約の種類(source)・Slack の知らせ・CRM の受付には影響しない
export const TITLE_VARIANTS = {
  crm_doc: '【CRM無料相談】{company} {name}様',
};

// 題を TITLE_VARIANTS で変えた予約だけ、予定の説明欄の先頭に付ける1行(この後に空行を1つ入れる)
export const DESCRIPTION_INTROS = {
  crm_doc: 'CRM(顧客管理ツール)の切り替え・費用削減についての無料相談です。',
};

// 予定の説明欄で、会社名の項目名
export const COMPANY_LABELS = {
  consult: '会社名',
  shigyo: '事務所名',
  meeting: '組織名',
  shigyo_app: '事務所名',
};

// 予定の説明欄で、自由に書く欄の項目名（ここに無い種類は「相談内容」）
export const MESSAGE_LABELS = {
  meeting: 'お打ち合わせで話したいこと',
};

// 予約したページの区別。予定の説明欄の末尾に付ける目印(ここにある値だけを受け付ける。無ければ付けない)
export const ROUTE_MEMOS = {
  crm_seminar: '※メモ：CRMセミナー',
};
