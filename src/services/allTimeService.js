const Archive = require("../models/Archive");
const { ArchiveSummary, foldEvents, emptySummary } = require("../models/ArchiveSummary");
const HabitRecord = require("../models/HabitRecord");
const JournalPage = require("../models/JournalPage");
const Restart = require("../models/Restart");
const { bucket } = require("../utils/stats");
const { isVacationEvent } = require("../utils/vacation");
const { daysKept, longestDayRun } = require("../utils/journalHabits");

/**
 * Everything that never goes back to zero: the beads each habit has earned,
 * its best streak, and the month-by-month totals. A missed day, the nightly
 * prune and `POST /restart` all leave these numbers alone.
 *
 * Three sources, disjoint by construction, are added together:
 *   1. `ArchiveSummary` — months already folded by cron step 10;
 *   2. `TaskArchive`    — raw events not folded yet;
 *   3. the Journal      — only for days before the last *erasing* restart,
 *      whose archive is gone (see `Restart.erasedBefore`).
 */

/** Journal pages from before the last restart that erased the archive. */
async function erasedPages() {
  const before = await Restart.erasedBefore();
  if (!before) return [];
  return (await JournalPage.findInRange({ to: before })).filter(
    (page) => page.date < before,
  );
}

/** Every month, newest first, the current partial one included. */
async function foldedMonths(vacations) {
  const months = Object.fromEntries(
    (await ArchiveSummary.findAll()).map((m) => [m.month, m]),
  );
  const raw = await Archive.findAll();
  const byMonth = {};
  for (const event of raw) {
    const month = new Date(event.at).toISOString().slice(0, 7);
    bucket(byMonth, month, () => []).push(event);
  }
  for (const [month, events] of Object.entries(byMonth)) {
    // Folded in memory only, by the same rules the cron stores them with.
    months[month] = foldEvents(
      months[month] || emptySummary(month),
      events,
      vacations,
    ).summary;
  }
  return { months, raw };
}

/**
 * Beads and best streak for each named habit.
 *
 * A bead is a day the habit was kept: done on the day, or made up the next
 * day — the same rule the streak uses. `lifetimeCompleted` elsewhere counts
 * only days done on the day itself.
 *
 * @param {string[]} names
 * @returns {Promise<Array>} `{ taskName, beads, bestStreak }`, in `names` order
 */
async function habitTotals(names) {
  const [summaries, done, madeUp, bests, pages] = await Promise.all([
    ArchiveSummary.findAll(),
    Archive.completedCountsByName("habit_result"),
    Archive.countsByName("habit_makeup"),
    HabitRecord.bests(),
    erasedPages(),
  ]);

  const folded = {};
  for (const month of summaries) {
    for (const habit of month.habits || []) {
      if (!habit.taskName) continue;
      folded[habit.taskName] =
        (folded[habit.taskName] || 0) +
        (habit.completed || 0) +
        (habit.madeUp || 0);
    }
  }

  return [...new Set(names)].map((taskName) => {
    const erased = daysKept(pages, taskName);
    return {
      taskName,
      beads:
        (folded[taskName] || 0) +
        (done[taskName] || 0) +
        (madeUp[taskName] || 0) +
        erased.length,
      bestStreak: Math.max(bests[taskName] || 0, longestDayRun(erased)),
    };
  });
}

/** Sum rows from several months that share a name. */
function mergeRows(months, field, nameField, counters) {
  const rows = {};
  for (const month of months) {
    for (const row of month[field] || []) {
      if (!row[nameField]) continue;
      const total = bucket(rows, row[nameField], () => ({
        [nameField]: row[nameField],
        ...Object.fromEntries(counters.map((c) => [c, 0])),
      }));
      for (const c of counters) total[c] += row[c] || 0;
    }
  }
  return Object.values(rows);
}

/**
 * The payload of `GET /insights/alltime`.
 * @returns {Promise<Object>} `{ months, reasons, mostMoved, repeating, calls }`
 */
async function buildAllTime() {
  const Vacation = require("../models/Vacation");
  const { Task } = require("../models/Task");

  const vacations = await Vacation.findAll();
  const [{ months, raw }, pages] = await Promise.all([
    foldedMonths(vacations),
    erasedPages(),
  ]);

  // The erased days, from the Journal: habits only, because a page's
  // "Achieved" lines are the user's own words and may not be one per task.
  const journalDays = {};
  for (const page of pages) {
    const month = page.date.slice(0, 7);
    const kept = (page.habits || []).filter((line) => !line.startsWith("\t"));
    if (kept.length === 0) continue;
    journalDays[month] = (journalDays[month] || 0) + kept.length;
    if (!months[month]) months[month] = emptySummary(month);
  }

  const all = Object.values(months).sort((a, b) =>
    b.month.localeCompare(a.month),
  );
  const total = (rows, field) =>
    (rows || []).reduce((sum, row) => sum + (row[field] || 0), 0);

  // "Moved most often" is a decision to make, so only for tasks still open.
  const moved = {};
  for (const event of raw) {
    if (event.type !== "task_rescheduled" || !event.pushedLater) continue;
    if (isVacationEvent(event, vacations)) continue;
    const row = bucket(moved, event.taskId, () => ({
      taskId: event.taskId,
      times: 0,
      reasons: {},
    }));
    row.times++;
    if (event.reason) {
      row.reasons[event.reason] = (row.reasons[event.reason] || 0) + 1;
    }
  }
  const openTasks = new Map(
    (await Task.findUndone()).map((task) => [String(task._id), task]),
  );
  const mostMoved = Object.values(moved)
    .filter((row) => row.times > 1 && openTasks.has(row.taskId))
    .map(({ taskId, times, reasons }) => {
      const task = openTasks.get(taskId);
      const [reason] = Object.entries(reasons).sort((a, b) => b[1] - a[1]);
      return {
        taskId,
        taskName: task.name,
        headerId: task.headerId,
        times,
        reason: reason ? reason[0] : null,
      };
    })
    .sort((a, b) => b.times - a.times)
    .slice(0, 10);

  return {
    months: all.map((m) => ({
      month: m.month,
      habitDays:
        total(m.habits, "completed") +
        total(m.habits, "madeUp") +
        (journalDays[m.month] || 0),
      tasksFinished: m.oneTimeTasks.completed + total(m.recurring, "completed"),
      onTime: m.oneTimeTasks.onTime,
      late: m.oneTimeTasks.late,
      callsMade: total(m.calls, "completed"),
    })),
    reasons: mergeRows(all, "postponeReasons", "reason", ["count"]).sort(
      (a, b) => b.count - a.count,
    ),
    mostMoved,
    repeating: mergeRows(all, "recurring", "taskName", [
      "scheduled",
      "completed",
    ]),
    calls: mergeRows(all, "calls", "callName", ["scheduled", "completed"]),
  };
}

module.exports = { habitTotals, buildAllTime };
