const BaseModel = require("./BaseModel");

/**
 * The best streak each habit has ever reached, one small document per habit.
 *
 * The live stats only see the last 28 days and raw events are pruned at 30,
 * so a best streak from the spring would otherwise quietly disappear. The
 * nightly snapshot raises the record when it is beaten; **nothing lowers or
 * deletes it** — not a missed day, and not `POST /restart`.
 *
 * Shape: { taskName, bestStreak, updatedAt }, keyed by name like the monthly
 * summaries.
 */
class HabitRecord extends BaseModel {
  static collectionName = "HabitRecords";

  static sortBy = { taskName: 1 };

  /** @returns {Promise<Object<string, number>>} habit name → best streak */
  static async bests() {
    const records = await this.findAll();
    return Object.fromEntries(records.map((r) => [r.taskName, r.bestStreak]));
  }

  /**
   * Raise the stored best for each habit that beat it.
   * @param {Array} habits  `{ taskName, bestStreak }`
   */
  static async raise(habits) {
    const beaten = habits.filter((h) => h.taskName && h.bestStreak > 0);
    if (beaten.length === 0) return;
    const collection = await this.getCollection();
    const updatedAt = this.stamp();
    await collection.bulkWrite(
      beaten.map(({ taskName, bestStreak }) => ({
        updateOne: {
          filter: { taskName },
          update: { $max: { bestStreak }, $set: { updatedAt } },
          upsert: true,
        },
      })),
    );
  }
}

module.exports = HabitRecord;
