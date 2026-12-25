const JournalPage = require("../models/JournalPage");
const { route, requireFound } = require("../utils/http");
const {
  ValidationError,
  isDateString,
  optionalText,
  requiredString,
  requireObject,
  requireArray,
  definedFields,
} = require("../utils/validate");

const MAX_LINES = 200;
const MAX_LINE_LENGTH = 2000;
const MAX_NOTES_LENGTH = 20000;
/** Deepest nesting a line can have: "–" (0), then "1." (1), then "a." (2). */
const MAX_INDENT = 2;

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
 * A line may start with up to MAX_INDENT tab characters — its nesting level
 * under the line above (clients number level 1 "1.", level 2 "a."). Those
 * leading tabs are kept (extra ones dropped); the text after them is trimmed.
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
    const level = Math.min(line.match(/^\t*/)[0].length, MAX_INDENT);
    const text = line.replace(/\r?\n/g, " ").trim();
    return text ? "\t".repeat(level) + text : "";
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

/** "What made today work?", when present: one trimmed line. */
function optionalWorked(value) {
  const text = optionalText(value, "Journal worked");
  if (text === undefined) return undefined;
  if (text.length > MAX_LINE_LENGTH) {
    throw new ValidationError(
      `Journal worked must be at most ${MAX_LINE_LENGTH} characters`,
    );
  }
  return text.replace(/\r?\n/g, " ").trim();
}

/** Tomorrow's first task, when present: `{ name, when }`, or null to clear. */
function optionalTomorrow(value) {
  if (value === undefined || value === null) return value;
  requireObject(value, "Journal tomorrow must be a { name, when } object or null");
  const name = requiredString(value.name, "Journal tomorrow name");
  const when = (optionalText(value.when, "Journal tomorrow when") || "").trim();
  if (name.length > MAX_LINE_LENGTH || when.length > MAX_LINE_LENGTH) {
    throw new ValidationError(
      `Journal tomorrow must be at most ${MAX_LINE_LENGTH} characters`,
    );
  }
  return { name, when };
}

/** The lists as the client last saw them, when it says so. */
function optionalBase(value) {
  if (value === undefined) return {};
  requireObject(value, "Journal base must be an object");
  return definedFields({
    habits: optionalLines(value.habits, "Journal base habits"),
    achieved: optionalLines(value.achieved, "Journal base achieved"),
  });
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
 * left with no content is deleted and the blank shape returned. `base` holds
 * the lists as the client last saw them, so lines added since are kept.
 */
const saveJournalPage = route(
  { action: "saving journal page", failure: "Failed to save journal page" },
  async (req, res) => {
    const date = journalDate(req.params.date);
    const body = req.body || {};
    const fields = definedFields({
      habits: optionalLines(body.habits, "Journal habits"),
      achieved: optionalLines(body.achieved, "Journal achieved"),
      notes: optionalNotes(body.notes),
      worked: optionalWorked(body.worked),
      tomorrow: optionalTomorrow(body.tomorrow),
    });
    res.json(await JournalPage.upsert(date, fields, optionalBase(body.base)));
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
  deleteJournalPage,
};
