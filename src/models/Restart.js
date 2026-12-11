const BaseModel = require("./BaseModel");
const Archive = require("./Archive");
const { ArchiveSummary } = require("./ArchiveSummary");
const Insight = require("./Insight");
const InsightStats = require("./InsightStats");
const JournalPage = require("./JournalPage");

/**
 * A fresh start: the record of every time the history was wiped.
 *
 * `restart()` empties the four collections that measure the past —
 * `TaskArchive` (raw events), `ArchiveSummary` (monthly roll-ups),
 * `Insights` (AI reports) and `InsightStats` (the nightly snapshot) — and logs
 * one document here saying when. Tasks, headers, goals, projects, calls,
 * vacations and the journal are untouched: a restart resets the scorecard,
 * not the plan.
 *
 * The log is kept (one document per restart, never pruned) so the Today view
 * can say "Restarted from …" and a later restart doesn't erase the earlier
 * ones.
 *
 * Shape:
 * ```
 * {
 *   date: "2026-12-11",             // the local day the restart counts from (JOURNAL_TIMEZONE)
 *   restartedAt: "2026-12-11T…Z",   // the instant it ran
 *   cleared: { taskArchive, archiveSummary, insights, insightStats } // documents deleted
 * }
 * ```
 */
class Restart extends BaseModel {
  static collectionName = "Restarts";

  /** Newest first — the only read that matters is the latest. */
  static sortBy = { restartedAt: -1 };

  /** The collections a restart empties, keyed by the counter they report as. */
  static CLEARED = {
    taskArchive: Archive,
    archiveSummary: ArchiveSummary,
    insights: Insight,
    insightStats: InsightStats,
  };

  /**
   * Wipe the history and record the restart.
   * @returns {Promise<Object>} the stored restart document
   */
  static async restart() {
    const cleared = {};
    await Promise.all(
      Object.entries(this.CLEARED).map(async ([key, model]) => {
        const collection = await model.getCollection();
        const { deletedCount } = await collection.deleteMany({});
        cleared[key] = deletedCount;
      }),
    );

    return this.insert({
      date: JournalPage.todayIn(),
      restartedAt: this.stamp(),
      cleared,
    });
  }

  /** The most recent restart, or null if there has never been one. */
  static async latest() {
    const collection = await this.getCollection();
    return collection.find({}).sort(this.sortBy).limit(1).next();
  }
}

module.exports = Restart;
