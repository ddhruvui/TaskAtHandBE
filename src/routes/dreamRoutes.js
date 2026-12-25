const express = require("express");
const router = express.Router();
const {
  getAllDreams,
  createDream,
  updateDream,
  deleteDream,
} = require("../controllers/dreamController");

/**
 * @openapi
 * /dreams:
 *   get:
 *     tags: [Dreams]
 *     summary: Every dream, in the user's order
 *     responses:
 *       200:
 *         description: OK
 *         content:
 *           application/json:
 *             schema:
 *               type: array
 *               items:
 *                 $ref: '#/components/schemas/Dream'
 */
router.get("/", getAllDreams);

/**
 * @openapi
 * /dreams:
 *   post:
 *     tags: [Dreams]
 *     summary: Add a dream at the end
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [name]
 *             properties:
 *               name: { type: string, example: "Write a book" }
 *     responses:
 *       201:
 *         description: Created
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Dream'
 *       400:
 *         description: Validation error
 */
router.post("/", createDream);

/**
 * @openapi
 * /dreams/{id}:
 *   put:
 *     tags: [Dreams]
 *     summary: Rename or move a dream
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
 *               name: { type: string }
 *               priority: { type: integer }
 *     responses:
 *       200:
 *         description: OK
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Dream'
 *       400:
 *         description: Validation error
 *       404:
 *         description: Dream not found
 */
router.put("/:id", updateDream);

/**
 * @openapi
 * /dreams/{id}:
 *   delete:
 *     tags: [Dreams]
 *     summary: Delete a dream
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
 *         description: Dream not found
 */
router.delete("/:id", deleteDream);

module.exports = router;
