const JournalPage = require("../models/JournalPage");
const { summariseDoneTasks } = require("../services/journalSummaryService");
const { route, requireFound } = require("../utils/http");
const {
  ValidationError,
  isDateString,
  optionalText,
  requiredString,
  requireArray,
  oneOf,
  definedFields,
} = require("../utils/validate");

const MAX_LINES = 200;
const MAX_LINE_LENGTH = 2000;
const MAX_NOTES_LENGTH = 20000;

/** A real calendar day in "YYYY-MM-DD" form (rejects 2026-02-30). */
function journalDate(value, label = "Journal date") {
  if (isDateString(value)) {
    const [y, m, d] = value.split("-").map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d));
    if (dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d) {
      return value;
    }
  }
  throw new ValidationError(`${label} must be a valid YYYY-MM-DD date`);
}

/**
 * A list of pointer lines, when present. Lines are single-line strings:
 * newlines become spaces, ends are trimmed and blank lines are dropped (the
 * clients keep an empty line on screen to type into; it is never stored).
 * @returns {string[]|undefined}
 */
function optionalLines(value, label) {
  if (value === undefined) return undefined;
  requireArray(value, `${label} must be an array of strings`);
  const lines = value.map((line) => {
    if (typeof line !== "string") {
      throw new ValidationError(`${label} must be an array of strings`);
    }
    if (line.length > MAX_LINE_LENGTH) {
      throw new ValidationError(`${label} lines must be at most ${MAX_LINE_LENGTH} characters`);
    }
    return line.replace(/\r?\n/g, " ").trim();
  }).filter((line) => line !== "");
  if (lines.length > MAX_LINES) {
    throw new ValidationError(`${label} can have at most ${MAX_LINES} lines`);
  }
  return lines;
}

/** Free-form notes, when present: CRLF normalised, trailing space trimmed. */
function optionalNotes(value) {
  const notes = optionalText(value, "Journal notes");
  if (notes === undefined) return undefined;
  if (notes.length > MAX_NOTES_LENGTH) {
    throw new ValidationError(`Journal notes must be at most ${MAX_NOTES_LENGTH} characters`);
  }
  return notes.replace(/\r\n/g, "\n").trimEnd();
}

/**
 * GET /journal?from=YYYY-MM-DD&to=YYYY-MM-DD
 * Pages with something written on them, oldest first. Both bounds optional.
 */
const getJournalPages = route(
  { action: "fetching journal pages", failure: "Failed to fetch journal pages" },
  async (req, res) => {
    const from = req.query.from === undefined ? undefined : journalDate(req.query.from, "from");
    const to = req.query.to === undefined ? undefined : journalDate(req.query.to, "to");
    res.json(await JournalPage.findInRange({ from, to }));
  },
);

/**
 * GET /journal/:date
 * The page for a day. A day nothing was written on answers 200 with the blank
 * shape (`_id: null`), not 404 — every day has a page to open.
 */
const getJournalPage = route(
  { action: "fetching journal page", failure: "Failed to fetch journal page" },
  async (req, res) => {
    const date = journalDate(req.params.date);
    res.json((await JournalPage.findByDate(date)) || JournalPage.blank(date));
  },
);

/**
 * PUT /journal/:date
 * Save the fields sent onto the day's page, creating it if needed. A page
 * left with no content is deleted and the blank shape returned.
 */
const saveJournalPage = route(
  { action: "saving journal page", failure: "Failed to save journal page" },
  async (req, res) => {
    const date = journalDate(req.params.date);
    const body = req.body || {};
    const fields = definedFields({
      habits: optionalLines(body.habits, "Journal habits"),
      shortTasks: optionalLines(body.shortTasks, "Journal shortTasks"),
      longTasks: optionalLines(body.longTasks, "Journal longTasks"),
      notes: optionalNotes(body.notes),
    });
    res.json(await JournalPage.upsert(date, fields));
  },
);

/**
 * POST /journal/:date/sort
 * File a done task waiting in the page's `unsorted` tray: `{ taskId, to }`
 * with `to` "shortTasks", "longTasks" or "skip" (drop it). 404 when that task
 * isn't waiting on that day.
 */
const sortJournalTask = route(
  { action: "sorting journal task", failure: "Failed to sort journal task" },
  async (req, res) => {
    const date = journalDate(req.params.date);
    const body = req.body || {};
    const taskId = requiredString(body.taskId, "taskId");
    const to = oneOf(
      body.to,
      JournalPage.SORT_TARGETS,
      'to must be one of "shortTasks", "longTasks", "skip"',
    );
    res.json(
      requireFound(await JournalPage.sortUnsorted(date, taskId, to), "Unsorted task not found"),
    );
  },
);

/**
 * POST /journal/:date/summary
 * Summarise every done task waiting in the page's `unsorted` tray with AI:
 * grouped by header (a project's tasks sit under its own header), a few
 * plain-language lines per group, appended to `shortTasks` as an underlined
 * `__Header__:` line followed by its sentences. The summarised tasks leave
 * the tray. 400 when nothing is waiting; 503 without `GEMINI_API_KEY` or
 * when the model stays unreachable — in both cases nothing is changed.
 */
const summariseJournalPage = route(
  { action: "summarising journal page", failure: "Failed to summarise done tasks" },
  async (req, res) => {
    const date = journalDate(req.params.date);
    const nothingWaiting = "No done tasks are waiting to be summarised on this day";
    const page = await JournalPage.findByDate(date);
    if (!page || !(page.unsorted || []).length) throw new ValidationError(nothingWaiting);
    if (!process.env.GEMINI_API_KEY) {
      return res
        .status(503)
        .json({ error: "GEMINI_API_KEY is not configured on the server" });
    }

    const result = await summariseDoneTasks(date);
    if (!result) throw new ValidationError(nothingWaiting);
    if (result.busy) {
      return res.status(503).json({
        error: "The AI model is busy right now — nothing was changed. Try again in a minute.",
      });
    }
    res.json(result);
  },
);

/**
 * DELETE /journal/:date
 * Clear a day's page.
 */
const deleteJournalPage = route(
  { action: "deleting journal page", failure: "Failed to delete journal page" },
  async (req, res) => {
    const date = journalDate(req.params.date);
    requireFound(await JournalPage.deleteByDate(date), "Journal page not found");
    res.json({ deleted: date });
  },
);

module.exports = {
  getJournalPages,
  getJournalPage,
  saveJournalPage,
  sortJournalTask,
  summariseJournalPage,
  deleteJournalPage,
};
