# TaskAtHandBE

Node.js/Express 5 REST API backed by MongoDB via the **native driver (no Mongoose)**. Entry point `src/server.js`; flow is routes → controllers → models. Daily cron in `src/cron/cronJob.js`, AI insights in `src/services/insightsService.js` (Google Gemini API, `gemini-3.7-flash` by default). Rules the resources share live in `src/utils/` and two model base classes — **read `wiki/Home.md` before adding or changing a resource**.

## Commands

- `npm test` — Jest + supertest against a **real MongoDB** using `-Test` collections. Serial (`--runInBand`) is required; tests share one DB.
- `npm run dev` — nodemon on port 3002 (default `PORT`)
- `npm run cleartest` — wipe the `-Test` collections

## Environment

`MONGO_URI` (may contain a `<db_password>` placeholder replaced by `DB_PASSWORD` — see `src/config/db.js:12-16`), `PORT` (default 3002), `NODE_ENV` (`test` skips server + cron startup), `USE_TEST_DB=true` (switches every model to `Headers-Test`, `Tasks-Test`, `Events-Test`, `LifeEvents-Test`, `Affirmations-Test`, `Calls-Test`, `Goals-Test`, `Projects-Test`, `TaskArchive-Test`, `ArchiveSummary-Test`, `Insights-Test`, `InsightStats-Test`, `Vacations-Test`, `OnCalls-Test`, `JournalPages-Test`, `DaySummaries-Test`, `Restarts-Test`, `Counts-Test`, `HabitRecords-Test`, `Photos-Test`, `Dreams-Test`, `ReminderSettings-Test`), `IMAGEKIT_PUBLIC_KEY` / `IMAGEKIT_PRIVATE_KEY` / `IMAGEKIT_URL_ENDPOINT` (optional; Dream Board uploads return 503 without them), `IMAGEKIT_FOLDER` (default `TaskAtHand`; `-test` added with `USE_TEST_DB=true`), `GEMINI_API_KEY` (optional; AI report generation returns 503 without it — the nightly stats snapshot still runs), `GEMINI_MODEL` (optional, default `gemini-3.7-flash`; **Pro has no free-tier quota** — `gemini-2.5-pro` 404s for new users and `gemini-3.1-pro-preview` 429s immediately, so only switch once billing is on), `DAY_SUMMARY_MODEL` (optional, default `gemini-3.5-flash-lite`; writes the Insights Journal summary and words `POST /tasks/suggest` — a busy model hands over down the chain in `daySummaryService.retry` to the coach's `GEMINI_MODEL`), `INSIGHT_RETENTION_COUNT` (optional, default 100; how many stored AI reports survive cron step 11 — floored at `Insight.MAX_HISTORY`, the `/insights/history` ceiling), `JOURNAL_TIMEZONE` (optional, default `America/New_York`; decides "today" for a task ticked done without a client `journalDate` — see `JournalPage.captureDone`), `ARCHIVE_RETENTION_DAYS` (optional, default 30; how long raw `TaskArchive` events survive before cron step 10 folds them into `ArchiveSummary` and deletes them — clamped up to the insights window, never below it).

## Architecture rules

- **Use the shared utility layer; don't re-implement its rules.** `src/utils/` holds ordering (`orderDoneLast` — undone first, done last), priority contiguity (`nextPriority`/`movePriority`/`closeGap`), the `-Test` collection switch, field validation, the route wrapper, UTC date maths and the insights arithmetic. Models extend `BaseModel` (collection plumbing) or `OrderedModel` (collection-wide priority ordering). Each module is documented in `wiki/`; `wiki/Adding-a-Resource.md` is the end-to-end template.
- **Validation lives in controllers**, except ECD validation which lives in `Task.validateEcd` (`src/models/Task.js`) and is called by controllers. Don't duplicate it elsewhere. Controllers validate through `src/utils/validate.js` — `requiredString` on create, the `optional*` family + `definedFields` on update (a PUT never touches a field it wasn't sent).
- **Every route handler is wrapped in `route()`** (`src/utils/http.js`), which owns the response contract: `ValidationError` → 400 unlogged, `NotFoundError` (via `requireFound`) → 404 unlogged, a matched `badRequest` predicate → logged then 400, anything else → logged then 500 `{ error, message }`. Don't hand-write a `try/catch` in a controller.
- **Response shapes**: create → 201 with full resource; update → 200 full resource; delete → `{ deleted: id }` (headers also return `tasksDeleted`); validation → 400 `{ error }`; missing → 404; models return `null` for not-found, never throw.
- **IDs are MongoDB ObjectIds**, converted from string params with `new ObjectId(id)`. Archive events store taskIds as *strings*.
- Every route has an `@openapi` JSDoc block (Swagger UI at `/api-docs`); shared schemas live in `src/config/swagger.js`. New/changed endpoints must update both.
- **Adding a collection**: set `static collectionName = "Widgets"` on the model (the `-Test` variant is automatic via `src/utils/collections.js`), then add `"Widgets-Test"` to `tests/setup.js` and `scripts/cleartest.js`.

