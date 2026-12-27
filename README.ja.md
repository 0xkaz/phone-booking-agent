# phone-booking-agent

電話に AI が声で出て、予約・変更・取り消しを受けるサービスです。答えられない用件は、店が折り返す用件として残します。

English: [README.md](README.md)

| 通話ページ：ログイン | 通話中 | 管理画面（スマートフォン） |
|---|---|---|
| ![Google でログインするボタンのある通話ページ](docs/images/call-login.png) | ![通話中の通話ページ](docs/images/call-talking.png) | ![今日の折り返しと予約](docs/images/admin-phone.png) |

画像と例に出てくる店・人・電話番号は、sample data（作り物）です。

## 進み具合

| 部分 | 状態 |
|---|---|
| 枠と予約（予約・変更・取り消し・重ね受け） | できた |
| ブラウザの通話ページと、話す AI | できた |
| 管理画面と設定 | できた |
| よくある質問と折り返し | できた |
| ログイン、通話の上限、利用ログ | できた |
| 新しい予約と折り返しの通知 | できた |
| Google カレンダーとの同期（両方向） | できた |
| 電話番号の入口と、店への転送 | 予定 |

## 構成

```mermaid
flowchart LR
  caller["客<br/>ブラウザの通話ページ"]
  owner["店<br/>管理画面"]
  phone["電話網<br/>（予定）"]
  subgraph cf["Cloudflare"]
    worker["Worker<br/>振り分け・ログイン"]
    d1[("D1<br/>店・管理者・ログイン")]
    subgraph shop["Durable Object（店ごとに 1 つ）"]
      session["会話と、その上限"]
      engine["予約の処理<br/>空きを判断する"]
      db[("SQLite<br/>予約・通話・折り返し・設定")]
    end
  end
  omnio["Soniox Omnio<br/>聞く・考える・話す"]
  google["Google ログイン"]
  calendar["Google カレンダー<br/>担当者ごと"]

  caller <-->|"WebSocket：声"| worker
  owner -->|HTTPS| worker
  worker -->|"OpenID Connect"| google
  worker --- d1
  worker <--> session
  worker -->|"管理画面の API"| engine
  session <-->|"WebSocket：声と、道具の呼び出し"| omnio
  session -->|"予約の道具"| engine
  engine --- db
  phone -.- worker
  engine <-->|"予約、ふさがった時間"| calendar
```

- AI は客の希望を伝えるだけです。空いているかどうかは、予約の処理がプログラムで決めます。
- 1 つの店の予約・通話・設定は 1 つの Durable Object にあります。同時に電話が来ても、同じ枠は取れません。
- API の鍵はサーバーから出ません。

## 通話の例

店が見る書き起こしに、その間にプログラムがしたことを足したものです。

| | |
|---|---|
| AI | お電話ありがとうございます。サンプル美容室の AI 受付です。会話の内容は記録しています。ご用件をどうぞ。 |
| 客 | カラーの予約をしたいんですけど、火曜の午前中って空いてますか。 |
| AI | 29 日の火曜日ですね。お調べします。 |
| *処理* | *`find_openings`：10:00、14:00 ほか* |
| AI | 10 時からと、14 時から空いております。どちらがよろしいですか。 |
| 客 | 10 時で。青木さんにお願いできますか。 |
| *処理* | *`hold_slot`：5 分間の仮押さえ* |
| AI | 青木で、お取りできます。お名前とお電話番号をお願いします。 |
| 客 | ヤマダ ハナコです。090-0000-0001 です。 |
| AI | ヤマダ ハナコ様、0、9、0、0、0、0、0、0、0、0、1 番ですね。29 日火曜日の 10 時から、カラー、担当は青木です。こちらでお取りしてよろしいですか。 |
| 客 | はい、お願いします。あと、駐車場ってありますか。 |
| *処理* | *`confirm_booking`：予約が確定* |
| AI | ご予約を承りました。駐車場は、店の前に 2 台分ございます。満車のときは、隣のコインパーキングをご利用ください。 |

## 管理画面

`/admin/` にあります。管理者に登録した Google アカウントだけが使えます（`admin/`、React）。

**予約表**：点線の枠は待ち時間で、別の客を受けられます。予約を入れる・移す・取り消す、時間を閉じる操作ができます。

