# phone-booking-agent

An AI receptionist that answers calls by voice, and books, changes and cancels appointments. What it cannot answer becomes a message for the shop to call back about.

日本語: [README.ja.md](README.ja.md)

| Call page: sign in | During a call | Admin on a phone |
|---|---|---|
| ![Call page with the button to sign in with Google](docs/images/call-login.png) | ![Call page during a call](docs/images/call-talking.png) | ![Today's messages and bookings on a phone](docs/images/admin-phone.png) |

Shops, people and phone numbers in the pictures and examples are sample data.

## Status

| Part | State |
|---|---|
| Slots and bookings: book, change, cancel, overlap | Done |
| Call page in the browser and the voice agent | Done |
| Admin screens and settings | Done |
| Common questions and callbacks | Done |
| Login, call limits and usage log | Done |
| Notifications of new bookings and messages | Done |
| Google Calendar sync, both ways | Done |
| Phone number entry point and call transfer | Planned |

## Architecture

```mermaid
flowchart LR
  caller["Caller<br/>call page in the browser"]
  owner["Shop<br/>admin screens"]
  phone["Phone network<br/>(planned)"]
  subgraph cf["Cloudflare"]
    worker["Worker<br/>routes, login"]
    d1[("D1<br/>shops, admins, sessions")]
    subgraph shop["Durable Object, one per shop"]
      session["Conversation<br/>and its limits"]
      engine["Booking engine<br/>decides what is free"]
      db[("SQLite<br/>bookings, calls, messages, settings")]
    end
  end
  omnio["Soniox Omnio<br/>listens, thinks, speaks"]
  google["Google login"]
  calendar["Google Calendar<br/>one per staff member"]

  caller <-->|"WebSocket: sound"| worker
  owner -->|HTTPS| worker
  worker -->|"OpenID Connect"| google
  worker --- d1
  worker <--> session
  worker -->|"admin API"| engine
  session <-->|"WebSocket: sound, tool calls"| omnio
  session -->|"booking tools"| engine
  engine --- db
  phone -.- worker
  engine <-->|"bookings, busy time"| calendar
```

- The AI only relays what the caller wants. The booking engine decides what is free, in code.
- A shop's bookings, calls and settings are in one Durable Object, so simultaneous calls cannot take the same slot.
- The API key stays on the server.

## Example call

The transcript the shop sees, with what the program did in between:

| | |
|---|---|
| AI | お電話ありがとうございます。サンプル美容室の AI 受付です。会話の内容は記録しています。ご用件をどうぞ。 |
| Caller | カラーの予約をしたいんですけど、火曜の午前中って空いてますか。 |
| AI | 29 日の火曜日ですね。お調べします。 |
| *Program* | *`find_openings`: 10:00, 14:00, ...* |
| AI | 10 時からと、14 時から空いております。どちらがよろしいですか。 |
| Caller | 10 時で。青木さんにお願いできますか。 |
| *Program* | *`hold_slot`: reserved for 5 minutes* |
| AI | 青木で、お取りできます。お名前とお電話番号をお願いします。 |
| Caller | ヤマダ ハナコです。090-0000-0001 です。 |
| AI | ヤマダ ハナコ様、0、9、0、0、0、0、0、0、0、0、1 番ですね。29 日火曜日の 10 時から、カラー、担当は青木です。こちらでお取りしてよろしいですか。 |
| Caller | はい、お願いします。あと、駐車場ってありますか。 |
| *Program* | *`confirm_booking`: booked* |
| AI | ご予約を承りました。駐車場は、店の前に 2 台分ございます。満車のときは、隣のコインパーキングをご利用ください。 |

## Admin screens

At `/admin/`, for Google accounts registered as admins (`admin/`, React).

**Schedule** (予約表). Dashed boxes are waiting time, when another customer can be served. Bookings can be added, moved and cancelled, and time can be closed.

![Schedule of a day by staff member](docs/images/admin-schedule.png)

**Call records** (通話の記録). Every call with its transcript, and the bookings and messages that came out of it.

![List of calls and a transcript](docs/images/admin-calls.png)

**Today** (今日). Calls to return and the day's bookings.

![Messages and bookings of today](docs/images/admin-today.png)

**Questions and answers** (質問と答え). The AI answers from this list, and takes a message for anything that is not on it.

![Editor of questions and answers](docs/images/admin-questions.png)

**Usage log** (利用ログ). Who placed calls, when and for how long.

![Usage by account and by call](docs/images/admin-usage.png)

**Settings** (設定). Opening hours, staff, menus and their phases, limits, notifications, and the Google calendar of each staff member.

![Settings](docs/images/admin-settings.png)

### Notifications

Each admin can turn on notifications per browser. When a call ends with a booking, a change, a cancellation or a message, the shop's Durable Object sends it by Web Push (`src/push.ts`), which also arrives while the admin screens are closed. On an iPhone, add the admin page to the Home Screen first.

## How a call works

1. The caller opens the shop's link, `/c/<token>`, signs in with Google and presses the call button (`public/call/`).
2. The Worker checks the login, finds the shop by its token in D1 and passes the WebSocket to the shop's Durable Object.
3. The object checks the limits and opens a second WebSocket to Soniox Omnio.
4. Omnio calls the tools in `src/call/tools.ts`, which run in the same object as the bookings.
5. What was said, the tool calls, the caller's Google account and how the call ended are stored as text. Sound is not stored.

The conversation (`src/call/session.ts`) does not know how the caller is connected. It talks to a `CallLine` (`src/call/line.ts`), which carries sound both ways, stops playback on interruption, starts and ends the call, and gives the caller's number if known. The browser is one line, `src/call/web-line.ts`; a phone network is added by writing another.

### Limits

Omnio is billed by the minute, so the server limits its use. All limits can be changed in the settings.

| Setting | Limits | Default |
|---|---|---|
| `maxCallsPerAccount` | Calls by one Google account in a day. Admins are not limited. | 3 |
| `maxCallsPerDay` | Calls to the shop in a day, by everybody | Set per shop |
| `maxCallMinutes` | Length of a call | Set per shop |

A day starts at midnight on the shop's clock. Calls that never reached Omnio do not count towards an account's limit. When a call cannot be answered, the page shows the shop's phone number.

## How booking works

Each shop is one Durable Object (`src/shop.ts`) with its own SQLite database, so requests from simultaneous calls are applied one at a time. The rules are in `src/booking/engine.ts`. The conversation layer only relays what the customer asked for; it never decides whether a time is free.

- **Slots.** Working time is divided into 30-minute slots per staff member. A menu is a list of phases, each a number of slots.
- **Overlap.** A phase is `active` or `wait`. With `allowOverlap` on, another customer can be served during a `wait`. Two active phases never share a slot; a unique index enforces this as well.
- **Hold, then confirm.** `hold` reserves a slot while the details are read back and expires after `holdMinutes`. `confirm` checks hours and blocks again. Repeating either request does not create a second booking.
- **Change.** The move happens in one step. If the new time is taken, the old booking stays.
- **Matching a caller.** `lookup` needs the phone number, the name and the start time to all match. It does not say which was wrong and stops after three misses in a call. `change` and `cancel` need the booking id that only `confirm` and `lookup` return.
- **Names** are stored as katakana readings, because speech gives a sound and not a spelling.
- **Blocks** close time for one staff member or the whole shop. Plans in a linked Google calendar are stored as blocks.

Times in requests and results are on the shop's clock, such as `2027-01-12T10:00`.

### Google Calendar

An admin connects a Google account in the settings and chooses a calendar for each staff member (`src/calendar/`).

- **Bookings to calendar.** A booking is written, moved or removed in the calendar right after it changes. The shop's database stays the source: an event moved or deleted by hand does not change the booking.
- **Calendar to bookings.** Other plans close that staff member's time. Plans marked *Free* are ignored. All-day events close the day only when marked *Busy*.
- **When.** The calendars are read every 5 minutes, and once more just before a slot is held, confirmed or changed. That last look takes 3 seconds at most. If Google does not answer in time, the previous reading counts.
- **Failures.** Bookings keep working without Google. What could not be written is tried again, and the settings show the problem.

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

## License

[MIT](LICENSE)
