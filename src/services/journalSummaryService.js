const JournalPage = require("../models/JournalPage");
const { Task } = require("../models/Task");
const Header = require("../models/Header");
const Archive = require("../models/Archive");
const { insightModel } = require("./insightsService");

/**
 * The AI summary of a journal page's done tasks (`POST /journal/:date/summary`).
 *
 * The page's `unsorted` tray holds the one-time tasks ticked done that day,
 * waiting to be filed. Filing them one by one as "short" or "long" turns a
 * busy day into a wall of task names, so this is the third way out of the
 * tray: every waiting task is grouped by the header (or project — a project's
 * tasks live under a header named after it) it was done under, the model
 * writes a few plain-language lines per group, and those lines replace the
 * tray:
 *
 *     __Fit Log__:
 *     Web: weekly totals now show as a chart.
 *     __Visa__:
 *     Contacted both Priya and the law firm about premium processing.
 *
 * Goal habits ("One Step At A Time") and repeating tasks never reach the tray
 * — `JournalPage.captureDone` writes them straight to `habits` — so they are
 * never summarised; the guard here only covers trays written by hand.
 *
 * The split of work mirrors the insights service: grouping, the fallback and
 * the line format are exact JS; the model only writes prose.
 */

/** Tasks whose header is unknown (deleted with nothing archived) land here. */
const UNGROUPED = "Other";

/** How much of a task's notes the model is shown. */
const MAX_NOTES_FOR_MODEL = 600;

/** A group never gets more lines than this, whatever the model returns. */
const MAX_LINES_PER_GROUP = 4;

/** A summary line longer than this is cut (journal lines cap at 2000). */
const MAX_LINE_LENGTH = 400;

const SYSTEM_PROMPT = `You write the "what I got done today" lines of a personal journal.

You are given the tasks the journal's owner ticked done today, grouped by the list or project they belong to. For each group write the fewest lines that honestly cover what was done.

How many lines:
- Each group states its maxLines. Never write more lines than that for the group; fewer is better.
- One line per area of work, never one line per task. Fold related tasks into a single sentence that lists what changed, separated by commas.
- Every task must be covered by one of its group's lines. Shorten and merge, but leave nothing that was done out.

How to word them:
- Plain, everyday language that a friend with no technical or professional background would understand.
- Say what is better now or what was achieved, never how it was done. Leave out the mechanics (buttons disabled, fields escaped, code restructured).
- Drop ticket numbers, file and function names, and technical terms.
- A code name for an app or a part of it (like "Strider" in the example) means nothing to the reader, so never write it. Work out from the tasks and notes what it is and call it that: "the phone app", "the website". Notes that compare it with "web" are telling you it is the other app.
- Write the way the owner would jot it down: an outcome ("Order downloads now open correctly in a spreadsheet") or an action without the pronoun ("Contacted both Priya and the law firm").
- One sentence per line, at most about 45 words.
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
{"groups":[{"id":0,"lines":["Web: weekly totals now show as a chart, and workouts can be saved as a PDF.","Phone app: there is a rest timer between sets, turning the phone no longer loses a workout in progress, and deleting a workout asks first."]},{"id":1,"lines":["Order downloads now open correctly in a spreadsheet, with titles intact and clean totals.","Paying can no longer place the same order twice."]},{"id":2,"lines":["Contacted both Priya and the law firm about premium processing."]}]}`;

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
              "The fewest plain-language sentences that cover the group's done tasks",
          },
        },
        required: ["id", "lines"],
      },
    },
  },
  required: ["groups"],
};

/** A tray line back as the task name it was captured from (escapes removed). */
function plainName(text) {
  return String(text || "").replace(/\\([\\*_~])/g, "$1").trim();
}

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
 * The header a tray entry was done under. Entries captured since the summary
 * shipped carry it (`header`, and `notes`); older ones are looked up — the
 * live task first, then its `task_completed` archive event once the nightly
 * cron has deleted it.
 * @returns {Promise<{header: string|null, notes: string}>}
 */
async function resolveEntry(entry) {
  if (entry.header !== undefined) {
    return { header: entry.header || null, notes: entry.notes || "" };
  }
  const task = await Task.findById(entry.taskId).catch(() => null);
  if (task) {
    const header = await Header.findById(task.headerId).catch(() => null);
    return { header: header ? header.name : null, notes: task.notes || "" };
  }
  const events = await Archive.findForTask(entry.taskId, "task_completed").catch(() => []);
  const last = events[events.length - 1];
  return { header: last ? last.headerName || null : null, notes: "" };
}

