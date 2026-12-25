const BaseModel = require("./BaseModel");
const { average } = require("../utils/stats");

/** Counts are compared over the same length of time; this is the usual one. */
const DEFAULT_MINUTES = 10;

/**
 * One saved count: how many repetitions (of Dhun, say) fitted in a stretch of
 * time on a given day.
 *
 * Counting is optional. A day without a count is simply absent — it is never
 * a zero, so it cannot pull the average down — and a day may hold several.
 * Counts belong to the user for good: **`POST /restart` and the cron never
 * touch this collection.**
 *
 * Shape: { date, habitName, count, minutes, source, createdAt, updatedAt }
 *  - minutes: how long the count took; null when it wasn't timed (untimed
 *    counts are kept but never averaged)
 *  - source: "app", or "journal" for counts imported from Journal lines
 */
class Count extends BaseModel {
  static collectionName = "Counts";

  /** Oldest day first, then the order they were saved in. */
  static sortBy = { date: 1, createdAt: 1, _id: 1 };

  static DEFAULT_MINUTES = DEFAULT_MINUTES;

  static async create(data) {
    return this.insert({
      date: data.date,
      habitName: data.habitName || "",
      count: data.count,
      minutes: data.minutes === undefined ? DEFAULT_MINUTES : data.minutes,
      source: data.source || "app",
      ...this.timestamps(),
    });
  }

  static async update(id, data) {
    const current = await this.findById(id);
    if (!current) return null;
    return this.saveUpdates(id, { ...data }, current);
  }

  /**
   * The average, lowest and highest over counts of the same length.
   * @param {Array} counts
   * @param {Object} [options]
   * @param {number} [options.minutes=10]
   * @param {string} [options.habitName]  case-insensitive; omit for every habit
   * @returns {{minutes, counted, average, lowest, highest}} nulls when empty
   */
  static summarize(counts, { minutes = DEFAULT_MINUTES, habitName } = {}) {
    const wanted = habitName && habitName.trim().toLowerCase();
    const values = counts
      .filter((c) => c.minutes === minutes)
      .filter((c) => !wanted || c.habitName.trim().toLowerCase() === wanted)
      .map((c) => c.count);
    const none = values.length === 0;
    return {
      minutes,
      counted: values.length,
      average: none ? null : Math.round(average(values)),
      lowest: none ? null : Math.min(...values),
      highest: none ? null : Math.max(...values),
    };
  }
}

module.exports = Count;