## Core invariants (easy to break)

- **Priority contiguity**: header priorities and per-header task priorities are always `0..n-1`. New headers append at end; new tasks insert at `priority = undoneCount` (before the first done task). Every move/delete shifts neighbors to keep contiguity. The arithmetic is in `src/utils/priority.js` — `scope` selects the list (`{}` or `{ headerId }`), `stamp` decides whether shifted neighbours get a new `updatedAt` (tasks yes, headers/goals/projects/life events no).
- **Cron step 7 re-sorts all task priorities nightly** (undone by soonest ECD, then done, via `orderDoneLast`). Manual priority edits don't survive the next cron run. Ties keep their existing order — comparators here must return 0 for equal, never a varying tiebreak.
- **Cron step 5 deletes headers with no tasks nightly** (including ones emptied by step 4) and re-numbers surviving header priorities to stay contiguous. An empty header a user just created won't survive the next cron run.
- **ECD types**: `date` (`"YYYY-MM-DD"`, one-time), `day_of_week` (array of `"Sun".."Sat"`), `day_of_month` (array of 1–31, clamped monthly), `day_of_year` (`"D/M/YYYY"`, auto-advanced yearly), or `null`.
- **`doneAt`**: set when `done` flips true, cleared on undo and on cron resets.
- **Nothing nightly happens unless something calls `runCron`.** On a long-lived server `scheduleCron()` registers an in-process `node-cron` schedule; on **serverless (Vercel — the deployed target)** no timer survives between requests, so it detects `VERCEL`/`AWS_LAMBDA_FUNCTION_NAME`, returns `false`, and the schedule lives in the GitHub Actions workflow `.github/workflows/daily-cron.yml` → `GET /cron/run` at 12:05 AM America/New_York (it schedules both 04:05 and 05:05 UTC and skips whichever isn't midnight in New York, so it follows EST/EDT). If the workflow fails it adds a "Run cron for Tasks" task (ECD = today, New York) under a "Cron" header — created if missing, and not duplicated on a same-day re-run — so a missed night shows up on the todo list. There is deliberately no Vercel cron in `vercel.json` — two triggers would run the job twice a day. Never make `scheduleCron` claim a schedule it cannot keep — a timer that silently never fires is how the deployment sat a month with an empty `TaskArchive`, no `InsightStats` snapshot and no insight reports.
- **Cron runs at UTC midnight**, steps 0–12 in order (archive yesterday → advance DOY → mark undone DOW/DOM → delete done date/no-ECD tasks after archiving (and mark project tasks/life events whose `todoTaskId` matches a deleted task as done, link cleared) → delete empty headers and rearrange header priorities → add due life events to the todo (a linked `date` task under an "Events" header, once per year via `lastAddedYear`) → reorder tasks per header → reset done calls on the 15th (biweekly) / last day of month (all) → refresh the `InsightStats` snapshot → summarise-then-prune the archive → trim stored insight reports → delete ended on-call shifts, i.e. dated before yesterday), then AI report generation (not a numbered step). All date math is UTC.
- **A journal save never erases a line it hasn't seen.** Clients send a changed list with `base`, the list as they last saw it; `JournalPage.upsert` merges (`utils/mergeLines.js`) and writes only if the page is still the one it read, else tries again. Keep both: a page can be open on two devices while habits are ticked.
- **The journal belongs to the user.** Only habits are written to it as they are ticked; other tasks arrive as the day's summary, added to `achieved` by `journalSummaryService` at the very start of `runCron` (before step 0 — step 4 deletes the tasks and their notes). It only ever adds: never change, reorder or remove a stored line, never add a task twice (`capturedTaskIds` + `DaySummary.journaledTaskIds`), leave out what the user already wrote about, and on a model failure write nothing — the next run catches up. Every run reports `journalDaysWritten` / `journalSkipped`.
- **Step 9 (stats snapshot) is AI-free and runs every night**: it recomputes streaks/rates/on-time counts over `TaskArchive` and replaces the single `InsightStats` doc, so it needs no `GEMINI_API_KEY` and ignores `skipInsights`. Its window ends at the real now (archive events carry real insertion times), *not* at the run's `date` override. **The AI report is daily — once per UTC day** (`isInsightDue` in `insightsService`); a second run the same day reports `insightSkipped: "not-due"`. `POST /insights/generate` bypasses the gate but *consumes* the day, so a manual report at noon means the nightly run skips. **`insightGenerated` is always present and a `false` always carries an `insightSkipped` reason** (`opted-out` / `test-env` / `no-api-key` / `vacation` / `not-due` / `no-data` / `error`, the last with `insightError`) — don't go back to omitting the fields, that silence is what made a broken deployment indistinguishable from a quiet night.
- **A task completed on or before its `plannedFor` date is on time, never slippage**: `slippageDays` stays signed (negative = early) but `onTime`, `onTimeCount`/`lateCount` and the lateness-only `avgSlippageDays` encode that rule, and the coach prompt states it. Don't reintroduce a negative average.
- **Step 10 bounds the archive**: raw `TaskArchive` events older than `ARCHIVE_RETENTION_DAYS` (default 30) are folded into `ArchiveSummary` — one document per calendar month, kept forever — and then deleted. Two rules make it safe to re-run: the cutoff is a **UTC day boundary** so only whole days are ever pruned, and the fold is **idempotent per source day** (a run that folded a batch then died counts nothing twice). Like step 9 it measures from the **real** clock, never the run's `date` override, because archive events carry real insertion times. Retention is clamped up to the insights window — pruning inside it would starve the nightly snapshot.
- **Step 11 bounds `Insights`**: only the newest `INSIGHT_RETENTION_COUNT` (default 100) reports are kept, because `GET /insights/history` caps at `Insight.MAX_HISTORY` and anything older is unreachable. No roll-up — a report is prose derived from `TaskArchive`, and those numbers already survive in `ArchiveSummary`. Retention is floored at `MAX_HISTORY` so it can never make `?limit=100` unservable.
- **Per-day archive detail is not recoverable** once pruned. `ArchiveSummary` keeps monthly totals only (`GET /archive/summary`); anything needing per-event history must read `TaskArchive` inside the retention window.
- **TaskArchive is append-only** with event types `habit_result`, `task_result`, `habit_makeup`, `task_completed`, `call_result`. **Deleting a task and changing its date are never logged and never judged** (no reasons, no "no longer required"; only a done one-time task is archived as `task_completed` when deleted); `RETIRED_TYPES` in `Archive.js` hides the `task_rescheduled` / `task_deleted` events older versions wrote. `Archive.log()` never throws — archive failures are silent by design. `Archive.completionEvent()` builds the one `task_completed` shape both writers use (cron step 4 and `Task.deleteByHeader`); `Archive.loggedIdsFor()` is the shared re-run idempotency guard.
- **Nothing the user earned is ever deleted.** `POST /restart` only records the day current streaks count from; counts, `HabitRecords`, summaries and reports outlive it. A day's total count (`minutes: null`) never enters the ten-minute average.
- **ImageKit files are touched only in this environment's folder** (`imagekitService.isOurs`): a copy of the real database must not be able to delete real pictures. The private key never leaves the server.
- **Header delete cascades** to its tasks (controller-level). `Task.deleteByHeader` archives the header's **done** tasks as `task_completed` events before removing them (so completion history isn't orphaned); undone tasks are removed without archiving. Event deletion does NOT touch tasks created from it.

