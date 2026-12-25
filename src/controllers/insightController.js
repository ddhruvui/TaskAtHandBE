const Archive = require("../models/Archive");
const { ArchiveSummary } = require("../models/ArchiveSummary");
const Insight = require("../models/Insight");
const InsightStats = require("../models/InsightStats");
const {
  buildStats,
  generateInsights,
  DEFAULT_PERIOD_DAYS,
} = require("../services/insightsService");
const {
  getDaySummary,
  generateDaySummary,
  isTimeZone,
  defaultTimeZone,
} = require("../services/daySummaryService");
const { buildAllTime } = require("../services/allTimeService");
const { daysAgo } = require("../utils/dates");
const { route, requireFound } = require("../utils/http");
const { ValidationError, isDateString } = require("../utils/validate");

/** The `?days=` window, clamped to something sane. */
function parsePeriodDays(req) {
  const days = parseInt(req.query.days, 10);
  if (Number.isInteger(days) && days > 0 && days <= 365) return days;
  return DEFAULT_PERIOD_DAYS;
}

/**
 * The archive events for the requested window, with the window itself.
 *
 * Raw-archive reads only. The stats endpoints go through
 * `insightsService.buildStats`, which applies the vacation freeze — a plain
 * window read would report days the user was away as ordinary days.
 * @returns {Promise<{days: number, events: Array}>}
 */
async function readPeriod(req, type) {
  const days = parsePeriodDays(req);
  const to = new Date();
  const events = await Archive.findByRange(daysAgo(to, days), to, type);
  return { days, events };
}

/**
 * GET /archive?days=28&type=habit_result
 * Raw archive events for the period, oldest first.
 */
const getArchive = route(
  { action: "fetching archive", failure: "Failed to fetch archive" },
  async (req, res) => {
    const { events } = await readPeriod(req, req.query.type);
    res.json(events);
  },
);

/**
 * GET /archive/summary
 * The permanent monthly roll-ups, oldest month first. Cron step 10 writes
 * these as raw events age out of the retention window, so this is the only
 * place history older than `ARCHIVE_RETENTION_DAYS` still exists.
 */
const getArchiveSummary = route(
  {
    action: "fetching archive summary",
    failure: "Failed to fetch archive summary",
  },
  async (req, res) => {
    res.json(await ArchiveSummary.findAll());
  },
);

/**
 * GET /insights/stats?days=28
 * Exact computed stats (no AI): habit rates, streaks, slippage, reschedules,
 * plus each habit's all-time completion count.
 *
 * Vacation-aware: days inside a booked range are paused rather than missed,
 * and while the user is away the whole payload freezes at the day before they
 * left (`vacation.frozenAt` says so).
 */
const getStats = route(
  { action: "computing stats", failure: "Failed to compute stats" },
  async (req, res) => {
    res.json(await buildStats({ periodDays: parsePeriodDays(req) }));
  },
);

/**
 * GET /insights/alltime
 * The totals that never go back to zero: month by month, why things were
 * postponed, what keeps being moved, repeating tasks and calls. Neither a
 * missed day nor a restart lowers any of them.
 */
const getAllTime = route(
  {
    action: "computing all-time totals",
    failure: "Failed to compute all-time totals",
  },
  async (req, res) => {
    res.json(await buildAllTime());
  },
);

/**
 * GET /insights/stats/latest
 * The cron's nightly stats snapshot (no AI). Same shape as GET /insights/stats
 * plus `computedAt` — use it when you want the numbers the last cron run saw
 * rather than paying to recompute them.
 */
const getStatsSnapshot = route(
  {
    action: "fetching stats snapshot",
    failure: "Failed to fetch stats snapshot",
  },
  async (req, res) => {
    const snapshot = requireFound(
      await InsightStats.latest(),
      "No stats snapshot yet — it is written by the nightly cron run",
    );
    res.json({
      computedAt: snapshot.computedAt,
      periodDays: snapshot.periodDays,
      eventCount: snapshot.eventCount,
      ...snapshot.stats,
    });
  },
);

/**
 * GET /insights/latest
 * Most recent stored AI report.
 */
const getLatest = route(
  { action: "fetching latest insight", failure: "Failed to fetch insight" },
  async (req, res) => {
    const latest = await Insight.latest();
    res.json(requireFound(latest, "No insight report generated yet"));
  },
);

