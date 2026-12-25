const Count = require("../models/Count");
const { route, requireFound } = require("../utils/http");
const { utcDayString } = require("../utils/dates");
const {
  ValidationError,
  requiredDateString,
  optionalDateString,
  optionalText,
  requiredCount,
  definedFields,
} = require("../utils/validate");

/** How long a count took: whole minutes, or null when it wasn't timed. */
function optionalMinutes(value) {
  return value === undefined || value === null
    ? value
    : requiredCount(value, "Count minutes");
}

/**
 * A count's day can't be in the future. The server only knows UTC, so "today"
 * is the latest date it is anywhere on Earth (UTC+14); the apps hold their own
 * user to the local day.
 */
function pastOrToday(date) {
  const latest = utcDayString(new Date(Date.now() + 14 * 60 * 60 * 1000));
  if (date !== undefined && date > latest) {
    throw new ValidationError("Count date can't be in the future");
  }
  return date;
}

/** The habit a count belongs to, as its name; "" for none. */
function optionalHabitName(value) {
  const name = optionalText(value, "Count habitName");
  return name === undefined ? undefined : name.trim();
}

/**
 * GET /counts
 * Every saved count, oldest day first.
 */
const getAllCounts = route(
  { action: "fetching counts", failure: "Failed to fetch counts" },
  async (req, res) => {
    res.json(await Count.findAll());
  },
);

/**
 * GET /counts/summary?minutes=10&habitName=Dhun
 * The average, lowest and highest over counts of one length. Days without a
 * count are not in it: they are unknown, not zero.
 */
const getCountSummary = route(
  { action: "summarizing counts", failure: "Failed to summarize counts" },
  async (req, res) => {
    const { minutes, habitName } = req.query;
    if (habitName !== undefined && typeof habitName !== "string") {
      throw new ValidationError("habitName must be a string");
    }
    res.json(
      Count.summarize(await Count.findAll(), {
        minutes:
          minutes === undefined
            ? undefined
            : requiredCount(Number(minutes), "minutes"),
        habitName,
      }),
    );
  },
);

/**
 * POST /counts
 * Save a count. `minutes` defaults to 10; send null for an untimed one.
 */
const createCount = route(
  { action: "saving count", failure: "Failed to save count" },
  async (req, res) => {
    const { body } = req;
    const count = await Count.create({
      date: pastOrToday(requiredDateString(body.date, "Count date")),
      count: requiredCount(body.count, "Count"),
      minutes: optionalMinutes(body.minutes),
      habitName: optionalHabitName(body.habitName),
    });
    res.status(201).json(count);
  },
);

/** PUT /counts/:id — correct a count. */
const updateCount = route(
  { action: "updating count", failure: "Failed to update count" },
  async (req, res) => {
    const { body } = req;
    const updates = definedFields({
      date: pastOrToday(optionalDateString(body.date, "Count date")),
      count:
        body.count === undefined ? undefined : requiredCount(body.count, "Count"),
      minutes: optionalMinutes(body.minutes),
      habitName: optionalHabitName(body.habitName),
    });
    res.json(
      requireFound(await Count.update(req.params.id, updates), "Count not found"),
    );
  },
);

/** DELETE /counts/:id */
const deleteCount = route(
  { action: "deleting count", failure: "Failed to delete count" },
  async (req, res) => {
    const { id } = req.params;
    requireFound(await Count.delete(id), "Count not found");
    res.json({ deleted: id });
  },
);

module.exports = {
  getAllCounts,
  getCountSummary,
  createCount,
  updateCount,
  deleteCount,
};
