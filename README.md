# Bronco

A personal organizer that installs on a phone's home screen as an app. I built it for someone who manages a busy household: kids' pickups and activities, appointments, groceries and travel. Everything lives in one place, and they can ask for things in plain language.

**Stack:** React 19 · TypeScript · Vite · Dexie (IndexedDB) · installable web app (PWA) · Vercel serverless functions · Upstash Redis and QStash · Web Push · iCloud CalDAV

## What it does

**Plain-language assistant, no AI bill.** A command reader that runs on the phone (`src/commands.ts`) turns sentences into actions, and holds a short back-and-forth when it needs more information:

```
She:    I need to pick up Max from soccer practice tomorrow at 6pm
Bronco: Before I add it: Pick up Ava from dance and Pick up Max from soccer
        practice are both at 6:00 PM. Add it anyway, or add it at a new time?
        [Add it anyway] [Don't add it] [Add at a new time]
```

- **Events, reminders and chores:** "dentist Friday 3pm", "remind me to call mom at 725", "water plants every week at 9am", "swim Friday 4-5pm".
- **It asks instead of guessing:** AM or PM when a time doesn't say; which event they mean when several match in the next two weeks; whether to save something that overlaps another event.
- **Timing relative to another event:** "be at his school 30 minutes before his appointment with the doctor" finds the appointment and adds the new event linked to it, so it moves when the appointment moves.
- **Moving and canceling:** "move soccer practice to 6:30pm", "cancel the dentist on Friday". It confirms before deleting.
- **It learns their habits:** usual times ("At 6:00 PM, like usual?"), then prep steps they add around appointments, and phrases it couldn't understand, listed in Settings so it can be taught. This memory stays on the phone.

**Schedule conflicts.** It flags overlaps, and gaps of 30 minutes or less between events, when they add something. It reminds them 48 and then 24 hours ahead until they move something or marks it fine (`src/conflicts.ts`).

**Calendar that syncs both ways with Apple Calendar** over iCloud CalDAV, including alarms and linked events (`src/caldav.ts`).

**Notifications that arrive with the app closed:**

- A 7:30 AM summary of the day's to-dos.
- Event and chore reminders, at the time they ask for or an hour before.
- Trip checklists, and grocery reminders based on their order history.

**Live flight tracking.** Flights on their calendar become trips. On flight day it shows gate, delay and multi-leg status (picking the leg that leaves from where they are), and alerts them when something changes (`api/flight.ts`, `api/_flightwatch.ts`).

**Groceries.** It imports order history from several stores, suggests what is about to run out, and builds an order with links to each store.

## How it works

```
Phone (React PWA)                         Vercel serverless (api/)
├─ IndexedDB: all her data (Dexie)        ├─ push.ts         stores upcoming reminders
├─ commands.ts: plain-language reader     ├─ push-send.ts    called by QStash at each reminder's time
├─ notify.ts: builds the reminder list ─► ├─ _flightwatch.ts looks up flights, alerts on changes
├─ conflicts.ts / anchors.ts / memory.ts  ├─ caldav.ts       forwards to iCloud only (Apple blocks
└─ service worker: offline, push display  │                  browsers from calling it directly)
                                          └─ _guard.ts       passcode check with lockout
```

- **Private by design.** Their data stays on the phone. The server only receives what it needs to deliver a notification, and deletes it once sent.
- **Reminders without a server that runs all day.** The phone sends its upcoming reminders whenever its data changes. Each is stored in Redis and handed to QStash, which calls back at that exact time to send a Web Push. A daily cron covers reminders more than a week away, past QStash's 7-day delay limit.
- **Free tiers only:** Vercel, Upstash and aviationstack. The assistant needs no AI key. Claude is an optional fallback for wording the command reader doesn't cover (`api/assistant.ts`).
- **Security:**
  - Every API route checks a passcode in constant time and locks an address out for an hour after 10 failures.
  - A strict Content Security Policy and security headers (`vercel.json`).
  - The iCloud proxy only forwards to `*.icloud.com`.

## Run it

```bash
npm install
npm run dev     # http://localhost:5173
```

Deploy with `npx vercel --prod`. Then, on the phone, open the URL and add it to the home screen: Share → Add to Home Screen on iPhone, or ⋮ → Install app on Android. Notifications and flight data need these environment variables in Vercel (all free tiers):

| Variable | For |
|---|---|
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` | Web Push signing (`npx web-push generate-vapid-keys`) |
| `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN` | Stored reminders |
| `QSTASH_TOKEN`, `QSTASH_CURRENT_SIGNING_KEY`, `QSTASH_NEXT_SIGNING_KEY` | Delivering reminders on time |
| `CRON_SECRET` | The daily cron |
| `AVIATIONSTACK_KEY` | Flight status |
| `ASSISTANT_PASSCODE` | Locks the API routes; enter the same value in the app's Settings |
| `ANTHROPIC_API_KEY` | Optional: Claude fallback for the assistant |

Type-check with `npx tsc --noEmit -p tsconfig.app.json`.

## Credits

App icon: the racehorse from [Twemoji](https://github.com/jdecked/twemoji) (© Twitter, Inc. and other contributors, [CC-BY 4.0](https://creativecommons.org/licenses/by/4.0/)), with a saddle cloth and background added.
