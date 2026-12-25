const express = require("express");
const router = express.Router();
const {
  getStats,
  getStatsSnapshot,
  getAllTime,
  getLatest,
  getHistory,
  generate,
  getJournal,
  generateJournal,
} = require("../controllers/insightController");

/**
 * @openapi
 * /insights/stats:
 *   get:
 *     tags: [Insights]
 *     summary: Exact computed stats over the archive (no AI)
 *     parameters:
 *       - in: query
 *         name: days
 *         schema:
 *           type: integer
 *           default: 28
 *         description: How many days back to analyze
 *     responses:
 *       200:
 *         description: Habit rates, streaks, task slippage, reschedule counts
 */
router.get("/stats", getStats);

/**
 * @openapi
 * /insights/stats/latest:
 *   get:
 *     tags: [Insights]
 *     summary: The cron's nightly stats snapshot (no AI)
 *     description: >
 *       Same shape as /insights/stats plus `computedAt`, refreshed by every
 *       nightly cron run; it is the AI-free half of insights.
 *     responses:
 *       200:
 *         description: Stored habit rates, streaks, task slippage, reschedule counts
 *       404:
 *         description: The cron has not written a snapshot yet
 */
router.get("/stats/latest", getStatsSnapshot);

/**
 * @openapi
 * /insights/alltime:
 *   get:
 *     tags: [Insights]
 *     summary: Totals that never go back to zero (no AI)
 *     description: >
 *       Month-by-month habit days, tasks and calls, the reasons things were
 *       postponed, open tasks that keep being moved, repeating tasks and calls.
 *       Neither a missed day, the archive prune nor a restart lowers them.
 *     responses:
 *       200:
 *         description: OK
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/AllTime'
 */
router.get("/alltime", getAllTime);

/**
 * @openapi
 * /insights/latest:
 *   get:
 *     tags: [Insights]
 *     summary: Most recent AI insight report
 *     responses:
 *       200:
 *         description: Latest stored report
 *       404:
 *         description: No report generated yet
 */
router.get("/latest", getLatest);

/**
 * @openapi
 * /insights/history:
 *   get:
 *     tags: [Insights]
 *     summary: Recent AI insight reports, newest first
 *     parameters:
 *       - in: query
 *         name: limit
 *         schema:
 *           type: integer
 *           default: 14
 *     responses:
 *       200:
 *         description: Array of stored reports
 */
router.get("/history", getHistory);

/**
 * @openapi
 * /insights/generate:
 *   post:
 *     tags: [Insights]
 *     summary: Generate a fresh AI insight report now
 *     requestBody:
 *       required: false
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               days:
 *                 type: integer
 *                 description: Analysis window in days (default 28)
 *     responses:
 *       201:
 *         description: The generated report
 *       404:
 *         description: No archive data to analyze yet
 *       503:
 *         description: API key not configured
 */
router.post("/generate", generate);

/**
 * @openapi
 * /insights/journal:
 *   get:
 *     tags: [Insights]
 *     summary: What got done on a day, grouped by header/project (no AI call)
 *     description: >
 *       The day's done one-time tasks (habits left out) grouped by the header
 *       or project they were done under, plus the stored plain-language
 *       write-up if one was generated. `stale` is true when tasks were ticked
 *       or unticked since that write-up. Read-only; the journal page is
 *       never touched.
 *     parameters:
 *       - in: query
 *         name: date
 *         schema: { type: string, example: "2026-12-16" }
 *         description: The day (YYYY-MM-DD); defaults to today in `tz`
 *       - in: query
 *         name: tz
 *         schema: { type: string, example: "America/New_York" }
 *         description: IANA time zone the day is read in; defaults to JOURNAL_TIMEZONE
 *     responses:
 *       200:
 *         description: "{ date, timeZone, taskCount, groups, summary, stale }"
 *         content:
 *           application/json:
 *             schema: { $ref: '#/components/schemas/DaySummaryView' }
 *       400:
 *         description: Bad date or tz
 *   post:
 *     tags: [Insights]
 *     summary: Write the day's plain-language summary with AI and store it
 *     requestBody:
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               date: { type: string, example: "2026-12-16" }
 *               tz: { type: string, example: "America/New_York" }
 *     responses:
 *       201:
 *         description: The view with the fresh summary
 *         content:
 *           application/json:
 *             schema: { $ref: '#/components/schemas/DaySummaryView' }
 *       400:
 *         description: Nothing was done that day, or a bad date/tz
 *       503:
 *         description: GEMINI_API_KEY not configured, or the model stayed busy (nothing stored)
 */
router.get("/journal", getJournal);
router.post("/journal", generateJournal);

module.exports = router;
