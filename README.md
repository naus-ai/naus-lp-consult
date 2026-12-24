# naus-lp-consult

株式会社naus「AIコンサル(採用担当者向け)」のランディングページ。Netlifyで公開する。

- 中身は静的HTML1ファイル(`index.html`)+ 画像・アイコン(`assets/`)のみ。ビルド不要。
- 制作の経緯・意思決定ログは事業運営リポジトリ `naus-ai-ops` 側にある(このリポジトリには含めない)。
- 更新方法: `index.html` を直接編集して commit → push すれば、Netlifyが自動でビルド・公開する
  (GitHub連携後)。

## 短いURL（転送）
- `_redirects`（リポジトリ直下。Netlify の転送の決まり）：`/note` を、noteから来たと分かる目印つきの `/crm/?utm_source=note&utm_campaign=note_crm&utm_content=profile` へ 302 で転送する。noteのプロフィールに貼る短いURL `https://ai.naus.co.jp/note` 用
- 行き先の utm_campaign は CRM のキャンペーン「note(CRMの発信)」と同じ `note_crm`（小文字）。テスト：`netlify/notify/redirects.test.mjs`

## お打ち合わせの予約ページ（/meeting/）
- `meeting/index.html`：お打ち合わせ（45分・オンライン）の予約ページ。検索には出さない（noindex）。予約画面は無料相談と同じ `assets/booking/` を、ページの中にそのまま表示する
- 枠：45分・始まりは30分ごと・平日 10:00〜18:00（最後は 17:00〜17:45）。前後のあけ時間なし・24時間前で締め切り・60日先まで。値は `netlify/booking/config.mjs` の `KIND_SETTINGS.meeting`
- カレンダーは無料相談とは別。Netlify の環境変数で決める（どちらも「Production」と「Deploy Previews」に入れる。値はコードに置かない）
  - `MEETING_CALENDAR_ID`：予定を入れるカレンダー。Google の鍵（`GOOGLE_REFRESH_TOKEN`）のアカウントに「予定の変更」の権限で共有されていること
  - `MEETING_GUEST_EMAILS`：毎回一緒に招待する人（カンマ区切り）。この人の予定とも重ならない枠だけを出す
  - 空きは、この全員のカレンダーで見る。だれか1人でも空きが読めないときと、`MEETING_CALENDAR_ID` が無いときは、本番では予約画面を出さずメールを案内する（無料相談のカレンダーには入れない）
- 予定の題は「【naus】お打ち合わせ {組織名} {氏名}様」。CRM の受付窓口へは、無料相談の予約と同じ形（kind: booking）で、source を meeting にして送る。届かなかったときの Slack の見出しは「新しいお打ち合わせの予約」
- 予約画面が使えないときは、メール（info@naus.co.jp）を案内する（Google の予約ページには案内しない）

## 士業の事務所への営業の予約（/shigyo-yoyaku/ と /shigyo-app/ 以下）
- `shigyo-yoyaku/index.html`：メールに貼る予約ページ（1時間・オンライン。noindex）。`?d=k7mq` で、どの資料リンクの相手かを残す。資料ページ（`/shigyo-app/k7mq/`）に埋め込んだときは、パスの4文字を使う
- 種類（source・kind）は `shigyo_app`。枠：1時間・始まりは30分ごと・平日 10:00〜18:00・12/29〜1/3 は休み・24時間前で締め切り・60日先まで（`netlify/booking/config.mjs`）
- Netlify の環境変数（「Production」と「Deploy Previews」に入れる。値はコードに置かない）
  - `SHIGYO_APP_CALENDAR_ID`・`SHIGYO_APP_GUEST_EMAILS`：決まりは上の `MEETING_...` と同じ
  - `SHIGYO_APP_SLACK_MENTIONS`：CRM に届かなかったときの予備の知らせでメンションする人（Slack のメンバーIDのカンマ区切り）。ふだんの知らせのメンションは CRM の取り込み係が付ける
- `utm_campaign` は、いつも `shigyo_eigyo`（CRM のキャンペーン「士業向けの営業」と同じ値）で送る

## フォームの送信を Slack に知らせる
- `netlify/functions/submission-created.mjs`：資料請求・問い合わせのフォーム（通常 LP・士業 LP）が送信されたら、Slack の `#new-leads` に、フォームの項目すべて（取引先・取引先責任者・メール・電話・内容と、そのほかの項目）・受け付けた日時・送信したページを知らせる。IP アドレスとブラウザの種類は載せない
- Netlify が送信を確かめたあと、Netlify 自身の署名付きの合図でだけ動く（外からは呼べない）。Slack に送れなくても、フォームの送信は受け付け済み
- `netlify/functions/booking-create.mjs`：予約の画面で無料相談の予約が確定したら（Google カレンダーに予定ができたら）、同じ `#new-leads` に、何経由か・取引先・取引先責任者・メール・電話・予約の日時・受け付けた日時・内容・流入元・予約したページを知らせる。流入元は、フォームの隠し項目と同じ7つ（utm_source・utm_medium・utm_campaign・utm_content・utm_term・landing_page・referrer_host。`assets/source-fields/source-fields.js` がこのブラウザに30日間覚えたもの）を、予約の画面が一緒に送り、サーバーで形と長さを確かめてから「項目名：値」で載せる（合わないものは（未記入）。予約は止めない）。何経由か（資料請求のあと・問い合わせのあと など）とページは、予約したページの URL（この LP のページのときだけ）から決める。仮の予約や、入力の不備・枠が埋まっていたときは知らせない。Slack に送れなくても、予約の結果は変わらない。カレンダーの予定（お客様に招待が届く）には載せない
- 送り先の鍵は Netlify の環境変数 `SLACK_WEBHOOK_URL`（秘密）。Slack のアプリ「New Leads」の Incoming Webhook の URL。コードには置かない
- テスト（文の作り方・Slack への送り方・関数から知らせる流れ）：`node --test netlify/notify/*.test.mjs`

## 士業の事務所への営業の資料（/shigyo-app/ 以下）
- `shigyo-app/<符号>/index.html`：事務所ごとの資料ページ（noindex）。符号は4文字で、士業（税理士・社労士・行政書士）に合う資料が開く。事務所名や宛先は、このリポジトリに入れない
- ページは手で直さない。営業の作業フォルダにある `作る.py` が、資料の画像と符号の一覧から全部を作り直す
- `shigyo-app/keisoku.js`：見ていた時間・ページごとの秒数・止まったページを、符号と数字だけで Apps Script に送る（Cookie は使わない）。`ENDPOINT` が空のあいだは送らない。`?test=1` を付けて開くと記録しない
- 「資料ダウンロード」：事務所名・お名前・メールアドレスを入れると保存が始まる（`assets/pdf-form/pdf-form.js` の `shigyo`）。フォーム `shigyo-app-pdf` が `/api/form` から CRM と Slack に届き、Apps Script が記録と自動メールを受け持つ（協業の資料と同じ流れ）
- 動作確認用の符号：`tx01`（税理士）・`sr01`（社労士）・`gy01`（行政書士）・`k7mq`（税理士）
