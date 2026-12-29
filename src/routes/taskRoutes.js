const express = require("express");
const router = express.Router();
const {
  getTasksByHeader,
  createTask,
  suggest,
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
 * /tasks/suggest:
 *   post:
 *     tags: [Tasks]
 *     summary: Suggest a task name and notes from a rough description (AI)
 *     description: >
 *       Nothing is stored and no task is created; the client shows the answer
 *       in its Add task form for the user to edit and save.
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [text]
 *             properties:
 *               text:
 *                 type: string
 *                 maxLength: 2000
 *                 description: What the user wants to get done, in their own words
 *                 example: need to call the dentist tmrw about the crown
 *               headerName:
 *                 type: string
 *                 description: The list the task goes in, as context
 *               date:
 *                 type: string
 *                 description: >
 *                   The client's local day ("YYYY-MM-DD"), so "tomorrow" can be
 *                   written as a date. Defaults to today in JOURNAL_TIMEZONE.
 *     responses:
 *       200:
 *         description: The suggestion
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/TaskSuggestion'
 *       400:
 *         description: Validation error
 *       503:
 *         description: GEMINI_API_KEY not configured, or the model stayed busy
 */
router.post("/suggest", suggest);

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
 *               journalDate:
 *                 type: string
 *                 description: >
 *                   Optional "YYYY-MM-DD" — the client's local day. When this
 *                   update marks a repeating task or goal habit done, it is
 *                   added to that day's journal page as a habit line. Other
 *                   tasks reach the journal as a summary, added by the cron.
 *                   Without it the server uses today in JOURNAL_TIMEZONE
 *                   (default America/New_York). Never written to the task.
 *                 example: "2026-12-04"
 *     responses:
 *       200:
 *         description: Updated task
 *       400:
 *         description: Validation error (e.g. done is not a boolean)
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
 *     description: >
 *       Deleting never affects Insights. An undone task leaves no trace; a
 *       finished one-time task is archived as `task_completed` first, so it
 *       still counts as done.
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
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
 *       404:
 *         description: Task not found
 */
router.delete("/:id", deleteTask);

module.exports = router;
