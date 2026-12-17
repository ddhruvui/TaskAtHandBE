const BaseModel = require("./BaseModel");

/** The list sections of a page, in the order the clients show them. */
const LIST_FIELDS = ["habits", "shortTasks", "longTasks"];

/** Where a done task waiting in `unsorted` can be filed. "skip" drops it. */
const SORT_TARGETS = ["shortTasks", "longTasks", "skip"];

/** The goal-habit header (see Goals) — its tasks are always habits. */
const GOAL_HABIT_HEADER = "One Step At A Time";

/** ECD types that repeat — a done task with one of these is a habit. */
const REPEATING_ECD_TYPES = ["day_of_week", "day_of_month", "day_of_year"];

/** How much of a task's notes a tray entry keeps (context for the summary). */
const MAX_CAPTURED_NOTES = 2000;

/** Days are the user's; without a client date, this zone decides "today". */
const DEFAULT_TIMEZONE = "America/New_York";

/**
 * One journal page per calendar day, keyed by its "YYYY-MM-DD" `date` — the
 * client's local day. The server only works a date out for itself when a
 * task is ticked by a client that didn't send one (`todayIn`).
 *
 * A page holds three lists of pointer lines (habits, short tasks, long tasks)
 * and free-form notes. Lines and notes are plain strings carrying inline
 * formatting markers — `**bold**`, `__underline__`, `~~strike~~`, with `\` as
 * an escape — which the clients render; the server stores them verbatim and
 * never interprets them.
 *
 * Done tasks are captured onto the day's page as they are ticked (see
 * `captureDone`): repeating tasks and goal habits are appended to `habits`
 * as ordinary lines; anything else waits in `unsorted` until the user files
 * it as a short or long task (`sortUnsorted`). `capturedTaskIds` remembers
 * which tasks were already captured that day, so un-ticking and re-ticking
 * does not add a line twice. Captured lines are plain lines afterwards —
 * editing, deleting or un-ticking never touches the link again.
 *
 * A tray entry also remembers the header it was done under and the task's
 * notes (`{ taskId, text, header, notes }`), so the AI summary
 * (`journalSummaryService`, filed by `fileSummary`) can group by header and
 * still works after the nightly cron has deleted the done task.
 *
 * Nothing is ever carried from one page to the next, and the cron never
 * touches journal pages. A page left with no content (lines, notes or
 * unsorted tasks) is deleted rather than stored empty, so "a document exists
 * for this date" means "something was written or done that day".
 */
class JournalPage extends BaseModel {
  static collectionName = "JournalPages";

  static sortBy = { date: 1 };

  static LIST_FIELDS = LIST_FIELDS;

  static SORT_TARGETS = SORT_TARGETS;

  static GOAL_HABIT_HEADER = GOAL_HABIT_HEADER;

  /** Collection names whose unique `date` index has been ensured. */
  static indexed = new Map();

  /**
   * The collection, with a unique index on `date` (ensured once per
   * collection name), so concurrent first writes of a day can never create
   * two pages.
   */
  static async getCollection() {
    const collection = await super.getCollection();
    const name = collection.collectionName;
    if (!JournalPage.indexed.has(name)) {
      JournalPage.indexed.set(
        name,
        collection.createIndex({ date: 1 }, { unique: true }).catch((err) => {
          console.error("Journal date index:", err.message);
        }),
      );
    }
    await JournalPage.indexed.get(name);
    return collection;
  }

  /**
   * The shape returned for a date nothing has been written on.
   * @param {string} date
   */
  static blank(date) {
    return {
      _id: null,
      date,
      habits: [],
      shortTasks: [],
      longTasks: [],
      notes: "",
      unsorted: [],
      capturedTaskIds: [],
      createdAt: null,
      updatedAt: null,
    };
  }

  /** The fields a freshly inserted page starts with. */
  static blankFields() {
    return { habits: [], shortTasks: [], longTasks: [], notes: "", unsorted: [], capturedTaskIds: [] };
  }

  /** True when a page has no lines, no notes and no unsorted done tasks. */
  static isEmpty(page) {
    return (
      LIST_FIELDS.every((f) => (page[f] || []).length === 0) &&
      !(page.notes || "").trim() &&
      (page.unsorted || []).length === 0
    );
  }

  /**
   * The stored page for a date, or null.
   * @param {string} date
   */
  static async findByDate(date) {
    return (await this.getCollection()).findOne({ date });
  }

  /**
   * Pages whose date falls inside [from, to] (either bound optional), oldest
   * first.
   */
  static async findInRange({ from, to } = {}) {
    const query = {};
    if (from || to) {
      query.date = {};
      if (from) query.date.$gte = from;
      if (to) query.date.$lte = to;
    }
    return (await this.getCollection()).find(query).sort(this.sortBy).toArray();
  }

