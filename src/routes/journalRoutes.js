const express = require("express");
const router = express.Router();
const {
  getJournalPages,
  getJournalPage,
  saveJournalPage,
  sortJournalTask,
  summariseJournalPage,
  deleteJournalPage,
} = require("../controllers/journalController");

/**
 * @openapi
 * /journal:
 *   get:
 *     tags: [Journal]
 *     summary: List journal pages
 *     description: Pages that have something written on them, oldest first. Days with nothing written have no stored page and are not listed. Both bounds are optional and inclusive.
 *     parameters:
 *       - in: query
 *         name: from
 *         schema:
 *           type: string
 *           example: "2026-12-01"
 *       - in: query
 *         name: to
 *         schema:
 *           type: string
 *           example: "2026-12-31"
 *     responses:
 *       200:
 *         description: Array of journal pages
 *         content:
 *           application/json:
 *             schema:
 *               type: array
 *               items:
 *                 $ref: '#/components/schemas/JournalPage'
 *       400:
 *         description: from/to is not a valid YYYY-MM-DD date
 */
router.get("/", getJournalPages);

/**
 * @openapi
 * /journal/{date}:
 *   get:
 *     tags: [Journal]
 *     summary: Get the journal page for a day
 *     description: Returns the stored page, or a blank page (`_id` null, empty lists, empty notes) when nothing has been written that day. Never 404s for a valid date.
 *     parameters:
 *       - in: path
 *         name: date
 *         required: true
 *         schema:
 *           type: string
 *           example: "2026-12-04"
 *     responses:
 *       200:
 *         description: The page (possibly blank)
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/JournalPage'
 *       400:
 *         description: Not a valid YYYY-MM-DD date
 */
router.get("/:date", getJournalPage);

/**
 * @openapi
 * /journal/{date}:
 *   put:
 *     tags: [Journal]
 *     summary: Save the journal page for a day
 *     description: Upsert. Only the fields sent are changed. List lines are trimmed, newlines in a line become spaces and blank lines are dropped. A page left with no lines and no notes is deleted and the blank page returned.
 *     parameters:
 *       - in: path
 *         name: date
 *         required: true
 *         schema:
 *           type: string
 *           example: "2026-12-04"
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               habits:
 *                 type: array
 *                 items: { type: string }
 *                 example: ["**Dhun** - 100ct"]
 *               shortTasks:
 *                 type: array
 *                 items: { type: string }
 *               longTasks:
 *                 type: array
 *                 items: { type: string }
 *               notes:
 *                 type: string
 *     responses:
 *       200:
 *         description: The saved page (or the blank page if it ended up empty)
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/JournalPage'
 *       400:
 *         description: Validation error
 */
router.put("/:date", saveJournalPage);

/**
 * @openapi
 * /journal/{date}/sort:
 *   post:
 *     tags: [Journal]
 *     summary: File a done task from the page's unsorted tray
 *     description: >
 *       A task ticked done that is not a habit (repeating or "One Step At A
 *       Time") is captured into the day's `unsorted` tray. This files it as a
 *       short or long task (its line is appended to that list) or drops it
 *       (`skip`). A page left empty is deleted and the blank page returned.
 *     parameters:
 *       - in: path
 *         name: date
 *         required: true
 *         schema:
 *           type: string
 *           example: "2026-12-04"
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [taskId, to]
 *             properties:
 *               taskId:
 *                 type: string
 *               to:
 *                 type: string
 *                 enum: [shortTasks, longTasks, skip]
 *     responses:
 *       200:
 *         description: The page after the move (or the blank page)
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/JournalPage'
 *       400:
 *         description: Invalid date, missing taskId or unknown `to`
 *       404:
 *         description: That task is not waiting in the day's tray
 */
router.post("/:date/sort", sortJournalTask);

/**
 * @openapi
 * /journal/{date}/summary:
 *   post:
 *     tags: [Journal]
 *     summary: Summarise the day's done tasks with AI
 *     description: >
 *       Takes every done task waiting in the page's `unsorted` tray, groups
 *       them by the header they were done under (a project's tasks sit under
 *       a header named after it) and has the model write a few concise,
 *       plain-language lines per group. The lines are appended to
 *       `shortTasks` — an underlined `__Header__:` line, then that group's
 *       sentences — and the summarised tasks leave the tray. Goal habits
 *       ("One Step At A Time") and repeating tasks are never in the tray, so
 *       they are never summarised. A group the model returns nothing for
 *       keeps its task names as its lines. Requires `GEMINI_API_KEY`; written
 *       by the report's model, `GEMINI_MODEL`; it can take a minute or two.
 *     parameters:
 *       - in: path
 *         name: date
 *         required: true
 *         schema:
 *           type: string
 *           example: "2026-12-16"
 *     responses:
 *       200:
 *         description: The page after the summary was filed, and the lines that were added
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 page:
 *                   $ref: '#/components/schemas/JournalPage'
 *                 lines:
 *                   type: array
 *                   items: { type: string }
 *                   example: ["__Visa__:", "Contacted both Priya and the law firm about premium processing."]
 *       400:
 *         description: Invalid date, or no done tasks are waiting on that day
 *       503:
 *         description: GEMINI_API_KEY is not configured on the server, or the model stayed unreachable after three attempts. Nothing is changed.
 */
router.post("/:date/summary", summariseJournalPage);

/**
 * @openapi
 * /journal/{date}:
 *   delete:
 *     tags: [Journal]
 *     summary: Clear the journal page for a day
 *     parameters:
 *       - in: path
 *         name: date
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
 *                   example: "2026-12-04"
 *       400:
 *         description: Not a valid YYYY-MM-DD date
 *       404:
 *         description: No page stored for that day
 */
router.delete("/:date", deleteJournalPage);

module.exports = router;
