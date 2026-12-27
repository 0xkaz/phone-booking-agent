# 開発と公開

English: [deployment.md](deployment.md) ・ [README](../README.ja.md) に戻る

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