  /**
   * Write the fields that were sent onto the page for `date`, creating it if
   * needed. A page that ends up empty is deleted and the blank shape returned.
   * @param {string} date
   * @param {Object} fields  any of { habits, shortTasks, longTasks, notes }
   * @returns {Promise<Object>} the stored page, or the blank shape
   */
  static async upsert(date, fields) {
    const collection = await this.getCollection();
    const current = await collection.findOne({ date });

    if (this.isEmpty({ ...(current || this.blank(date)), ...fields })) {
      if (current) await collection.deleteOne({ _id: current._id });
      return this.blank(date);
    }
    if (current && Object.keys(fields).length === 0) return current;

    // One atomic upsert, so two first saves of the same day can't create two
    // documents. Fields not sent keep their value, or start blank on insert.
    const now = this.stamp();
    const onInsert = { date, createdAt: now };
    for (const [f, blank] of Object.entries(this.blankFields())) {
      if (fields[f] === undefined) onInsert[f] = blank;
    }
    return collection.findOneAndUpdate(
      { date },
      { $set: { ...fields, updatedAt: now }, $setOnInsert: onInsert },
      { upsert: true, returnDocument: "after" },
    );
  }

  /**
   * Today's "YYYY-MM-DD" in a time zone (`JOURNAL_TIMEZONE`, default
   * America/New_York) — used only when a client doesn't say which day it is.
   */
  static todayIn(timeZone = process.env.JOURNAL_TIMEZONE || DEFAULT_TIMEZONE) {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(new Date());
    const get = (t) => parts.find((p) => p.type === t).value;
    return `${get("year")}-${get("month")}-${get("day")}`;
  }

  /**
   * A task name as a journal line: every marker character escaped, so a name
   * like "snake_case" or "2*3" is never read as formatting.
   */
  static lineFromName(name) {
    return String(name).trim().replace(/[\\*_~]/g, (c) => `\\${c}`);
  }

  /** Repeating tasks and goal habits are habits; the rest wait to be sorted. */
  static isHabitTask(task, headerName) {
    return REPEATING_ECD_TYPES.includes(task.ecd && task.ecd.type) || headerName === GOAL_HABIT_HEADER;
  }

  /**
   * Record a task that was just marked done on the page for `date`. A habit
   * becomes a line under `habits`; anything else goes into `unsorted`, with
   * the header it was done under and its notes alongside (what the AI summary
   * groups by and reads). A task already captured that day is ignored.
   * **Never throws** — a journal
   * failure must not fail the task update that triggered it.
   * @returns {Promise<"habits"|"unsorted"|null>} where it went, or null
   */
  static async captureDone(date, task, headerName) {
    try {
      const collection = await this.getCollection();
      const taskId = task._id.toString();
      const text = this.lineFromName(task.name);
      if (!text) return null;
      const now = this.stamp();

      // 1. Make sure the page exists (one document per day).
      await collection.updateOne(
        { date },
        { $setOnInsert: { date, ...this.blankFields(), createdAt: now, updatedAt: now } },
        { upsert: true },
      );

      // 2. Append, unless this task was already captured today.
      const target = this.isHabitTask(task, headerName) ? "habits" : "unsorted";
      const entry = {
        taskId,
        text,
        header: headerName || null,
        notes: String(task.notes || "").slice(0, MAX_CAPTURED_NOTES),
      };
      const result = await collection.updateOne(
        { date, capturedTaskIds: { $ne: taskId } },
        {
          $push: target === "habits" ? { habits: text } : { unsorted: entry },
          $addToSet: { capturedTaskIds: taskId },
          $set: { updatedAt: now },
        },
      );
      return result.modifiedCount ? target : null;
    } catch (err) {
      console.error("Journal capture failed:", err.message);
      return null;
    }
  }

  /**
   * File one unsorted done task: append its line to `shortTasks` or
   * `longTasks`, or drop it ("skip"). A page left empty is deleted.
   * @returns {Promise<Object|null>} the page after the move, the blank page if
   *   it was deleted, or null when no such unsorted task is on that day
   */
  static async sortUnsorted(date, taskId, to) {
    const collection = await this.getCollection();
    const page = await collection.findOne({ date, "unsorted.taskId": taskId });
    if (!page) return null;
    const entry = page.unsorted.find((e) => e.taskId === taskId);

    const update = { $pull: { unsorted: { taskId } }, $set: { updatedAt: this.stamp() } };
    if (to !== "skip") update.$push = { [to]: entry.text };
    const updated = await collection.findOneAndUpdate({ _id: page._id }, update, {
      returnDocument: "after",
    });
    if (this.isEmpty(updated)) {
      await collection.deleteOne({ _id: updated._id });
      return this.blank(date);
    }
    return updated;
  }

  /**
   * File an AI summary: append its lines to `shortTasks` and take the tasks
   * it covers out of `unsorted`, in one write. Tasks captured after the
   * summary was started are not in `taskIds`, so they stay in the tray.
   * @param {string} date
   * @param {string[]} taskIds  the tray entries the summary covers
   * @param {string[]} lines    the summary, already as journal lines
   * @returns {Promise<Object|null>} the page after the write, or null when
   *   the page no longer exists
   */
  static async fileSummary(date, taskIds, lines) {
    const collection = await this.getCollection();
    return collection.findOneAndUpdate(
      { date },
      {
        $pull: { unsorted: { taskId: { $in: taskIds } } },
        $push: { shortTasks: { $each: lines } },
        $set: { updatedAt: this.stamp() },
      },
      { returnDocument: "after" },
    );
  }

  /**
   * Delete the page for a date.
   * @returns {Promise<Object|null>} the removed page, or null if none existed
   */
  static async deleteByDate(date) {
    const current = await this.findByDate(date);
    if (!current) return null;
    await this.removeById(current._id);
    return current;
  }
}

module.exports = JournalPage;
