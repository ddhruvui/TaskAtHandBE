const BaseModel = require("./BaseModel");
const { shiftsOverlap } = require("../utils/oncall");

/**
 * Mongo filter for the shifts kept from a day on: a row with an `endDate` is
 * matched on it, so a multi-day shift stays while it runs. A row stored
 * without one keeps the rule it always had — matched on `date` — since it
 * ends at most a day later, which `oldestKeptDate` already allows for.
 * @param {string} day  "YYYY-MM-DD"
 */
function keptFrom(day) {
  return {
    $or: [{ endDate: { $gte: day } }, { endDate: null, date: { $gte: day } }],
  };
}

/**
 * An on-call shift:
 * `{ date, start, end, endDate, type, note, createdAt, updatedAt }`.
 *
 * `date` is the "YYYY-MM-DD" day the shift starts, `start`/`end` are "HH:mm"
 * in the user's local time ("24:00" means the end of its day), and `type` is
 * "primary" or "secondary". `endDate` is the day the shift ends on — one
 * continuous shift may span days ("Fri 18:00 → Mon 09:00"). It is `null` on
 * shifts stored before multi-day shifts existed, which end on `date` (or the
 * next day when the end is at or before the start). Read the end through
 * `shiftEndDate` in utils/oncall, never `endDate` directly.
 *
 * **On-call is recorded separately and never affects tasks.** Nothing in the
 * cron, archive, stats or insights reads this collection — the only thing the
 * cron does with it is step 12, which deletes shifts that have ended (see
 * `pruneBefore`). Unlike `Vacations`, these rows are disposable: no rule is
 * ever re-derived from a past shift.
 */
class OnCall extends BaseModel {
  static collectionName = "OnCalls";

  /** Chronological, then by start time — the order both clients list them in. */
  static sortBy = { date: 1, start: 1 };

  /**
   * Shifts that end on or after a day — including a multi-day shift that
   * started earlier and is still running — chronological.
   * @param {string} fromDate  "YYYY-MM-DD"
   * @returns {Promise<Array>}
   */
  static async findFrom(fromDate) {
    const collection = await this.getCollection();
    return collection
      .find(keptFrom(fromDate))
      .sort(this.sortBy)
      .toArray();
  }

  /**
   * Create a shift.
   * @param {Object} data  { date, start, end, type, note }
   * @returns {Promise<Object>}
   */
  static async create(data) {
    return this.insert({
      date: data.date,
      start: data.start,
      end: data.end,
      endDate: data.endDate || null,
      type: data.type || "primary",
      note: data.note || "",
      ...this.timestamps(),
    });
  }

  /**
   * Apply a partial update.
   * @param {string} id
   * @param {Object} updates  validated fields only (see `definedFields`)
   * @returns {Promise<Object|null>}
   */
  static async update(id, updates) {
    const current = await this.findById(id);
    if (!current) return null;
    return this.saveUpdates(id, { ...updates }, current);
  }

  /**
   * Stored shifts that would share a minute with `shift`, ignoring one id.
   * The type does not matter — you cannot be on call twice at once.
   * @param {{date: string, start: string, end: string}} shift
   * @param {string} [excludeId]  The row being edited
   * @returns {Promise<Array>}
   */
  static async overlapping(shift, excludeId) {
    const all = await this.findAll();
    return all.filter(
      (other) =>
        String(other._id) !== String(excludeId) && shiftsOverlap(shift, other),
    );
  }

  /**
   * Delete every shift that ended before a day — cron step 12. A multi-day
   * shift is kept until its `endDate` passes, however long ago it started.
   * @param {string} date  "YYYY-MM-DD"; shifts ending earlier go
   * @returns {Promise<number>} shifts deleted
   */
  static async pruneBefore(date) {
    const collection = await this.getCollection();
    const result = await collection.deleteMany({
      $nor: [keptFrom(date)],
    });
    return result.deletedCount;
  }
}

module.exports = OnCall;
