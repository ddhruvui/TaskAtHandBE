const express = require("express");
const router = express.Router();
const {
  getAllPhotos,
  getUploadAuth,
  createPhoto,
  updatePhoto,
  deletePhoto,
} = require("../controllers/photoController");

/**
 * @openapi
 * /photos:
 *   get:
 *     tags: [Photos]
 *     summary: Every Dream Board picture, in the user's order
 *     responses:
 *       200:
 *         description: OK
 *         content:
 *           application/json:
 *             schema:
 *               type: array
 *               items:
 *                 $ref: '#/components/schemas/Photo'
 */
router.get("/", getAllPhotos);

/**
 * @openapi
 * /photos/upload-auth:
 *   get:
 *     tags: [Photos]
 *     summary: Sign one upload to ImageKit
 *     description: >
 *       The client posts the picture straight to ImageKit with this signature,
 *       then saves it with POST /photos. The signature lasts ten minutes. The
 *       private key is never sent.
 *     responses:
 *       200:
 *         description: OK
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/PhotoUploadAuth'
 *       503:
 *         description: ImageKit is not configured on the server
 */
router.get("/upload-auth", getUploadAuth);

/**
 * @openapi
 * /photos:
 *   post:
 *     tags: [Photos]
 *     summary: Put an uploaded picture on the board
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [url, fileId]
 *             properties:
 *               url: { type: string, description: "ImageKit URL from the upload" }
 *               fileId: { type: string, description: "ImageKit fileId from the upload" }
 *               caption: { type: string }
 *               goalId: { type: string, nullable: true }
 *               width: { type: integer }
 *               height: { type: integer }
 *     responses:
 *       201:
 *         description: Created
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Photo'
 *       400:
 *         description: Validation error
 */
router.post("/", createPhoto);

/**
 * @openapi
 * /photos/{id}:
 *   put:
 *     tags: [Photos]
 *     summary: Change a picture's caption, goal or place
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
 *               caption: { type: string }
 *               goalId: { type: string, nullable: true }
 *               priority: { type: integer }
 *     responses:
 *       200:
 *         description: OK
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Photo'
 *       400:
 *         description: Validation error
 *       404:
 *         description: Photo not found
 */
router.put("/:id", updatePhoto);

/**
 * @openapi
 * /photos/{id}:
 *   delete:
 *     tags: [Photos]
 *     summary: Remove a picture and delete its ImageKit file
 *     description: >
 *       `fileDeleted` in the response is false when ImageKit could not be reached;
 *       the picture is off the board either way.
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
 *         description: Photo not found
 */
router.delete("/:id", deletePhoto);

module.exports = router;
