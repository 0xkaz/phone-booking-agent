# phone-booking-agent

電話の予約・変更・取り消しを AI が受け、Google カレンダーと同期するサービスです。

English: [README.md](README.md)

## 進み具合

| 部分 | 状態 |
|---|---|
| 枠と予約（予約・変更・取り消し・重ね受け） | できた |
| ブラウザの通話ページと、話す AI | できた |
| Google カレンダーとの同期 | 次 |
| 店主の画面と設定 | 予定 |
| よくある質問と折り返し | 予定 |
| 電話番号の入口と、店への転送 | 予定 |

## 通話の仕組み

1. 客が店のリンク `/c/<token>` を開き、「電話をかける」を押します（`public/call/`）。
2. Worker が D1 で店を探し、WebSocket を店の Durable Object に渡します。
3. Durable Object が Soniox Omnio へもう 1 本 WebSocket をつなぎます。聞く・考える・話すは Omnio が受け持ちます。API の鍵はサーバーから出ません。
4. Omnio が `src/call/tools.ts` の予約の道具を呼びます。道具は、予約と同じ Durable Object の中で動きます。
5. 話した内容、道具の呼び出し、通話の終わり方を文字で保存します。音声は保存しません。

会話の部分（`src/call/session.ts`）は、客がどうつながっているかを知りません。相手は `CallLine`（`src/call/line.ts`）で、声の受け渡し、割り込みで再生を止めること、通話の始まりと終わり、相手の番号の 4 つを受け持ちます。ブラウザ用が `src/call/web-line.ts` です。電話網には、もう 1 つ書いてつなぎます。

Omnio は分単位の課金なので、`maxCallMinutes` と `maxCallsPerDay` で費用に上限をかけます。電話に出られないときは、店の電話番号を表示します。

## 予約の仕組み

1 つの店が 1 つの Durable Object（`src/shop.ts`）で、専用の SQLite を持ちます。同時に電話が来ても、依頼は 1 件ずつ処理します。決まりは `src/booking/engine.ts` にあります。会話の側は客の希望を伝えるだけで、空いているかどうかは判断しません。

- **枠**：担当者ごとの勤務時間を 30 分に分けます。メニューは、枠の数を持つ工程の並びです。
- **重ね受け**：工程は `active`（手がふさがる）か `wait`（待ち）です。`allowOverlap` を入れると、`wait` の間に別の客を受けられます。`active` どうしは重なりません。データベースの一意制約でも防ぎます。
- **仮押さえと確定**：`hold` は復唱の間だけ枠を押さえ、`holdMinutes` を過ぎると空きに戻ります。`confirm` は営業時間と休みをもう一度見ます。同じ依頼が 2 回来ても、予約は 1 件です。
- **変更**：1 回の処理で移します。新しい時間が埋まっていれば、元の予約が残ります。
- **本人の確認**：`lookup` は、電話番号・名前・開始日時がすべて合ったときだけ予約を返します。どれが違うかは言わず、1 通話で 3 回外れると止めます。`change` と `cancel` には、`confirm` と `lookup` だけが返す予約 ID が要ります。
- **名前**：声からは漢字が分からないので、カタカナの読みで持ちます。
- **ブロック**：担当者 1 人か店全体の時間を閉じます。カレンダーの予定もブロックとして入れます。

日時は店の時刻で、`2027-01-12T10:00` のように書きます。

## 開発

Node.js 22 以降が必要です。手元で通話するには、Git に入らない `.dev.vars` に `SONIOX_API_KEY=...` を書きます。

```sh
npm install
npm test
npm run typecheck
npx wrangler d1 migrations apply DB --local
npm run dev
```

テストは Workers の実行環境で、本物の Durable Object の保存領域を使って動きます。テストの店・人・電話番号は sample data（作り物）です。

## 公開

```sh
npx wrangler d1 migrations apply DB --remote
npx wrangler secret put SONIOX_API_KEY
npx wrangler deploy
```

ホスト名は `wrangler.jsonc` の `routes` にあります。公開し直すと、通話中の電話は切れます。

店は D1 の `shops` の 1 行です。ID、推測できない `call_token`（英数字・`-`・`_` で 20〜64 文字）、最初の設定の JSON（`src/booking/config.ts` の `ShopConfig`）を入れます。