/**
 * Tray entries as groups, one per header, in the order each header first
 * appears in the tray (the order things were done). Goal habits are left out;
 * entries with no known header share one "Other" group at the end.
 * @param {Array<{taskId: string, text: string, header?: string|null, notes?: string}>} entries
 * @returns {Array<{name: string, tasks: Array<{taskId: string, name: string, notes: string}>}>}
 */
function groupEntries(entries) {
  const groups = new Map();
  for (const entry of entries) {
    const header = (entry.header || "").trim();
    if (header === JournalPage.GOAL_HABIT_HEADER) continue;
    const name = plainName(entry.text);
    if (!name) continue;
    const key = header || UNGROUPED;
    if (!groups.has(key)) groups.set(key, { name: key, tasks: [] });
    groups.get(key).tasks.push({
      taskId: entry.taskId,
      name,
      notes: notesForModel(entry.notes),
    });
  }
  const ordered = [...groups.values()];
  // "Other" is a catch-all, not a project: it goes last wherever it started.
  return [
    ...ordered.filter((g) => g.name !== UNGROUPED),
    ...ordered.filter((g) => g.name === UNGROUPED),
  ];
}

/**
 * How many lines a group of `taskCount` done tasks may take. Decided here and
 * handed to the model as a number: left to judge "the fewest lines" for
 * itself, a model tends to write close to one line per task for a big group.
 */
function lineBudget(taskCount) {
  if (taskCount <= 3) return 1;
  if (taskCount <= 8) return 2;
  if (taskCount <= 15) return 3;
  return MAX_LINES_PER_GROUP;
}

/** What the model is sent: groups by id, tasks as name (+ notes when any). */
function modelInput(groups) {
  return {
    groups: groups.map((group, id) => ({
      id,
      name: group.name,
      maxLines: lineBudget(group.tasks.length),
      tasks: group.tasks.map((t) => (t.notes ? { name: t.name, notes: t.notes } : { name: t.name })),
    })),
  };
}

/** One model sentence as a journal line: single line, trimmed, markers escaped. */
function cleanLine(value) {
  if (typeof value !== "string") return "";
  let text = value.replace(/\s+/g, " ").replace(/^[-–•*]\s+/, "").trim();
  if (text.length > MAX_LINE_LENGTH) text = `${text.slice(0, MAX_LINE_LENGTH - 1).trimEnd()}…`;
  return JournalPage.lineFromName(text);
}

/**
 * The journal lines for a summary: per group an underlined `__Header__:`
 * heading line, then its sentences.
 *
 * **A group the model skipped or answered with nothing keeps its task names**
 * as its lines. The tray is emptied when the summary is filed, so a group
 * that fell out of the model's answer would otherwise vanish from the day.
 * @param {ReturnType<typeof groupEntries>} groups
 * @param {{groups?: Array<{id: number, lines: string[]}>}|null} answer  The model's JSON
 * @returns {string[]}
 */
function summaryLines(groups, answer) {
  const answered = new Map();
  for (const g of (answer && Array.isArray(answer.groups) ? answer.groups : [])) {
    if (g && Number.isInteger(g.id) && Array.isArray(g.lines) && !answered.has(g.id)) {
      answered.set(g.id, g.lines);
    }
  }
  const lines = [];
  groups.forEach((group, id) => {
    let body = (answered.get(id) || []).map(cleanLine).filter(Boolean).slice(0, MAX_LINES_PER_GROUP);
    if (!body.length) body = group.tasks.map((t) => JournalPage.lineFromName(t.name));
    lines.push(`__${JournalPage.lineFromName(group.name)}__:`, ...body);
  });
  return lines;
}

/**
 * How the model is asked. The summary is written by the same Gemini model as
 * the insight report — `insightModel()`, i.e. `GEMINI_MODEL`, Flash by
 * default — because it words the summary best: it merges a big group into a
 * few plain lines and works out what a code name stands for.
 *
 * That model is slow and, on the free tier, often overloaded. Measured on
 * 2026-12-16/17 with a real 27-task day it took 44–120 s when it answered,
 * and at times answered 503 "experiencing high demand" or not at all. So it
 * is asked up to three times, each attempt with its own time limit
 * (`timeoutMs` — the SDK's own timeout did not fire in testing: a request sat
 * 248 s before its 503 surfaced), and the whole plan gives up after about
 * three and a half minutes. An object, so the tests can shrink the waits
 * without mocking timers.
 */
