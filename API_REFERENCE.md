# TaskAtHand API Reference

**Base URL:** `http://localhost:3002`

**API Docs (Swagger UI):** `http://localhost:3002/api-docs`

The API is organized around four collections: **Headers** and **Tasks** (the live todo data), **TaskArchive** (append-only history written by the cron and the Task model), and **Insights** (stored AI coaching reports). Headers are top-level containers; Tasks belong to a Header and are scoped to it.

---

## Data Models

### Header

```typescript
interface Header {
  _id: string; // MongoDB ObjectId
  name: string; // Header name (required)
  priority: number; // 0-based global priority (0 = highest); auto-managed
  projectId: string | null; // _id of the long-term project this header mirrors
}
```

### ECD (Expected Completion Date)

ECD is an optional structured object on Tasks. Four types are supported:

| Type           | `value` format                                                                   | Example                                              |
| -------------- | -------------------------------------------------------------------------------- | ---------------------------------------------------- |
| `date`         | `"YYYY-MM-DD"` string                                                            | `{ "type": "date", "value": "2026-06-01" }`          |
| `day_of_week`  | Non-empty array of `"Mon"`, `"Tue"`, `"Wed"`, `"Thu"`, `"Fri"`, `"Sat"`, `"Sun"` | `{ "type": "day_of_week", "value": ["Mon", "Wed"] }` |
| `day_of_month` | Non-empty array of integers `1–31`                                               | `{ "type": "day_of_month", "value": [1, 15] }`       |
| `day_of_year`  | `"D/M/YYYY"` string                                                              | `{ "type": "day_of_year", "value": "25/12/2026" }`   |

Set `ecd` to `null` to clear it.

### Task

```typescript
interface Task {
  _id: string; // MongoDB ObjectId
  name: string; // Task name (required)
  notes: string; // Additional notes (default: "")
  headerId: string; // Parent Header ObjectId (required, immutable)
  priority: number; // 0-based priority within the header; auto-managed
  done: boolean; // Completion status (default: false)
  doneAt: string | null; // When the task was marked done; cleared on undo/cron reset
  ecd: ECD | null; // Expected Completion Date (optional)
  createdAt: string; // ISO 8601 timestamp
  updatedAt: string; // ISO 8601 timestamp
}
```

**Priority rules:**

- Undone tasks always occupy the lower priority numbers (appear first).
- Done tasks are sorted after all undone tasks.
- When a task is marked done, it is moved to the last position in its header.
- When a task is marked undone, it is inserted just before the first done task.
- New tasks are inserted at the position just before the first done task.

---

### Event

```typescript
interface Event {
  _id: string; // MongoDB ObjectId
  name: string; // Event name (required), e.g. "Burger Night"
  tasks: string[]; // Task names bundled by this event (non-empty)
  priority: number; // Display order, contiguous 0..n-1 over all events (new events append at end)
  createdAt: string; // ISO 8601 timestamp
  updatedAt: string; // ISO 8601 timestamp
}
```

Events are reusable task bundles, ordered by a collection-wide `priority`
like goals and calls (the clients reorder them by dragging an event card's
grip). Events stored before the field existed are numbered once, in name
order (their old sort), on the first read. They are templates only — scheduling an
event is done client-side by creating Tasks (with a `date` ECD) under a
header named after the event (reused when one already exists, created
otherwise, so later additions join the same header). Deleting an event never
touches created headers or tasks.

---

### LifeEvent

```typescript
interface LifeEvent {
  _id: string; // MongoDB ObjectId
  name: string; // Life event name (required), e.g. "Wife's birthday"
  date: string; // "D/M" (no zero-padding, no year), e.g. "7/3" — recurs annually
  lastAddedYear: number; // Server-managed: year of the last occurrence the cron consumed
  done: boolean; // This year's occurrence completed (default: false)
  todoTaskId: string | null; // _id of the linked todo Task while one exists
  priority: number; // 0-based global priority (0 = highest); auto-managed
  createdAt: string; // ISO 8601 timestamp
  updatedAt: string; // ISO 8601 timestamp
}
```

Life events are dates that recur **annually** (birthdays, anniversaries).
Unlike event templates, the connection to the todo is **cron-driven**: every
year on the event's day, cron step 6 creates a one-time `date`-ECD Task named
after the event under a header named **"Events"** (reused case-insensitively
when it exists, created otherwise), links it via `todoTaskId` and resets
`done`. Clients keep `done` in sync with the linked todo task (toggling
either side flips the other; deleting the todo task or its header clears
`todoTaskId`). When the nightly cron deletes the done todo task (step 4), it
marks the life event `done: true` and clears `todoTaskId` — the task leaves
the todo but the life event is **never deleted** and fires again on its next
anniversary.

`lastAddedYear` records the year of the last occurrence the cron consumed
(the same role the year plays in `day_of_year` ECDs) and makes same-day cron
reruns idempotent. It is baselined server-side on create and on a date
change (last year while this year's occurrence is still upcoming — today
included — this year once it has passed) and must be treated as read-only by
clients. Feb 29 events fire on Feb 28 in non-leap years.

---

### Affirmation

```typescript
interface Affirmation {
  _id: string; // MongoDB ObjectId
  name: string; // Affirmation text (required), e.g. "Thank you blessing"
  createdAt: string; // ISO 8601 timestamp
  updatedAt: string; // ISO 8601 timestamp
}
```

Affirmations are single short lines the user reads daily. They are completely
independent of Headers and Tasks — the cron job ignores them, and no other
collection references them.

---

### Call

```typescript
type CallFrequency = "biweekly" | "monthly";

interface Call {
  _id: string; // MongoDB ObjectId
  name: string; // Person to call (required), e.g. "Grandma"
  frequency: CallFrequency; // biweekly = twice per month, monthly = once
  done: boolean; // Called this period? (default: false)
  doneAt: string | null; // When done flipped to true; cleared on undo/cron reset
  priority: number; // Display order, contiguous 0..n-1 over all calls (new calls append at end)
  createdAt: string; // ISO 8601 timestamp
  updatedAt: string; // ISO 8601 timestamp
}
```

Calls are people the user must phone biweekly or monthly. They are completely
independent of Headers and Tasks (no `headerId`). Their order is a
collection-wide `priority` like goals and life events: the clients list each
frequency's section in priority order and move a person within it by sending
the priority of the person they land on (the server shifts the rest). Calls
stored before the field existed are numbered once, in the order they were
added, on the first read. Biweekly
calls are due twice per month (periods 1st–14th and 15th–end), monthly calls
once; cron step 8 clears the `done` checkmark at each period boundary (the
15th for biweekly, the last day of the month for both).

---

### OnCall

```typescript
interface OnCall {
  _id: string; // MongoDB ObjectId
  date: string; // "YYYY-MM-DD" — the day the shift starts
  start: string; // "HH:mm" local time, "00:00"–"23:59"
  end: string; // "HH:mm" local time, "00:00"–"24:00", on endDate
  endDate: string | null; // "YYYY-MM-DD" — the day it ends (on or after date); null on older shifts
  type: "primary" | "secondary"; // default "primary"
  note: string; // Optional free text (default: "")
  createdAt: string; // ISO 8601 timestamp
  updatedAt: string; // ISO 8601 timestamp
}
```

An on-call shift. **Recorded separately — it never affects tasks**: nothing in
the cron, archive, stats or insights reads it. With an `endDate` the shift runs
from `start` on `date` to `end` on `endDate` — **one continuous shift that may
span days** (`"Fri 18:00 → Mon 09:00"`); it must end after it starts. Without
one (`null`: shifts stored before multi-day shifts existed, or a client that
omits it) an `end` at or before `start` means the shift runs into the next day
(`"22:00"`–`"06:00"`). `"24:00"` is an end meaning midnight at the close of its
day. Shifts **may not overlap**, whatever their type (back-to-back is fine). A
shift that ended before yesterday (UTC) — judged by `endDate`, else `date` — is
rejected, and cron step 12 deletes those; yesterday is kept because a shift
ending then may still be running in the user's timezone, and a multi-day shift
is kept for as long as it runs, however long ago it started. Clients hide a
shift once its end has passed on their clock.

---

### JournalPage

```typescript
interface JournalPage {
  _id: string | null; // MongoDB ObjectId; null for a day nothing has been written on
  date: string; // "YYYY-MM-DD" — the client's local day; one page per date
  habits: string[]; // Pointer lines, in order
  achieved: string[]; // "Achieved Today" pointer lines, in order
  notes: string; // Free-form text, may contain "\n"
  capturedTaskIds: string[]; // Tasks already on this page, as a habit or in the summary (dedupe)
  createdAt: string | null; // ISO 8601 timestamp (null on a blank page)
  updatedAt: string | null; // ISO 8601 timestamp (null on a blank page)
}
```

One page per day for the Journal. **Kept apart from the archive, stats and
insight reports**, and nothing written carries from one page to the next. Two
links to tasks. A **habit** ticked done (`PUT /tasks/:id` with `done: true` on
a repeating task or goal habit) becomes a line under `habits` on that day's
page. Every other task reaches the page as a **summary**: at the start of the
nightly cron the finished day's Insights Journal summary is added to `achieved`
("Achieved Today"), below the lines already there, which are never changed —
work they already mention is left out, and no task is ever added twice.
Added lines are plain, editable
lines; un-ticking the task leaves them. Lines and notes are plain strings
with inline formatting markers the clients render: `**bold**`,
`__underline__`, `~~strike~~`; a backslash escapes a marker character
(`\*`, `\_`, `\~`, `\\`). The server stores them verbatim. A list line
may start with one or two tab characters — its **nesting level** under the
line above, like a book's outline: the clients show a level-0 line as "–",
level 1 numbered "1.", "2." and level 2 lettered "a.", "b." (numbering
restarts under each parent). `PUT` keeps at most two leading tabs. A page left with no
lines and no notes is deleted, so a stored page always has content.

A page saved before Achieved Today replaced the Short tasks / Long tasks lists
(and the `unsorted` tray) is answered with those lines folded into `achieved`
— short, long, then unsorted — and never shows the old fields; its next `PUT`
rewrites it in this shape.

> **End of the day:** `worked` is one line on what made the day work (`""` clears it). `tomorrow` is `{ name, when }`, the first task for the next day, or `null`. Both go through `PUT /journal/:date`.

---

### Vacation

```typescript
interface Vacation {
  _id: string; // MongoDB ObjectId
  startDate: string; // "YYYY-MM-DD" — first vacation day, INCLUSIVE
  endDate: string; // "YYYY-MM-DD" — last vacation day, INCLUSIVE
  note: string; // Optional free text (default: "")
  createdAt: string; // ISO 8601 timestamp
  updatedAt: string; // ISO 8601 timestamp
}
```

A period the user booked off. **Both dates are mandatory and both are
inclusive** — the day a vacation starts and the day it ends are vacation days.
There is no open-ended state; a required end date is what lets a trip be
booked in advance, and coming home early is an edit. Ranges may not overlap,
and they are **never pruned**: archive events carry no vacation flag, so every
rule is re-derived from these ranges at read time.

Vacation is a **lens on the history, not a pause button** — every cron step
runs unchanged and anything the user ticks off while away still counts. What
changes is how the archive is read:

