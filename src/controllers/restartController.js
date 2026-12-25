const Restart = require("../models/Restart");
const { route } = require("../utils/http");
const { ValidationError } = require("../utils/validate");

/**
 * GET /restart
 * The latest restart, or `null` when there has never been one — a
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
 * Records today as the day current streaks count from. Nothing is deleted:
 * history, totals, best streaks, counts and reports all stay. It can't be
 * undone, so the body must say `confirm: true` — a bare POST (a stray click
 * in Swagger, a mistyped curl) is refused rather than ending every streak.
 */
const restart = route(
  { action: "restarting", failure: "Failed to restart" },
  async (req, res) => {
    if (!req.body || req.body.confirm !== true) {
      throw new ValidationError(
        "Restart begins every current streak again — send { confirm: true } to proceed",
      );
    }
    res.status(201).json(await Restart.restart());
  },
);

module.exports = { getLatestRestart, restart };
