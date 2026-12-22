const BaseModel = require("./BaseModel");

/**
 * The AI write-up of what got done on one day — the Insights "Journal" view.
 * One document per "YYYY-MM-DD" `date`:
 *
 *   { date, timeZone, generatedAt, model, taskIds, groups: [{ name, lines }] }
 *
 * `taskIds` are the done tasks the write-up covered, so a read can tell when
 * more were ticked since (`stale`). Lines are plain text.
 *
 * Kept apart from `JournalPages` on purpose: refreshing the report in Insights
 * never changes the user's journal page. The nightly cron adds it to that page
 * once the day is over (`journalSummaryService`), and remembers the tasks it
 * has dealt with in `journaledTaskIds`.
 */
class DaySummary extends BaseModel {
  static collectionName = "DaySummaries";

  static sortBy = { date: -1 };

  /** Collection names whose unique `date` index has been ensured. */
  static indexed = new Map();

  static async getCollection() {
    const collection = await super.getCollection();
    const name = collection.collectionName;
    if (!DaySummary.indexed.has(name)) {
      DaySummary.indexed.set(
        name,
        collection.createIndex({ date: 1 }, { unique: true }).catch((err) => {
          console.error("Day summary date index:", err.message);
        }),
      );
    }
    await DaySummary.indexed.get(name);
    return collection;
  }

  /** The stored write-up for a date, or null. */
  static async findByDate(date) {
    return (await this.getCollection()).findOne({ date });
  }

  /**
   * Store the write-up for a date, replacing any earlier one.
   * @param {string} date
   * @param {Object} fields  { timeZone, model, taskIds, groups }
   */
  static async save(date, fields) {
    const collection = await this.getCollection();
    return collection.findOneAndUpdate(
      { date },
      { $set: { ...fields, date, generatedAt: this.stamp() } },
      { upsert: true, returnDocument: "after" },
    );
  }

  /**
   * Remember that these tasks' summary was handed to the journal. Kept here as
   * well as on the page, because a page the user clears is deleted — and the
   * summary must not come back.
   */
  static async markJournaled(date, taskIds) {
    const collection = await this.getCollection();
    await collection.updateOne(
      { date },
      { $addToSet: { journaledTaskIds: { $each: taskIds } } },
    );
  }
}

module.exports = DaySummary;
