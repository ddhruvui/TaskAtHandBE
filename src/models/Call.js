const OrderedModel = require("./OrderedModel");

/**
 * A person the user has committed to phoning on a cadence. `done` is the
 * "called this period" checkmark, which cron step 8 clears at each period
 * boundary (the 15th for biweekly, month end for everyone).
 *
 * Calls are ordered like goals and life events: one contiguous `priority`
 * (0..n-1) over the whole collection. The clients show biweekly and monthly
 * people in separate sections, each in priority order, and move a person
 * within their section by sending the priority of the person they land on.
 */
class Call extends OrderedModel {
  static collectionName = "Calls";

  /**
   * Return all calls sorted by priority ascending.
   *
   * Calls predate the priority field, so any without one are backfilled here
   * in their previous order (order added) before sorting — a one-time
   * migration that keeps existing lists looking unchanged on first read.
   * @returns {Promise<Array>}
   */
  static async findAll() {
    await this.backfillPriorities();
    return super.findAll();
  }

  /**
   * Give every call a contiguous 0..n-1 priority. Calls that already have
   * one keep their relative order; legacy calls follow in creation order.
   * No-ops once every call has a numeric priority (the common case).
   * @returns {Promise<void>}
   */
  static async backfillPriorities() {
    const collection = await this.getCollection();
    const missing = await collection.countDocuments({
      priority: { $not: { $type: "number" } },
    });
    if (missing === 0) return;

    const all = await collection
      .find({})
      .sort({ priority: 1, createdAt: 1, _id: 1 })
      .toArray();
    // Numbered calls first (they already have their place), then legacy ones
    all.sort(
      (a, b) =>
        (typeof a.priority === "number" ? 0 : 1) -
        (typeof b.priority === "number" ? 0 : 1),
    );
    await Promise.all(
      all.map((call, index) =>
        call.priority === index
          ? null
          : collection.updateOne(
              { _id: call._id },
              { $set: { priority: index } },
            ),
      ),
    );
  }

  /**
   * Create a new call, appended at the end of the order.
   * @param {Object} data  { name, frequency }
   * @returns {Promise<Object>} Created call
   */
  static async create(data) {
    await this.backfillPriorities();
    return this.insert({
      name: data.name,
      frequency: data.frequency,
      done: false,
      doneAt: null,
      priority: await this.nextPriority(),
      ...this.timestamps(),
    });
  }

  /**
   * Update a call's name, frequency, done state and/or priority.
   * When done flips to true, doneAt is set to now (ISO); when done is set to
   * false, doneAt is cleared (mirrors Task doneAt semantics). A priority
   * change shifts the calls in between to keep the order contiguous.
   * @param {string} id
   * @param {Object} data  { name?, frequency?, done?, priority? }
   * @returns {Promise<Object|null>} Updated call or null if not found
   * @throws {Error} "Priority must be between 0 and n-1" when out of range
   */
  static async update(id, data) {
    if (data.priority !== undefined) await this.backfillPriorities();
    const current = await this.findById(id);
    if (!current) return null;

    const updates = {};
    if (data.name !== undefined) updates.name = data.name;
    if (data.frequency !== undefined) updates.frequency = data.frequency;
    if (data.done !== undefined) {
      updates.done = data.done;
      updates.doneAt = data.done === true ? this.stamp() : null;
    }
    const priority = await this.resolvePriorityChange(id, current, data.priority);
    if (priority !== undefined) updates.priority = priority;

    return this.saveUpdates(id, updates, current);
  }
}

module.exports = Call;
