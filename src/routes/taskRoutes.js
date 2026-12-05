const express = require("express");
const router = express.Router();
const {
  getTasksByHeader,
  createTask,
  updateTask,
  deleteTask,
  makeUpTask,
} = require("../controllers/taskController");

/**
 * @openapi
 * /tasks:
 *   get:
 *     tags: [Tasks]
 *     summary: Get all tasks for a header
 *     parameters:
 *       - in: query
 *         name: headerId
 *         required: true
 *         schema:
 *           type: string
 *         description: Filter tasks by headerId
 *     responses:
 *       200:
 *         description: Array of tasks sorted by priority
 *         content:
 *           application/json:
 *             schema:
 *               type: array
 *               items:
 *                 $ref: '#/components/schemas/Task'
 *       400:
 *         description: Missing headerId
 *       404:
 *         description: Header not found
 */
router.get("/", getTasksByHeader);

/**
 * @openapi
 * /tasks:
 *   post:
 *     tags: [Tasks]
 *     summary: Create a new task
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [name, headerId]
 *             properties:
 *               name:
 *                 type: string
 *               notes:
 *                 type: string
 *               headerId:
 *                 type: string
 *               ecd:
 *                 $ref: '#/components/schemas/ECD'
 *     responses:
 *       201:
 *         description: Created task
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Task'
 *       400:
 *         description: Validation error
 *       404:
 *         description: Header not found
 */
router.post("/", createTask);

/**
 * @openapi
 * /tasks/{id}:
 *   put:
 *     tags: [Tasks]
 *     summary: Update a task
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *     requestBody:
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               name:
 *                 type: string
 *               notes:
 *                 type: string
 *               ecd:
 *                 $ref: '#/components/schemas/ECD'
 *               done:
 *                 type: boolean
 *               priority:
 *                 type: integer
 *               reason:
 *                 type: string
 *                 description: >
 *                   Optional. When the ECD change is a postpone (a one-time date
 *                   pushed later), the reason is stored on the `task_rescheduled`
 *                   archive event and weighed by the AI insights — a postpone with
 *                   no reason is treated as procrastination, a valid reason as a
 *                   legitimate deferral. Ignored for non-reschedule updates.
 *                 example: "Blocked on the vendor's reply"
 *               vacationMove:
 *                 type: boolean
 *                 description: >
 *                   Optional. Set by the Vacation panel when it moves a task out of
 *                   a booked vacation. Stored on the `task_rescheduled` archive event
 *                   and excluded from every procrastination signal — a trip booked in
 *                   advance is re-dated before it starts, so the event's own timestamp
 *                   cannot identify it. Never written to the task itself.
 *                 example: true
 *               journalDate:
 *                 type: string
 *                 description: >
 *                   Optional "YYYY-MM-DD" — the client's local day. When this
 *                   update marks the task done, the task is captured on that
 *                   day's journal page (a repeating task or goal habit as a
 *                   habit line, anything else into the page's unsorted tray).
 *                   Without it the server uses today in JOURNAL_TIMEZONE
 *                   (default America/New_York). Never written to the task.
 *                 example: "2026-12-04"
 *     responses:
 *       200:
 *         description: Updated task
 *       400:
 *         description: Validation error (e.g. reason is not a string)
 *       404:
 *         description: Task not found
 */
router.put("/:id", updateTask);

/**
 * @openapi
 * /tasks/{id}/makeup:
 *   post:
 *     tags: [Tasks]
 *     summary: Make up a habit's missed day
 *     description: >
 *       Covers the habit's latest archived day when it was missed, so the
 *       streak survives. Open only until the habit's next scheduled day is
 *       archived (and never for more than 7 days); a vacation day, a day that
 *       was done or already made up, and a miss right after another make-up
 *       cannot be covered. Appends a `habit_makeup` archive event — the missed
 *       day still counts as a miss in completion rates and missedByDow.
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       201:
 *         description: The stored habit_makeup event
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/HabitMakeUp'
 *       400:
 *         description: Not a day_of_week habit, or nothing open to make up (the error says why)
 *       404:
 *         description: Task not found
 */
router.post("/:id/makeup", makeUpTask);

/**
 * @openapi
 * /tasks/{id}:
 *   delete:
 *     tags: [Tasks]
 *     summary: Delete a task
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *     requestBody:
 *       required: false
 *       description: >
 *         Optional deletion reason. When an undone task is deleted, the reason is
 *         stored in the archive as a `task_deleted` event and surfaced to the AI
 *         insights. Clients require it for undone tasks; done tasks ignore it.
 *         Send `noLongerRequired: true` instead for a valid delete (the task is
 *         simply no longer required) — nothing is archived.
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               reason:
 *                 type: string
 *                 example: "Too big, splitting it up"
 *               noLongerRequired:
 *                 type: boolean
 *                 description: Valid delete — skip the `task_deleted` archive event
 *     responses:
 *       200:
 *         description: Deleted confirmation
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 deleted:
 *                   type: string
 *       400:
 *         description: reason is not a string, or noLongerRequired is not a boolean
 *       404:
 *         description: Task not found
 */
router.delete("/:id", deleteTask);

module.exports = router;
