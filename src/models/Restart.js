const BaseModel = require("./BaseModel");
const JournalPage = require("./JournalPage");

/**
 * A fresh start: the days on which current streaks began again.
 *
 * `restart()` **deletes nothing**. It records today, and the stats count each
 * habit's current streak from that day on. Everything already earned stays —
 * the archive, the monthly totals, beads, best streaks, saved counts, the
 * coach's reports and the Journal.
 *
 * It used to wipe `TaskArchive`, `ArchiveSummary`, `Insights` and
 * `InsightStats`. Restarts from that time carry a `cleared` field saying how
 * much was deleted; `erasedBefore()` uses it to know which days can now only
 * be read back from the Journal.
 *
 * The log is kept (one document per restart, never pruned).
 *
 * Shape:
 * ```
 * {
 *   date: "2026-12-11",             // the local day streaks count from (JOURNAL_TIMEZONE)
 *   restartedAt: "2026-12-11T…Z",   // the instant it ran
 *   cleared: { taskArchive, … }     // only on restarts that erased history
 * }
 * ```
 */
class Restart extends BaseModel {
  static collectionName = "Restarts";

  /** Newest first — the only read that matters is the latest. */
  static sortBy = { restartedAt: -1 };

  /**
   * Record a fresh start as of today.
   * @returns {Promise<Object>} the stored restart document
   */
  static async restart() {
    return this.insert({
      date: JournalPage.todayIn(),
      restartedAt: this.stamp(),
    });
  }

  /** The most recent restart, or null if there has never been one. */
  static async latest() {
    const collection = await this.getCollection();
    return collection.find({}).sort(this.sortBy).limit(1).next();
  }

  /**
   * The day of the last restart that erased the archive, or null. Days before
   * it are missing from the archive and its summaries; days from it on are
   * all there.
   * @returns {Promise<string|null>} "YYYY-MM-DD"
   */
  static async erasedBefore() {
    const collection = await this.getCollection();
    const last = await collection
      .find({ cleared: { $exists: true } })
      .sort(this.sortBy)
      .limit(1)
      .next();
    return last ? last.date : null;
  }
}

module.exports = Restart;
