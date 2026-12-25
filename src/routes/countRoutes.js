const express = require("express");
const router = express.Router();
const {
  getAllCounts,
  getCountSummary,
  createCount,
  updateCount,
  deleteCount,
} = require("../controllers/countController");

/**
 * @openapi
 * /counts:
 *   get:
 *     tags: [Counts]
 *     summary: Every saved count, oldest day first
 *     responses:
 *       200:
 *         description: OK
 *         content:
 *           application/json:
 *             schema:
 *               type: array
 *               items:
 *                 $ref: '#/components/schemas/Count'
 */
router.get("/", getAllCounts);

/**
 * @openapi
 * /counts/summary:
 *   get:
 *     tags: [Counts]
 *     summary: Average, lowest and highest over counts of one length
 *     description: >
 *       Only counts that were saved are averaged. A day without a count is
 *       unknown, not zero.
 *     parameters:
 *       - in: query
 *         name: minutes
 *         schema:
 *           type: integer
 *         description: Length of the counts to compare (default 10)
 *       - in: query
 *         name: habitName
 *         schema:
 *           type: string
 *         description: Only this habit (case-insensitive)
 *     responses:
 *       200:
 *         description: OK
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/CountSummary'
 *       400:
 *         description: Validation error
 */
router.get("/summary", getCountSummary);

/**
 * @openapi
 * /counts:
 *   post:
 *     tags: [Counts]
 *     summary: Save a count
 *     description: >
 *       Restart and the cron never touch saved counts. Several counts may be saved
 *       for the same day.
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [date, count]
 *             properties:
 *               date: { type: string, example: "2026-12-24" }
 *               count: { type: integer, example: 785 }
 *               minutes: { type: integer, nullable: true, default: 10 }
 *               habitName: { type: string, example: "10 Min Heartfelt Dhun" }
 *     responses:
 *       201:
 *         description: Created
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Count'
 *       400:
 *         description: Validation error
 */
router.post("/", createCount);

/**
 * @openapi
 * /counts/{id}:
 *   put:
 *     tags: [Counts]
 *     summary: Correct a count
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               date: { type: string }
 *               count: { type: integer }
 *               minutes: { type: integer, nullable: true }
 *               habitName: { type: string }
 *     responses:
 *       200:
 *         description: OK
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Count'
 *       400:
 *         description: Validation error
 *       404:
 *         description: Count not found
 */
router.put("/:id", updateCount);

/**
 * @openapi
 * /counts/{id}:
 *   delete:
 *     tags: [Counts]
 *     summary: Delete a count
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Deleted confirmation
 *       404:
 *         description: Count not found
 */
router.delete("/:id", deleteCount);

module.exports = router;
