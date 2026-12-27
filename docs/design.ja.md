# 仕組み

English: [design.md](design.md) ・ [README](../README.ja.md) に戻る

## 全体の構成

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

## 通知

管理者は、使うブラウザごとに通知を受け取れます。通話で予約・変更・取り消し・折り返しがあると、店の Durable Object が Web Push で送ります（`src/push.ts`）。管理画面を閉じていても届きます。iPhone では、先に管理画面をホーム画面に追加します。
