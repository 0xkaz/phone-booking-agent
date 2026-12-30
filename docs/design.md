# How it works

日本語: [design.ja.md](design.ja.md) · Back to the [README](../README.md)

## Parts

```mermaid
flowchart LR
  caller["Caller<br/>call page in the browser"]
  owner["Shop<br/>admin screens"]
  phone["Phone network<br/>(planned)"]
  subgraph cf["Cloudflare"]
    worker["Worker<br/>routes, login"]
    d1[("D1<br/>shops, sessions")]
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

## How a call works

1. The caller opens the shop's link, `/c/<token>`, signs in with Google and presses the call button (`public/call/`).
2. The Worker checks the login, finds the shop by its token in D1 and passes the WebSocket to the shop's Durable Object.
3. The object checks the limits and opens a second WebSocket to Soniox Omnio.
4. Omnio calls the tools in `src/call/tools.ts`, which run in the same object as the bookings.
5. After each tool call the page is told what has come of the call, and shows it when the call ends.
6. What was said, the tool calls, the caller's Google account and how the call ended are stored as text. Sound is not stored.

The conversation (`src/call/session.ts`) does not know how the caller is connected. It talks to a `CallLine` (`src/call/line.ts`), which carries sound both ways, stops playback on interruption, starts and ends the call, and gives the caller's number if known. The browser is one line, `src/call/web-line.ts`; a phone network is added by writing another.

### Limits

Omnio is billed by the minute, so the server limits its use. All limits can be changed in the settings.

| Setting | Limits | Default |
|---|---|---|
| `maxCallsPerAccount` | Calls by one Google account in a day. Admins are not limited. | 3 |
| `maxCallsPerDay` | Calls to the shop in a day, by everybody | Set per shop |
| `maxCallMinutes` | Length of a call | Set per shop |

A day starts at midnight on the shop's clock. Calls that never reached Omnio do not count towards an account's limit. Calls refused at a limit are kept in the usage log, and count towards none. When a call cannot be answered, the page shows the shop's phone number, except for the public shop (`PUBLIC_SHOP`), which exists only for trying the service.

### A caller's own bookings

The call page lists the upcoming bookings made in calls with the signed-in Google account, and can cancel them. The shop gets the same notification as for a cancellation by phone. Bookings entered by the shop belong to no account, so they do not appear there.

## How booking works

Each shop is one Durable Object (`src/shop.ts`) with its own SQLite database, so requests from simultaneous calls are applied one at a time. The rules are in `src/booking/engine.ts`. The conversation layer only relays what the customer asked for; it never decides whether a time is free.

- **Slots.** Working time is divided into 30-minute slots per staff member. A menu is a list of phases, each a number of slots.
- **Overlap.** A phase is `active` or `wait`. With `allowOverlap` on, another customer can be served during a `wait`. Two active phases never share a slot; a unique index enforces this as well.
- **Hold, then confirm.** `hold` reserves a slot while the details are read back and expires after `holdMinutes`. `confirm` checks hours and blocks again. Repeating either request does not create a second booking.
- **Change.** The move happens in one step. If the new time is taken, the old booking stays.
- **The shop's own entries.** `minLeadMinutes` binds callers only. On the admin screens a visit can be entered in the slot that is running, and changed or cancelled until it ends. A refused time comes with the reason and the nearest openings.
- **New settings** never remove bookings. Before saving, the admin screens list the bookings that would be left on a closed day, outside working hours or without their staff member.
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

## Mail to customers

When a booking is made, moved or cancelled, by phone, on the call page or by the shop, the Google account it was made with gets one mail (`src/mail.ts`, [Cloudflare Email Service](https://developers.cloudflare.com/email-service/)). A call sends its mails when it ends, one per booking. Bookings entered by the shop have no address, and past ones are left out. A mail that fails is logged and not repeated; the booking stands.

## Notifications

Each admin can turn on notifications per browser. When a call ends with a booking, a change, a cancellation or a message, the shop's Durable Object sends it by Web Push (`src/push.ts`), which also arrives while the admin screens are closed. On an iPhone, add the admin page to the Home Screen first.
