# phone-booking-agent

An AI receptionist that books, changes and cancels appointments, and keeps Google Calendar in sync.

日本語: [README.ja.md](README.ja.md)

## Status

| Part | State |
|---|---|
| Slots and bookings: book, change, cancel, overlap | Done |
| Call page in the browser and the voice agent | Next |
| Google Calendar sync | Planned |
| Owner screens and settings | Planned |
| Common questions and callbacks | Planned |
| Phone number entry point and call transfer | Planned |

Nothing is served over HTTP yet.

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

Requires Node.js 22 or later.

```sh
npm install
npm test
npm run typecheck
```

Tests run in the Workers runtime against real Durable Object storage. Shops, people and phone numbers in tests are sample data.

The production hostname is set under `routes` in `wrangler.jsonc`.
