const OrderedModel = require("./OrderedModel");

/**
 * A reusable checklist ("Trip packing") the user can stamp into the todo.
 * `tasks` is a plain list of task names; the todo tasks created from it are
 * independent copies, which is why deleting an event never touches them.
 *
 * Events are ordered like calls and goals: one contiguous `priority`
 * (0..n-1) over the whole collection, changed by dragging an event card's
 * grip in the clients.
 */
class Event extends OrderedModel {
  static collectionName = "Events";

  /** Events predate `priority` (they were listed by name): legacy ones are
      numbered in name order, so existing lists look unchanged. */
  static legacyOrder = { name: 1 };

  /**
   * Return all events sorted by priority ascending, numbering legacy events
   * first.
   * @returns {Promise<Array>}
   */
  static async findAll() {
    await this.backfillLegacyPriorities();
    return super.findAll();
  }

  /**
   * Create a new event template, appended at the end of the order.
   * @param {Object} data  { name, tasks }
   * @returns {Promise<Object>} Created event
   */
  static async create(data) {
    await this.backfillLegacyPriorities();
    return this.insert({
      name: data.name,
      tasks: data.tasks,
      priority: await this.nextPriority(),
      ...this.timestamps(),
    });
  }

  /**
   * Update an event's name, task list and/or priority. A priority change
   * shifts the events in between to keep the order contiguous.
   * @param {string} id
   * @param {Object} data  { name?, tasks?, priority? }
   * @returns {Promise<Object|null>} Updated event or null if not found
   * @throws {Error} "Priority must be between 0 and n-1" when out of range
   */
  static async update(id, data) {
    if (data.priority !== undefined) await this.backfillLegacyPriorities();
    const current = await this.findById(id);
    if (!current) return null;

    const updates = {};
    if (data.name !== undefined) updates.name = data.name;
    if (data.tasks !== undefined) updates.tasks = data.tasks;
    const priority = await this.resolvePriorityChange(id, current, data.priority);
    if (priority !== undefined) updates.priority = priority;

    return this.saveUpdates(id, updates, current);
  }
}

module.exports = Event;