![担当者ごとの 1 日の予約表](docs/images/admin-schedule.png)

**通話の記録**：すべての通話の書き起こしと、そこから入った予約・折り返しを見られます。

![通話の一覧と書き起こし](docs/images/admin-calls.png)

**今日**：折り返す電話と、今日の予約です。

![今日の折り返しと予約](docs/images/admin-today.png)

**質問と答え**：AI はこの一覧から答えます。無いことを聞かれたら、折り返しの用件を残します。

![質問と答えの編集](docs/images/admin-questions.png)

**利用ログ**：だれが、いつ、どのくらい通話したかです。

![アカウントごと、通話ごとの利用](docs/images/admin-usage.png)

**設定**：営業時間、担当者、メニューと工程、上限、通知、担当者ごとの Google カレンダーを変えられます。

![設定](docs/images/admin-settings.png)

### 通知

管理者は、使うブラウザごとに通知を受け取れます。通話で予約・変更・取り消し・折り返しがあると、店の Durable Object が Web Push で送ります（`src/push.ts`）。管理画面を閉じていても届きます。iPhone では、先に管理画面をホーム画面に追加します。

## 通話の仕組み

1. 客が店のリンク `/c/<token>` を開き、Google でログインして「電話をかける」を押します（`public/call/`）。
2. Worker がログインを確かめ、D1 で店を探し、WebSocket を店の Durable Object に渡します。
3. Durable Object が回数の上限を確かめ、Soniox Omnio へもう 1 本 WebSocket をつなぎます。
4. Omnio が `src/call/tools.ts` の道具を呼びます。道具は、予約と同じ Durable Object の中で動きます。
5. 話した内容、道具の呼び出し、客の Google アカウント、通話の終わり方を文字で保存します。音声は保存しません。

会話の部分（`src/call/session.ts`）は、客がどうつながっているかを知りません。相手は `CallLine`（`src/call/line.ts`）で、声の受け渡し、割り込みで再生を止めること、通話の始まりと終わり、相手の番号の 4 つを受け持ちます。ブラウザ用が `src/call/web-line.ts` です。電話網には、もう 1 つ書いてつなぎます。

### 上限

Omnio は分単位の課金なので、サーバー側で使える量を抑えます。どれも設定で変えられます。

| 設定 | 抑えるもの | 初期値 |
|---|---|---|
| `maxCallsPerAccount` | 1 つの Google アカウントの、1 日の通話の回数。管理者は対象外 | 3 |
| `maxCallsPerDay` | 店全体の、1 日の通話の回数 | 店ごとに決める |
| `maxCallMinutes` | 1 通話の長さ（分） | 店ごとに決める |

1 日は、店の時刻の 0 時に始まります。Omnio につながらなかった通話は、アカウントの回数に数えません。電話に出られないときは、店の電話番号を表示します。

## 予約の仕組み

1 つの店が 1 つの Durable Object（`src/shop.ts`）で、専用の SQLite を持ちます。同時に電話が来ても、依頼は 1 件ずつ処理します。決まりは `src/booking/engine.ts` にあります。会話の側は客の希望を伝えるだけで、空いているかどうかは判断しません。

- **枠**：担当者ごとの勤務時間を 30 分に分けます。メニューは、枠の数を持つ工程の並びです。
- **重ね受け**：工程は `active`（手がふさがる）か `wait`（待ち）です。`allowOverlap` を入れると、`wait` の間に別の客を受けられます。`active` どうしは重なりません。データベースの一意制約でも防ぎます。
- **仮押さえと確定**：`hold` は復唱の間だけ枠を押さえ、`holdMinutes` を過ぎると空きに戻ります。`confirm` は営業時間と休みをもう一度見ます。同じ依頼が 2 回来ても、予約は 1 件です。
- **変更**：1 回の処理で移します。新しい時間が埋まっていれば、元の予約が残ります。
- **本人の確認**：`lookup` は、電話番号・名前・開始日時がすべて合ったときだけ予約を返します。どれが違うかは言わず、1 通話で 3 回外れると止めます。`change` と `cancel` には、`confirm` と `lookup` だけが返す予約 ID が要ります。
- **名前**：声からは漢字が分からないので、カタカナの読みで持ちます。
- **ブロック**：担当者 1 人か店全体の時間を閉じます。つないだ Google カレンダーの予定も、ブロックとして入れます。

