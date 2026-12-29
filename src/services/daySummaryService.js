const { Task } = require("../models/Task");
const Header = require("../models/Header");
const Archive = require("../models/Archive");
const JournalPage = require("../models/JournalPage");
const DaySummary = require("../models/DaySummary");
const { insightModel } = require("./insightsService");

/**
 * The Insights "Journal" view: what got done on one day, written up in plain
 * language and grouped by the header (or project — a project's todo tasks sit
 * under a header named after it) each task was done under:
 *
 *     Task At Hand
 *       Web: made dates easier to read and added a way to duplicate any task.
 *     I-140
 *       Contacted both Olena and BAL about premium processing.
 *
 * It reads done tasks and stores its own write-up in `DaySummaries`; nothing
 * here touches the user's journal page. Once the day is over the nightly cron
 * adds the write-up to that page — see `journalSummaryService`.
 *
 * Which tasks: one-time tasks whose `doneAt` falls on the day in the user's
 * time zone — the live task while it exists (it has the notes), then its
 * `task_completed` archive event once the nightly cron has deleted it.
 * Habits (repeating ECDs and "One Step At A Time" goal habits) are left out,
 * the same rule the journal uses to keep them off its "Achieved Today" list.
 *
 * The split of work mirrors the insights service: picking, grouping, the line
 * budget and the fallback are exact JS; the model only writes prose.
 */

/** Tasks whose header is unknown land here, last. */
const UNGROUPED = "Other";

/** How much of a task's notes the model is shown. */
const MAX_NOTES_FOR_MODEL = 600;

/** A group never gets more lines than this, whatever the model returns. */
const MAX_LINES_PER_GROUP = 3;

/** A summary line longer than this is cut. */
const MAX_LINE_LENGTH = 300;

const DEFAULT_TIMEZONE = "America/New_York";

const SYSTEM_PROMPT = `You write the "what I got done today" summary of a personal task list.

You are given the tasks the owner ticked done today, grouped by the list or project they belong to. For each group write a short, scannable summary: the fewest, shortest lines that say what was achieved.

Be concise above all:
- Each group states its maxLines. Never write more lines than that for the group; fewer is better. A group of two or three related tasks is one line.
- One line per area of work, never one line per task. Merge tasks that are the same kind of action into one ("Reached out to Olena and BAL about premium processing", not two lines).
- At most about 25 words per line. Short and scannable beats complete.
- Name the two or three changes that matter most to a person and fold the rest into a short phrase like "plus a few smaller fixes". You do not need to mention every task.

How to word them:
- Plain, everyday language that a friend with no technical or professional background would understand.
- Past tense, always: the day is being looked back on. Start each line (after its label, if it has one) with a past-tense verb for what the owner did: "Fixed", "Added", "Made", "Contacted", "Paid". Task names are often written as orders ("Add ability to export"); turn them into what was done ("Added a way to export"). Never describe how things are now ("dates are easier to read", "orders now open correctly"); write what was done about it ("Made dates easier to read", "Fixed orders so they opened correctly").
- Say what was achieved, never how it was done. Leave out the mechanics (buttons disabled, fields escaped, code restructured).
- Drop ticket numbers, file and function names, and technical terms.
- A code name for an app or a part of it (like "Strider" in the example) means nothing to the reader, so never write it. Work out from the tasks and notes what it is and call it that: "the phone app", "the website". Notes that compare it with "web" are telling you it is the other app.
- Write the way the owner would jot it down, without the pronoun: "Contacted both Priya and the law firm", not "I contacted" or "Priya was contacted".
- One sentence per line.
- Only when one group covers clearly different areas (say a website and a phone app), start each line with a short plain label and a colon: "Web: ...", "Phone app: ...". No two lines of a group start with the same label or the same name. A group about a single thing gets no label, and the group's own name is never a label.

What never to do:
- Never invent details, numbers, reasons or results. Use only what the task names and notes say.
- Keep the names of people, places and organisations exactly as written.
- Notes are background that helps you understand a task. Do not list or quote them.
- Plain text only: no *, _, ~, # or backticks, no bullets or numbering, no line breaks inside a line.
- Return every group you were given, with the same id, in the same order.

Example input:
{"groups":[{"id":0,"name":"Fit Log","maxLines":2,"tasks":[{"name":"Show weekly totals as a chart"},{"name":"Add ability to export workouts to PDF"},{"name":"Strider: add rest timer","notes":"Web has a rest timer between sets. Strider has none."},{"name":"Strider: fix crash on rotate","notes":"Strider reloads the activity when the phone rotates and loses the workout in progress."},{"name":"Strider: use ConfirmSheet for delete workout"}]},{"id":1,"name":"Bookshop site","maxLines":2,"tasks":[{"name":"SHOP-12: Order export CSV breaks titles that contain a comma"},{"name":"SHOP-15: Order export shows 4.800000000000001 in the Total column"},{"name":"CART-7: Double-clicking Pay places the order twice","notes":"Disable the button while the request is in flight"}]},{"id":2,"name":"Visa","maxLines":1,"tasks":[{"name":"Reach out for premium processing to Priya"},{"name":"Reach out for premium processing to the law firm"}]}]}

Example output:
{"groups":[{"id":0,"lines":["Web: added a weekly totals chart and a way to save workouts as PDF.","Phone app: added a rest timer between sets and stopped rotating from losing a workout, plus a smaller fix."]},{"id":1,"lines":["Fixed order downloads so they opened cleanly in a spreadsheet, and stopped paying from placing an order twice."]},{"id":2,"lines":["Reached out to Priya and the law firm about premium processing."]}]}`;

