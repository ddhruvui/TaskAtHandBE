const BaseModel = require("./BaseModel");

/** What each reminder starts as. The phone sends them; the times are local. */
const DEFAULTS = {
  morning: { on: true, time: "08:30" },
  afternoon: { on: true, time: "16:00" },
  evening: { on: true, time: "20:00" },
};

/**
 * When the phone should remind the user — one document, so a time changed on
 * the web reaches the phone. The backend never sends anything itself.
 */
class ReminderSettings extends BaseModel {
  static collectionName = "ReminderSettings";

  static KEY = "reminders";

  static DEFAULTS = DEFAULTS;

  /** The settings in full, defaults filled in for anything never changed. */
  static async get() {
    const stored =
      (await (await this.getCollection()).findOne({ key: this.KEY })) || {};
    return Object.fromEntries(
      Object.entries(DEFAULTS).map(([name, value]) => [
        name,
        { ...value, ...stored[name] },
      ]),
    );
  }

  /** @param {Object} changes  any of morning/afternoon/evening, each partial */
  static async save(changes) {
    const current = await this.get();
    const next = Object.fromEntries(
      Object.keys(DEFAULTS).map((name) => [
        name,
        { ...current[name], ...changes[name] },
      ]),
    );
    await (await this.getCollection()).updateOne(
      { key: this.KEY },
      { $set: { ...next, updatedAt: this.stamp() } },
      { upsert: true },
    );
    return next;
  }
}

module.exports = ReminderSettings;
