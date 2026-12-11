const express = require("express");
const router = express.Router();
const {
  getLatestRestart,
  restart,
} = require("../controllers/restartController");

/**
 * @openapi
 * /restart:
 *   get:
 *     tags: [Restart]
 *     summary: The latest restart, or null if there has never been one
 *     description: >
 *       Drives the Today view's "Restarted from …" line. Answers 200 with
 *       `null` when the history has never been wiped.
 *     responses:
 *       200:
 *         description: The most recent restart, or null
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Restart'
 *   post:
 *     tags: [Restart]
 *     summary: Wipe the history and start fresh
 *     description: >
 *       Deletes every document in TaskArchive, ArchiveSummary, Insights and
 *       InsightStats, then records today (in `JOURNAL_TIMEZONE`) as the restart
 *       date. Tasks, headers, goals, projects, calls, vacations and the journal
 *       are untouched. **Irreversible** — the body must be `{ "confirm": true }`.
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [confirm]
 *             properties:
 *               confirm:
 *                 type: boolean
 *                 example: true
 *     responses:
 *       201:
 *         description: History wiped; the stored restart record
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Restart'
 *       400:
 *         description: "`confirm: true` missing"
 */
router.get("/", getLatestRestart);
router.post("/", restart);

module.exports = router;
