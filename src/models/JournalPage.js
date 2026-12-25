const BaseModel = require("./BaseModel");
const { mergeLines } = require("../utils/mergeLines");

/** The list sections of a page, in the order the clients show them. */
const LIST_FIELDS = ["habits", "achieved"];

/**
 * Fields older pages may still carry, from before the "Short tasks" / "Long
 * tasks" lists and the `unsorted` tray became the single `achieved` list.
 * They are folded into `achieved` on read (`present`) and removed from the
 * document the next time the page is saved (`upsert`).
 */
const LEGACY_FIELDS = ["shortTasks", "longTasks", "unsorted"];

/** The goal-habit header (see Goals) — its tasks are always habits. */
const GOAL_HABIT_HEADER = "One Step At A Time";

/** ECD types that repeat — a done task with one of these is a habit. */
const REPEATING_ECD_TYPES = ["day_of_week", "day_of_month", "day_of_year"];

/** Days are the user's; without a client date, this zone decides "today". */
const DEFAULT_TIMEZONE = "America/New_York";

/**
 * One journal page per calendar day, keyed by its "YYYY-MM-DD" `date` — the
 * client's local day. The server only works a date out for itself when a
 * task is ticked by a client that didn't send one (`todayIn`).
 *
 * A page holds two lists of pointer lines — `habits` and `achieved` (shown
 * as "Achieved Today") — and free-form notes. Lines and notes are plain strings carrying inline
 * formatting markers — `**bold**`, `__underline__`, `~~strike~~`, with `\` as
 * an escape — which the clients render; the server stores them verbatim and
 * never interprets them.
 *
 * Repeating tasks and goal habits are captured onto the day's page as they are
 * ticked (`captureDone`): each becomes an ordinary line under `habits`. Other
 * tasks are not written as they are ticked; once the day is over the nightly
 * cron adds their summary to `achieved`, below whatever the user wrote
 * (`addSummary`, see `journalSummaryService`). `capturedTaskIds` remembers
 * which tasks are already on the page either way, so nothing is added twice.
 * Added lines are plain lines afterwards — editing, deleting or un-ticking
 * never touches the link again.
 *
 * The evening part of a page is optional and stored only once written:
 * `worked` (one line on what made the day work) and `tomorrow`
 * (`{ name, when }` — the first thing to do the next day, which Today shows
 * at the top in the morning).
 *
 * Nothing is ever carried from one page to the next, and the cron only ever
 * adds to a page. A page left with no content (lines or notes) is
 * deleted rather than stored empty, so "a document exists
 * for this date" means "something was written or done that day".
 */
class JournalPage extends BaseModel {
  static collectionName = "JournalPages";

  static sortBy = { date: 1 };

  static LIST_FIELDS = LIST_FIELDS;

