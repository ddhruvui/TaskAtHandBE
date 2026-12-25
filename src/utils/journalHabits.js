/**
 * Reading habits back out of the Journal.
 *
 * Until December 2026 `POST /restart` deleted the task archive, so the days a
 * habit was kept before the last restart that erased history survive in one place only: the
 * Journal, which writes a line under "Habits" for every habit ticked. These
 * helpers read those lines, so the beads a user earned are never lost.
 *
 * A habit line is the habit's name, optionally followed by a detail the user
 * typed after a dash or colon ("10 Min Heartfelt Dhun - 808, 786").
 */

/** A line without its nesting tabs, inline markers and escapes. */
function plainLine(line) {
  return String(line)
    .replace(/^\t+/, "")
    .replace(/(^|[^\\])(\*\*|__|~~)/g, "$1")
    .replace(/(^|[^\\])(\*\*|__|~~)/g, "$1")
    .replace(/\\([\\*_~])/g, "$1")
    .trim();
}

/**
 * Whether a line records this habit, and the detail written beside it.
 * @param {string} line
 * @param {string} habitName
 * @returns {string|null} the detail ("" when there is none), or null when the
 *   line is about something else
 */
function habitDetail(line, habitName) {
  const text = plainLine(line);
  const name = String(habitName).trim();
  if (!name || text.slice(0, name.length).toLowerCase() !== name.toLowerCase()) {
    return null;
  }
  const rest = text.slice(name.length);
  if (rest.trim() === "") return "";
  const detail = rest.match(/^\s*[-–—:]\s*(.*)$/);
  return detail ? detail[1].trim() : null;
}

/**
 * The dates a habit appears on.
 * @param {Array} pages  `{ date, habits }`
 * @param {string} habitName
 * @returns {string[]} "YYYY-MM-DD", ascending, one per day
 */
function daysKept(pages, habitName) {
  return pages
    .filter((page) =>
      (page.habits || []).some((line) => habitDetail(line, habitName) !== null),
    )
    .map((page) => page.date)
    .sort();
}

/**
 * The longest run of consecutive calendar days. For a habit that rests on
 * some weekdays this is a floor — never more than the streak really was.
 * @param {string[]} days  ascending "YYYY-MM-DD"
 */
function longestDayRun(days) {
  let best = 0;
  let run = 0;
  let previous = null;
  for (const day of days) {
    const at = Date.parse(`${day}T00:00:00Z`);
    run = previous !== null && at - previous === 86400000 ? run + 1 : 1;
    previous = at;
    best = Math.max(best, run);
  }
  return best;
}

/** The whole numbers in a detail: "808, 786 and 763" → [808, 786, 763]. */
function numbersIn(detail) {
  return (String(detail).match(/\d+(?:\.\d+)?/g) || [])
    .map(Number)
    .filter((n) => Number.isInteger(n) && n > 0);
}

module.exports = { plainLine, habitDetail, daysKept, longestDayRun, numbersIn };
