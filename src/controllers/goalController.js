const Goal = require("../models/Goal");
const Photo = require("../models/Photo");
const { DOW_NAMES } = require("../utils/dates");
const {
  route,
  requireFound,
  isPriorityRangeError,
} = require("../utils/http");
const {
  requiredString,
  optionalString,
  optionalText,
  ValidationError,
  optionalPriority,
  oneOf,
  requireObject,
  requireArray,
  definedFields,
} = require("../utils/validate");

const STEP_STATUSES = ["pending", "under_progress"];

// Pre-rename statuses; normalized so goals saved earlier stay editable
const LEGACY_STATUS_ALIASES = {
  achieved: "under_progress",
  active: "under_progress",
};

const DAYS_MESSAGE = `Step days must be a non-empty array of: ${DOW_NAMES.join(", ")}`;

/**
 * Validate and normalize a step's `days` — the weekdays its daily habit is
 * expected on, mirrored onto the linked task's `day_of_week` ECD when the
 * step is started. Because the nightly archive only records a `habit_result`
 * on days the ECD covers, this list is exactly what the streak is measured
 * over: a habit set to Mon/Wed/Fri keeps its streak across an untouched
 * Tuesday.
 *
 * Absent (`undefined`) means every day, which is what every step stored
 * before this field existed meant — so legacy goals keep their current
 * seven-day behaviour on their next write.
 */
function validateDays(days) {
  if (days === undefined) return [...DOW_NAMES];
  requireArray(days, DAYS_MESSAGE, { nonEmpty: true });
  for (const day of days) oneOf(day, DOW_NAMES, DAYS_MESSAGE);
  // Dedupe and sort into week order (Sun → Sat)
  return DOW_NAMES.filter((day) => days.includes(day));
}

const ANSWERS = ["not_yet", "a_little", "yes"];
const MAX_CUE_LENGTH = 120;
const MAX_SMALLER_LENGTH = 200;

/** Short free text on a step: trimmed, capped, `undefined` when blank. */
function shortText(value, label, max) {
  const text = (optionalText(value, label) || "").trim();
  if (text.length > max) {
    throw new ValidationError(`${label} must be at most ${max} characters`);
  }
  return text || undefined;
}

/**
 * A step's `smaller` list — a lighter version of the habit for the weekdays
 * that are hard ("Wed: 10 minutes is enough"). At most one per day, in week
 * order; `undefined` when there are none.
 */
function validateSmaller(smaller) {
  if (smaller === undefined) return undefined;
  const message = "Step smaller must be an array of { day, text } objects";
  const byDay = {};
  for (const entry of requireArray(smaller, message)) {
    requireObject(entry, message);
    const day = oneOf(
      entry.day,
      DOW_NAMES,
      `Step smaller day must be one of: ${DOW_NAMES.join(", ")}`,
    );
    const text = shortText(entry.text, "Step smaller text", MAX_SMALLER_LENGTH);
    if (!text) throw new ValidationError("Step smaller text must not be empty");
    byDay[day] = { day, text };
  }
  const entries = DOW_NAMES.filter((day) => byDay[day]).map((d) => byDay[d]);
  return entries.length > 0 ? entries : undefined;
}

/** The monthly check-in: `{ month: "YYYY-MM", answer }`. */
function validateCheckin(checkin) {
  if (checkin === undefined) return undefined;
  requireObject(checkin, "Goal checkin must be a { month, answer } object");
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(checkin.month)) {
    throw new ValidationError("Goal checkin month must be a YYYY-MM string");
  }
  return {
    month: checkin.month,
    answer: oneOf(
      checkin.answer,
      ANSWERS,
      `Goal checkin answer must be one of: ${ANSWERS.join(", ")}`,
    ),
  };
}

/**
 * Validate and normalize a goal step list.
 * Steps are { name, status, days, cue?, smaller? } objects; status defaults to "pending" and
 * days to the whole week. A step is either pending (backlog/paused) or
 * under_progress (its daily task lives in the "One Step At A Time" todo
 * header, kept for life, scheduled on `days`). `cue` is what the habit comes
 * right after ("after breakfast"); it and `smaller` are stored only when set.
 * Returns the normalized steps or throws a validation Error.
 */
