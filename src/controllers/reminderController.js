const ReminderSettings = require("../models/ReminderSettings");
const { route } = require("../utils/http");
const {
  ValidationError,
  optionalBoolean,
  requireObject,
  definedFields,
} = require("../utils/validate");

function optionalTime(value, label) {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) {
    throw new ValidationError(`${label} must be a HH:MM time`);
  }
  return value;
}

/** GET /reminders — defaults filled in. */
const getReminders = route(
  { action: "fetching reminders", failure: "Failed to fetch reminders" },
  async (req, res) => {
    res.json(await ReminderSettings.get());
  },
);

/** PUT /reminders — `{ evening: { on: false } }` changes only what it names. */
const saveReminders = route(
  { action: "saving reminders", failure: "Failed to save reminders" },
  async (req, res) => {
    const body = req.body || {};
    const changes = {};
    for (const name of Object.keys(ReminderSettings.DEFAULTS)) {
      if (body[name] === undefined) continue;
      requireObject(body[name], `Reminder ${name} must be a { on, time } object`);
      changes[name] = definedFields({
        on: optionalBoolean(body[name].on, `Reminder ${name} on`),
        time: optionalTime(body[name].time, `Reminder ${name} time`),
      });
    }
    res.json(await ReminderSettings.save(changes));
  },
);

module.exports = { getReminders, saveReminders };
