# TaskAtHand Backend

Node.js/Express REST API backend for the TaskAtHand application, backed by MongoDB. Organises tasks into user-defined **Headers** with priority ordering, optional Expected Completion Dates (ECD), and a daily cron job for automated task maintenance.

## Features

- **Headers & Tasks** — two-collection data model with automatic, contiguous priority management
- **Events** — reusable task bundles (e.g. "Burger Night" with its shopping list); clients schedule them as dated tasks under a header named after the event (reused if it exists, created otherwise)
- **Life Events** — annually recurring dates (e.g. "Wife's birthday" on 7/3); every year on the day, the nightly cron adds a linked one-time task to the todo under an "Events" header (reused case-insensitively, created otherwise), and when the done task is cleaned up the event is marked done — never deleted — so it fires again next year
- **Affirmations** — single short lines the user reads daily (e.g. "Thank you blessing"); completely independent of tasks and headers
- **Calls** — people the user must call biweekly or monthly (e.g. "Grandma"); completely independent of tasks and headers, with the "called" checkmark auto-reset by the cron at each period boundary (the 15th and the last day of the month)
- **Vacation** — periods the user booked off (`{ startDate, endDate }`, both inclusive, no overlaps, bookable in advance and editable after the fact). Vacation is a **lens on the history, not a pause button**: every cron step runs unchanged and anything ticked off while away still counts, but a scheduled day that passed on holiday is read as *paused* rather than missed — out of completion rates, `missedByDow` and per-header misses, with slippage and call periods each getting their own rule. **Streaks restart on return rather than spanning the break.** While away the stats freeze at the day before departure and the AI report is skipped entirely; the first report back opens with "returned from an N-day break" and a restart plan
- **Journal** — one page per day (`/journal/:date`) with two pointer lists (habits and "Achieved Today") and free-form notes, written by hand. Lines carry inline `**bold**` / `__underline__` / `~~strike~~` markers, and up to two leading tabs nest a line under the one above (shown as "1." then "a." by the clients). **Habits ticked done are captured** on the day's page (the client sends its local `journalDate` with `done: true`): repeating tasks and "One Step At A Time" habits become habit lines. Everything else arrives as a summary: at the start of the nightly cron the day's Insights Journal write-up is added to "Achieved Today", below your own lines, never changing or repeating them (pages saved before that change show their old short/long/unsorted lines folded into it). Nothing written carries between days, and a page left empty is deleted
- **On-call** — on-call shifts (`{ date, start, end, endDate, type }`, local `HH:mm` times, `type` `primary` (default) or `secondary`). **Recorded separately and never affects tasks** — nothing in the cron, archive, stats or insights reads it. With an `endDate` a shift is one continuous shift across days (Fri 18:00 → Mon 09:00); without one (older shifts) an end at or before the start runs past midnight. Shifts may not overlap. Cron step 12 deletes shifts that ended before yesterday (by `endDate`, else `date`), so only upcoming and running shifts are kept
- **Goals** — long-term aims (e.g. "Improve Health") broken into small steps/habits, each `pending` (backlog/paused) or `under_progress` (a lifelong habit) with the weekdays it runs on (`days`, default all seven); clients start one step at a time as a recurring task on those days under a header named "One Step At A Time" (reused if it exists, created otherwise) and keep the two views in sync client-side. Because the nightly archive only records a result on scheduled days, the habit's streak counts only the days the step is set to
- **Habit make-ups** — skipped a habit day? Cover it with an extra session before the next scheduled day (`POST /tasks/:id/makeup`) and the streak survives. Only the latest missed day can be covered, never a vacation day and never two misses in a row; the covered day still counts as a miss in completion rates
- **Projects** — long-term projects (e.g. "Automated Stock Market") broken into ordered tasks, with header-style priority ordering, a done/undone barrier inside each project and dated steps ranked above undated ones; giving a task a date mirrors it into the todo under the project's own header (created via `POST /headers` with a `projectId`), and the cron marks the project task done when it deletes the completed todo task — done steps are retained in the project
- **Server-owned header ordering** — headers linked to a project (`projectId`) are kept in the projects' priority order as one contiguous block, re-applied atomically on header create, project move/rename/delete and nightly by the cron; clients never reorder them
- **ECD system** — four ECD types (`date`, `day_of_week`, `day_of_month`, `day_of_year`) with full validation
- **Daily cron job** — archives yesterday's outcomes, auto-resets recurring tasks, cleans up expired ones, re-sorts by upcoming ECD, refreshes the stats snapshot, and generates the AI report (once per day) (all in UTC)
- **Task archive** — append-only `TaskArchive` event log: habit hit/miss results and completed-task history (with planned vs. done dates). Deleting a task and changing a task's date are ordinary planning: neither is recorded, and neither ever counts in the stats or the AI report.
- **Bounded insight history** — the report is daily, so cron step 11 keeps only the newest `INSIGHT_RETENTION_COUNT` (default 100) stored reports: past that they are unreachable anyway, since `GET /insights/history` caps at 100. No roll-up needed — the numbers behind a report live on in the archive
- **Bounded archive with permanent roll-ups** — cron step 10 folds raw events older than `ARCHIVE_RETENTION_DAYS` (default 30) into `ArchiveSummary`, one document per calendar month kept forever, then deletes them. The collection stops growing without bound while long-term monthly trends survive; read them at `GET /archive/summary`
- **Nightly stats snapshot** — cron step 9 recomputes habit streaks, completion rates, on-time counts and call results from the archive **every night with no AI involved** (no API key required, not affected by `skipInsights`) and stores them in `InsightStats`, readable at `GET /insights/stats/latest`. Streaks stay current daily; the coaching narrative is refreshed daily
- **AI insights** — daily coaching report (habits on track/slipping, procrastination flags, call reminders, suggestions) generated via the Google Gemini API (`gemini-3.7-flash` by default) and stored in the `Insights` collection. The cron calls the API **once per UTC day**; a second run the same day skips. `POST /insights/generate` bypasses the gate but consumes that day's run — the one gate it does *not* bypass is vacation, which suppresses reports entirely (409) until the user is home. Tasks finished on or before their planned date count as on time, never as slippage
- **Insights Journal** — `GET /insights/journal` lists what got done on a day (one-time tasks, habits left out) grouped by header/project in the user's time zone; `POST /insights/journal` has Gemini write it up as a few plain-language lines per group and stores it in `DaySummaries`. Asking for it never touches the journal page; the nightly cron adds it there
- **AI task wording** — `POST /tasks/suggest` turns a rough description into a task name and notes for the clients' Add task form. It only uses what was said, writes "tomorrow" as a date, and stores nothing. Same Gemini key and models as the Insights Journal
- **Restart** — `POST /restart { "confirm": true }` begins every current streak again from today and **deletes nothing**: beads, best streaks, totals, counts, reports and the Journal stay. `GET /restart` returns the latest so clients can show "Restarted from …"
- **All-time totals** — `GET /insights/alltime` and each habit's `beads` / `bestStreak` never go back to zero, not even for days an old restart erased (those are read from the Journal)
- **Counts** — a day's total and a ten-minute average, kept apart; only the averages are averaged, and a day without one is unknown, not zero
- **Dream Board** — pictures go straight from the client to ImageKit and back; the server signs uploads and keeps captions, goals and order
- **Shared utility layer** — the rules the API repeats (undone-first/done-last ordering, contiguous `0..n-1` priorities, partial-update validation, the log-then-400/404/500 response contract, UTC calendar maths) live once in `src/utils/` and two model base classes instead of once per resource. Documented in [`wiki/`](wiki/Home.md)
- **Swagger UI** — interactive API docs served at `/api-docs`
- **Test isolation** — dedicated `*-Test` collections activated via `USE_TEST_DB=true`
- **CORS enabled** — accepts requests from any origin