/**
 * GET /insights/history?limit=14
 * Recent stored reports, newest first.
 */
const getHistory = route(
  { action: "fetching insight history", failure: "Failed to fetch history" },
  async (req, res) => {
    const limit = parseInt(req.query.limit, 10);
    const insights = await Insight.list(
      Number.isInteger(limit) && limit > 0 && limit <= Insight.MAX_HISTORY
        ? limit
        : 14,
    );
    res.json(insights);
  },
);

/**
 * POST /insights/generate
 * Generate a fresh AI report on demand.
 */
const generate = route(
  { action: "generating insights", failure: "Failed to generate insights" },
  async (req, res) => {
    if (!process.env.GEMINI_API_KEY) {
      return res
        .status(503)
        .json({ error: "GEMINI_API_KEY is not configured on the server" });
    }
    const days =
      req.body && Number.isInteger(req.body.days) && req.body.days > 0
        ? Math.min(req.body.days, 365)
        : DEFAULT_PERIOD_DAYS;

    const insight = await generateInsights({ periodDays: days });

    // Generation is off for the whole trip, on demand as well as nightly:
    // "skip it completely" was the requirement, and the stats it would report
    // on are frozen anyway.
    if (insight && insight.onVacation) {
      return res.status(409).json({
        error:
          "You're on vacation — insight reports are paused until you're back",
      });
    }

    res
      .status(201)
      .json(
        requireFound(
          insight,
          "No archive data to analyze yet — complete some tasks and let the nightly cron run first",
        ),
      );
  },
);

/**
 * The day and time zone a Journal request is about. `date` defaults to today
 * in the zone; `tz` (an IANA name such as "America/New_York") defaults to
 * `JOURNAL_TIMEZONE`. Read from the query (GET) or the body (POST).
 * @returns {{date: string, timeZone: string}}
 */
function journalDay(source) {
  const { date, tz } = source || {};
  if (tz !== undefined && !isTimeZone(tz)) {
    throw new ValidationError("tz must be an IANA time zone name");
  }
  const timeZone = tz || defaultTimeZone();
  if (date !== undefined && !isDateString(date)) {
    throw new ValidationError("date must be a YYYY-MM-DD string");
  }
  const day = date || dayIn(timeZone);
  return { date: day, timeZone };
}

/** Today's "YYYY-MM-DD" in a time zone. */
function dayIn(timeZone) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

/**
 * GET /insights/journal?date=YYYY-MM-DD&tz=America/New_York
 * The day's done one-time tasks grouped by header/project (exact, no AI),
 * plus the stored AI write-up if one was made, and `stale` when tasks were
 * ticked or unticked since. Never calls the model.
 */
const getJournal = route(
  { action: "fetching day summary", failure: "Failed to fetch day summary" },
  async (req, res) => {
    const { date, timeZone } = journalDay(req.query);
    res.json(await getDaySummary(date, timeZone));
  },
);

/**
 * POST /insights/journal  { date?, tz? }
 * Write (or rewrite) the day's plain-language summary with AI and store it.
 * 400 when nothing was done that day; 503 without `GEMINI_API_KEY` or when
 * the model stays unreachable (nothing stored).
 */
const generateJournal = route(
  { action: "summarising day", failure: "Failed to summarise the day" },
  async (req, res) => {
    const { date, timeZone } = journalDay(req.body);
    const nothingDone = "Nothing was done on this day yet";
    const current = await getDaySummary(date, timeZone);
    if (current.taskCount === 0) throw new ValidationError(nothingDone);
    if (!process.env.GEMINI_API_KEY) {
      return res
        .status(503)
        .json({ error: "GEMINI_API_KEY is not configured on the server" });
    }

    const result = await generateDaySummary(date, timeZone);
    if (!result) throw new ValidationError(nothingDone);
    if (result.busy) {
      return res.status(503).json({
        error: "The AI model is busy right now. Try again in a minute.",
      });
    }
    res.status(201).json(result);
  },
);

module.exports = {
  getJournal,
  generateJournal,
  getArchive,
  getArchiveSummary,
  getStats,
  getStatsSnapshot,
  getAllTime,
  getLatest,
  getHistory,
  generate,
};
