const OrderedModel = require("./OrderedModel");

/**
 * A Dream Board picture. The image itself lives in ImageKit — the clients
 * upload to it and display from it directly — and this document holds what
 * the board needs around it.
 *
 * Shape: { url, fileId, caption, goalId, width, height, priority, … }
 *  - fileId: ImageKit's id, used to delete the file along with the picture
 *  - goalId: the goal the picture is for, or null
 */
class Photo extends OrderedModel {
  static collectionName = "Photos";

  static async create(data) {
    return this.insert({
      url: data.url,
      fileId: data.fileId,
      caption: data.caption || "",
      goalId: data.goalId ?? null,
      width: data.width ?? null,
      height: data.height ?? null,
      priority: await this.nextPriority(),
      ...this.timestamps(),
    });
  }

  static async update(id, data) {
    const current = await this.findById(id);
    if (!current) return null;
    const updates = {};
    if (data.caption !== undefined) updates.caption = data.caption;
    if (data.goalId !== undefined) updates.goalId = data.goalId;
    const priority = await this.resolvePriorityChange(id, current, data.priority);
    if (priority !== undefined) updates.priority = priority;
    return this.saveUpdates(id, updates, current);
  }

  /** Unlink the pictures of a goal that was deleted; the pictures stay. */
  static async unlinkGoal(goalId) {
    const collection = await this.getCollection();
    await collection.updateMany(
      { goalId },
      { $set: { goalId: null, updatedAt: this.stamp() } },
    );
  }
}

module.exports = Photo;