## Project Structure

```
TaskAtHandBE/
├── src/
│   ├── server.js               # Express app & route wiring
│   ├── config/
│   │   ├── db.js               # MongoDB connection
│   │   └── swagger.js          # OpenAPI spec generation
│   ├── controllers/
│   │   ├── headerController.js
│   │   ├── taskController.js
│   │   ├── eventController.js
│   │   ├── affirmationController.js
│   │   ├── callController.js
│   │   ├── goalController.js
│   │   ├── projectController.js
│   │   ├── lifeEventController.js
│   │   ├── onCallController.js
│   │   ├── journalController.js
│   │   ├── vacationController.js
│   │   ├── restartController.js
│   │   └── insightController.js
│   ├── cron/
│   │   └── cronJob.js          # Daily cron logic (steps 0–12 + daily AI report)
│   ├── models/
│   │   ├── BaseModel.js        # Collection plumbing every model inherits
│   │   ├── OrderedModel.js     # BaseModel + collection-wide priority ordering
│   │   ├── Header.js
│   │   ├── Task.js             # ECD validation lives here
│   │   ├── Event.js            # Reusable task bundles (templates)
│   │   ├── LifeEvent.js        # Annually recurring life events (cron adds them to the todo)
│   │   ├── Affirmation.js      # Daily short lines (independent of tasks)
│   │   ├── Call.js             # Biweekly/monthly call reminders (independent of tasks)
│   │   ├── OnCall.js           # On-call shifts; a record only, pruned nightly once ended
│   │   ├── JournalPage.js      # One journal page per day (independent of tasks)
│   │   ├── Vacation.js         # Booked time off; the ranges every vacation rule derives from
│   │   ├── Goal.js             # Habit backlogs built one step at a time
│   │   ├── Project.js          # Long-term projects with ordered task lists
│   │   ├── Archive.js          # TaskArchive event log
│   │   ├── ArchiveSummary.js   # Permanent monthly roll-ups (cron step 10)
│   │   ├── Insight.js          # Stored AI reports (one per day)
│   │   ├── InsightStats.js     # Nightly stats snapshot: streaks, rates (no AI)
│   │   ├── DaySummary.js       # Insights Journal: one AI write-up per day
│   │   └── Restart.js          # Restart log; restart() records the day, deletes nothing
│   │   # also Count, HabitRecord, Photo, Dream, ReminderSettings
│   ├── services/
│   │   ├── allTimeService.js   # Beads, best streaks, month totals
│   │   ├── imagekitService.js  # Signs uploads, deletes files
│   │   ├── headerOrder.js      # Server-owned project↔header ordering
│   │   ├── daySummaryService.js # Insights Journal: a day's done tasks, grouped + AI lines
│   │   ├── taskSuggestionService.js # The AI box of Add task, todo and project: a name and notes from a description
│   │   └── insightsService.js  # Stats computation + snapshot + Anthropic API call
│   ├── utils/                  # Shared rules — see wiki/Home.md
│   │   ├── collections.js      # The -Test collection switch
│   │   ├── documents.js        # Read/update/delete by string _id
│   │   ├── ordering.js         # Undone first, done last (+ comparators)
│   │   ├── priority.js         # The contiguous 0..n-1 invariant
│   │   ├── validate.js         # Field rules + the partial-update payload
│   │   ├── http.js             # Route wrapper: 400/404/500 and what gets logged
│   │   ├── dates.js            # UTC calendar arithmetic
│   │   └── stats.js            # The arithmetic behind the insights numbers
│   ├── middleware/
│   └── routes/
│       ├── headerRoutes.js
│       ├── taskRoutes.js
│       ├── eventRoutes.js
│       ├── lifeEventRoutes.js
│       ├── affirmationRoutes.js
│       ├── callRoutes.js
│       ├── onCallRoutes.js
│       ├── journalRoutes.js
│       ├── vacationRoutes.js
│       ├── goalRoutes.js
│       ├── projectRoutes.js
│       ├── archiveRoutes.js
│       ├── insightRoutes.js
│       ├── restartRoutes.js
│       └── countRoutes.js  photoRoutes.js  dreamRoutes.js  reminderRoutes.js
├── tests/                      # Jest test suite
├── wiki/                       # Utility-layer wiki (start at Home.md)
├── scripts/
│   ├── cleartest.js            # Wipe test collections
│   └── import-journal-counts.js # Counts written in old Journal lines → Counts (dry run without --apply)
├── vercel.json                 # Vercel project config (no crons — see Scheduling the daily run)
├── .env
└── package.json
```

