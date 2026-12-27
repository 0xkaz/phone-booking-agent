# Development and deployment

日本語: [deployment.ja.md](deployment.ja.md) · Back to the [README](../README.md)

## Keys

The keys come from two places:

| Name in the code | Kept in | For |
|---|---|---|
| `SHARED_SONIOX_API_KEY` | Secrets Store | The voice AI |
| `SHARED_GOOGLE_CLIENT_ID`, `SHARED_GOOGLE_CLIENT_SECRET` | Secrets Store | Login |
| `ADMIN_EMAILS` | Secrets Store | Who may open the admin screens: addresses with commas between them. Admins see every shop. |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Secret of this Worker | Connecting calendars |
| `VAPID_KEY` | Secret of this Worker | Signing notifications |

[Secrets Store](https://developers.cloudflare.com/secrets-store/) shares a key between Workers. `secrets_store_secrets` in `wrangler.jsonc` says which entry of which store each name stands for.

## Development

Requires Node.js 22 or later. Put this Worker's own secrets in `.dev.vars`, which Git ignores; any value will do for those you do not use:

```sh
GOOGLE_CLIENT_ID=...
GOOGLE_CLIENT_SECRET=...
VAPID_KEY=...
```

Shared keys have a local store of their own, which `wrangler dev` reads. Create each one that you use, with made-up values where possible:

```sh
npm install
npm test
npm run typecheck
npx wrangler d1 migrations apply DB --local
npx wrangler secrets-store secret create <store id> --name DEMO2027_ADMIN_EMAILS --scopes workers
npm run dev
```

`npm run dev` builds the admin screens and copies `public/` into `dist/`. Tests run in the Workers runtime against real Durable Object storage.

## Deployment

1. Create a store and its entries with `npx wrangler secrets-store secret create <store id> --name <name> --scopes workers --remote`, and put the id and names in `wrangler.jsonc`.
2. For login, create an OAuth client of type *Web application* in the [Google Cloud console](https://console.cloud.google.com/auth/clients), with the redirect URI `https://<host>/auth/callback`. Login asks only for `openid` and `email`. Such an app needs no review, and [anybody can sign in](https://support.google.com/cloud/answer/15549945) even while its publishing status is *Testing*.
3. Set the hostname under `routes` in `wrangler.jsonc`, then:

   ```sh
   npx wrangler d1 migrations apply DB --remote
   npx wrangler secret put GOOGLE_CLIENT_ID
   npx wrangler secret put GOOGLE_CLIENT_SECRET
   node scripts/vapid-key.mjs | npx wrangler secret put VAPID_KEY
   npx wrangler deploy
   ```

   `VAPID_KEY` signs notifications. Keep it: a new key ends every subscription. Set `PUBLIC_URL` in `wrangler.jsonc` to the address of the site.

4. To use the calendar sync, create a second OAuth client with the same redirect URI, best in a Google Cloud project of its own, because the consent screen and its review belong to the project. Its id and secret are `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`. Enable the [Google Calendar API](https://console.cloud.google.com/apis/library/calendar-json.googleapis.com) in that project. Connecting a calendar asks for access to events and the list of calendars. While the app is in *Testing*, only [listed test users](https://support.google.com/cloud/answer/15549945) can grant this, and the access ends after 7 days, so publish the app for lasting use. Until Google has verified it, a warning appears when connecting, and the number of users is limited.

A shop is a row in the D1 table `shops`: an id, a `call_token` of 20 to 64 letters, digits, `-` or `_`, and its first settings as JSON (`ShopConfig` in `src/booking/config.ts`). After that, settings are changed in the admin screens. `/try` leads to the call page of the shop named by `PUBLIC_SHOP` in `wrangler.jsonc`.

A setting that a shop does not have yet, because it was added later, is taken from the first settings.

Deploying disconnects calls in progress.