| Signal                            | Vacation rule                                                                                   |
| --------------------------------- | ----------------------------------------------------------------------------------------------- |
| Missed habit / recurring day      | **Paused** — out of the completion-rate denominator, `missedByDow` and `byHeader.missed`          |
| Late completion                   | `adjustedSlippageDays` = raw slippage minus the vacation days between `plannedFor` and `doneAt`   |
| Postpone                          | Counted as `vacationMoves`, excluded from both reason buckets                                     |
| Deletion                          | Counted, but flagged `duringVacation`                                                             |
| Missed call period                | Exempt **only** when ≥80% of the period was vacation                                              |

**Streaks restart, they do not span.** An untouched vacation day is neither a
hit nor a miss, but it does end the run: 10 clean days, a week away, then 3
clean days reads as current 3, best 10, rate 100% over 13 scheduled days. A
habit the user *did* complete while away is an ordinary win that keeps the run
alive — vacation removes the penalty, never the credit.

**The display freeze.** While a vacation is active, the stats window ends the
day before it started (`vacation.frozenAt`), so numbers do not visibly decay
over a holiday. Work done mid-trip is archived as usual and surfaces the day
the user is back.

> **Packing:** `packLists` are the Event ids to bring, and `packedAt` is when their tasks were added to the todo. `POST` and `PUT` take `packLists`; `PUT` also takes `packed` (boolean).

---

### Goal

```typescript
type GoalStepStatus = "pending" | "under_progress";
type DayOfWeek = "Sun" | "Mon" | "Tue" | "Wed" | "Thu" | "Fri" | "Sat";

interface GoalStep {
  name: string; // Step/habit name (required), e.g. "Wake up at 6"
  status: GoalStepStatus; // Defaults to "pending"
  days: DayOfWeek[]; // Weekdays the habit is expected on; defaults to all seven
}

interface Goal {
  _id: string; // MongoDB ObjectId
  name: string; // Goal name (required), e.g. "Improve Health"
  steps: GoalStep[]; // Ordered habit backlog (may be empty)
  priority: number; // Display order, contiguous 0..n-1 (new goals append at end)
  createdAt: string; // ISO 8601 timestamp
  updatedAt: string; // ISO 8601 timestamp
}
```

