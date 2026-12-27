# 開発と公開

English: [deployment.md](deployment.md) ・ [README](../README.ja.md) に戻る

## 鍵

鍵の置き場所は 2 つあります。

| コードでの名前 | 置き場所 | 使い道 |
|---|---|---|
| `SHARED_SONIOX_API_KEY` | Secrets Store | 音声 AI |
| `SHARED_GOOGLE_CLIENT_ID`、`SHARED_GOOGLE_CLIENT_SECRET` | Secrets Store | ログイン |
| `ADMIN_EMAILS` | Secrets Store | 管理画面を開ける人のメールアドレス。コンマで区切ります。管理者は、すべての店を見られます |
| `GOOGLE_CLIENT_ID`、`GOOGLE_CLIENT_SECRET` | この Worker の secret | カレンダーの接続 |
| `VAPID_KEY` | この Worker の secret | 通知の署名 |

[Secrets Store](https://developers.cloudflare.com/secrets-store/) は、1 つの鍵を複数の Worker で使うための場所です。どの store のどの名前を使うかは、`wrangler.jsonc` の `secrets_store_secrets` に書きます。

## 開発

Node.js 22 以降が必要です。Git に入らない `.dev.vars` に、この Worker の secret を書きます。使わないものは、何か適当な値で構いません。

```sh
GOOGLE_CLIENT_ID=...
GOOGLE_CLIENT_SECRET=...
VAPID_KEY=...
```

共通の鍵には、`wrangler dev` が読む手元用の store があります。使うものだけを、なるべく作り物の値で入れます。

```sh
npm install
npm test
npm run typecheck
npx wrangler d1 migrations apply DB --local
npx wrangler secrets-store secret create <store id> --name DEMO2027_ADMIN_EMAILS --scopes workers
npm run dev
```

`npm run dev` は、管理画面をビルドし、`public/` を `dist/` に写します。テストは Workers の実行環境で、本物の Durable Object の保存領域を使って動きます。

## 公開

1. store と中身を `npx wrangler secrets-store secret create <store の ID> --name <名前> --scopes workers --remote` で作り、ID と名前を `wrangler.jsonc` に書きます。
2. ログイン用に、[Google Cloud コンソール](https://console.cloud.google.com/auth/clients)で、種類が「ウェブ アプリケーション」の OAuth クライアントを作ります。リダイレクト URI は `https://<ホスト名>/auth/callback` です。ログインで求める権限は `openid` と `email` だけです。この場合は審査が要らず、公開ステータスが「テスト中」でも[だれでもログインできます](https://support.google.com/cloud/answer/15549945)。
3. `wrangler.jsonc` の `routes` にホスト名を書き、次を実行します。

   ```sh
   npx wrangler d1 migrations apply DB --remote
   npx wrangler secret put GOOGLE_CLIENT_ID
   npx wrangler secret put GOOGLE_CLIENT_SECRET
   node scripts/vapid-key.mjs | npx wrangler secret put VAPID_KEY
   npx wrangler deploy
   ```

   `VAPID_KEY` は通知の署名に使います。鍵を変えると、通知の登録がすべて無効になります。`wrangler.jsonc` の `PUBLIC_URL` には、サイトのアドレスを書きます。

4. カレンダーの同期を使うには、同じリダイレクト URI で、OAuth クライアントをもう 1 つ作ります。同意画面と審査はプロジェクトごとなので、別の Google Cloud プロジェクトに分けるのがおすすめです。その ID とシークレットが `GOOGLE_CLIENT_ID` と `GOOGLE_CLIENT_SECRET` です。そのプロジェクトで [Google Calendar API](https://console.cloud.google.com/apis/library/calendar-json.googleapis.com) を有効にします。カレンダーをつなぐときは、予定とカレンダーの一覧の権限を求めます。公開ステータスが「テスト中」の間は、[登録したテストユーザー](https://support.google.com/cloud/answer/15549945)だけがつなげて、7 日で切れます。続けて使うには、アプリを公開します。Google の確認が済むまでは、つなぐときに警告が出て、使える人数にも上限があります。

店は D1 の `shops` の 1 行です。ID、`call_token`（英数字・`-`・`_` で 20〜64 文字）、最初の設定の JSON（`src/booking/config.ts` の `ShopConfig`）を入れます。その後の設定は、管理画面で変えます。`/try` は、`wrangler.jsonc` の `PUBLIC_SHOP` に書いた店の通話ページへ移ります。

あとから増えた設定で、店がまだ持っていないものは、最初の設定から取ります。

公開し直すと、通話中の電話は切れます。
