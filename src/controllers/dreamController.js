const Dream = require("../models/Dream");
const { route, requireFound, isPriorityRangeError } = require("../utils/http");
const {
  requiredString,
  optionalString,
  optionalPriority,
  definedFields,
} = require("../utils/validate");

/** GET /dreams — in the user's order. */
const getAllDreams = route(
  { action: "fetching dreams", failure: "Failed to fetch dreams" },
  async (req, res) => {
    res.json(await Dream.findAll());
  },
);

/** POST /dreams — added at the end. */
const createDream = route(
  { action: "creating dream", failure: "Failed to create dream" },
  async (req, res) => {
    const name = requiredString(req.body.name, "Dream name");
    res.status(201).json(await Dream.create({ name }));
  },
);

/** PUT /dreams/:id — rename or move. */
const updateDream = route(
  {
    action: "updating dream",
    failure: "Failed to update dream",
    badRequest: [isPriorityRangeError],
  },
  async (req, res) => {
    const updates = definedFields({
      name: optionalString(req.body.name, "Dream name"),
      priority: optionalPriority(req.body.priority),
    });
    res.json(
      requireFound(await Dream.update(req.params.id, updates), "Dream not found"),
    );
  },
);

/** DELETE /dreams/:id */
const deleteDream = route(
  { action: "deleting dream", failure: "Failed to delete dream" },
  async (req, res) => {
    const { id } = req.params;
    requireFound(await Dream.delete(id), "Dream not found");
    res.json({ deleted: id });
  },
);

module.exports = { getAllDreams, createDream, updateDream, deleteDream };
