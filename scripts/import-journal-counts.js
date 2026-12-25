/**
 * Copy the counts a user wrote beside a habit in the Journal
 * ("10 Min Heartfelt Dhun - 808, 786") into the Counts collection.
 *
 *   node scripts/import-journal-counts.js "10 Min Heartfelt Dhun"          (lists them)
 *   node scripts/import-journal-counts.js "10 Min Heartfelt Dhun" --apply  (saves them)
 *
 * Works on the collections of the current environment (`USE_TEST_DB`). The
 * Journal is only read. Safe to run again: a day that already has a count for
 * the habit is skipped, whether it was imported or saved in an app (an app
 * writes "2,400 total · 785 in 10 min" on the line, which is not a list).
 */
const { closeConnection } = require("../src/config/db");
const JournalPage = require("../src/models/JournalPage");
const Count = require("../src/models/Count");
const { habitDetail, numbersIn } = require("../src/utils/journalHabits");

async function importCounts(habitName, { apply = false } = {}) {
  const pages = await JournalPage.findInRange();
  const wanted = habitName.trim().toLowerCase();
  const counted = new Set(
    (await Count.findAll())
      .filter((c) => c.habitName.trim().toLowerCase() === wanted)
      .map((c) => c.date),
  );

  const found = [];
  for (const page of pages) {
    if (counted.has(page.date)) continue;
    for (const line of page.habits || []) {
      const detail = habitDetail(line, habitName);
      for (const count of numbersIn(detail || "")) {
        found.push({ date: page.date, habitName, count, source: "journal" });
      }
    }
  }
  if (apply) for (const count of found) await Count.create(count);
  return found;
}

module.exports = { importCounts };

if (require.main === module) {
  const [habitName, flag] = process.argv.slice(2);
  if (!habitName) {
    console.error('Usage: import-journal-counts.js "<habit name>" [--apply]');
    process.exit(1);
  }
  const apply = flag === "--apply";
  importCounts(habitName, { apply })
    .then((found) => {
      const where = process.env.USE_TEST_DB === "true" ? "test" : "real";
      console.log(found.map((c) => `${c.date}  ${c.count}`).join("\n"));
      console.log(
        `${found.length} counts ${apply ? "saved to" : "found, nothing saved in"} the ${where} collections`,
      );
    })
    .catch((error) => {
      console.error(error.message);
      process.exitCode = 1;
    })
    .finally(closeConnection);
}
