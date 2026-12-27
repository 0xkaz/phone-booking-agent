# Development and deployment

日本語: [deployment.ja.md](deployment.ja.md) · Back to the [README](../README.md)

## Development

Requires Node.js 22 or later. Put these in `.dev.vars`, which Git ignores; any value will do for those you do not use:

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

`npm run dev` builds the admin screens and copies `public/` into `dist/`. Tests run in the Workers runtime against real Durable Object storage.

## Deployment

1. Create an OAuth client of type *Web application* in the [Google Cloud console](https://console.cloud.google.com/auth/clients), with the redirect URI `https://<host>/auth/callback`. Login asks only for `openid` and `email`. Such an app needs no review, and [anybody can sign in](https://support.google.com/cloud/answer/15549945) even while its publishing status is *Testing*.
2. Set the hostname under `routes` in `wrangler.jsonc`, then:

   ```sh
   npx wrangler d1 migrations apply DB --remote
   npx wrangler secret put SONIOX_API_KEY
   npx wrangler secret put GOOGLE_CLIENT_ID
   npx wrangler secret put GOOGLE_CLIENT_SECRET
   node scripts/vapid-key.mjs | npx wrangler secret put VAPID_KEY
   npx wrangler deploy
   ```

   `VAPID_KEY` signs notifications. Keep it: a new key ends every subscription. Set `PUBLIC_URL` in `wrangler.jsonc` to the address of the site.

3. Register an admin, in lower case. Admins see every shop.

   ```sh
   npx wrangler d1 execute DB --remote --command "INSERT INTO admins (email) VALUES ('owner@example.com')"
   ```

4. To use the calendar sync, enable the [Google Calendar API](https://console.cloud.google.com/apis/library/calendar-json.googleapis.com) in the same project. Connecting a calendar asks for access to events and the list of calendars. While the app is in *Testing*, only [listed test users](https://support.google.com/cloud/answer/15549945) can grant this, and the access ends after 7 days, so publish the app for lasting use. Until Google has verified it, a warning appears when connecting, and the number of users is limited.

A shop is a row in the D1 table `shops`: an id, a `call_token` of 20 to 64 letters, digits, `-` or `_`, and its first settings as JSON (`ShopConfig` in `src/booking/config.ts`). After that, settings are changed in the admin screens. `/demo` leads to the call page of the shop named by `DEMO_SHOP` in `wrangler.jsonc`.

A setting that a shop does not have yet, because it was added later, is taken from the first settings.

Deploying disconnects calls in progress.
