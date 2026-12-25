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
 *       `null` when there has never been one.
 *     responses:
 *       200:
 *         description: The most recent restart, or null
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Restart'
 *   post:
 *     tags: [Restart]
 *     summary: Begin every current streak again from today
 *     description: >
 *       Records today (in `JOURNAL_TIMEZONE`) as the day current streaks count
 *       from. Nothing is deleted: history, totals, beads, best streaks, counts,
 *       reports and the journal all stay. It can't be undone, so the body must
 *       be `{ "confirm": true }`.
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
 *         description: The stored restart; nothing is deleted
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