日時は店の時刻で、`2027-01-12T10:00` のように書きます。

### Google カレンダー

管理者が、設定で Google アカウントをつなぎ、担当者ごとにカレンダーを選びます（`src/calendar/`）。

- **予約からカレンダーへ**：予約が入る・変わる・取り消されると、すぐカレンダーに写します。正しい予約は店のデータベースが持ちます。カレンダーで予約を動かしたり消したりしても、予約は変わりません。
- **カレンダーから予約へ**：ほかの予定がある時間は、その担当者の枠を閉じます。「予定なし」の予定は読みません。終日の予定は「予定あり」のときだけ、その日を閉じます。
- **読む時**：5 分ごとと、枠の仮押さえ・確定・変更の直前に読みます。直前の確認は 3 秒までです。Google の返事が間に合わなければ、前に読んだ内容で決めます。
- **失敗したとき**：Google が止まっていても、予約は受けられます。書けなかった予約はあとでやり直し、設定の画面に問題を表示します。

## 開発

Node.js 22 以降が必要です。Git に入らない `.dev.vars` に次を書きます。使わないものは、何か適当な値で構いません。

```sh
SONIOX_API_KEY=...
GOOGLE_CLIENT_ID=...
GOOGLE_CLIENT_SECRET=...
VAPID_KEY=...
```

```sh
npm install
npm test
npm run typecheck
npx wrangler d1 migrations apply DB --local
npm run dev
```

`npm run dev` は、管理画面をビルドし、`public/` を `dist/` に写します。テストは Workers の実行環境で、本物の Durable Object の保存領域を使って動きます。

## 公開

1. [Google Cloud コンソール](https://console.cloud.google.com/auth/clients)で、種類が「ウェブ アプリケーション」の OAuth クライアントを作ります。リダイレクト URI は `https://<ホスト名>/auth/callback` です。ログインで求める権限は `openid` と `email` だけです。この場合は審査が要らず、公開ステータスが「テスト中」でも[だれでもログインできます](https://support.google.com/cloud/answer/15549945)。
2. `wrangler.jsonc` の `routes` にホスト名を書き、次を実行します。

   ```sh
   npx wrangler d1 migrations apply DB --remote
   npx wrangler secret put SONIOX_API_KEY
   npx wrangler secret put GOOGLE_CLIENT_ID
   npx wrangler secret put GOOGLE_CLIENT_SECRET
   node scripts/vapid-key.mjs | npx wrangler secret put VAPID_KEY
   npx wrangler deploy
   ```

   `VAPID_KEY` は通知の署名に使います。鍵を変えると、通知の登録がすべて無効になります。`wrangler.jsonc` の `PUBLIC_URL` には、サイトのアドレスを書きます。

3. 管理者を小文字で登録します。管理者は、すべての店を見られます。

   ```sh
   npx wrangler d1 execute DB --remote --command "INSERT INTO admins (email) VALUES ('owner@example.com')"
   ```

4. カレンダーの同期を使うには、同じプロジェクトで [Google Calendar API](https://console.cloud.google.com/apis/library/calendar-json.googleapis.com) を有効にします。カレンダーをつなぐときは、予定とカレンダーの一覧の権限を求めます。公開ステータスが「テスト中」の間は、[登録したテストユーザー](https://support.google.com/cloud/answer/15549945)だけがつなげて、7 日で切れます。続けて使うには、アプリを公開します。Google の確認が済むまでは、つなぐときに警告が出て、使える人数にも上限があります。

店は D1 の `shops` の 1 行です。ID、`call_token`（英数字・`-`・`_` で 20〜64 文字）、最初の設定の JSON（`src/booking/config.ts` の `ShopConfig`）を入れます。その後の設定は、管理画面で変えます。`/demo` は、`wrangler.jsonc` の `DEMO_SHOP` に書いた店の通話ページへ移ります。

あとから増えた設定で、店がまだ持っていないものは、最初の設定から取ります。

公開し直すと、通話中の電話は切れます。

## ライセンス

[MIT](LICENSE)
