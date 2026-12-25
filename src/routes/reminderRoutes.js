const express = require("express");
const router = express.Router();
const {
  getReminders,
  saveReminders,
} = require("../controllers/reminderController");

/**
 * @openapi
 * /reminders:
 *   get:
 *     tags: [Reminders]
 *     summary: When the phone should remind the user
 *     description: >
 *       One shared setting, so a time changed on the web reaches the phone. The
 *       phone sends the reminders; this server never does.
 *     responses:
 *       200:
 *         description: OK
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ReminderSettings'
 */
router.get("/", getReminders);

/**
 * @openapi
 * /reminders:
 *   put:
 *     tags: [Reminders]
 *     summary: Change reminder times or switch them on and off
 *     description: >
 *       Only the reminders and fields sent are changed.
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               morning: { $ref: "#/components/schemas/Reminder" }
 *               afternoon: { $ref: "#/components/schemas/Reminder" }
 *               evening: { $ref: "#/components/schemas/Reminder" }
 *     responses:
 *       200:
 *         description: OK
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ReminderSettings'
 *       400:
 *         description: Validation error
 */
router.put("/", saveReminders);

module.exports = router;