## Testing conventions

Pattern: `beforeAll(connectDB)` + `beforeEach(clearCollections)`; supertest against the exported app; direct `getDatabase()` access for setup/assertions; cron tests control time via `POST /cron/run { date }` (never mock Date). The Gemini API is not called in tests (checked via key presence only). Some chron tests hardcode dates (e.g. 2026-03-08 = Sunday, 2026 non-leap) — don't shift them.

Where tests live, by change type:

| If you change...              | Tests to update                                            |
| ------------------------------ | ---------------------------------------------------------- |
| CRUD endpoints / basic priority| `crud.test.js`, `error-handling.test.js`                   |
| Projects                       | `projects.test.js` (+ `chron.test.js` for step 4 sync)     |
| Life events                    | `lifeevents.test.js` (+ `chron.test.js` for steps 4/6)     |
| Priority/reorder business logic| `business-logic.test.js` (+ `crud.test.js` basics)         |
| Cron algorithm (steps 0–12)    | `chron.test.js` AND `cron-api.test.js` (API contract side) |
| ECD types/validation           | `ecd-validation.test.js` + `chron.test.js` (step handling) |
| done/doneAt behavior           | `done-at.test.js`                                          |
| Archive logging or retention   | `archive.test.js` (+ `cron-api.test.js` for the step 10 counters) |
| Events                         | `events.test.js`                                           |
| Affirmations                   | `affirmations.test.js`                                     |
| Calls                          | `calls.test.js` (+ `chron.test.js` for step 8 resets)      |
| On-call                        | `oncall.test.js` (+ `chron.test.js` for step 12 prune)     |
| Journal                        | `journal.test.js`                                          |
| Goals                          | `goals.test.js`                                            |
| Insights/stats                 | `insights.test.js`                                         |
| Insights Journal (day summary) | `day-summary.test.js`                                      |
| Task suggestion (`/tasks/suggest`) | `task-suggestion.test.js`                              |
| Summary added to the journal nightly | `journal-summary.test.js`                            |
| Restart (fresh start)          | `restart.test.js` + `progress.test.js`                     |
| Counts, beads, best streaks, all-time totals | `progress.test.js`                           |
| Pictures, dreams, reminders    | `dreamboard.test.js`                                       |
| Step cues/smaller days, check-ins, finished projects, packing, Journal evening | `evening-and-shelf.test.js` |
| Header↔Task cascade/isolation  | `collections.test.js`                                      |
| Health/root/404 handlers       | `system.test.js`                                           |
| Anything in `src/utils/` or the model base classes | `utils.test.js` (unit) **and** the suites of the resources that use it |