  static LEGACY_FIELDS = LEGACY_FIELDS;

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
      achieved: [],
      notes: "",
      capturedTaskIds: [],
      createdAt: null,
      updatedAt: null,
    };
  }

  /** The fields a freshly inserted page starts with. */
  static blankFields() {
    return { habits: [], achieved: [], notes: "", capturedTaskIds: [] };
  }

  /** True when a stored page still carries any of the LEGACY_FIELDS. */
  static hasLegacy(page) {
    return LEGACY_FIELDS.some((f) => page[f] !== undefined);
  }

  /**
   * A stored page in today's shape: legacy short tasks, long tasks and
   * unsorted done tasks (in that order) folded in front of `achieved`, and
   * the legacy fields dropped. A page without them is returned as is.
   * @param {Object|null} page
   */
  static present(page) {
    if (!page || !this.hasLegacy(page)) return page;
    const { shortTasks = [], longTasks = [], unsorted = [], ...rest } = page;
    return {
      ...rest,
      achieved: [...shortTasks, ...longTasks, ...unsorted.map((e) => e.text), ...(page.achieved || [])],
    };
  }

  /** True when a page has no lines, no notes and nothing in its evening part. */
  static isEmpty(page) {
    const p = this.present(page);
    return (
      LIST_FIELDS.every((f) => (p[f] || []).length === 0) &&
      !(p.notes || "").trim() &&
      !(p.worked || "").trim() &&
      !p.tomorrow
    );
  }

  /**
   * The stored page for a date, or null.
   * @param {string} date
   */
  static async findByDate(date) {
    return this.present(await (await this.getCollection()).findOne({ date }));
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
    const pages = await (await this.getCollection()).find(query).sort(this.sortBy).toArray();
    return pages.map((p) => this.present(p));
  }

  /**
   * Write the fields that were sent onto the page for `date`, creating it if
   * needed. A page that ends up empty is deleted and the blank shape returned.
   * A legacy page is rewritten in today's shape on its first save.
   *
   * `base` is a list as the client last saw it. With it, lines added or
   * changed since — a habit ticked on another device, the nightly summary —
   * are kept (`mergeLines`); without it the list sent replaces the stored one.
   * @param {string} date
   * @param {Object} fields  any of { habits, achieved, notes, worked, tomorrow }
   * @param {Object} [base]  any of { habits, achieved }
   * @returns {Promise<Object>} the stored page, or the blank shape
   */
  static async upsert(date, fields, base = {}) {
    const collection = await this.getCollection();
    for (let attempt = 0; attempt < 5; attempt++) {
      const saved = await this.trySave(collection, date, fields, base);
      if (saved) return saved;
    }
    throw new Error(`The journal page for ${date} kept changing`);
  }

  /**
   * One attempt at `upsert`, written only if the page is still the one that
   * was read.
   * @returns {Promise<Object|null>} the page, or null when it changed meanwhile
   */
  static async trySave(collection, date, fields, base) {
    const stored = await collection.findOne({ date });
    const current = this.present(stored) || this.blank(date);
    // `updatedAt` alone can't tell two writes in the same millisecond apart
    const unchanged = stored && {
      _id: stored._id,
      updatedAt: stored.updatedAt ?? null,
      ...Object.fromEntries(LIST_FIELDS.map((f) => [f, stored[f] ?? null])),
    };

    const next = { ...fields };
    for (const f of LIST_FIELDS) {
      if (next[f] && base[f]) next[f] = mergeLines(base[f], next[f], current[f] || []);
    }

    if (this.isEmpty({ ...current, ...next })) {
      if (!stored) return this.blank(date);
      const { deletedCount } = await collection.deleteOne(unchanged);
      return deletedCount ? this.blank(date) : null;
    }
    if (stored && Object.keys(next).length === 0) return current;

    const now = this.stamp();
    if (!stored) {
      const page = { date, ...this.blankFields(), ...next, createdAt: now, updatedAt: now };
      try {
        await collection.insertOne(page);
        return page;
      } catch (err) {
        if (err.code === 11000) return null; // another first save got here
        throw err;
      }
    }

    const update = { $set: { ...next, updatedAt: now } };
    if (this.hasLegacy(stored)) {
      // Keep the folded legacy lines unless this save replaces the list.
      update.$set.achieved = next.achieved ?? current.achieved;
      update.$unset = Object.fromEntries(LEGACY_FIELDS.map((f) => [f, ""]));
    }
    return collection.findOneAndUpdate(unchanged, update, { returnDocument: "after" });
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

  /** Repeating tasks and goal habits are habits; the rest are achievements. */
  static isHabitTask(task, headerName) {
    return REPEATING_ECD_TYPES.includes(task.ecd && task.ecd.type) || headerName === GOAL_HABIT_HEADER;
  }

  /**
   * Record a habit that was just marked done as a line under `habits` on the
   * page for `date`. Any other task is ignored — the nightly summary covers it
   * — and so is one already captured that day. **Never throws** — a journal
   * failure must not fail the task update that triggered it.
   * @returns {Promise<boolean>} whether a line was added
   */
  static async captureDone(date, task, headerName) {
    if (!this.isHabitTask(task, headerName)) return false;
    try {
      const collection = await this.getCollection();
      const taskId = task._id.toString();
      const text = this.lineFromName(task.name);
      if (!text) return false;
      const now = this.stamp();

      // 1. Make sure the page exists (one document per day).
      await collection.updateOne(
        { date },
        { $setOnInsert: { date, ...this.blankFields(), createdAt: now, updatedAt: now } },
        { upsert: true },
      );

      // 2. Append, unless this task was already captured today.
      const result = await collection.updateOne(
        { date, capturedTaskIds: { $ne: taskId } },
        {
          $push: { habits: text },
          $addToSet: { capturedTaskIds: taskId },
          $set: { updatedAt: now },
        },
      );
      return result.modifiedCount > 0;
    } catch (err) {
      console.error("Journal capture failed:", err.message);
      return false;
    }
  }

  /**
   * Add summary lines to `achieved` on the page for `date`, once per task.
   * Written only if the list is still the one `merge` was given, so a save
   * the user makes at the same moment is never overwritten — the merge is
   * redone on top of it.
   * @param {string} date
   * @param {(lines: string[]) => string[]} merge  current lines → new lines
   * @param {string[]} taskIds  the tasks the summary covers
   * @returns {Promise<boolean>} whether lines were added
   */
  static async addSummary(date, merge, taskIds) {
    const collection = await this.getCollection();
    for (let attempt = 0; attempt < 5; attempt++) {
      const stored = await collection.findOne({ date });
      // Another run got here first
      const captured = new Set((stored && stored.capturedTaskIds) || []);
      if (taskIds.every((id) => captured.has(id))) return false;

      const own = (stored && this.present(stored).achieved) || [];
      const achieved = merge(own);
      if (achieved.length === own.length) return false;

      const now = this.stamp();
      if (!stored) {
        // One document per day; the write below then goes through the guard
        await collection.updateOne(
          { date },
          { $setOnInsert: { date, ...this.blankFields(), createdAt: now, updatedAt: now } },
          { upsert: true },
        );
      }
      const update = {
        $set: { achieved, updatedAt: now },
        $addToSet: { capturedTaskIds: { $each: taskIds } },
      };
      if (stored && this.hasLegacy(stored)) {
        update.$unset = Object.fromEntries(LEGACY_FIELDS.map((f) => [f, ""]));
      }
      const before = stored ? (stored.achieved ?? null) : [];
      const result = await collection.updateOne({ date, achieved: before }, update);
      if (result.modifiedCount) return true;
    }
    throw new Error(`The journal page for ${date} kept changing`);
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