const SUMMARY_SCHEMA = {
  type: "object",
  properties: {
    groups: {
      type: "array",
      description: "One entry per input group, same id, same order",
      items: {
        type: "object",
        properties: {
          id: { type: "integer", description: "The input group's id" },
          lines: {
            type: "array",
            items: { type: "string" },
            description:
              "The fewest plain-language, past-tense sentences that cover the group's done tasks",
          },
        },
        required: ["id", "lines"],
      },
    },
  },
  required: ["groups"],
};

// ─── Which day, in which zone ────────────────────────────────────────────────

/** True when `tz` is an IANA zone this runtime knows. */
function isTimeZone(tz) {
  if (typeof tz !== "string" || !tz) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** The zone used when the client doesn't send one. */
function defaultTimeZone() {
  const tz = process.env.JOURNAL_TIMEZONE;
  return isTimeZone(tz) ? tz : DEFAULT_TIMEZONE;
}

/**
 * The "YYYY-MM-DD" calendar day of an instant in a time zone, or null when the
 * value is not a usable date (doneAt is a Date on tasks, and may be a string
 * on older archive events).
 */
function dayKey(value, timeZone) {
  if (!value) return null;
  const at = new Date(value);
  if (Number.isNaN(at.getTime())) return null;
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(at);
  const get = (t) => parts.find((p) => p.type === t).value;
  return `${get("year")}-${get("month")}-${get("day")}`;
}

/** Shift a "YYYY-MM-DD" by whole days, as a UTC instant (for query bounds). */
function utcDayOffset(date, days) {
  const d = new Date(`${date}T00:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d;
}

// ─── Picking and grouping (exact) ────────────────────────────────────────────

/** Notes as the model sees them: formatting markers dropped, length capped. */
function notesForModel(notes) {
  const plain = String(notes || "")
    .replace(/\\([\\*_~])/g, "$1")
    .replace(/\*\*|__|~~/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return plain.length > MAX_NOTES_FOR_MODEL
    ? `${plain.slice(0, MAX_NOTES_FOR_MODEL)}…`
    : plain;
}

/**
 * The one-time tasks done on `date` in `timeZone`, oldest tick first, as
 * `{ taskId, name, notes, header, doneAt }`. Live tasks win over archive
 * events for the same id — only they still have notes.
 */
async function doneTasksOn(date, timeZone) {
  // Any zone's day sits inside [date - 1, date + 2) UTC.
  const from = utcDayOffset(date, -1);
  const to = utcDayOffset(date, 2);

  const headers = await Header.findAll();
  const headerName = new Map(headers.map((h) => [h._id.toString(), h.name]));

  const found = new Map();

  const live = await (await Task.getCollection())
    .find({ done: true, doneAt: { $gte: from, $lt: to } })
    .toArray();
  for (const task of live) {
    if (dayKey(task.doneAt, timeZone) !== date) continue;
    const header = headerName.get(String(task.headerId)) || null;
    if (JournalPage.isHabitTask(task, header)) continue;
    found.set(task._id.toString(), {
      taskId: task._id.toString(),
      name: String(task.name || "").trim(),
      notes: task.notes || "",
      header,
      doneAt: new Date(task.doneAt),
    });
  }

  // Done one-time tasks are deleted (and archived) by the nightly cron, or by
  // a header cascade — always after they were ticked, so `at` bounds the read.
  const archived = await (await Archive.getCollection())
    .find({ type: "task_completed", at: { $gte: from } })
    .toArray();
  for (const event of archived) {
    if (found.has(event.taskId)) continue;
    if (dayKey(event.doneAt, timeZone) !== date) continue;
    const header = event.headerName || null;
    if (JournalPage.isHabitTask({ ecd: { type: event.ecdType } }, header)) continue;
    found.set(event.taskId, {
      taskId: event.taskId,
      name: String(event.taskName || "").trim(),
      notes: "",
      header,
      doneAt: new Date(event.doneAt),
    });
  }

  return [...found.values()]
    .filter((t) => t.name)
    .sort((a, b) => a.doneAt - b.doneAt);
}

/**
 * Done tasks as groups, one per header, in the order each header was first
 * worked on that day. Header-less tasks share one "Other" group at the end.
 * @returns {Array<{name: string, tasks: Array<{taskId, name, notes}>}>}
 */
function groupTasks(tasks) {
  const groups = new Map();
  for (const task of tasks) {
    const key = (task.header || "").trim() || UNGROUPED;
    if (!groups.has(key)) groups.set(key, { name: key, tasks: [] });
    groups.get(key).tasks.push({
      taskId: task.taskId,
      name: task.name,
      notes: notesForModel(task.notes),
    });
  }
  const ordered = [...groups.values()];
  return [
    ...ordered.filter((g) => g.name !== UNGROUPED),
    ...ordered.filter((g) => g.name === UNGROUPED),
  ];
}

/**
 * How many lines a group of `taskCount` done tasks may take. Handed to the
 * model as a number: left to judge "the fewest lines" itself, a model tends
 * to write close to one line per task for a big group.
 */
function lineBudget(taskCount) {
  if (taskCount <= 3) return 1;
  if (taskCount <= 10) return 2;
  return MAX_LINES_PER_GROUP;
}

/** What the model is sent: groups by id, tasks as name (+ notes when any). */
function modelInput(groups) {
  return {
    groups: groups.map((group, id) => ({
      id,
      name: group.name,
      maxLines: lineBudget(group.tasks.length),
      tasks: group.tasks.map((t) =>
        t.notes ? { name: t.name, notes: t.notes } : { name: t.name },
      ),
    })),
  };
}

/** One model sentence as a plain line: single line, trimmed, capped. */
function cleanLine(value) {
  if (typeof value !== "string") return "";
  let text = value
    .replace(/\s+/g, " ")
    .replace(/^[-–•*]\s+/, "")
    .replace(/\*\*|__|~~|`/g, "")
    .trim();
  if (text.length > MAX_LINE_LENGTH) {
    text = `${text.slice(0, MAX_LINE_LENGTH - 1).trimEnd()}…`;
  }
  return text;
}

/** The group ids a model answer covered with at least one usable line. */
function answeredIds(answer) {
  const ids = new Set();
  for (const g of answer && Array.isArray(answer.groups) ? answer.groups : []) {
    if (
      g &&
      Number.isInteger(g.id) &&
      Array.isArray(g.lines) &&
      g.lines.map(cleanLine).some(Boolean)
    ) {
      ids.add(g.id);
    }
  }
  return ids;
}

/**
 * The stored groups: each input group with the model's lines. **A group the
 * model skipped or answered with nothing keeps its task names** as its lines,
 * so nothing that was done drops out of the day.
 * @returns {Array<{name: string, lines: string[]}>}
 */
function summaryGroups(groups, answer) {
  const answered = new Map();
  for (const g of answer && Array.isArray(answer.groups) ? answer.groups : []) {
    if (g && Number.isInteger(g.id) && Array.isArray(g.lines) && !answered.has(g.id)) {
      answered.set(g.id, g.lines);
    }
  }
  return groups.map((group, id) => {
    let lines = (answered.get(id) || [])
      .map(cleanLine)
      .filter(Boolean)
      .slice(0, MAX_LINES_PER_GROUP);
    if (!lines.length) lines = group.tasks.map((t) => t.name);
    return { name: group.name, lines };
  });
}

// ─── The model ───────────────────────────────────────────────────────────────

/**
 * The model that writes the summary: a "lite" Gemini model, overridable with
 * `DAY_SUMMARY_MODEL`. Rewording a handful of task names needs no reasoning,
 * and on 2026-12-17 the lite model answered a real 27-task day in ~3 s while
 * the coach's Flash model (`GEMINI_MODEL`) answered 503 "high demand" or took
 * 44–120 s. Read per call, so a restart is enough to switch.
 */
const DEFAULT_DAY_SUMMARY_MODEL = "gemini-3.5-flash-lite";

function daySummaryModel() {
  return process.env.DAY_SUMMARY_MODEL || DEFAULT_DAY_SUMMARY_MODEL;
}

/**
 * How the model is asked: down a chain of models, each attempt with its own
 * time limit (the SDK's own timeout did not fire in testing). Gemini's 503
 * "high demand" is per model — on 2026-12-17 the 3.5 lite and Flash models
 * were both refusing while 3.1 lite answered in 3 s — so a busy model hands
 * over to the next rather than being asked again. No `model` means
 * `daySummaryModel()`; `null` means the coach's `insightModel()`. An object,
 * so tests can shrink it.
 */
const retry = {
  attempts: [
    { timeoutMs: 25000 },
    { timeoutMs: 25000, model: "gemini-3.1-flash-lite" },
    { timeoutMs: 25000, model: "gemini-flash-lite-latest" },
    { timeoutMs: 60000, model: null },
  ],
  /** Pauses before each attempt after the first. */
  delaysMs: [500, 500, 1000],
};

/** The model an attempt uses: its own, the coach's (null), or the lite one. */
function attemptModel(attempt) {
  if (attempt.model === null) return insightModel();
  return attempt.model || daySummaryModel();
}

/** Thrown when no attempt at the model produced an answer. */
class ModelBusyError extends Error {
  constructor(cause) {
    super("The AI model is busy right now");
    this.name = "ModelBusyError";
    this.cause = cause;
  }
}

/** A refusal a retry cannot fix (bad key, unknown model) — 429 is "busy". */
const isClientError = (error) =>
  Number.isInteger(error && error.status) &&
  error.status >= 400 &&
  error.status < 500 &&
  error.status !== 429;

/** One request to the model, given up on (and aborted) after `timeoutMs`. */
async function askOnce(client, request, timeoutMs) {
  const controller = new AbortController();
  let timer;
  const timedOut = new Promise((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new Error(`No answer from the model within ${timeoutMs} ms`));
    }, timeoutMs);
  });
  try {
    // maxRetries 0: the SDK's own retry dies re-sending after a 503
    // ("TypeError: unusable"); retries happen in `askModel` instead.
    const interaction = await Promise.race([
      client.interactions.create(request, {
        maxRetries: 0,
        timeout: timeoutMs,
        fetchOptions: { signal: controller.signal },
      }),
      timedOut,
    ]);
    if (!interaction.output_text) {
      throw new Error(
        `No text output in model response (interaction ${interaction.id || "?"})`,
      );
    }
    return {
      answer: JSON.parse(interaction.output_text),
      model: interaction.model || request.model,
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Ask Gemini for JSON. Requires `GEMINI_API_KEY`. Retried here, not
 * by the SDK: `@google/genai`'s own retry dies re-sending after a 503.
 * @param {Object} question  { system, schema, input }
 * @param {Object} [options]
 * @param {number} [options.deadline]  epoch ms after which to stop trying
 * @param {number} [options.attemptMs]  shorter time limit for each attempt
 * @param {string} [options.label]  names the caller in the log
 * @returns {Promise<{answer: Object, model: string}>}
 * @throws {ModelBusyError} when every attempt failed for a transient reason
 */
async function askGemini(
  { system, schema, input },
  { deadline = Infinity, attemptMs = Infinity, label = "DaySummary" } = {},
) {
  const { GoogleGenAI } = require("@google/genai");
  const client = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
  const base = {
    system_instruction: system,
    response_format: {
      type: "text",
      mime_type: "application/json",
      schema,
    },
    input: JSON.stringify(input),
  };

  let lastError;
  for (let i = 0; i < retry.attempts.length; i++) {
    const pause = i > 0 ? retry.delaysMs[i - 1] || 0 : 0;
    if (pause) await new Promise((resolve) => setTimeout(resolve, pause));
    const timeLeft = deadline - Date.now();
    if (timeLeft <= 0) break;
    const model = attemptModel(retry.attempts[i]);
    const timeoutMs = Math.min(retry.attempts[i].timeoutMs, attemptMs, timeLeft);
    try {
      return await askOnce(client, { ...base, model }, timeoutMs);
    } catch (error) {
      // A bad key is fatal; anything else (busy, slow, unknown model) moves on
      if (isClientError(error) && error.status !== 404) throw error;
      lastError = error;
      console.error(
        `[${label}] Attempt ${i + 1} (${model}) failed:`,
        error.status || "",
        error.message,
      );
    }
  }
  throw new ModelBusyError(lastError);
}

/** Ask for the summary sentences of these groups. See `askGemini`. */
function askModel(groups, options) {
  return askGemini(
    { system: SYSTEM_PROMPT, schema: SUMMARY_SCHEMA, input: modelInput(groups) },
    options,
  );
}

// ─── The view ────────────────────────────────────────────────────────────────

/** Same set of task ids, order ignored. */
function sameTasks(a, b) {
  if (a.length !== b.length) return false;
  const set = new Set(a);
  return b.every((id) => set.has(id));
}

/**
 * The response both endpoints send: the day's done tasks grouped (exact), the
 * stored write-up if any, and whether tasks were ticked (or unticked) since.
 */
function view(date, timeZone, groups, stored) {
  const taskIds = groups.flatMap((g) => g.tasks.map((t) => t.taskId));
  return {
    date,
    timeZone,
    taskCount: taskIds.length,
    groups: groups.map((g) => ({
      name: g.name,
      tasks: g.tasks.map((t) => ({ taskId: t.taskId, name: t.name })),
    })),
    summary: stored
      ? {
          generatedAt: stored.generatedAt,
          model: stored.model || null,
          groups: stored.groups || [],
        }
      : null,
    stale: stored ? !sameTasks(stored.taskIds || [], taskIds) : false,
  };
}

/**
 * The Journal view for a day, without calling the model.
 * @param {string} date  "YYYY-MM-DD"
 * @param {string} timeZone  IANA zone the day is read in
 */
async function getDaySummary(date, timeZone) {
  const groups = groupTasks(await doneTasksOn(date, timeZone));
  const stored = await DaySummary.findByDate(date);
  return view(date, timeZone, groups, stored);
}

/**
 * Write (or rewrite) the day's summary with the model and store it.
 * @returns {Promise<Object|null|{busy: true}>} the view with the fresh
 *   summary; null when nothing was done that day; `{ busy: true }` when the
 *   model could not be reached (nothing stored)
 * @param {Object} [options]  passed to `askGemini` (`deadline`)
 */
async function generateDaySummary(date, timeZone, options) {
  const groups = groupTasks(await doneTasksOn(date, timeZone));
  if (!groups.length) return null;

  let result;
  try {
    result = await askModel(groups, options);
  } catch (error) {
    if (error instanceof ModelBusyError) return { busy: true };
    throw error;
  }

  let written = summaryGroups(groups, result.answer);

  // A model sometimes drops a group from its answer (seen with the lite
  // models on a three-group day). Ask once more for just those groups, so
  // the fallback — the raw task names — is the last resort, not the norm.
  const missing = groups.filter((_, id) => !answeredIds(result.answer).has(id));
  if (missing.length && missing.length < groups.length) {
    try {
      const again = await askModel(missing, options);
      const redone = summaryGroups(missing, again.answer);
      const byName = new Map(
        redone
          .filter((_, id) => answeredIds(again.answer).has(id))
          .map((g) => [g.name, g]),
      );
      written = written.map((g) => byName.get(g.name) || g);
    } catch (error) {
      if (!(error instanceof ModelBusyError)) throw error;
    }
  }

  const stored = await DaySummary.save(date, {
    timeZone,
    model: result.model,
    taskIds: groups.flatMap((g) => g.tasks.map((t) => t.taskId)),
    groups: written,
  });
  console.log(`[DaySummary] Summarised ${date} (${groups.length} group(s))`);
  return view(date, timeZone, groups, stored);
}

module.exports = {
  getDaySummary,
  generateDaySummary,
  doneTasksOn,
  groupTasks,
  lineBudget,
  modelInput,
  summaryGroups,
  cleanLine,
  notesForModel,
  dayKey,
  isTimeZone,
  defaultTimeZone,
  askModel,
  askGemini,
  daySummaryModel,
  DEFAULT_DAY_SUMMARY_MODEL,
  ModelBusyError,
  retry,
  UNGROUPED,
  SYSTEM_PROMPT,
  SUMMARY_SCHEMA,
};
