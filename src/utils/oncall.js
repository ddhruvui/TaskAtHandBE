const { dayNumber, dayString } = require("./vacation");

/**
 * On-call shift arithmetic.
 *
 * A shift is `{ date, start, end, endDate?, type }`: the "YYYY-MM-DD" day it
 * starts on and two "HH:mm" wall-clock times in the user's own timezone.
 *
 * - With an `endDate`, the shift runs from `start` on `date` to `end` on
 *   `endDate` — one continuous shift that may span days ("Fri 18:00 → Mon
 *   09:00"). It must end after it starts.
 * - Without one (every shift stored before multi-day shifts existed), it ends
 *   on `date`, or on the next day when `end` is at or before `start`
 *   ("22:00"–"06:00" runs past midnight).
 *
 * "24:00" is accepted as an end meaning midnight at the close of its day —
 * "9-24" is a natural way to say "until the end of the day".
 *
 * On-call is a record, not a rule: nothing here is read by the cron (beyond
 * pruning), the archive, the stats or the insights. It never changes a task.
 */

const MINUTES_PER_DAY = 24 * 60;

/** The two shift types. Primary is the default and by far the common case. */
const SHIFT_TYPES = ["primary", "secondary"];

const TIME_PATTERN = /^([01]\d|2[0-3]):([0-5]\d)$/;

/**
 * Minutes since midnight for an "HH:mm" start time, or null when malformed.
 * @param {any} value
 * @returns {number|null}
 */
function startMinutes(value) {
  if (typeof value !== "string") return null;
  const match = TIME_PATTERN.exec(value);
  if (!match) return null;
  return Number(match[1]) * 60 + Number(match[2]);
}

/**
 * Minutes since midnight for an "HH:mm" end time — the same as a start, plus
 * "24:00" (1440), which a start may not use.
 * @param {any} value
 * @returns {number|null}
 */
function endMinutes(value) {
  if (value === "24:00") return MINUTES_PER_DAY;
  return startMinutes(value);
}

/**
 * How long a shift lasts, in minutes; 0 when it is not a shift (malformed
 * times, or an end that is not after its start).
 *
 * With `date` and `endDate` the length runs across the days between them.
 * Without an `endDate`, an end at or before the start wraps to the next day
 * and start === end returns 0.
 * @param {{start: string, end: string, date?: string, endDate?: string|null}} shift
 * @returns {number}
 */
function shiftMinutes(shift) {
  const start = startMinutes(shift.start);
  const end = endMinutes(shift.end);
  if (start === null || end === null) return 0;
  if (shift.endDate && shift.date) {
    const days = dayNumber(shift.endDate) - dayNumber(shift.date);
    return Math.max(0, days * MINUTES_PER_DAY + end - start);
  }
  if (start === end) return 0;
  return end > start ? end - start : end + MINUTES_PER_DAY - start;
}

/**
 * The "YYYY-MM-DD" day a shift ends on: its `endDate`, or for a shift stored
 * without one, `date` (the next day when it runs past midnight). A "24:00"
 * end counts as the close of its own day.
 * @param {{date: string, start: string, end: string, endDate?: string|null}} shift
 * @returns {string}
 */
function shiftEndDate(shift) {
  if (shift.endDate) return shift.endDate;
  const start = startMinutes(shift.start);
  const end = endMinutes(shift.end);
  return start !== null && end !== null && end <= start
    ? dayString(dayNumber(shift.date) + 1)
    : shift.date;
}

/**
 * The shift as an absolute [from, to) interval in minutes since the epoch day
 * — a shared axis that makes overnight shifts compare like any other.
 * @param {{date: string, start: string, end: string}} shift
 * @returns {{from: number, to: number}}
 */
function shiftInterval(shift) {
  const from = dayNumber(shift.date) * MINUTES_PER_DAY + startMinutes(shift.start);
  return { from, to: from + shiftMinutes(shift) };
}

/**
 * Whether two shifts share any minute. Back-to-back shifts (one ends at 22:00,
 * the next starts at 22:00) do not overlap.
 */
function shiftsOverlap(a, b) {
  const x = shiftInterval(a);
  const y = shiftInterval(b);
  return x.from < y.to && y.from < x.to;
}

/**
 * The oldest day a shift may end on and still be kept: yesterday.
 *
 * The cron runs on UTC days but shifts are in the user's local time, so a
 * shift that ends yesterday may still be running. Keeping every shift whose
 * end day (`shiftEndDate`) is yesterday or later means nothing is ever pruned
 * while it could be in progress — a multi-day shift is kept for as long as
 * it runs, however long ago it started; the clients hide a shift the moment
 * its end passes on their own clock.
 *
 * @param {string} today  "YYYY-MM-DD"
 * @returns {string} "YYYY-MM-DD"
 */
function oldestKeptDate(today) {
  return dayString(dayNumber(today) - 1);
}

module.exports = {
  MINUTES_PER_DAY,
  SHIFT_TYPES,
  startMinutes,
  endMinutes,
  shiftMinutes,
  shiftEndDate,
  shiftInterval,
  shiftsOverlap,
  oldestKeptDate,
};
