const OrderedModel = require("./OrderedModel");

/**
 * Something the user would love to do one day — a line on the Dream Board
 * that can become a project when its time comes (the client creates the
 * project, then deletes the dream).
 */
class Dream extends OrderedModel {
  static collectionName = "Dreams";

  static async create(data) {
    return this.insert({
      name: data.name,
      priority: await this.nextPriority(),
      ...this.timestamps(),
    });
  }

  static async update(id, data) {
    const current = await this.findById(id);
    if (!current) return null;
    const updates = {};
    if (data.name !== undefined) updates.name = data.name;
    const priority = await this.resolvePriorityChange(id, current, data.priority);
    if (priority !== undefined) updates.priority = priority;
    return this.saveUpdates(id, updates, current);
  }
}

module.exports = Dream;
