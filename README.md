# phone-booking-agent

An AI receptionist that books, changes and cancels appointments, and keeps Google Calendar in sync.

日本語: [README.ja.md](README.ja.md)

## Status

| Part | State |
|---|---|
| Slots and bookings: book, change, cancel, overlap | Done |
| Call page in the browser and the voice agent | Done |
| Google Calendar sync | Next |
| Owner screens and settings | Planned |
| Common questions and callbacks | Planned |
| Phone number entry point and call transfer | Planned |

## How a call works

1. The caller opens the shop's link, `/c/<token>`, and presses the call button (`public/call/`).
2. The Worker finds the shop by its token in D1 and passes the WebSocket to the shop's Durable Object.
3. The object opens a second WebSocket to Soniox Omnio, which listens, thinks and speaks. The API key stays on the server.
4. Omnio calls the booking tools in `src/call/tools.ts`, which run in the same object as the bookings.
5. What was said, the tool calls and how the call ended are stored as text. Sound is not stored.

The conversation (`src/call/session.ts`) does not know how the caller is connected. It talks to a `CallLine` (`src/call/line.ts`), which carries sound both ways, stops playback on interruption, starts and ends the call, and gives the caller's number if known. The browser is one line, `src/call/web-line.ts`; a phone network is added by writing another.

`maxCallMinutes` and `maxCallsPerDay` cap the cost, because Omnio is billed by the minute. When a call cannot be answered, the page shows the shop's phone number.

## How booking works

Each shop is one Durable Object (`src/shop.ts`) with its own SQLite database, so requests from simultaneous calls are applied one at a time. The rules are in `src/booking/engine.ts`. The conversation layer only relays what the customer asked for; it never decides whether a time is free.

- **Slots.** Working time is divided into 30-minute slots per staff member. A menu is a list of phases, each a number of slots.
- **Overlap.** A phase is `active` or `wait`. With `allowOverlap` on, another customer can be served during a `wait`. Two active phases never share a slot; a unique index enforces this as well.
- **Hold, then confirm.** `hold` reserves a slot while the details are read back and expires after `holdMinutes`. `confirm` checks hours and blocks again. Repeating either request does not create a second booking.
- **Change.** The move happens in one step. If the new time is taken, the old booking stays.
- **Matching a caller.** `lookup` needs the phone number, the name and the start time to all match. It does not say which was wrong and stops after three misses in a call. `change` and `cancel` need the booking id that only `confirm` and `lookup` return.
- **Names** are stored as katakana readings, because speech gives a sound and not a spelling.
- **Blocks** close time for one staff member or the whole shop. Calendar events will be stored as blocks.

Times in requests and results are on the shop's clock, such as `2027-01-12T10:00`.

## Development

Requires Node.js 22 or later. To place calls locally, put `SONIOX_API_KEY=...` in `.dev.vars`, which Git ignores.

```sh
npm install
npm test
npm run typecheck
npx wrangler d1 migrations apply DB --local
npm run dev
```

Tests run in the Workers runtime against real Durable Object storage. Shops, people and phone numbers in tests are sample data.

## Deployment

```sh
npx wrangler d1 migrations apply DB --remote
npx wrangler secret put SONIOX_API_KEY
npx wrangler deploy
```

The hostname is set under `routes` in `wrangler.jsonc`. Deploying disconnects calls in progress.

A shop is a row in the D1 table `shops`: an id, an unguessable `call_token` of 20 to 64 letters, digits, `-` or `_`, and its first settings as JSON (`ShopConfig` in `src/booking/config.ts`).