const retry = {
  attempts: [{ timeoutMs: 100000 }, { timeoutMs: 60000 }, { timeoutMs: 40000 }],
  /** Pauses before the second and third attempt. */
  delaysMs: [2000, 4000],
};

/** Thrown when no attempt at the model produced an answer. */
class ModelBusyError extends Error {
  constructor(cause) {
    super("The AI model is busy right now");
    this.name = "ModelBusyError";
    this.cause = cause;
  }
}

/**
 * A request the model refused for a reason a retry cannot fix — a bad key, an
 * unknown model, a malformed request. 429 is the exception: a rate limit is
 * "busy", not "wrong".
 */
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
    const interaction = await Promise.race([
      client.interactions.create(request, { fetchOptions: { signal: controller.signal } }),
      timedOut,
    ]);
    if (!interaction.output_text) {
      throw new Error(
        `No text output in model response (interaction ${interaction.id || "?"})`,
      );
    }
    return JSON.parse(interaction.output_text);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Ask Gemini for the sentences. Requires `GEMINI_API_KEY`.
 *
 * **Retried here, not by the SDK.** Gemini answers 503 during demand spikes,
 * and `@google/genai` 2.17's own retry then dies re-sending the request
 * ("Unexpected HTTP client error: TypeError: unusable") — the caller sees
 * that instead of the 503. Each attempt in `retry.attempts` is a fresh
 * request with its own time limit; a failure that is not the request's own
 * fault moves on to the next one, and running out of attempts becomes a
 * `ModelBusyError`.
 * @param {ReturnType<typeof groupEntries>} groups
 * @returns {Promise<Object>} the parsed `{ groups: [{ id, lines }] }` answer
 * @throws {ModelBusyError} when every attempt failed for a transient reason
 */
async function askModel(groups) {
  const { GoogleGenAI } = require("@google/genai");
  const client = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
  const request = {
    model: insightModel(),
    system_instruction: SYSTEM_PROMPT,
    response_format: {
      type: "text",
      mime_type: "application/json",
      schema: SUMMARY_SCHEMA,
    },
    input: JSON.stringify(modelInput(groups)),
  };

  let lastError;
  for (let i = 0; i < retry.attempts.length; i++) {
    const pause = i > 0 ? retry.delaysMs[i - 1] || 0 : 0;
    if (pause) await new Promise((resolve) => setTimeout(resolve, pause));
    try {
      return await askOnce(client, request, retry.attempts[i].timeoutMs);
    } catch (error) {
      if (isClientError(error)) throw error;
      lastError = error;
      console.error(
        `[Journal] Summary attempt ${i + 1} failed:`,
        error.status || "",
        error.message,
      );
    }
  }
  throw new ModelBusyError(lastError);
}

/**
 * Summarise the done tasks waiting in a day's tray and file the summary: the
 * lines are appended to `shortTasks` and the summarised tasks leave the tray.
 * A task ticked done while the model was writing stays in the tray for the
 * next run.
 * @param {string} date  "YYYY-MM-DD"
 * @returns {Promise<{page: Object, lines: string[]}|{busy: true}|null>} null
 *   when no done task is waiting on that day; `{ busy: true }` when the model
 *   could not be reached (nothing was changed)
 */
async function summariseDoneTasks(date) {
  const page = await JournalPage.findByDate(date);
  const waiting = (page && page.unsorted) || [];
  if (!waiting.length) return null;

  const entries = [];
  for (const entry of waiting) {
    entries.push({ ...entry, ...(await resolveEntry(entry)) });
  }
  const groups = groupEntries(entries);
  if (!groups.length) return null;

  let answer;
  try {
    answer = await askModel(groups);
  } catch (error) {
    if (error instanceof ModelBusyError) return { busy: true };
    throw error;
  }

  const lines = summaryLines(groups, answer);
  const taskIds = groups.flatMap((g) => g.tasks.map((t) => t.taskId));
  const updated = await JournalPage.fileSummary(date, taskIds, lines);
  if (!updated) return null;
  console.log(
    `[Journal] Summarised ${taskIds.length} done task(s) on ${date} into ${lines.length} line(s)`,
  );
  return { page: updated, lines };
}

module.exports = {
  summariseDoneTasks,
  groupEntries,
  modelInput,
  lineBudget,
  summaryLines,
  askModel,
  ModelBusyError,
  retry,
  plainName,
  notesForModel,
  resolveEntry,
  UNGROUPED,
  SYSTEM_PROMPT,
  SUMMARY_SCHEMA,
};