## Documentation & test policy (MANDATORY)

Any code change MUST include, in the same task: (1) updated/new tests per the table above, with `npm test` passing; (2) updates to **every** affected doc. Content is duplicated across docs, so one change usually touches several:

| If you change...            | Update ALL of...                                                                 |
| --------------------------- | -------------------------------------------------------------------------------- |
| Data model fields/rules     | `todo_app_structure.md` (canonical, "Models") + `API_REFERENCE.md` ("Data Models")|
| Endpoints/request-response  | `API_REFERENCE.md` (canonical) + `README.md` endpoint table + `todo_app_structure.md` routes summary + route `@openapi` JSDoc |
| Cron logic                  | `todo_app_structure.md` (canonical, step-by-step) + `API_REFERENCE.md` cron table |
| Archive retention / roll-ups| `todo_app_structure.md` + `API_REFERENCE.md` Archive API + `README.md` env vars + `DB_QUERIES.md` |
| ECD validation              | `todo_app_structure.md` "ECD Types" + `API_REFERENCE.md` ECD sections (two)       |
| Archive event types         | `todo_app_structure.md` + `API_REFERENCE.md` Archive API                          |
| Insight report schema       | `todo_app_structure.md` + `API_REFERENCE.md` Insights API                         |
| Tests added/renamed/removed | `TEST_REFERENCE.md` (canonical; keep its per-file "Test \| What it checks" tables in sync) + `README.md` test-file table |
| Env vars / setup / features | `README.md`                                                                       |
| `src/utils/` or the model base classes | `wiki/` (the affected page **and** `wiki/Refactor-Map.md` if a call site moves) + `README.md` project structure |
| Useful Mongo queries        | `DB_QUERIES.md` (only when relevant)                                              |

Canonical sources when docs disagree: `API_REFERENCE.md` for endpoint contracts, `todo_app_structure.md` for model rules and cron logic, `TEST_REFERENCE.md` for test inventory, `wiki/` for the shared utility layer; `README.md` is a summary of the others. Match each doc's existing format (TS-style interfaces in API_REFERENCE, JSON + prose in todo_app_structure, tables in TEST_REFERENCE).

Never end a task with code changed but the matching tests and docs untouched. If a change genuinely needs no doc or test update, state why explicitly in your summary.