function validateSteps(steps) {
  return requireArray(
    steps,
    "steps must be an array of { name, status, days } objects",
  ).map((step) => {
    requireObject(step, "Each step must be an object with a name");
    const name = requiredString(step.name, "Each step name");
    const requested = step.status === undefined ? "pending" : step.status;
    const status = oneOf(
      LEGACY_STATUS_ALIASES[requested] || requested,
      STEP_STATUSES,
      `Step status must be one of: ${STEP_STATUSES.join(", ")}`,
    );
    return {
      name,
      status,
      days: validateDays(step.days),
      ...definedFields({
        cue: shortText(step.cue, "Step cue", MAX_CUE_LENGTH),
        smaller: validateSmaller(step.smaller),
      }),
    };
  });
}

/** Step names match without case or outer spaces, as they do against tasks. */
const stepKey = (step) => step.name.trim().toLowerCase();

/**
 * Two steps of one goal can't share a name: a step finds its daily task by
 * name, so a twin would point at the same task. `current` is the goal's stored
 * steps; a goal that already holds twins can still be changed, just not given
 * another.
 */
function rejectRepeatedSteps(steps, current = []) {
  const countByName = (list) =>
    list.reduce(
      (counts, step) =>
        counts.set(stepKey(step), (counts.get(stepKey(step)) || 0) + 1),
      new Map(),
    );
  const before = countByName(current);
  for (const [key, count] of countByName(steps)) {
    if (count > Math.max(1, before.get(key) || 0)) {
      const { name } = steps.findLast((step) => stepKey(step) === key);
      throw new ValidationError(`Two steps in a goal can't share a name: "${name}"`);
    }
  }
}

/**
 * GET /goals
 * Returns all goals sorted by name ascending
 */
const getAllGoals = route(
  { action: "fetching goals", failure: "Failed to fetch goals" },
  async (req, res) => {
    res.json(await Goal.findAll());
  },
);

/**
 * POST /goals
 * Creates a new goal with a name and a list of steps (habits to build one at
 * a time). Steps are optional and default to an empty list.
 */
const createGoal = route(
  { action: "creating goal", failure: "Failed to create goal" },
  async (req, res) => {
    const { steps } = req.body;
    const name = requiredString(req.body.name, "Goal name");
    const validSteps = steps === undefined ? [] : validateSteps(steps);
    rejectRepeatedSteps(validSteps);
    const goal = await Goal.create({ name, steps: validSteps });
    res.status(201).json(goal);
  },
);

/**
 * PUT /goals/:id
 * Updates a goal's name and/or step list. Steps are replaced wholesale, which
 * covers adding, renaming, reordering, removing and status changes.
 */
const updateGoal = route(
  {
    action: "updating goal",
    failure: "Failed to update goal",
    badRequest: [isPriorityRangeError],
  },
  async (req, res) => {
    const { steps } = req.body;
    const updates = definedFields({
      name: optionalString(req.body.name, "Goal name"),
      priority: optionalPriority(req.body.priority),
      steps: steps === undefined ? undefined : validateSteps(steps),
      checkin: validateCheckin(req.body.checkin),
    });
    if (updates.steps) {
      const current = requireFound(
        await Goal.findById(req.params.id),
        "Goal not found",
      );
      rejectRepeatedSteps(updates.steps, current.steps);
    }

    const updated = await Goal.update(req.params.id, updates);
    res.json(requireFound(updated, "Goal not found"));
  },
);

/**
 * DELETE /goals/:id
 * Deletes a goal. Tasks already added to the todo from its steps are
 * untouched, and its Dream Board pictures stay without a goal.
 */
const deleteGoal = route(
  { action: "deleting goal", failure: "Failed to delete goal" },
  async (req, res) => {
    const { id } = req.params;
    requireFound(await Goal.delete(id), "Goal not found");
    await Photo.unlinkGoal(id);
    res.json({ deleted: id });
  },
);

module.exports = { getAllGoals, createGoal, updateGoal, deleteGoal };
