# phone-booking-agent

**An AI that answers a salon's phone, talks with the caller in Japanese, and puts the booking in the schedule.**

[Try it](https://phone-booking-agent.0xkaz.com) (sign in with Google, up to 3 calls a day) · [日本語](README.ja.md)

In a small shop, the phone rings while everyone's hands are full. This service takes the call instead. It finds a free time, reads the details back, and books, changes or cancels. When it cannot help, it takes a message so that the shop can call back.

For now, callers use a page in the browser. Connecting a real phone number is the next step.

| Sign in and call | Talk | The shop sees the result |
|---|---|---|
| ![Call page with the button to sign in with Google](docs/images/call-login.png) | ![Call page during a call](docs/images/call-talking.png) | ![Today's messages and bookings on a phone](docs/images/admin-phone.png) |

The shop, people and phone numbers in the pictures and examples are made up.

## What it does

- **Books, changes and cancels by voice.** The caller can interrupt or correct themselves, as with a person.
- **Shows the result.** When the call ends, the page says what was booked. The caller's upcoming bookings are listed there and can be cancelled.
- **Never double-books.** Ordinary code decides which times are free, not the AI. Simultaneous calls cannot take the same slot.
- **Fits how a salon works.** While one customer's color sets, the same stylist can take another.
- **Works with Google Calendar.** Bookings appear in each staff member's calendar, and other plans there close that time.
- **Answers common questions** from a list the shop writes, such as parking and payment.
- **Keeps the shop informed.** Every call has a transcript, and new bookings and messages can arrive as notifications.
- **Limits the cost.** There are caps on calls per person, calls per day and minutes per call.

## Example call

Calls are in Japanese. This one is translated, with what the program did in between:

| | |
|---|---|
| **AI** | Thank you for calling. This is the AI receptionist of Sample Salon. This conversation is kept as text. How can I help you? |
| **Caller** | I'd like to book a color. Is Tuesday morning free? |
| *Program* | *Looks for free times: 10:00, 14:00, ...* |
| **AI** | On Tuesday the 29th, 10:00 and 14:00 are free. Which would you like? |
| **Caller** | 10:00, please. Could I have Aoki? |
| *Program* | *Holds the time for 5 minutes* |
| **AI** | Yes, Aoki is free then. May I have your name and phone number? |
| **Caller** | Hanako Yamada, 090-0000-0001. |
| **AI** | Hanako Yamada, 0-9-0, 0-0-0-0, 0-0-0-1. A color with Aoki on Tuesday the 29th at 10:00. Shall I book it? |
| **Caller** | Yes, please. Oh, do you have parking? |
| *Program* | *Confirms the booking* |
| **AI** | You are booked. We have two parking spaces in front of the shop. |

## What the shop sees

**Schedule.** One column per staff member. Dashed boxes are waiting time, when another customer can be served.

![Schedule of a day by staff member](docs/images/admin-schedule.png)

**Call records.** Every call with its transcript and the booking or message that came out of it.

![List of calls and a transcript](docs/images/admin-calls.png)

<details>
<summary>More screens: today, questions and answers, usage log, settings</summary>

**Today.** Calls to return and the day's bookings.

![Messages and bookings of today](docs/images/admin-today.png)

**Questions and answers.** The AI answers from this list, and takes a message for anything that is not on it.

![Editor of questions and answers](docs/images/admin-questions.png)

**Usage log.** Who placed calls, when and for how long.

![Usage by account and by call](docs/images/admin-usage.png)

**Settings.** Opening hours, staff, menus, limits, notifications and calendars.

![Settings](docs/images/admin-settings.png)

</details>

## How it is built

It runs on Cloudflare Workers, in TypeScript. Soniox Omnio listens, thinks and speaks. The admin screens use React.

```mermaid
flowchart TB
  caller["Caller<br/>call page"] <-->|"voice"| conv
  owner["Shop<br/>admin screens"] <--> engine
  subgraph shop["Cloudflare: one Durable Object per shop"]
    conv["Conversation"] -->|"find, hold, confirm"| engine["Booking engine<br/>decides what is free"]
    engine --- db[("SQLite")]
  end
  conv <-->|"voice"| ai["Soniox Omnio<br/>listens, thinks, speaks"]
  engine <-->|"bookings, busy time"| calendar["Google Calendar"]
```

- Each shop has its own Durable Object, which handles one request at a time. That is what keeps simultaneous calls from taking the same slot.
- The AI can only ask the booking engine to look, hold, confirm, change or cancel. The engine checks the rules every time.
- Conversations are stored as text. Sound is not stored, and the API keys stay on the server.

[How it works](docs/design.md) covers calls, booking rules, calendar sync and limits in detail.

## Run it yourself

You need Node.js 22 or later. The tests need no accounts or keys:

```sh
npm install
npm test
```

[Development and deployment](docs/deployment.md) explains how to place calls locally and how to put it on your own Cloudflare account.

## License

[MIT](LICENSE)
