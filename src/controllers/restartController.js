const Restart = require("../models/Restart");
const { route } = require("../utils/http");
const { ValidationError } = require("../utils/validate");

/**
 * GET /restart
 * The latest restart, or `null` when the history has never been wiped — a
 * 200 either way, because "never restarted" is an ordinary state the Today
 * view renders (by showing nothing), not a missing resource.
 */
const getLatestRestart = route(
  { action: "fetching restart", failure: "Failed to fetch restart" },
  async (req, res) => {
    res.json(await Restart.latest());
  },
);

/**
 * POST /restart  { confirm: true }
 * Empties TaskArchive, ArchiveSummary, Insights and InsightStats and records
 * today as the restart date. Irreversible, so the body must say
 * `confirm: true` — a bare POST (a stray click in Swagger, a mistyped curl)
 * is refused rather than wiping the history.
 */
const restart = route(
  { action: "restarting", failure: "Failed to restart" },
  async (req, res) => {
    if (!req.body || req.body.confirm !== true) {
      throw new ValidationError(
        "Restart wipes all history — send { confirm: true } to proceed",
      );
    }
    res.status(201).json(await Restart.restart());
  },
);

module.exports = { getLatestRestart, restart };
