const Photo = require("../models/Photo");
const imagekit = require("../services/imagekitService");
const { route, requireFound, isPriorityRangeError } = require("../utils/http");
const {
  ValidationError,
  requiredString,
  optionalText,
  optionalPriority,
  optionalStringOrNull,
  requiredCount,
  definedFields,
} = require("../utils/validate");

const NOT_CONFIGURED =
  "ImageKit is not configured on the server — set IMAGEKIT_PUBLIC_KEY, IMAGEKIT_PRIVATE_KEY and IMAGEKIT_URL_ENDPOINT";

const trimmedCaption = (value) => {
  const caption = optionalText(value, "Photo caption");
  return caption === undefined ? undefined : caption.trim();
};

/** Pixels, when the client knows them: they let the board hold the space. */
const optionalPixels = (value, label) =>
  value === undefined || value === null ? undefined : requiredCount(value, label);

/** GET /photos — the board, in the user's order. */
const getAllPhotos = route(
  { action: "fetching photos", failure: "Failed to fetch photos" },
  async (req, res) => {
    res.json(await Photo.findAll());
  },
);

/**
 * GET /photos/upload-auth
 * A short-lived signature with which the client uploads one picture straight
 * to ImageKit. The private key never leaves the server. 503 when ImageKit
 * isn't set up.
 */
const getUploadAuth = route(
  { action: "signing upload", failure: "Failed to sign upload" },
  async (req, res) => {
    const auth = imagekit.uploadAuth();
    if (!auth) return res.status(503).json({ error: NOT_CONFIGURED });
    res.set("Cache-Control", "no-store").json(auth);
  },
);

/** POST /photos — put a picture that has just been uploaded on the board. */
const createPhoto = route(
  { action: "creating photo", failure: "Failed to create photo" },
  async (req, res) => {
    const { body } = req;
    const url = requiredString(body.url, "Photo url");
    if (!imagekit.isOurs(url)) {
      throw new ValidationError("Photo url must be a picture uploaded to ImageKit");
    }
    const photo = await Photo.create({
      url,
      fileId: requiredString(body.fileId, "Photo fileId"),
      caption: trimmedCaption(body.caption),
      goalId: optionalStringOrNull(body.goalId, "Photo goalId"),
      width: optionalPixels(body.width, "Photo width"),
      height: optionalPixels(body.height, "Photo height"),
    });
    res.status(201).json(photo);
  },
);

/** PUT /photos/:id — caption, goal or place on the board. */
const updatePhoto = route(
  {
    action: "updating photo",
    failure: "Failed to update photo",
    badRequest: [isPriorityRangeError],
  },
  async (req, res) => {
    const updates = definedFields({
      caption: trimmedCaption(req.body.caption),
      goalId: optionalStringOrNull(req.body.goalId, "Photo goalId"),
      priority: optionalPriority(req.body.priority),
    });
    res.json(
      requireFound(await Photo.update(req.params.id, updates), "Photo not found"),
    );
  },
);

/**
 * DELETE /photos/:id
 * Take a picture off the board and delete its file. `fileDeleted` is false
 * when ImageKit could not be reached — the picture is off the board either
 * way.
 */
const deletePhoto = route(
  { action: "deleting photo", failure: "Failed to delete photo" },
  async (req, res) => {
    const { id } = req.params;
    const photo = requireFound(await Photo.delete(id), "Photo not found");
    res.json({ deleted: id, fileDeleted: await imagekit.deleteFile(photo) });
  },
);

module.exports = {
  getAllPhotos,
  getUploadAuth,
  createPhoto,
  updatePhoto,
  deletePhoto,
};