Goals are long-term aims broken into small steps/habits to build **one at a
time**. A step is either `pending` (backlog/paused) or `under_progress`
(started — a lifelong habit). The backend only stores the roadmap; the
connection to the todo is maintained client-side: starting a step creates a
recurring Task (`day_of_week`, valued with the step's `days`) under a header
named **"One Step At A Time"** (reused when one already exists, created
otherwise, mirroring how events are scheduled), pausing a step removes that
task, and deleting the task (or that header) from the todo flips the matching
steps back to `pending`. Legacy status values `active` and `achieved` are
accepted on write and normalized to `under_progress`. Deleting a goal never
touches created headers or tasks.

`days` is non-empty, deduped and sorted into week order (Sun → Sat) on write,
and defaults to all seven days when omitted — the meaning of every step stored
before the field existed. Because it becomes the task's `day_of_week` ECD, and
cron step 0 only archives a `habit_result` on days that ECD covers, it is
also what the habit's **streak is measured over**: a Mon/Wed/Fri habit keeps
its streak across an untouched Tuesday. Changing a started step's `days`
rewrites its task's ECD client-side in the same action. A single missed day can
be covered before the next scheduled day with
[`POST /tasks/:id/makeup`](#post-tasksidmakeup), which keeps the streak.

> **Also on a goal:** a step may carry `cue` (what the habit comes right after, up to 120 characters) and `smaller` (`[{ day: "Wed", text: "10 minutes is enough" }]`, one per weekday); both are left out when blank. `checkins` holds one `{ month: "YYYY-MM", answer: "not_yet" | "a_little" | "yes" }` per month; `PUT /goals/:id { checkin: { month, answer } }` sets that month's.

---

### Project

```typescript
interface ProjectTask {
  name: string; // Task/step name (required), e.g. "get data from EODHD"
  notes: string; // Free-text notes (default: ""); the client mirrors these onto the linked todo task
  date: string | null; // "YYYY-MM-DD" target date or null (default: null)
  done: boolean; // Completion status (default: false)
  todoTaskId: string | null; // _id of the linked todo Task, or null (default: null)
}

interface Project {
  _id: string; // MongoDB ObjectId
  name: string; // Project name (required), e.g. "Automated Stock Market"
  priority: number; // 0-based global priority (0 = highest); auto-managed
  tasks: ProjectTask[]; // Ordered task list (may be empty); dated undone, then undated undone, then done
  createdAt: string; // ISO 8601 timestamp
  updatedAt: string; // ISO 8601 timestamp
}
```

Projects are long-term efforts (e.g. "Automated Stock Market") broken into
ordered tasks/steps (e.g. "get data from EODHD", "deploy to cpu"). Projects
carry a contiguous 0-based `priority` exactly like headers (created at the
end, moves shift neighbors, deletes close the gap), and within a project the
task list always keeps undone tasks before done tasks, and among the undone
ones dated tasks before undated ones (the server re-sorts on every write, so
marking a task done moves it to the bottom and giving a task a date lifts it
above the undated backlog; ordering inside each group is the client's, never
sorted by date value).

The todo connection is client-driven, mirroring goals/events: giving a
project task a `date` creates a one-time `date`-ECD Task in the todo under a
header named after the project (reused case-insensitively when it exists,
created otherwise) and stores its `_id` in `todoTaskId`. Marking either side
done syncs the other; editing the todo task's name or date updates the
project task too (clearing the date — or switching to a recurring ECD — sets
the project date to `null`, keeping the link), and reordering on either side
mirrors the relative order of linked tasks on the other. When the nightly
cron deletes the done todo task
(step 4), it marks the linked project task `done: true` and clears
`todoTaskId` — the task disappears from the todo but is retained in the
project as a completed step (its `date` is kept for the record). Deleting the
todo task (or its header) instead unlinks the project task: the client clears
`todoTaskId` **and** `date`, leaving it undone. Deleting a project never
touches created headers or tasks.

> **`finishedAt`** is when the project was put on the shelf, or `null`. `PUT /projects/:id { finished: true }` sets it and `false` clears it.

---

### Restart

```typescript
interface Restart {
  _id: string; // MongoDB ObjectId
  date: string; // "YYYY-MM-DD" — the local day (JOURNAL_TIMEZONE) streaks count from
  restartedAt: string; // ISO 8601 timestamp
  cleared?: object; // only on old restarts, which erased history (see below)
}
```

One fresh start. `POST /restart` stores one of these and **deletes nothing**:
each habit's *current* streak counts from that day on, and a miss from before it
can no longer be made up. The archive, monthly totals, beads, best streaks,
saved counts, reports and Journal all stay. Until December 2026 a restart
emptied `TaskArchive`, `ArchiveSummary`, `Insights` and `InsightStats`; those
documents carry `cleared` (how much was deleted per collection), and the days
they erased are read back from the Journal for beads and all-time totals. The
log is never pruned; clients read the latest.

---

### Count

```typescript
interface Count {
  _id: string;
  date: string; // "YYYY-MM-DD"
  habitName: string; // "" for none
  count: number; // whole number above zero
  minutes: number | null; // 10: a ten-minute average. null: the day's total
  source: "app" | "journal"; // "journal": imported from a Journal line
  createdAt: string;
  updatedAt: string;
}
```

A number the user counted. **A day's total (`minutes: null`) and a ten-minute
average (`minutes: 10`) are different things and never mix**: only counts of the
same length are averaged. A day without a count has no document: it is
unknown, not zero. Nothing but `DELETE /counts/:id` removes one: not
`POST /restart`, not the cron.

---

### Photo

```typescript
interface Photo {
  _id: string;
  url: string; // ImageKit address; clients load it directly
  fileId: string; // ImageKit's id, used to delete the file
  caption: string;
  goalId: string | null; // null again when the goal is deleted
  width: number | null;
  height: number | null;
  priority: number; // contiguous 0..n-1
  createdAt: string;
  updatedAt: string;
}
```

A Dream Board picture. The file never passes through this server.

---

### Dream

```typescript
interface Dream {
  _id: string;
  name: string;
  priority: number; // contiguous 0..n-1
  createdAt: string;
  updatedAt: string;
}
```

Something to try one day. "Make it a project" is the client's: it creates the
project, then deletes the dream.

---

### Reminders

```typescript
interface Reminders {
  morning: { on: boolean; time: string }; // "HH:MM", local; default 08:30
  afternoon: { on: boolean; time: string }; // default 16:00
  evening: { on: boolean; time: string }; // default 20:00
}
```

When the phone reminds. Stored once, so a time changed on the web reaches the
phone; the backend sends nothing itself.

---

## Error Response Format

All errors return a JSON object with an `error` field:

```json
{ "error": "Descriptive error message" }
```

Server errors in development mode also include a `message` field:

```json
{ "error": "Failed to create task", "message": "..." }
```

---

## System Endpoints

### `GET /`

Returns API status.

**Response `200`:**

```json
{
  "message": "TaskAtHand API is running",
  "environment": "development",
  "docs": "/api-docs"
}
```

---

### `GET /health`

Health check.

**Response `200`:**

```json
{ "status": "ok", "timestamp": "2026-03-26T00:00:00.000Z" }
```

---

## Headers API

Base path: `/headers`

### `GET /headers`

Returns all headers sorted by `priority` ascending.

**Response `200`:**

```json
[
  { "_id": "...", "name": "Work", "priority": 0 },
  { "_id": "...", "name": "Personal", "priority": 1 }
]
```

---

### `POST /headers`

Creates a new header. Priority is automatically assigned as the last position (appended to the end).

Passing `projectId` marks the header as the todo home of that long-term project. The server then places it in the **project header block** (see [Project header ordering](#project-header-ordering)) rather than at the bottom, and the call becomes **idempotent** — if the project already has a header, or a pre-`projectId` header matches the project by name, that header is adopted and returned with `200` instead of creating a duplicate.

**Request Body:**

```json
{
  "name": "Work",
  "projectId": null
}
```

| Field       | Required | Type             | Notes                                                     |
| ----------- | -------- | ---------------- | --------------------------------------------------------- |
| `name`      | Yes      | string           | Non-empty; trimmed                                        |
| `projectId` | No       | string \| null   | Valid project id; marks this as that project's todo header |

**Response `201`** (created) **/ `200`** (existing project header reused)**:**

```json
{ "_id": "...", "name": "Work", "priority": 0, "projectId": null }
```

**Error `400`:**

```json
{ "error": "Header name must be a non-empty string" }
```

```json
{ "error": "projectId must be a valid id string or null" }
```

### Project header ordering

Headers with a `projectId` are kept in their projects' priority order as one contiguous block. When at least one ordinary header exists, the topmost one keeps priority 0 and the block starts at 1; otherwise the block starts at 0. Remaining ordinary headers keep their relative order after the block.

The server owns this rule — clients never reorder project headers themselves. It is re-applied as a single atomic update whenever:

| Event                               | Effect                                                          |
| ----------------------------------- | --------------------------------------------------------------- |
| `POST /headers` with a `projectId`  | the new header is placed in the block                           |
| `PUT /projects/:id` with `priority` | the block is re-ordered to match                                |
| `PUT /projects/:id` with `name`     | the project's header is renamed                                 |
| `DELETE /projects/:id`              | its header is unlinked (`projectId: null`) and leaves the block |
| Cron step 5                         | the block is re-asserted after empty headers are deleted        |

The same pass repairs links: a header with no `projectId` whose name matches a project is backfilled, and a header pointing at a deleted project has its `projectId` cleared.

---

### `PUT /headers/:id`

Updates a header's `name` and/or `priority`. Both fields are optional. When `priority` changes, adjacent headers are automatically shifted to keep priorities contiguous.

**Request Body:**

```json
{
  "name": "Work Projects",
  "priority": 0
}
```

| Field      | Required | Type    | Notes                                 |
| ---------- | -------- | ------- | ------------------------------------- |
| `name`     | No       | string  | Non-empty; trimmed                    |
| `priority` | No       | integer | 0-based; must be within current range |

**Response `200`:** Updated header object.

**Error `400` — invalid name:**

```json
{ "error": "Header name must be a non-empty string" }
```

**Error `400` — priority not a non-negative integer:**

```json
{ "error": "Priority must be a non-negative integer" }
```

**Error `400` — priority out of range:**

```json
{ "error": "Priority must be between 0 and 2" }
```

**Error `404`:**

```json
{ "error": "Header not found" }
```

---

### `DELETE /headers/:id`

Deletes a header and **all of its tasks** (cascade delete). Remaining headers are shifted to keep priorities contiguous. Any **done** tasks are archived as `task_completed` events before deletion (so completion history isn't orphaned); undone tasks are removed without archiving.

**Response `200`:**

```json
{ "deleted": "<headerId>", "tasksDeleted": 4 }
```

**Error `404`:**

```json
{ "error": "Header not found" }
```

---

## Tasks API

Base path: `/tasks`

### `GET /tasks?headerId=:headerId`

Returns all tasks for the specified header, sorted by `priority` ascending (undone tasks first, then done).

**Query Parameters:**

| Parameter  | Required | Description                   |
| ---------- | -------- | ----------------------------- |
| `headerId` | Yes      | ObjectId of the parent Header |

**Response `200`:**

```json
[
  {
    "_id": "...",
    "name": "Write report",
    "notes": "",
    "headerId": "...",
    "priority": 0,
    "done": false,
    "ecd": { "type": "date", "value": "2026-04-01" },
    "createdAt": "2026-03-20T10:00:00.000Z",
    "updatedAt": "2026-03-20T10:00:00.000Z"
  }
]
```

**Error `400` — missing headerId:**

```json
{ "error": "headerId query parameter is required" }
```

**Error `404` — header not found:**

```json
{ "error": "Header not found" }
```

---

### `POST /tasks`

Creates a new task. Automatically inserted just before the first done task in the header (`priority = undoneCount`). All existing done tasks in the header are shifted down by 1.

**Request Body:**

```json
{
  "name": "Write report",
  "notes": "Include Q1 figures",
  "headerId": "<ObjectId>",
  "ecd": { "type": "date", "value": "2026-04-01" }
}
```

| Field      | Required | Type                 | Notes                             |
| ---------- | -------- | -------------------- | --------------------------------- |
| `name`     | Yes      | string               | Non-empty                         |
| `headerId` | Yes      | string               | Must reference an existing Header |
| `notes`    | No       | string               | Default `""`                      |
| `ecd`      | No       | ECD object or `null` | Default `null`                    |

**Response `201`:** Created task object.

**Error `400` — missing/invalid name:**

```json
{ "error": "Task name must be a non-empty string" }
```

**Error `400` — missing headerId:**

```json
{ "error": "headerId is required" }
```

**Error `400` — invalid ECD:**

```json
{
  "error": "ecd.type must be one of: date, day_of_week, day_of_month, day_of_year"
}
```

**Error `404` — header not found:**

```json
{ "error": "Header not found" }
```

---

### `PUT /tasks/:id`

Updates a task. All body fields are optional — send only what needs to change.

| Field      | Type                 | Notes                                 |
| ---------- | -------------------- | ------------------------------------- |
| `name`     | string               | Non-empty                             |
| `notes`    | string               | Any string                            |
| `ecd`      | ECD object or `null` | Validated; `null` clears it           |
| `done`     | boolean              | Triggers automatic priority reorder   |
| `priority` | integer              | Manual reorder within header; 0-based |
| `reason`   | string               | Optional postpone reason (see below)  |
| `vacationMove` | boolean          | Optional; marks a re-date out of a booked vacation (see below) |
| `journalDate` | string ("YYYY-MM-DD") | Optional; the client's local day, for the journal capture (see below) |

> `headerId` is **not** updatable after creation.

> **`journalDate`** names the journal page a habit is captured on when this update marks it done (`done` false → true). A repeating task (`day_of_week`, `day_of_month`, `day_of_year`) or a task under "One Step At A Time" is appended to that page's `habits` as a plain line; any other task is not written now — the nightly cron adds the day's summary to `achieved` ("Achieved Today"). A habit is captured at most once per day (`capturedTaskIds`), un-ticking never removes the line, and marker characters in the name are escaped. Without `journalDate` the server uses today in `JOURNAL_TIMEZONE` (default `America/New_York`). The capture never fails the task update. Never written to the task document; a malformed value returns `400`.

> Changing `ecd` also logs a `task_rescheduled` event to the TaskArchive (with a `pushedLater` flag when a one-time date moves later). Toggling `done` sets/clears `doneAt`.

> **`vacationMove`** marks a postpone made because of a booked vacation — the Vacation panel sets it when moving a task out of a trip. It is stored on the `task_rescheduled` event, counted as a `vacationMove` rather than a postpone, and excluded from every procrastination signal. The flag is **required** rather than inferred because a trip booked in advance is re-dated before it starts, so the event's own timestamp falls outside every vacation range. Like `reason`, it is never written to the task document; a non-boolean returns `400`.

> **`reason`** annotates a postpone. When the `ecd` change pushes a one-time date later, the (trimmed) `reason` is stored on the `task_rescheduled` event and weighed by the AI insights: a postpone with no reason (or a blank one) is treated as procrastination, a valid reason as a legitimate deferral. It is ignored for non-reschedule updates and is **never** written to the task document. A non-string `reason` returns `400`.

**Request Body (mark done):**

```json
{ "done": true }
```

**Request Body (update name + ECD):**

```json
{
  "name": "Submit report",
  "ecd": { "type": "day_of_week", "value": ["Mon", "Fri"] }
}
```

**Response `200`:** Updated task object.

**Error `400` — invalid name:**

```json
{ "error": "Task name must be a non-empty string" }
```

**Error `400` — invalid done type:**

```json
{ "error": "done must be a boolean" }
```

**Error `400` — priority not a non-negative integer:**

```json
{ "error": "Priority must be a non-negative integer" }
```

**Error `400` — priority out of range:**

```json
{ "error": "Priority must be between 0 and 5" }
```

**Error `400` — invalid ECD:**

```json
{ "error": "ecd.value for type \"date\" must be a YYYY-MM-DD string" }
```

**Error `404`:**

```json
{ "error": "Task not found" }
```

---

### `DELETE /tasks/:id`

Deletes a task. Remaining tasks in the same header are shifted to keep priorities contiguous.

**Request body (optional):**

```ts
{
  reason?: string; // Why the task is being deleted
  noLongerRequired?: boolean; // Valid delete — skip the archive
}
```

When the deleted task is **undone**, `reason` is stored in the archive as a `task_deleted` event and surfaced to AI insights. Clients require it for undone tasks; deleting a *done* task ignores it. Send `noLongerRequired: true` instead for a **valid delete** (the task is simply no longer required): no reason is needed and **nothing is archived**, so it never counts as an abandonment in insights. A non-boolean `noLongerRequired` → `400`. Header-cascade deletes (via `DELETE /headers/:id`) do not archive per-task reasons for undone tasks, but they **do** archive each done task as a `task_completed` event so completion history isn't orphaned.

**Response `200`:**

```json
{ "deleted": "<taskId>" }
```

**Error `400`:** `reason` is present but not a string.

```json
{ "error": "reason must be a string" }
```

**Error `404`:**

```json
{ "error": "Task not found" }
```

### `POST /tasks/:id/makeup`

Covers a habit's **missed** day with an extra session so its streak survives —
"I skipped yesterday, I'll do it twice today." No request body. Appends a
`habit_makeup` archive event for the missed day; the `habit_result` for that
day is left as it was (`completed: false`).

A made-up day **keeps the streak alive** (`currentStreak` / `longestStreak`
count it) but **stays a miss everywhere else** — completion rate,
`missedByDow`, `byHeader.missed`, `lifetimeCompleted` — so those keep telling
the truth about the day itself.

The day that can be made up is the habit's **latest archived day**, and only
when all of these hold (the same rules `GET /insights/stats` uses to report
`habits[].makeUp`, so a client that shows the action from there will not be
refused):

1. It was missed and has not already been made up.
2. It was not a vacation day — an untouched vacation day is a pause, and the
   streak restarts after a break by design.
3. The day before it was not itself a made-up miss — two misses in a row
   cannot be covered, otherwise ticking only "make up yesterday" every day
   would carry a streak forever.
4. It is no more than 7 days old.

Because only the latest day is open, the window closes on its own when the
habit's next scheduled day is archived: a daily habit missed on Monday can be
made up any time on Tuesday; a Mon/Wed/Fri habit missed on Friday, until
Monday's midnight run.

**Response `201`:** the stored event plus `restores`, the current streak the
make-up brings back.

```json
{
  "_id": "...",
  "type": "habit_makeup",
  "taskId": "...",
  "taskName": "Meditate",
  "headerId": "...",
  "headerName": "One Step At A Time",
  "dueDate": "2026-11-30",
  "doneAt": "2026-12-01T18:20:00.000Z",
  "at": "2026-12-01T18:20:00.000Z",
  "restores": 5
}
```

**Error `400`:** the task is not a `day_of_week` habit, or there is nothing open
to make up — `error` says which rule refused it:

```json
{ "error": "2026-11-30 has already been made up" }
```

**Error `404`:**

```json
{ "error": "Task not found" }
```

---

## Events API

Base path: `/events`

### `GET /events`

Returns all events sorted by `priority` ascending (events stored before the
field existed are numbered once, in name order).

**Response `200`:**

```json
[
  {
    "_id": "...",
    "name": "Burger Night",
    "tasks": ["Procure onion", "Procure bun", "Procure patty"],
    "createdAt": "2026-07-10T00:00:00.000Z",
    "updatedAt": "2026-07-10T00:00:00.000Z"
  }
]
```

---

### `POST /events`

Creates a new event template.

**Request Body:**

```json
{
  "name": "Burger Night",
  "tasks": ["Procure onion", "Procure bun", "Procure patty"]
}
```

| Field   | Required | Type     | Notes                                            |
| ------- | -------- | -------- | ------------------------------------------------ |
| `name`  | Yes      | string   | Non-empty; trimmed                               |
| `tasks` | Yes      | string[] | Non-empty array of non-empty strings; trimmed    |

**Response `201`:** the created event.

**Error `400`:**

```json
{ "error": "tasks must be a non-empty array of strings" }
```

---

### `PUT /events/:id`

Updates an event's `name`, `tasks` and/or `priority`. All fields are optional
but must pass the same validation as `POST /events` when present (`priority` a
non-negative integer within the current range). A `priority` change shifts the
events in between to keep `0..n-1` contiguous; new events are appended at the
end.

**Response `200`:** the updated event.
**Error `400`:** invalid name, tasks or priority (including out of range).
**Error `404`:** event not found.

---

### `DELETE /events/:id`

Deletes an event template. Tasks previously added to the todo are untouched.

**Response `200`:**

```json
{ "deleted": "..." }
```

**Error `404`:** event not found.

---

## Life Events API

Base path: `/lifeevents`

### `GET /lifeevents`

Returns all life events sorted by `priority` ascending.

**Response `200`:**

```json
[
  {
    "_id": "...",
    "name": "Wife's birthday",
    "date": "7/3",
    "lastAddedYear": 2026,
    "done": false,
    "todoTaskId": null,
    "priority": 0,
    "createdAt": "2026-07-24T00:00:00.000Z",
    "updatedAt": "2026-07-24T00:00:00.000Z"
  }
]
```

---

### `POST /lifeevents`

Creates a new life event. Priority is auto-assigned (appended at the end);
`lastAddedYear` is baselined server-side (see the data model).

**Request Body:**

```json
{ "name": "Wife's birthday", "date": "7/3" }
```

| Field  | Required | Type   | Notes                                                                       |
| ------ | -------- | ------ | --------------------------------------------------------------------------- |
| `name` | Yes      | string | Non-empty; trimmed                                                          |
| `date` | Yes      | string | `"D/M"` (trimmed, no zero-padding, no year). Month 1–12, day valid for the month; Feb 29 allowed (fires on Feb 28 in non-leap years) |

**Response `201`:** the created life event (`done: false`, `todoTaskId: null`).

**Error `400`:**

```json
{ "error": "Life event date must be a \"D/M\" string, e.g. \"7/3\"" }
```

---

### `PUT /lifeevents/:id`

Updates a life event's `name`, `date`, `done`, `todoTaskId` and/or
`priority`. All fields are optional but validated as on create when present.
A date **change** re-baselines `lastAddedYear` (a no-op date write does
not). Priority changes shift the other life events to keep contiguous
`0..n-1` order, same as projects. Clients toggle `done` here when the linked
todo task is toggled (and vice versa) so the two views agree.

**Response `200`:** the updated life event.
**Error `400`:** validation error (including out-of-range priority).
**Error `404`:** life event not found.

---

### `DELETE /lifeevents/:id`

Deletes a life event and shifts remaining life event priorities. The todo
task created from it this year (if any) is kept.

**Response `200`:**

```json
{ "deleted": "..." }
```

**Error `404`:** life event not found.

---

## Affirmations API

Base path: `/affirmations`

### `GET /affirmations`

Returns all affirmations sorted by `createdAt` ascending (order added).

**Response `200`:**

```json
[
  {
    "_id": "...",
    "name": "Thank you blessing",
    "createdAt": "2026-07-10T00:00:00.000Z",
    "updatedAt": "2026-07-10T00:00:00.000Z"
  }
]
```

---

### `POST /affirmations`

Creates a new affirmation.

**Request Body:**

```json
{
  "name": "Thank you blessing"
}
```

| Field  | Required | Type   | Notes              |
| ------ | -------- | ------ | ------------------ |
| `name` | Yes      | string | Non-empty; trimmed |

**Response `201`:** the created affirmation.

**Error `400`:**

```json
{ "error": "Affirmation name must be a non-empty string" }
```

---

### `PUT /affirmations/:id`

Updates an affirmation's `name`. It must pass the same validation as
`POST /affirmations`.

**Response `200`:** the updated affirmation.
**Error `400`:** invalid name.
**Error `404`:** affirmation not found.

---

### `DELETE /affirmations/:id`

Deletes an affirmation.

**Response `200`:**

```json
{ "deleted": "..." }
```

**Error `404`:** affirmation not found.

---

## Calls API

Base path: `/calls`

### `GET /calls`

Returns all calls sorted by `priority` ascending (calls stored before the field
existed are numbered once, in the order they were added).

**Response `200`:**

```json
[
  {
    "_id": "...",
    "name": "Grandma",
    "frequency": "biweekly",
    "done": false,
    "doneAt": null,
    "priority": 0,
    "createdAt": "2026-07-10T00:00:00.000Z",
    "updatedAt": "2026-07-10T00:00:00.000Z"
  }
]
```

---

### `POST /calls`

Creates a new call. New calls start undone (`done: false`, `doneAt: null`) and
are appended at the end of the order (`priority` = number of calls).

**Request Body:**

```json
{
  "name": "Grandma",
  "frequency": "biweekly"
}
```

| Field       | Required | Type   | Notes                             |
| ----------- | -------- | ------ | --------------------------------- |
| `name`      | Yes      | string | Non-empty; trimmed                |
| `frequency` | Yes      | string | Exactly `biweekly` or `monthly`   |

**Response `201`:** the created call.

**Error `400`:**

```json
{ "error": "Call frequency must be \"biweekly\" or \"monthly\"" }
```

---

### `PUT /calls/:id`

Updates a call's `name`, `frequency`, `done` and/or `priority`. All fields are
optional but must pass the same validation as `POST /calls` when present
(`done` must be a boolean, `priority` a non-negative integer within the current
range). Setting `done` to `true` stamps `doneAt` with the current ISO time;
setting `done` to `false` clears it to `null` (mirrors Task semantics). A
`priority` change shifts the calls in between to keep `0..n-1` contiguous.

**Response `200`:** the updated call.
**Error `400`:** invalid name, frequency, done or priority (including out of range).
**Error `404`:** call not found.

---

### `DELETE /calls/:id`

Deletes a call.

**Response `200`:**

```json
{ "deleted": "..." }
```

**Error `404`:** call not found.

---

## Vacations API

Base path: `/vacations`

Ranges are inclusive at both ends and may not overlap. They are never pruned —
they are the only record that makes past insights re-derivable.

---

### `GET /vacations`

Returns every stored vacation, oldest `startDate` first.

**Response `200`:**

```json
[
  {
    "_id": "...",
    "startDate": "2026-09-03",
    "endDate": "2026-09-15",
    "note": "Kerala trip",
    "createdAt": "2026-08-20T00:00:00.000Z",
    "updatedAt": "2026-08-20T00:00:00.000Z"
  }
]
```

---

### `GET /vacations/status`

Whether today (UTC) is a vacation day, with the day counts, anything upcoming,
and anything that just ended. Clients render their banner from this rather
than re-deriving the date maths.

**Response `200`:**

```json
{
  "today": "2026-09-07",
  "onVacation": true,
  "active": {
    "_id": "...",
    "startDate": "2026-09-03",
    "endDate": "2026-09-15",
    "note": "Kerala trip",
    "totalDays": 13,
    "dayOfVacation": 5,
    "daysRemaining": 8
  },
  "upcoming": [],
  "justReturnedFrom": null
}
```

`justReturnedFrom` reports a vacation that ended within the last **3 days**
(`{ startDate, endDate, days, daysAgo }`), which is what drives the "returned
from an N-day break" framing on the first report back. The grace window means
one missed cron night does not cost the user that report.

---

### `GET /vacations/:id/tasks`

The undone one-time `date` tasks scheduled inside the vacation, oldest date
first, each with a denormalized `headerName`. This is the re-date list the
Vacation panel works through.

Recurring tasks (`day_of_week`, `day_of_month`, `day_of_year`) are
deliberately **absent**: they cannot be moved without permanently rewriting
their schedule, so those days are exempted instead.

**Response `200`:** array of tasks, each with `headerName`.
**Error `404`:** vacation not found.

---

### `POST /vacations`

Books a vacation.

**Request Body:**

```json
{
  "startDate": "2026-09-03",
  "endDate": "2026-09-15",
  "note": "Kerala trip"
}
```

| Field       | Required | Type   | Notes                                       |
| ----------- | -------- | ------ | ------------------------------------------- |
| `startDate` | Yes      | string | `"YYYY-MM-DD"`; first vacation day          |
| `endDate`   | Yes      | string | `"YYYY-MM-DD"`; last vacation day, `>= startDate` |
| `note`      | No       | string | Free text, may be empty                     |

**Response `201`:** the created vacation.

**Error `400`:**

```json
{ "error": "Vacation overlaps an existing one (2026-09-01 to 2026-09-10)" }
```

Also `400` for a malformed date (`"startDate must be a YYYY-MM-DD string"`) or
`endDate` before `startDate` (`"endDate must be on or after startDate"`).

---

### `PUT /vacations/:id`

Corrects a vacation's `startDate`, `endDate` and/or `note` — the
forgot-to-book-it case and the home-early case. All fields optional. The
**resulting** range is validated, not just the fields sent, and the row being
edited is never treated as overlapping itself.

**Response `200`:** the updated vacation.
**Error `400`:** invalid date, inverted range, or an overlap with another vacation.
**Error `404`:** vacation not found.

---

### `DELETE /vacations/:id`

Deletes a vacation — and with it the forgiveness it granted, since archive
events carry no vacation flag of their own.

**Response `200`:**

```json
{ "deleted": "..." }
```

**Error `404`:** vacation not found.

---

## On-call API

Base path: `/oncall`. Shifts are a record only — see the `OnCall` model.

### `GET /oncall`

Shifts that end yesterday (UTC) or later — `endDate`, else `date` — ordered by
`date` then `start`. A multi-day shift that started days ago is listed while it
runs.

**Response `200`:** `OnCall[]`

### `POST /oncall`

```json
{ "date": "2026-11-16", "start": "09:00", "end": "22:00", "type": "primary", "note": "" }
```

```json
{ "date": "2026-12-18", "endDate": "2026-12-21", "start": "18:00", "end": "09:00" }
```

`date`, `start` and `end` are required; `endDate` is optional (stored as
`null` when omitted); `type` defaults to `"primary"`; `note` is optional.

**Response `201`:** the created `OnCall`.

**Error `400`:** malformed date/time/type/`endDate`, an `endDate` before
`date` (`"endDate must be on or after date"`), a shift that doesn't end after
it starts (`"start and end must differ"`, or with an `endDate` `"the shift must
end after it starts"`), a shift that ended before yesterday, or an overlap with
an existing shift
(`"Shift overlaps an existing one (2026-11-16 09:00–22:00)"`).

### `PUT /oncall/:id`

Partial update of any of `date`, `start`, `end`, `endDate`, `type`, `note`
(`endDate: null` makes it a shift that ends on its own `date` again). The resulting
shift is validated as a whole (same rules as create; the shift never overlaps
itself).

**Response `200`:** the updated `OnCall`. **Error `400`** / **`404`**.

### `DELETE /oncall/:id`

**Response `200`:**

```json
{ "deleted": "..." }
```

**Error `404`:** shift not found.

---

## Journal API

Base path: `/journal`. Pages are keyed by date, not id — see the
`JournalPage` model. Every `:date` must be a real calendar day in
`YYYY-MM-DD` form, otherwise **400**
`{ "error": "Journal date must be a valid YYYY-MM-DD date" }`.

### `GET /journal?from=YYYY-MM-DD&to=YYYY-MM-DD`

Stored pages (days with something written), oldest first. `from` and `to` are
optional and inclusive. The clients use it to mark written days on a calendar.

**Response `200`:** `JournalPage[]`. **Error `400`:** a malformed bound
(`"from must be a valid YYYY-MM-DD date"`).

### `GET /journal/:date`

**Response `200`:** the stored page, or — for a day with nothing written — a
blank page: `_id`, `createdAt`, `updatedAt` are `null`, lists empty, `notes`
`""`. Never 404 for a valid date.

### `PUT /journal/:date`

Upsert: creates the page if needed and changes only the fields sent.

```json
{
  "habits": ["**Dhun** - 100ct", "Walk"],
  "achieved": ["Call the bank", "__Tax__ documents"],
  "notes": "Quiet day.\n~~Gym~~ tomorrow."
}
```

- Each list is an array of strings, at most 200 lines of at most 2000
  characters. Lines are trimmed, a newline inside a line becomes a space and
  blank lines are dropped — except that up to **two leading tab characters**
  are kept: they are the line's nesting level (see JournalPage). More than
  two are cut to two, and a line with nothing after its tabs is dropped.
- `notes` is a string of at most 20000 characters; CRLF becomes LF and
  trailing whitespace is trimmed.
- `base` (optional) is `{ habits?, achieved? }`: a list sent, as the client
  last saw it. Lines added, changed or deleted on the server since then (a
  habit ticked on another device, the nightly summary) are kept, and the
  response holds the merged list. A line changed on both sides stays in both
  versions. Without `base` the list sent replaces the stored one. Both clients
  send only the fields that changed, with `base` for each list.
- A page left with no lines and no notes is **deleted** and the blank page
  returned (`_id: null`).

**Response `200`:** the saved `JournalPage` (or the blank page).
**Error `400`:** an invalid date or field.

`capturedTaskIds` is server-owned: a `PUT` never changes it. Old clients'
`shortTasks` / `longTasks` fields are ignored.

### `DELETE /journal/:date`

**Response `200`:**

```json
{ "deleted": "2026-12-04" }
```

**Error `404`:** no page stored for that day.

---

## Goals API

Base path: `/goals`

### `GET /goals`

Returns all goals sorted by `priority` ascending. Goals stored before the
`priority` field existed are backfilled in name order on first read, so an
existing list keeps the order it had under the old name-ascending sort.

**Response `200`:**

```json
[
  {
    "_id": "...",
    "name": "Improve Health",
    "steps": [
      {
        "name": "Wake up at 6",
        "status": "under_progress",
        "days": ["Mon", "Tue", "Wed", "Thu", "Fri"]
      },
      {
        "name": "Have 1 fruit a day",
        "status": "pending",
        "days": ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]
      }
    ],
    "createdAt": "2026-07-11T00:00:00.000Z",
    "updatedAt": "2026-07-11T00:00:00.000Z"
  }
]
```

---

### `POST /goals`

Creates a new goal.

**Request Body:**

```json
{
  "name": "Improve Health",
  "steps": [
    {
      "name": "Wake up at 6",
      "status": "under_progress",
      "days": ["Mon", "Tue", "Wed", "Thu", "Fri"]
    },
    { "name": "Have 1 fruit a day" }
  ]
}
```

| Field   | Required | Type       | Notes                                                                             |
| ------- | -------- | ---------- | --------------------------------------------------------------------------------- |
| `name`  | Yes      | string     | Non-empty; trimmed                                                                 |
| `steps` | No       | GoalStep[] | Defaults to `[]`. Each step needs a non-empty `name` (trimmed), and two steps of one goal can't share a name (ignoring case → 400; twins already stored are tolerated); `status` optional (`pending`/`under_progress`, defaults to `pending`; legacy `active`/`achieved` normalized to `under_progress`); `days` optional (non-empty array of `"Sun".."Sat"`, deduped and sorted into week order, defaults to all seven) |

**Response `201`:** the created goal.

**Error `400`:**

```json
{ "error": "Step status must be one of: pending, under_progress" }
```

```json
{ "error": "Step days must be a non-empty array of: Sun, Mon, Tue, Wed, Thu, Fri, Sat" }
```

---

### `PUT /goals/:id`

Updates a goal's `name`, `steps` and/or `priority`. All fields are optional
but must pass the same validation as `POST /goals` when present. `steps` is
replaced wholesale — send the full list to add, rename, reorder, remove or
change the status or days of steps (an empty array clears them). Changing
`priority` moves the goal and shifts the others so priorities stay contiguous
`0..n-1`, the same scheme headers and projects use.

**Response `200`:** the updated goal.
**Error `400`:** priority is not a non-negative integer, or is outside
`0..n-1`.
**Error `404`:** goal not found.

---

### `DELETE /goals/:id`

Deletes a goal. Tasks previously added to the todo from its steps are untouched.

**Response `200`:**

```json
{ "deleted": "..." }
```

**Error `404`:** goal not found.

---

## Projects API

Base path: `/projects`

### `GET /projects`

Returns all projects sorted by `priority` ascending.

**Response `200`:**

```json
[
  {
    "_id": "...",
    "name": "Automated Stock Market",
    "priority": 0,
    "tasks": [
      {
        "name": "get data from EODHD",
        "notes": "use the v2 API key",
        "date": "2026-08-01",
        "done": false,
        "todoTaskId": "..."
      },
      { "name": "get data from Nasdaq", "notes": "", "date": null, "done": false, "todoTaskId": null }
    ],
    "createdAt": "2026-07-24T00:00:00.000Z",
    "updatedAt": "2026-07-24T00:00:00.000Z"
  }
]
```

---

### `POST /projects`

Creates a new project. Priority is auto-assigned (appended at the end).

**Request Body:**

```json
{
  "name": "Automated Stock Market",
  "tasks": [
    { "name": "get data from EODHD", "notes": "use the v2 API key", "date": "2026-08-01" },
    { "name": "get data from Nasdaq" }
  ]
}
```

| Field   | Required | Type          | Notes                                                                            |
| ------- | -------- | ------------- | -------------------------------------------------------------------------------- |
| `name`  | Yes      | string        | Non-empty; trimmed                                                                |
| `tasks` | No       | ProjectTask[] | Defaults to `[]`. Each task needs a non-empty `name` (trimmed); `notes` optional string (default `""`, mirrored onto the linked todo task); `date` optional (`"YYYY-MM-DD"` or `null`, default `null`); `done` optional boolean (default `false`); `todoTaskId` optional string/`null` (default `null`). The list is re-sorted into dated undone → undated undone → done |

**Response `201`:** the created project.

**Error `400`:**

```json
{ "error": "Task date must be a YYYY-MM-DD string or null" }
```

---

### `PUT /projects/:id`

Updates a project's `name`, `tasks` and/or `priority`. All fields are
optional but must pass the same validation as `POST /projects` when present.
`tasks` is replaced wholesale — send the full list to add, rename, reorder,
remove or change the date/done state of tasks (an empty array clears them;
the server re-sorts so dated undone tasks come first, then undated undone
ones, then done tasks at the bottom). Priority changes shift the other
projects to keep contiguous `0..n-1` order, same as headers.

**Response `200`:** the updated project.
**Error `400`:** validation error (including out-of-range priority).
**Error `404`:** project not found.

---

### `DELETE /projects/:id`

Deletes a project and shifts remaining project priorities. Its todo header and
the tasks previously added from its dated tasks are kept, but the header is
unlinked (`projectId: null`) so it leaves the project block.

**Response `200`:**

```json
{ "deleted": "...", "headersUnlinked": 1 }
```

**Error `404`:** project not found.

---

## Cron Job

The cron job runs daily at UTC midnight and performs the following steps to maintain task state and history.

**What fires it depends on the host.** On a long-lived server (`npm start`, `npm run dev`) `scheduleCron()` registers an in-process `node-cron` schedule in the `Etc/UTC` timezone, with a UTC `setInterval` fallback. On a **serverless** host — which is where this API is deployed — no timer survives between requests, so `scheduleCron()` declines and the schedule lives in the GitHub Actions workflow [`.github/workflows/daily-cron.yml`](.github/workflows/daily-cron.yml), which issues a **GET** to `/cron/run` at 12:05 AM America/New_York (it schedules both 04:05 and 05:05 UTC and skips whichever isn't midnight in New York, so it follows EST/EDT). If the workflow fails it adds a "Run cron for Tasks" task (ECD = today, New York) under a "Cron" header — created if missing, and not duplicated on a same-day re-run — so a missed night shows up on the todo list.

### Cron Steps

| Step | Trigger            | Action                                                                          |
| ---- | ------------------ | ------------------------------------------------------------------------------- |
| —    | Every day, first   | Add the **finished day's summary** to its journal page (`achieved`), below the user's own lines and without repeating them. Requires `GEMINI_API_KEY`; looks back 3 days so a missed night is caught up; failure never fails the run. Reported as `journalDaysWritten` / `journalSkipped` |
| 0    | Every day          | Archive **yesterday's** habit (`day_of_week`) and recurring (`day_of_month` / `day_of_year`) outcomes to TaskArchive (idempotent per dueDate; due days are resolved against yesterday's month, so a 31st task is archived on Feb 28) |
| 1    | Every day          | When a `day_of_year` task's month/day resolves to today (and its stored year is in the past), advance the year to the current year and mark the task undone. Feb 29 resolves to Feb 28 in non-leap years — the stored **day is never rewritten**, so the task returns to Feb 29 in the next leap year |
| 2    | Every day          | Mark tasks with a `day_of_week` ECD matching today as undone (`doneAt` cleared) |
| 3    | Every day          | Mark tasks with a `day_of_month` ECD containing today as undone (`doneAt` cleared). Values are resolved against the current month's length, so `[31]` is due on Feb 28; the stored value is **never rewritten** |
| 4    | Every day          | Archive then delete tasks that are **done** and have a `date` ECD or no ECD; deleted tasks linked from a long-term project (`ProjectTask.todoTaskId`) mark that project task `done` (link cleared, `date` kept, task re-sorted to the bottom of the project), and tasks linked from a life event (`LifeEvent.todoTaskId`) mark that event `done` (link cleared; the event is never deleted) |
| 5    | Every day          | Delete headers that have **no tasks** (including ones emptied by step 4), then re-assert the header order: priorities contiguous (`0..n-1`) **and** project headers in their projects' order (see [Project header ordering](#project-header-ordering)). Also repairs `projectId` links |
| 6    | Every day          | Add **due life events** to the todo: for every life event whose `"D/M"` resolves to today (Feb 29 → Feb 28 in non-leap years) and whose `lastAddedYear` is behind the current year, create a linked one-time `date` task named after it under an **"Events"** header (matched case-insensitively, created otherwise), reset `done` and advance `lastAddedYear` (what makes same-day reruns idempotent). Skipped while a linked task still exists, so occurrences never stack |
| 7    | Every day          | Re-sort each header: undone tasks by next upcoming ECD ascending, done tasks last. Same-day ties keep their existing relative order (stable sort); only `priority` is written — `updatedAt` is untouched |
| 8    | 15th / last day of month | Archive a `call_result` event for every **due** call (done and missed; idempotent per dueDate), then reset done calls (`done: false`, `doneAt: null`): `biweekly` calls are due on the 15th; **all** calls on the last day of the month. No-op on other days |
| 9    | Every day          | Refresh the `InsightStats` snapshot: recompute habit streaks/rates, on-time vs late tasks, reschedules, deletions, per-header rollups and call results over the last 28 days of `TaskArchive` and replace the stored document. **No AI, no `GEMINI_API_KEY`, not suppressed by `skipInsights`** — streaks stay current nightly. Failure never fails the run (`statsRefreshed: false`) |
| 10   | Every day          | **Summarise, then prune the archive**: fold `TaskArchive` events older than `ARCHIVE_RETENTION_DAYS` (default 30) into `ArchiveSummary` — one document per calendar month, kept forever — then delete the raw events. The cutoff is a **UTC day boundary** (only whole days are pruned) measured from the **real** clock, not the run's `date` override; the fold is idempotent per source day. Retention is clamped up to the 28-day insights window. Reports `archiveEventsPruned`, `archiveEventsFolded`, `archiveMonthsSummarised`, `archiveCutoff` |
| 11   | Every day          | **Trim stored insight reports**: keep only the newest `INSIGHT_RETENTION_COUNT` (default 100 — the `/insights/history` ceiling, so older reports are unreachable anyway). No roll-up: a report is prose derived from `TaskArchive`, whose numbers survive in `ArchiveSummary`. Retention is floored at the ceiling. Reports `insightReportsPruned` |
| 12   | Every day          | **Delete ended on-call shifts**: remove `OnCalls` that ended before yesterday (relative to the run's day) — judged by `endDate`, else `date`, so a multi-day shift stays while it runs. Yesterday is kept because a shift ending then may still be running in the user's timezone. Nothing else in the cron reads on-call. Reports `onCallPruned` |
| —    | Every day          | Generate the AI insight report — once per **UTC day**. Requires `GEMINI_API_KEY`; skipped in tests; failure never fails the run. Every run reports `insightGenerated`, plus an `insightSkipped` reason whenever it is `false` (see the table under `POST /cron/run`). `POST /insights/generate` bypasses the once-per-day gate |

#### Resolving "next upcoming ECD" for step 7

| `type`         | Next due date                                                                              |
| -------------- | ------------------------------------------------------------------------------------------ |
| `date`         | The date itself — a past date sorts first, so overdue one-offs surface at the top          |
| `day_of_week`  | The nearest upcoming day in `value`, today included                                        |
| `day_of_month` | The nearest upcoming day in `value` this month or next, each clamped to that month's length |
| `day_of_year`  | The **next anniversary** of the stored day/month on or after today (Feb 29 → Feb 28 in non-leap years). The stored year records the last consumed occurrence and is not used for sorting |
| _none_         | Sorts last among undone tasks                                                              |

All date operations in the cron run in UTC.

### `GET /cron/status`

Returns stats from the most recent cron run.

**Response `200`:**

```json
{
  "lastRanAt": "2026-01-01T00:00:00.000Z",
  "tasksDeleted": 2,
  "tasksMarkedUndone": 3,
  "tasksClamped": 1,
  "headersDeleted": 0,
  "headersReprioritized": 2,
  "headersReordered": 4,
  "projectTasksCompleted": 1,
  "lifeEventsCompleted": 0,
  "lifeEventTasksCreated": 1,
  "callsReset": 0
}
```

**Error `404`** — cron has never run:

```json
{ "error": "Cron has not run yet" }
```

---

### `POST /cron/run`

Manually triggers the cron job with an optional date override in the request body.

**Request Body:**

```json
{
  "date": "2026-01-01",
  "skipInsights": true
}
```

| Field          | Required | Notes                                                                                          |
| -------------- | -------- | ---------------------------------------------------------------------------------------------- |
| `date`         | No       | ISO date string; defaults to today (UTC)                                                       |
| `skipInsights` | No       | Skip the AI insight report for this run (used by e2e tests to avoid a real Gemini API call). Does **not** skip the step-9 stats snapshot, which costs nothing |

**Response `200`:**

```json
{
  "ranAt": "2026-01-01T00:00:00.000Z",
  "onVacation": false,
  "tasksDeleted": 2,
  "tasksMarkedUndone": 3,
  "tasksClamped": 1,
  "headersDeleted": 0,
  "headersReprioritized": 2,
  "headersReordered": 4,
  "projectTasksCompleted": 1,
  "lifeEventsCompleted": 0,
  "lifeEventTasksCreated": 1,
  "outcomesArchived": 5,
  "callsReset": 0,
  "statsRefreshed": true,
  "archiveEventsPruned": 8,
  "archiveEventsFolded": 8,
  "archiveMonthsSummarised": 1,
  "archiveCutoff": "2026-07-20",
  "insightReportsPruned": 1,
  "onCallPruned": 0,
  "journalDaysWritten": ["2025-12-31"],
  "insightGenerated": true
}
```

`journalDaysWritten` lists the days whose summary this run added to the journal.
`journalSkipped` is present when a day was not written: `opted-out`, `test-env`,
`no-api-key`, `nothing-new` (nothing done, or already there), `busy` (the model;
the next runs try again) or `error` (`journalError` has the message).

`insightGenerated` is **always present**, and whenever it is `false` an
`insightSkipped` reason says why:

| `insightSkipped` | Meaning                                                                       |
| ---------------- | ----------------------------------------------------------------------------- |
| `opted-out`      | The caller passed `skipInsights: true`                                         |
| `test-env`       | `NODE_ENV=test`                                                                |
| `no-api-key`     | No `GEMINI_API_KEY` configured on the server                                   |
| `vacation`       | The run's day falls inside a booked vacation — no report is wanted             |
| `not-due`        | Today's report already exists (the report fires once per UTC day)              |
| `no-data`        | The archive window is empty, so there is nothing to write about                |
| `error`          | The model call failed; `insightError` carries the message and the run still succeeded |

**Error `500`:**

```json
{ "error": "..." }
```

---

### `GET /cron/run`

Triggers the cron job. No request body needed. **This is the production daily
trigger** — the GitHub Actions workflow `.github/workflows/daily-cron.yml` calls
it at 12:05 AM America/New_York.

**Response `200`:**

```json
{
  "ranAt": "2026-01-01T00:00:00.000Z",
  "onVacation": false,
  "tasksDeleted": 2,
  "tasksMarkedUndone": 3,
  "tasksClamped": 1,
  "headersDeleted": 0,
  "headersReprioritized": 2,
  "headersReordered": 4,
  "projectTasksCompleted": 1,
  "lifeEventsCompleted": 0,
  "lifeEventTasksCreated": 1,
  "outcomesArchived": 5,
  "callsReset": 0,
  "statsRefreshed": true,
  "archiveEventsPruned": 8,
  "archiveEventsFolded": 8,
  "archiveMonthsSummarised": 1,
  "archiveCutoff": "2026-07-20",
  "insightReportsPruned": 1,
  "onCallPruned": 0,
  "journalDaysWritten": ["2025-12-31"],
  "insightGenerated": true
}
```

Same `insightGenerated` / `insightSkipped` contract as `POST /cron/run` above.

**Error `500`:**

```json
{ "error": "..." }
```

---

### `GET /cron/details`

Returns stats from the most recent cron run. Alias for `GET /cron/status`.

**Response `200`:**

```json
{
  "lastRanAt": "2026-01-01T00:00:00.000Z",
  "tasksDeleted": 2,
  "tasksMarkedUndone": 3,
  "tasksClamped": 1,
  "headersDeleted": 0,
  "headersReprioritized": 2,
  "headersReordered": 4,
  "projectTasksCompleted": 1,
  "lifeEventsCompleted": 0,
  "lifeEventTasksCreated": 1,
  "callsReset": 0
}
```

**Error `404`** — cron has never run:

```json
{ "error": "Cron has not run yet" }
```

---

## Archive API

Base path: `/archive`

### `GET /archive?days=28&type=habit_result`

Returns raw TaskArchive events for the period, oldest first.

**Query Parameters:**

| Parameter | Required | Description                                                                  |
| --------- | -------- | ---------------------------------------------------------------------------- |
| `days`    | No       | How many days back to fetch (default 28, max 365). **Raw events only exist inside the retention window** (`ARCHIVE_RETENTION_DAYS`, default 30), so a larger `days` returns whatever survives — use `GET /archive/summary` for older history |
| `type`    | No       | Filter: `habit_result`, `habit_makeup`, `task_result`, `task_completed`, `task_rescheduled`, `task_deleted`, `call_result` |

**Response `200`:**

```json
[
  {
    "_id": "...",
    "type": "habit_result",
    "taskId": "...",
    "taskName": "Meditate",
    "headerId": "...",
    "headerName": "Health",
    "scheduledDays": ["Mon", "Wed", "Fri"],
    "dueDate": "2026-07-03",
    "completed": true,
    "doneAt": "2026-07-03T14:05:00.000Z",
    "at": "2026-07-04T00:00:01.000Z"
  }
]
```

`habit_makeup` events are logged by [`POST /tasks/:id/makeup`](#post-tasksidmakeup) when the user covers a missed habit day. `dueDate` is the **missed** day, not the day of the tap:

```json
{
  "_id": "...",
  "type": "habit_makeup",
  "taskId": "...",
  "taskName": "Meditate",
  "headerId": "...",
  "headerName": "Health",
  "dueDate": "2026-07-03",
  "doneAt": "2026-07-04T19:30:00.000Z",
  "at": "2026-07-04T19:30:00.000Z"
}
```

`call_result` events (logged by cron step 8 at each period boundary, before the reset) have no header fields:

```json
{
  "_id": "...",
  "type": "call_result",
  "callId": "...",
  "callName": "Grandma",
  "frequency": "biweekly",
  "dueDate": "2026-07-15",
  "completed": false,
  "doneAt": null,
  "at": "2026-07-15T00:00:01.000Z"
}
```

`task_rescheduled` events carry both annotations the insights read — the user's optional postpone `reason` and the `vacationMove` flag set when the Vacation panel moves a task out of a booked trip:

```json
{
  "_id": "...",
  "type": "task_rescheduled",
  "taskId": "...",
  "taskName": "Ship report",
  "headerId": "...",
  "headerName": "Work",
  "fromEcd": { "type": "date", "value": "2026-09-07" },
  "toEcd": { "type": "date", "value": "2026-09-16" },
  "pushedLater": true,
  "reason": null,
  "vacationMove": true,
  "at": "2026-08-20T09:15:00.000Z"
}
```

`task_deleted` events are logged by the Task model when an **undone** task is deleted manually (see `DELETE /tasks/:id`), carrying the user's `reason` — except a delete marked `noLongerRequired`, which logs nothing:

```json
{
  "_id": "...",
  "type": "task_deleted",
  "taskId": "...",
  "taskName": "Learn cello",
  "headerId": "...",
  "headerName": "Hobbies",
  "ecdType": "date",
  "ecd": { "type": "date", "value": "2026-08-01" },
  "reason": "Too big, kept putting it off",
  "taskCreatedAt": "2026-07-01T09:00:00.000Z",
  "at": "2026-07-18T11:20:00.000Z"
}
```

### `GET /archive/summary`

Returns the permanent monthly roll-ups, **oldest month first**. Cron step 10
writes these as raw events age out of the retention window, so this is the only
place history older than `ARCHIVE_RETENTION_DAYS` still exists.

Monthly totals only — per-day detail is **not** recoverable from it.

**Response `200`:**

```json
[
  {
    "_id": "...",
    "month": "2026-07",
    "days": ["2026-07-01", "2026-07-02"],
    "eventCount": 412,
    "vacationDays": 4,
    "habits": [
      { "taskName": "Meditate", "headerName": "Health", "scheduled": 22, "completed": 19, "paused": 4, "madeUp": 1 }
    ],
    "recurring": [
      { "taskName": "Pay rent", "headerName": "Admin", "ecdType": "day_of_month", "scheduled": 1, "completed": 1, "paused": 0 }
    ],
    "calls": [
      { "callName": "Grandma", "frequency": "biweekly", "scheduled": 2, "completed": 1, "exempt": 0 }
    ],
    "oneTimeTasks": { "completed": 14, "onTime": 11, "late": 3 },
    "reschedules": { "total": 5, "pushedLater": 4, "pushedLaterNoReason": 2, "vacationMoves": 1 },
    "deletions": { "count": 2, "withReason": 1, "duringVacation": 0 },
    "byHeader": [
      { "headerName": "Health", "completed": 19, "missed": 3, "paused": 4, "reschedules": 1, "deleted": 0 }
    ],
    "firstAt": "2026-07-01T00:00:03.000Z",
    "lastAt": "2026-07-31T23:59:00.000Z",
    "updatedAt": "2026-08-30T00:00:04.000Z"
  }
]
```

`days` lists the source days already folded into the month — the guard that
stops a repeated cron run counting a day twice. Calls are deliberately absent
from `byHeader`; they have no header. A habit's `madeUp` counts the missed days
the user covered with a make-up that month; those days are still in
`scheduled` and not in `completed`.

**Vacation rules are applied at fold time**, and have to be: the live stats
re-derive them on every read, but these totals outlive the events they came
from. Once step 10 deletes the raw days nothing can re-derive them, so
`vacationDays`, `paused`, `exempt`, `vacationMoves` and `duringVacation` are
the surviving trace of a break. One consequence: correcting a vacation range
more than `ARCHIVE_RETENTION_DAYS` after the fact does **not** revise a month
that has already been folded. Summaries written before vacation existed are
normalized on read, so a missing counter can never become `NaN`.

Returns `[]` before anything has been pruned.

---

## Insights API

Base path: `/insights`

### `GET /insights/stats?days=28`

Exact computed stats over the archive — no AI involved. Returns per-habit completion rates, current/longest streaks, missed-by-weekday counts, one-time-task slippage, reschedule counts, manual-deletion counts (`deletions` — from `task_deleted` events), per-header rollups, and per-person call completion (`calls` — from `call_result` events; calls are excluded from `byHeader` since they have no header).

**Slippage is a whole-UTC-calendar-day count**: `slippageDays` is the number of days between the date the task was scheduled for (`plannedFor` — the *postponed-to* ECD when the user rescheduled it, since a postpone rewrites `task.ecd` before the archive event is written) and the calendar day `doneAt` falls on. Both sides are snapped to midnight UTC before subtracting, so a task ticked off at any time of day on its scheduled date is `0`, one done the next day is `1`, and one finished early is negative. Events with a null `plannedFor` (recurring or no-ECD tasks) get `slippageDays: null` and are excluded from the rollups.

**Finishing on or before the planned date counts as good.** Each entry in `oneTimeTasks.recent` carries `onTime` — `true` when `slippageDays <= 0`, `false` when it is positive, `null` when there is no `plannedFor` — and `oneTimeTasks` rolls those up as `onTimeCount` / `lateCount`. `avgSlippageDays` measures **lateness only**: early and on-the-day completions contribute `0` rather than a negative number, so an early finish can never cancel out a late one. It is `null` when no completed task had a `plannedFor`.

**Response `200`** (abridged):

```json
{
  "periodDays": 28,
  "eventCount": 42,
  "habits": [
    {
      "taskName": "Meditate",
      "headerName": "Health",
      "scheduledDays": ["Mon", "Wed", "Fri"],
      "scheduled": 12,
      "completed": 10,
      "pausedDays": 3,
      "lifetimeCompleted": 214,
      "completionRate": 83,
      "currentStreak": 4,
      "longestStreak": 7,
      "madeUpDays": 1,
      "makeUp": null,
      "missedByDow": { "Fri": 2 },
      "recentResults": [{ "dueDate": "2026-07-03", "completed": true, "vacation": false, "madeUp": false }]
    }
  ],
  "recurringTasks": [],
  "oneTimeTasks": {
    "completedCount": 9,
    "onTimeCount": 6,
    "lateCount": 3,
    "avgSlippageDays": 1.4,
    "recent": [
      {
        "taskName": "Ship report",
        "headerName": "Work",
        "plannedFor": "2026-07-06",
        "doneAt": "2026-07-04T18:00:00.000Z",
        "slippageDays": -2,
        "adjustedSlippageDays": -2,
        "onTime": true
      }
    ]
  },
  "reschedules": [
    {
      "taskName": "Write blog",
      "headerName": "Health",
      "total": 3,
      "pushedLater": 3,
      "pushedLaterWithReason": 1,
      "pushedLaterNoReason": 2,
      "vacationMoves": 0,
      "reasons": ["Blocked on the editor"]
    }
  ],
  "deletions": {
    "count": 2,
    "withReason": 2,
    "duringVacation": 0,
    "recent": [
      { "taskName": "Learn cello", "headerName": "Hobbies", "ecdType": "date", "reason": "Too big, kept putting it off", "duringVacation": false }
    ]
  },
  "byHeader": { "Health": { "completed": 19, "missed": 2, "paused": 0, "reschedules": 3, "deleted": 0 } },
  "calls": [
    {
      "callName": "Grandma",
      "frequency": "biweekly",
      "scheduled": 4,
      "completed": 2,
      "exemptPeriods": 0,
      "completionRate": 50,
      "currentMissStreak": 2,
      "recentResults": [{ "dueDate": "2026-07-15", "completed": false, "exempt": false }]
    }
  ],
  "vacation": {
    "onVacation": false,
    "active": null,
    "frozenAt": null,
    "vacationDaysInWindow": 0,
    "justReturnedFrom": null
  }
}
```

**Make-ups.** A missed habit day the user covered with
[`POST /tasks/:id/makeup`](#post-tasksidmakeup) keeps the streak alive and
nothing else:

- `currentStreak` / `longestStreak` count a made-up day like a completed one.
  It is still a miss in `completed`, `completionRate`, `missedByDow`,
  `byHeader.missed` and `lifetimeCompleted`.
- `madeUpDays` is how many of the window's misses were made up, and
  `recentResults[].madeUp` marks them.
- `makeUp` is `{ dueDate, restores }` when the habit's latest day is open for a
  make-up — `restores` being the streak it would bring back — and `null`
  otherwise. Clients show the make-up action only when it is set.

**Vacation-aware.** Every figure above already has the vacation rules applied —
see the [Vacation](#vacation) data model for the full table:

- `pausedDays` is how many scheduled days a booked vacation excused. Those days
  leave `scheduled` (so the rate is not diluted), leave `missedByDow` and leave
  `byHeader.missed` — but they still **end a streak**, because the streak
  restarts on return rather than spanning the break. A habit the user *did*
  complete while away is an ordinary hit and keeps the run alive.
- `recentResults[].vacation` marks the days a vacation covered, so a client can
  render them as paused rather than missed.
- `adjustedSlippageDays` is `slippageDays` minus the vacation days between
  `plannedFor` and `doneAt`. **`onTime`, `onTimeCount`, `lateCount` and
  `avgSlippageDays` all use the adjusted number**; the raw one is kept for
  reference.
- `reschedules[].vacationMoves` counts postpones made because of a vacation.
  They are excluded from both `pushedLaterWithReason` and
  `pushedLaterNoReason`.
- `calls[].exemptPeriods` counts periods a vacation swallowed (≥80% of the
  period). Those leave `scheduled` and do not continue a miss streak; a short
  trip is not a reason to skip ringing someone.
- `lifetimeCompleted` is the habit's **all-time** completion count — the
  permanent monthly summaries plus everything not yet folded into them. It
  ignores `days` entirely. Because the summaries key on task *name*, renaming a
  habit splits its lifetime total.
- `vacation.frozenAt` non-null means the whole payload is **as of that day**,
  not today: while a vacation is active the window ends the day before it
  started, so a streak or a rate does not visibly decay over a holiday. Work
  done mid-trip is archived as usual and appears once the user is home.

> **Beads and best streaks.** Each habit also carries `beads` (days ever kept: done on the day, or made up the next) and `bestStreak` (kept in `HabitRecords`, never lowered). `habitTotals` lists `{ taskName, beads, bestStreak }` for every habit **and** goal step, so a paused or new one still shows its beads. `restartedOn` is the day current streaks count from, or `null`: only `currentStreak` and `makeUp` ignore earlier days. `recentResults` holds the last 28 due days.

---

### `GET /insights/stats/latest`

The stats snapshot the **nightly cron** stored (cron step 9) — the same numbers
as `GET /insights/stats` without recomputing them, plus `computedAt`. No AI is
involved in either endpoint; this one exists so streaks and rates are available
as of the last cron run, refreshed nightly alongside the AI report.

**Response `200`:** the `/insights/stats` body plus `computedAt`:

```json
{
  "computedAt": "2026-07-24T00:00:03.412Z",
  "periodDays": 28,
  "eventCount": 42,
  "habits": [],
  "recurringTasks": [],
  "oneTimeTasks": {},
  "reschedules": [],
  "deletions": {},
  "byHeader": {},
  "calls": []
}
```

**Error `404`** — the cron has never written a snapshot:

```json
{ "error": "No stats snapshot yet — it is written by the nightly cron run" }
```

---

### `GET /insights/alltime`

Everything that never goes back to zero. It adds the monthly summaries, the
archive not yet folded into them, and the Journal's habit lines for days whose
archive an old restart erased. The three never overlap, so nothing counts twice.

**Response `200`:**

```json
{
  "months": [
    { "month": "2026-12", "habitDays": 28, "tasksFinished": 9, "onTime": 6, "late": 2, "callsMade": 1 }
  ],
  "reasons": [{ "reason": "No time", "count": 4 }],
  "mostMoved": [
    { "taskId": "…", "taskName": "File taxes", "headerId": "…", "times": 3, "reason": "No time" }
  ],
  "repeating": [{ "taskName": "Water plants", "scheduled": 8, "completed": 6 }],
  "calls": [{ "callName": "Grandma", "scheduled": 4, "completed": 3 }]
}
```

`months` is newest first. `mostMoved` lists only tasks that are still open and
were put off more than once.

### `GET /insights/latest`

Most recent stored AI report.

**Response `200`:**

```json
{
  "_id": "...",
  "generatedAt": "2026-07-04T00:00:46.000Z",
  "periodDays": 28,
  "model": "gemini-3.7-flash",
  "stats": { "...": "stats the report was based on" },
  "vacation": { "...": "the vacation context those stats were computed under" },
  "report": {
    "summary": "string",
    "habitsOnTrack": ["string"],
    "habitsSlipping": ["string"],
    "taskInsights": ["string"],
    "procrastinationFlags": ["string"],
    "deletionInsights": ["string"],
    "callReminders": ["string"],
    "suggestions": ["string"]
  }
}
```

> `callReminders` (people to call: not yet called this period, repeat misses) is required in newly generated reports — an empty array when no calls are set up — but absent from reports stored before the Calls feature; clients must tolerate its absence.
>
> `deletionInsights` (patterns among manually-deleted undone tasks and their stated reasons — abandonment vs. healthy pruning) is likewise required in newly generated reports — an empty array when nothing was deleted — but absent from reports stored before this feature; clients must tolerate its absence.
>
> `vacation` mirrors the block on `GET /insights/stats` and is absent from reports stored before the Vacation feature. **No report exists for a vacation day at all** — a gap in `generatedAt` that lines up with a booked range is expected, not a failure.

**Error `404`:**

```json
{ "error": "No insight report generated yet" }
```

---

### `GET /insights/history?limit=14`

Recent AI reports, newest first. `limit` defaults to 14 (max 100).

**Response `200`:** Array of insight objects (same shape as `/insights/latest`).

---

### `POST /insights/generate`

Generates a fresh AI report now and stores it. The cron generates one per UTC
day; this endpoint is an explicit user request, so it ignores that gate and
always generates. A report generated here **does** consume that day's
scheduled run — the nightly cron will then report `insightSkipped: "not-due"`.

**One gate it does not bypass: vacation.** Reports are skipped entirely while
the user is away, on demand as well as nightly — there is no coaching to do on
a holiday, and the stats the report would draw on are frozen anyway. Clients
should hide or disable their "generate now" control when
`GET /vacations/status` reports `onVacation`.

**Request Body (optional):**

```json
{ "days": 28 }
```

**Response `201`:** The stored insight object.

**Error `404`** — archive is empty:

```json
{ "error": "No archive data to analyze yet — complete some tasks and let the nightly cron run first" }
```

**Error `409`** — the user is on vacation:

```json
{ "error": "You're on vacation — insight reports are paused until you're back" }
```

**Error `503`** — no API key configured:

```json
{ "error": "GEMINI_API_KEY is not configured on the server" }
```

---

### `GET /insights/journal?date=YYYY-MM-DD&tz=America/New_York`

The Insights **Journal** view: what got done on one day, grouped by the header
(or project, whose todo tasks live under a header of the same name) each task
was done under, plus the stored AI write-up if one has been made. Never calls
the model, and never reads or writes the journal page (`/journal`).

Which tasks: **one-time** tasks whose `doneAt` falls on `date` in `tz` — the
live task while it exists, then its `task_completed` archive event once the
nightly cron has deleted it. Habits (repeating ECDs, and goal habits under
"One Step At A Time") are left out. Groups are ordered by the first task
ticked in each; header-less tasks share an `"Other"` group, last.

Both query params are optional: `date` defaults to today in `tz`, and `tz` (an
IANA zone name) defaults to `JOURNAL_TIMEZONE`.

**Response `200`:**

```ts
interface DaySummaryView {
  date: string;          // "YYYY-MM-DD"
  timeZone: string;      // the zone the day was read in
  taskCount: number;     // done tasks found that day
  groups: { name: string; tasks: { taskId: string; name: string }[] }[];
  summary: {
    generatedAt: string; // ISO 8601
    model: string | null;
    groups: { name: string; lines: string[] }[]; // plain-text lines
  } | null;              // null until POST /insights/journal has run for the day
  stale: boolean;        // tasks were ticked or unticked since the summary
}
```

**Error `400`** — `date` is not YYYY-MM-DD, or `tz` is not a known time zone.

---

### `POST /insights/journal`

Writes (or rewrites) the day's summary with Gemini and stores it in
`DaySummaries`, one document per date. Per group the model writes a few short
plain-language lines, always in the past tense (about 25 words at most; the
line budget, 1–3, is set in JS from the group's size) from each task's name and notes, merging similar
tasks ("Reached out to Olena and BAL about premium processing"). Groups the
model leaves out are asked for once more on their own; only a group still
missing after that keeps its task names as its lines.

The model is a "lite" one (`DAY_SUMMARY_MODEL`, default
`gemini-3.5-flash-lite`, a few seconds per day). Gemini's 503 "high demand" is
per model, so a busy or slow model hands over to the next in a chain —
`gemini-3.1-flash-lite`, `gemini-flash-lite-latest`, then the coach's
`GEMINI_MODEL` — each with its own time limit. A rejected key fails at once.
Clients call this on their own when the day has done tasks and no summary (or
a `stale` one).

**Request Body (optional):**

```json
{ "date": "2026-12-16", "tz": "America/New_York" }
```

**Response `201`:** the `DaySummaryView` above, with the fresh `summary` and
`stale: false`.

**Error `400`** — nothing was done that day (or a bad `date`/`tz`):

```json
{ "error": "Nothing was done on this day yet" }
```

**Error `503`** — no API key configured, or the model stayed busy (nothing is
stored):

```json
{ "error": "The AI model is busy right now. Try again in a minute." }
```

---

## Restart API

Base path: `/restart`

### `GET /restart`

The latest restart, which drives Today's line "Restarted from **Dec 11, 2026**".

**Response `200`:** A [`Restart`](#restart) object, or `null` when there has
never been one (a 200, not a 404).

```json
{
  "_id": "6759a1f0c2e4b8a1d2f3e4a5",
  "date": "2026-12-24",
  "restartedAt": "2026-12-24T14:02:31.512Z"
}
```

### `POST /restart`

Starts every current streak again from today (in `JOURNAL_TIMEZONE`, default
America/New_York). **Deletes nothing.** It can't be undone, so it must be
confirmed.

**Request Body (required):**

```json
{ "confirm": true }
```

**Response `201`:** The stored [`Restart`](#restart).

**Error `400`** — `confirm` is not exactly `true` (nothing is stored):

```json
{ "error": "Restart begins every current streak again — send { confirm: true } to proceed" }
```

---

## Counts API

Base path: `/counts`. See [`Count`](#count).

| Endpoint | What it does |
| --- | --- |
| `GET /counts` | Every count, oldest day first |
| `GET /counts/summary?minutes=10&habitName=Dhun` | `{ minutes, counted, average, lowest, highest }` over counts of that length (default 10; `habitName` ignores case, omit for all). `counted: 0` with `null`s when there are none |
| `POST /counts` | `{ date, count, minutes?, habitName? }` → 201. `minutes` defaults to `10`; **send `null` for a day's total**. A future `date` → 400 (today is judged at UTC+14) |
| `PUT /counts/:id` | Any of the same fields |
| `DELETE /counts/:id` | `{ "deleted": id }` |

A `count` or `minutes` that is not a whole number above zero is a `400`.

---

## Photos API

Base path: `/photos`. See [`Photo`](#photo).

A picture is uploaded in three steps, the middle one without this server:
`GET /photos/upload-auth`, then the client posts the file to
`https://upload.imagekit.io/api/v1/files/upload` with that signature, then
`POST /photos` with ImageKit's answer.

| Endpoint | What it does |
| --- | --- |
| `GET /photos` | The board, in order |
| `GET /photos/upload-auth` | `{ token, expire, signature, publicKey, urlEndpoint, folder }`, good for ten minutes and one upload. Never contains the private key. `503` when ImageKit isn't configured |
| `POST /photos` | `{ url, fileId, caption?, goalId?, width?, height? }` → 201. `400` unless `url` is in this environment's ImageKit folder |
| `PUT /photos/:id` | `{ caption?, goalId?, priority? }` |
| `DELETE /photos/:id` | `{ "deleted": id, "fileDeleted": boolean }`. `fileDeleted` is `false` when ImageKit couldn't be reached or the file isn't this environment's; the picture is off the board either way |

Files live in `/TaskAtHand` (`IMAGEKIT_FOLDER`), or `/TaskAtHand-test` with `USE_TEST_DB=true`, so
test data can never delete a real picture.

---

## Dreams API

Base path: `/dreams`. See [`Dream`](#dream). `GET /dreams` (in order),
`POST /dreams { name }` → 201 (added last), `PUT /dreams/:id { name?, priority? }`,
`DELETE /dreams/:id` → `{ "deleted": id }`.

---

## Reminders API

`GET /reminders` returns all three [`Reminders`](#reminders), defaults filled in.
`PUT /reminders` changes only what it names, for example
`{ "evening": { "on": false } }`, and returns all three. A time that isn't
`HH:MM` is a `400`.

---

## ECD Validation Rules

| Type           | Valid `value`                              | Invalid examples               |
| -------------- | ------------------------------------------ | ------------------------------ |
| `date`         | `"YYYY-MM-DD"` string                      | `"2026/04/01"`, `"April 1"`    |
| `day_of_week`  | Non-empty array of valid day abbreviations | `[]`, `["Monday"]`, `["mon"]`  |
| `day_of_month` | Non-empty array of integers `1–31`         | `[0]`, `[32]`, `["1"]`         |
| `day_of_year`  | `"D/M/YYYY"` string                        | `"2026-04-01"`, `"01/04/2026"` |

Valid day abbreviations: `Mon`, `Tue`, `Wed`, `Thu`, `Fri`, `Sat`, `Sun`

---

## Collections

| Environment               | Headers        | Tasks        | Events        | Affirmations        | Goals        | Projects        | Calls        | Archive            | Insights        | Restarts        |
| ------------------------- | -------------- | ------------ | ------------- | ------------------- | ------------ | --------------- | ------------ | ------------------ | --------------- | --------------- |
| Production                | `Headers`      | `Tasks`      | `Events`      | `Affirmations`      | `Goals`      | `Projects`      | `Calls`      | `TaskArchive`      | `Insights`      | `Restarts`      |
| Test (`USE_TEST_DB=true`) | `Headers-Test` | `Tasks-Test` | `Events-Test` | `Affirmations-Test` | `Goals-Test` | `Projects-Test` | `Calls-Test` | `TaskArchive-Test` | `Insights-Test` | `Restarts-Test` |

The Insights Journal write-ups live in `DaySummaries` (`DaySummaries-Test`).

Counts, pictures, dreams, reminder times and best streaks live in `Counts`,
`Photos`, `Dreams`, `ReminderSettings` and `HabitRecords` (each with its `-Test`
twin).

---

## Running Tests

```bash
USE_TEST_DB=true NODE_ENV=test npx jest --forceExit --runInBand
```