## Wiki

`wiki/` documents the shared utility layer — what each helper guarantees, which
call sites use it, and how to add a new resource with it. Start at
[`wiki/Home.md`](wiki/Home.md).

## Setup

1. Install dependencies:

   ```bash
   npm install
   ```

2. Create a `.env` file in the project root:

   ```
   MONGO_URI=mongodb+srv://<user>:<password>@cluster0.znyjnot.mongodb.net/?appName=Cluster0
   PORT=3002
   NODE_ENV=development
   USE_TEST_DB=false
   GEMINI_API_KEY=...
   ```

3. Replace `<user>` and `<password>` with your MongoDB Atlas credentials, and set `GEMINI_API_KEY` to a key from [Google AI Studio](https://aistudio.google.com/apikey) (required for AI insight reports; everything else works without it).

## Running the Application

### Development (auto-restart via nodemon)

```bash
npm run dev
```

### Production

```bash
npm start
```

Server listens on **port 3002** by default.

## Environment Variables

| Variable      | Default       | Description                                            |
| ------------- | ------------- | ------------------------------------------------------ |
| `MONGO_URI`   | —             | MongoDB connection string (required)                   |
| `PORT`        | `3002`        | HTTP port                                              |
| `NODE_ENV`    | `development` | `development` / `production` / `test`                  |
| `USE_TEST_DB` | `false`       | `true` → use `*-Test` collections (Headers, Tasks, Events, LifeEvents, Affirmations, Calls, Vacations, OnCalls, JournalPages, DaySummaries, Goals, Projects, TaskArchive, ArchiveSummary, Insights, InsightStats) |
| `GEMINI_API_KEY` | —          | Google Gemini API key for AI insight generation (optional; insights are skipped without it) |
| `GEMINI_MODEL` | `gemini-3.7-flash` | Which Gemini model writes the daily report. Read per call, so a restart switches it — no deploy. Set to `gemini-3.1-pro-preview` once billing is enabled (Pro has no free-tier quota) |
| `DAY_SUMMARY_MODEL` | `gemini-3.5-flash-lite` | Model for the Insights Journal summary and `POST /tasks/suggest`. A busy one hands over to `gemini-3.1-flash-lite`, `gemini-flash-lite-latest`, then `GEMINI_MODEL` |
| `IMAGEKIT_PUBLIC_KEY`, `IMAGEKIT_PRIVATE_KEY`, `IMAGEKIT_URL_ENDPOINT` | — | ImageKit account for Dream Board pictures (optional; without all three uploads answer 503). Only the public key is ever sent to a client |
| `IMAGEKIT_FOLDER` | `TaskAtHand` | ImageKit folder the pictures go in; `-test` is added when `USE_TEST_DB=true` |
| `INSIGHT_RETENTION_COUNT` | `100` | How many stored AI reports survive cron step 11. Floored at the `/insights/history` ceiling (`Insight.MAX_HISTORY`), so it can only ever be raised |
| `JOURNAL_TIMEZONE` | `America/New_York` | The time zone that decides "today" for a task ticked done by a client that sends no `journalDate` (both clients send one) |
| `ARCHIVE_RETENTION_DAYS` | `30` | How long raw `TaskArchive` events survive before cron step 10 folds them into `ArchiveSummary` and deletes them. Clamped **up** to the 28-day insights window — a smaller value is logged and ignored |

## Scheduling the daily run

Everything the app does overnight — habit resets, the archive, the `InsightStats`
snapshot and the AI insight report — happens inside one `runCron` call. **Something
has to trigger it**, and which "something" depends on where the API runs:

| Host | Trigger |
| ---- | ------- |
| Long-lived server (`npm start`, `npm run dev`) | `scheduleCron()` registers an in-process `node-cron` schedule at `0 0 * * *` in `Etc/UTC`, with a UTC `setInterval` fallback |
| **Serverless (Vercel — the deployed target)** | GitHub Actions [`.github/workflows/daily-cron.yml`](.github/workflows/daily-cron.yml) calls `GET /cron/run` at 12:05 AM America/New_York (EST/EDT aware); on failure it adds a "Run cron for Tasks" task due today |

On a serverless host the instance is frozen the moment a response is written, so
a timer set for midnight is never reached. `scheduleCron()` detects that
(`VERCEL` / `AWS_LAMBDA_FUNCTION_NAME`), declines, and says so in the logs
instead of claiming a schedule that will never fire.

The workflow schedules both 04:05 and 05:05 UTC and skips whichever one isn't
midnight in New York, so the run follows daylight saving. It can also be run by
hand from the repo's Actions tab. Don't add a `crons` entry to `vercel.json` —
a second trigger would run the job twice a day.

**Deploying to Vercel** needs two things:

1. Set `GEMINI_API_KEY` in the project's environment variables.
2. Give the function room for the run: cron steps 0–12 plus one Gemini call can
   exceed the default function timeout, and the AI report is last, so a short
   timeout loses exactly that. Raise **Max Duration** in the project's Function
   settings (60s is ample).

To verify a night later: `GET /insights/latest` should carry today's
`generatedAt`, and `GET /insights/stats/latest` a fresh `computedAt`. If the
report is missing, `insightSkipped` in the cron response names the reason.

## API Endpoints

### System

| Method | Path        | Description                       |
| ------ | ----------- | --------------------------------- |
| `GET`  | `/`         | API status                        |
| `GET`  | `/health`   | Health check                      |
| `GET`  | `/api-docs` | Interactive Swagger documentation |

### Headers

| Method   | Path           | Description                               |
| -------- | -------------- | ----------------------------------------- |
| `GET`    | `/headers`     | List all headers (sorted by priority)     |
| `POST`   | `/headers`     | Create a header (optional `projectId` links it to a project and places it in the project block; idempotent per project) |
| `PUT`    | `/headers/:id` | Update header name and/or priority        |
| `DELETE` | `/headers/:id` | Delete header and all its tasks (cascade) |

### Tasks

| Method   | Path         | Description                                     |
| -------- | ------------ | ----------------------------------------------- |
| `GET`    | `/tasks`     | List tasks for a header (`?headerId=` required) |
| `POST`   | `/tasks`     | Create a task                                   |
| `POST`   | `/tasks/suggest` | AI task name and notes from a rough description (`{ text, headerName?, date? }`); stores nothing |
| `PUT`    | `/tasks/:id` | Update task fields, done status, or priority |
| `DELETE` | `/tasks/:id` | Delete a task (never affects insights) |
| `POST`   | `/tasks/:id/makeup` | Make up a habit's latest missed day so its streak survives (logs `habit_makeup`) |

### Events

| Method   | Path          | Description                                     |
| -------- | ------------- | ----------------------------------------------- |
| `GET`    | `/events`     | List all event templates (sorted by priority)   |
| `POST`   | `/events`     | Create an event (`{ name, tasks: [string] }`)   |
| `PUT`    | `/events/:id` | Update event name, task list and/or priority    |
| `DELETE` | `/events/:id` | Delete an event template (created tasks remain) |

### Life Events

| Method   | Endpoint          | Description                                                   |
| -------- | ----------------- | ------------------------------------------------------------- |
| `GET`    | `/lifeevents`     | List all life events (sorted by priority)                     |
| `POST`   | `/lifeevents`     | Create a life event (`{ name, date: "D/M" }`)                 |
| `PUT`    | `/lifeevents/:id` | Update name, date, done, todoTaskId and/or priority           |
| `DELETE` | `/lifeevents/:id` | Delete a life event (this year's todo task, if any, remains)  |

### Affirmations

| Method   | Path                | Description                                          |
| -------- | ------------------- | ---------------------------------------------------- |
| `GET`    | `/affirmations`     | List all affirmations (sorted by createdAt, order added) |
| `POST`   | `/affirmations`     | Create an affirmation (`{ name }`)                   |
| `PUT`    | `/affirmations/:id` | Update an affirmation's name                         |
| `DELETE` | `/affirmations/:id` | Delete an affirmation                                |

### Calls

| Method   | Path         | Description                                                     |
| -------- | ------------ | --------------------------------------------------------------- |
| `GET`    | `/calls`     | List all calls (sorted by priority)                             |
| `POST`   | `/calls`     | Create a call (`{ name, frequency: "biweekly" \| "monthly" }`)  |
| `PUT`    | `/calls/:id` | Update a call's name, frequency, done state and/or priority     |
| `DELETE` | `/calls/:id` | Delete a call                                                   |

### Vacations

| Method   | Path                     | Description                                                      |
| -------- | ------------------------ | ---------------------------------------------------------------- |
| `GET`    | `/vacations`             | List all vacations (oldest startDate first)                      |
| `GET`    | `/vacations/status`      | Whether today is a vacation day, plus upcoming and just-ended    |
| `GET`    | `/vacations/:id/tasks`   | Undone one-time dated tasks inside the window (the re-date list) |
| `POST`   | `/vacations`             | Book a vacation (`{ startDate, endDate, note? }`, both inclusive)|
| `PUT`    | `/vacations/:id`         | Correct a vacation's dates or note                               |
| `DELETE` | `/vacations/:id`         | Delete a vacation (and the forgiveness it granted)               |

### On-call

| Method   | Path          | Description                                                                 |
| -------- | ------------- | --------------------------------------------------------------------------- |
| `GET`    | `/oncall`     | Upcoming and running shifts (ending yesterday or later), by date then start |
| `POST`   | `/oncall`     | Add a shift (`{ date, start, end, endDate?, type?, note? }`, type defaults to primary; `endDate` makes it span days) |
| `PUT`    | `/oncall/:id` | Update a shift (validated as a whole)                                       |
| `DELETE` | `/oncall/:id` | Delete a shift                                                              |

### Journal

| Method   | Path             | Description                                                              |
| -------- | ---------------- | ------------------------------------------------------------------------ |
| `GET`    | `/journal`       | Pages with something written, oldest first (optional `?from=&to=`)       |
| `GET`    | `/journal/:date` | The day's page, or a blank page (`_id: null`) if nothing was written     |
| `PUT`    | `/journal/:date` | Save `{ habits?, achieved?, notes?, base? }` (upsert; empty → deleted; `base` keeps lines added since) |
| `DELETE` | `/journal/:date` | Clear the day's page                                                     |

### Goals

| Method   | Path         | Description                                                     |
| -------- | ------------ | --------------------------------------------------------------- |
| `GET`    | `/goals`     | List all goals (sorted by priority)                             |
| `POST`   | `/goals`     | Create a goal (`{ name, steps?: [{ name, status?, days? }] }`)  |
| `PUT`    | `/goals/:id` | Update goal name, steps and/or priority (steps replaced wholesale) |
| `DELETE` | `/goals/:id` | Delete a goal (created tasks remain)                            |

### Projects

| Method   | Path            | Description                                                     |
| -------- | --------------- | --------------------------------------------------------------- |
| `GET`    | `/projects`     | List all projects (sorted by priority)                          |
| `POST`   | `/projects`     | Create a project (`{ name, tasks?: [{ name, notes?, date?, done?, todoTaskId? }] }`) |
| `PUT`    | `/projects/:id` | Update project name, tasks (replaced wholesale) and/or priority |
| `DELETE` | `/projects/:id` | Delete a project (its todo header survives, unlinked) (created todo tasks remain)                    |

### Cron

| Method | Path            | Description                                             |
| ------ | --------------- | ------------------------------------------------------- |
| `POST` | `/cron/run`     | Manually trigger the cron job (accepts `date` override and `skipInsights` flag) |
| `GET`  | `/cron/run`     | Manually trigger the cron job (no body needed)          |
| `GET`  | `/cron/status`  | Stats from the most recent cron run                     |
| `GET`  | `/cron/details` | Stats from the most recent cron run (alias for status)  |

### Archive & Insights

| Method | Path                 | Description                                                        |
| ------ | -------------------- | ------------------------------------------------------------------ |
| `GET`  | `/archive`           | Raw task-history events (`?days=28&type=habit_result` optional)    |
| `GET`  | `/archive/summary`   | Permanent monthly roll-ups, oldest first (history past the retention window) |
| `GET`  | `/insights/stats`    | Exact computed stats: habit rates, streaks, slippage               |
| `GET`  | `/insights/stats/latest` | The nightly cron's stored stats snapshot (same shape + `computedAt`) |
| `GET`  | `/insights/alltime`  | Month-by-month totals, repeating tasks and calls                   |
| `GET`  | `/insights/latest`   | Most recent AI insight report                                      |
| `GET`  | `/insights/history`  | Recent AI reports, newest first (`?limit=14`)                      |
| `POST` | `/insights/generate` | Generate a fresh AI report now (`{days}` optional, default 28)     |
| `GET`  | `/insights/journal`  | A day's done tasks grouped by header/project + the stored AI write-up (`?date=&tz=`) |
| `POST` | `/insights/journal`  | Write the day's plain-language summary with AI and store it (`{date, tz}` optional) |

### Restart

| Method | Path       | Description                                                                 |
| ------ | ---------- | --------------------------------------------------------------------------- |
| `GET`  | `/restart` | The latest restart (`{ date, restartedAt }`), or `null` if never            |
| `POST` | `/restart` | Begin current streaks again from today; deletes nothing (`{ confirm: true }` required) |

### Counts, Dream Board, Reminders

| Method   | Path                  | Description                                                        |
| -------- | --------------------- | ------------------------------------------------------------------ |
| `GET`    | `/counts`             | Every count, oldest day first                                      |
| `GET`    | `/counts/summary`     | Average, lowest and highest (`?minutes=10&habitName=`)             |
| `POST`   | `/counts`             | Save one (`minutes: null` for a day's total)                       |
| `PUT`    | `/counts/:id`         | Correct one                                                        |
| `DELETE` | `/counts/:id`         | Delete one                                                         |
| `GET`    | `/photos`             | The board, in order                                                |
| `GET`    | `/photos/upload-auth` | Signature for one direct upload to ImageKit                        |
| `POST`   | `/photos`             | Put an uploaded picture on the board                               |
| `PUT`    | `/photos/:id`         | Caption, goal or place                                             |
| `DELETE` | `/photos/:id`         | Take it off the board and delete its file                          |
| `GET`    | `/dreams`             | Dreams to try (also `POST`, `PUT /:id`, `DELETE /:id`)             |
| `GET`    | `/reminders`          | The phone's three reminder times (`PUT` changes them)              |

For full request/response schemas, error codes, and examples see [API_REFERENCE.md](API_REFERENCE.md).

## API Documentation

Once the server is running, interactive docs are available at:

**http://localhost:3002/api-docs**

## Testing

Tests use `USE_TEST_DB=true` so they operate on isolated `*-Test` collections and never touch production data.

### Run all tests

```bash
npm test
```

### Watch mode

```bash
npm run test:watch
```

### Run a specific test file

```bash
USE_TEST_DB=true NODE_ENV=test npx jest tests/crud.test.js --forceExit
```

### Clear test collections (`Headers-Test`, `Tasks-Test`, etc.)

```bash
npm run cleartest
```

### Test files

| File                     | Coverage area                                              |
| ------------------------ | ---------------------------------------------------------- |
| `crud.test.js`           | Basic CRUD for headers and tasks                           |
| `events.test.js`         | Events CRUD, validation, trimming, priority ordering and the legacy backfill |
| `lifeevents.test.js`     | Life Events CRUD, date validation, lastAddedYear baselining, priority moves |
| `affirmations.test.js`   | Affirmations CRUD, validation, trimming, and sorting       |
| `calls.test.js`          | Calls CRUD, validation, doneAt lifecycle, priority ordering and the legacy backfill |
| `oncall.test.js`         | On-call CRUD, time/type validation, overnight, `24:00` and multi-day (`endDate`) shifts, overlap rejection, the yesterday cutoff, and isolation from tasks |
| `journal.test.js`        | Journal pages: blank-page reads, partial upserts, one page per day, line/notes normalisation, empty-page deletion, range listing, date validation; capture of done tasks (habits only, journalDate, dedupe, escaping); legacy short/long/unsorted pages folded into `achieved` |
| `vacation.test.js`       | Vacations CRUD, inclusive/overlap validation, `/status`, and the re-date task list |
| `goals.test.js`          | Goals CRUD, step status/days validation, trimming, and priority ordering |
| `projects.test.js`       | Projects CRUD, task validation, dated-first/done-last task sorting, priority moves, project↔header ordering cascades |
| `business-logic.test.js` | Priority reordering, done/undone toggling                  |
| `ecd-validation.test.js` | ECD type/value validation rules                            |
| `cron-api.test.js`       | `/cron/run`, `/cron/details`, and `/cron/status` endpoints (incl. the nightly stats snapshot, the once-per-day report gate, every `insightSkipped` reason, and the vacation report skip) |
| `chron.test.js`          | Cron step logic (recurring resets, short-month resolution, delete, empty-header deletion + project header order, life event add/complete, task reorder, call resets, project task sync, on-call prune) and `scheduleCron`'s serverless detection |
| `collections.test.js`    | Test/production collection switching                       |
| `error-handling.test.js` | 400/404/500 error responses                                |
| `archive.test.js`        | TaskArchive event log: cron archiving, date changes and deletes leaving no trace, `GET /archive`, and vacation rules surviving the permanent monthly fold |
| `insights.test.js`       | Stats computation (incl. on-time vs late, habit make-ups and `POST /tasks/:id/makeup`, and every vacation rule: paused days, streak restart, the display freeze, adjusted slippage, call exemption, lifetime totals), the once-per-day report gate, and the four `/insights` endpoints |
| `day-summary.test.js`    | Insights Journal: picking a day's done one-time tasks in the user's zone (live + archived, habits out), grouping, the AI write-up (mocked model, fallback, retries, 503s), `stale` |
| `task-suggestion.test.js` | `POST /tasks/suggest`: the calendar sent to the model, cleaning its answer, validation, hand-over when busy, 503s, nothing stored (mocked model) |
| `merge-lines.test.js`    | Two edits of one Journal list merged without losing a line (unit, no database) |
| `journal-summary.test.js` | The nightly summary in the journal: the user's lines first and untouched, no repeats (own wording, pasted, re-run, cleared page), catch-up after a busy model, its place in the cron |
| `restart.test.js`        | `POST /restart` (confirm guard, deletes nothing, records the local day, keeps the log) and `GET /restart` (null, latest) |
| `progress.test.js`       | Counts, the Journal import, what a fresh start changes, beads, best streaks and `GET /insights/alltime` |
| `dreamboard.test.js`     | ImageKit signing and deletes (mocked), pictures, dreams, reminders |
| `evening-and-shelf.test.js` | Step cues and smaller days, goal check-ins, finished projects, packing lists, the Journal's evening part |
| `done-at.test.js`        | `doneAt` lifecycle (set on done, cleared on undo/cron reset) |
| `system.test.js`         | `GET /` and `GET /health` endpoints                        |
| `utils.test.js`          | The shared utility layer (plus `OrderedModel`'s legacy priority backfill): ordering, priority arithmetic, collection/document helpers, validation, the route wrapper, UTC dates, stats maths, vacation arithmetic, on-call shift arithmetic |

## Notes

- `.env` is gitignored — never commit credentials
- `headerId` is immutable after task creation
- Priority values are 0-based and always kept contiguous by the model layer (`src/utils/priority.js` — see [`wiki/Priority.md`](wiki/Priority.md))
- Cron runs daily at UTC midnight — via in-process `node-cron` on a long-lived server, via the GitHub Actions workflow calling `GET /cron/run` at 12:05 AM New York time on serverless (see [Scheduling the daily run](#scheduling-the-daily-run))
- Tasks carry a `doneAt` timestamp (set when marked done, cleared on undo/reset); deleting a task or changing its ECD is not recorded and never counts in insights (a done one-time task is archived as `task_completed` before it is deleted)
- The archive is bounded: cron step 10 summarises raw events older than `ARCHIVE_RETENTION_DAYS` into monthly `ArchiveSummary` documents and then deletes them. Monthly totals are kept forever, **per-day detail is not recoverable once pruned**, and `GET /archive?days=` can only ever return what is still inside the window
- Insight generation runs at the end of a cron run when `GEMINI_API_KEY` is set (skipped in tests) — once per UTC day. Every run reports `insightGenerated`, and when it is `false` an `insightSkipped` reason (`opted-out`, `test-env`, `no-api-key`, `vacation`, `not-due`, `no-data`, `error`) says why. Archive writes never throw, so they can't break task operations
