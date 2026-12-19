const { Task } = require("../models/Task");
const Header = require("../models/Header");
const JournalPage = require("../models/JournalPage");
const { recordMakeUp } = require("../services/insightsService");
const {
  route,
  requireFound,
  isPriorityRangeError,
  isEcdError,
} = require("../utils/http");
const {
  ValidationError,
  requiredString,
  optionalString,
  optionalText,
  optionalBoolean,
  optionalPriority,
  optionalDateString,
  definedFields,
} = require("../utils/validate");

/** The header a task is being filed under must exist (and its id be readable). */
async function requireHeader(headerId) {
  return requireFound(
    await Header.findById(headerId).catch(() => null),
    "Header not found",
  );
}

/**
 * GET /tasks?headerId=:headerId
 * Returns all tasks for a given header sorted by priority ascending
 */
const getTasksByHeader = route(
  { action: "fetching tasks", failure: "Failed to fetch tasks" },
  async (req, res) => {
    const { headerId } = req.query;
    if (!headerId) {
      throw new ValidationError("headerId query parameter is required");
    }

    await requireHeader(headerId);
    res.json(await Task.findByHeader(headerId));
  },
);

/**
 * POST /tasks
 * Creates a new task. Priority is assigned just before the first done task.
 */
const createTask = route(
  {
    action: "creating task",
    failure: "Failed to create task",
    badRequest: [isEcdError],
  },
  async (req, res) => {
    const { headerId, notes, ecd } = req.body;
    const name = requiredString(req.body.name, "Task name");

    if (!headerId || typeof headerId !== "string") {
      throw new ValidationError("headerId is required");
    }

    await requireHeader(headerId);

    const task = await Task.create({
      name,
      notes: notes || "",
      headerId,
      ecd: ecd !== undefined ? ecd : null,
    });

    res.status(201).json(task);
  },
);

/**
 * PUT /tasks/:id
 * Updates a task (fields, done toggle, or manual priority change)
 */
const updateTask = route(
  {
    action: "updating task",
    failure: "Failed to update task",
    badRequest: [isPriorityRangeError, isEcdError],
  },
  async (req, res) => {
    const { notes, ecd } = req.body;

    const updates = definedFields({
      name: optionalString(req.body.name, "Task name"),
      done: optionalBoolean(req.body.done, "done"),
      priority: optionalPriority(req.body.priority),
      reason: optionalText(req.body.reason, "reason"),
      vacationMove: optionalBoolean(req.body.vacationMove, "vacationMove"),
      notes,
      ecd,
    });

    // journalDate rides along too: the client's local day, naming the journal
    // page a task ticked done is captured on. Never stored on the task.
    const journalDate = optionalDateString(req.body.journalDate, "journalDate");
    const before = updates.done === true ? await Task.findById(req.params.id).catch(() => null) : null;

    // reason is not a task field: it rides along only to annotate the
    // task_rescheduled archive event when an ECD change is a postpone.
    if (updates.reason !== undefined) {
      const trimmed = updates.reason.trim();
      if (trimmed === "") delete updates.reason;
      else updates.reason = trimmed;
    }

    // vacationMove rides along the same way — set by the Vacation panel when
    // it moves a task out of a booked trip, so the resulting postpone is
    // never read as procrastination. Also never stored on the task.

    const updated = await Task.update(req.params.id, updates);
    requireFound(updated, "Task not found");

    // A task that just became done is written into that day's journal page:
    // a habit under `habits`, anything else under `achieved` ("Achieved Today").
    if (before && !before.done && updated.done) {
      const header = await Header.findById(updated.headerId).catch(() => null);
      await JournalPage.captureDone(journalDate || JournalPage.todayIn(), updated, header ? header.name : null);
    }

    res.json(updated);
  },
);

/**
 * DELETE /tasks/:id
 * Deletes a task and reorders remaining tasks in the same header.
 * `noLongerRequired: true` is a valid delete — nothing is archived.
 */
const deleteTask = route(
  { action: "deleting task", failure: "Failed to delete task" },
  async (req, res) => {
    const { id } = req.params;
    const body = req.body || {};
    const reason = optionalText(body.reason, "reason");
    const noLongerRequired = optionalBoolean(
      body.noLongerRequired,
      "noLongerRequired",
    );

    requireFound(
      await Task.delete(id, reason ? reason.trim() : undefined, {
        noLongerRequired: noLongerRequired === true,
      }),
      "Task not found",
    );
    res.json({ deleted: id });
  },
);

/**
 * POST /tasks/:id/makeup
 * Cover a habit's latest missed day with an extra session, keeping its streak.
 * The missed day stays a miss everywhere else (rate, missedByDow); only the
 * streak counts it. 400 with the reason when there is nothing open to cover.
 */
const makeUpTask = route(
  { action: "making up habit day", failure: "Failed to make up habit day" },
  async (req, res) => {
    const task = requireFound(
      await Task.findById(req.params.id).catch(() => null),
      "Task not found",
    );
    const header = await Header.findById(task.headerId).catch(() => null);
    res.status(201).json(await recordMakeUp(task, header ? header.name : null));
  },
);

module.exports = {
  getTasksByHeader,
  createTask,
  updateTask,
  deleteTask,
  makeUpTask,
};
