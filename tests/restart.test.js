const request = require("supertest");
const app = require("../src/server");
const { connectDB, getDatabase } = require("../src/config/db");
const JournalPage = require("../src/models/JournalPage");

const HISTORY = [
  "TaskArchive-Test",
  "ArchiveSummary-Test",
  "Insights-Test",
  "InsightStats-Test",
  "Counts-Test",
  "HabitRecords-Test",
  "JournalPages-Test",
];

async function clearCollections() {
  const db = await getDatabase();
  await Promise.all(
    [...HISTORY, "Restarts-Test", "Headers-Test", "Tasks-Test"].map((name) =>
      db.collection(name).deleteMany({}),
    ),
  );
}

/** One document in each collection that holds something already earned. */
async function seedHistory() {
  const db = await getDatabase();
  await db.collection("TaskArchive-Test").insertMany([
    { type: "habit_result", taskName: "Run", completed: true, at: new Date() },
    { type: "task_completed", taskName: "Pay rent", at: new Date() },
  ]);
  await db.collection("ArchiveSummary-Test").insertOne({ month: "2026-10" });
  await db
    .collection("Insights-Test")
    .insertOne({ generatedAt: new Date().toISOString(), report: {} });
  await db.collection("InsightStats-Test").insertOne({ key: "latest" });
  await db
    .collection("Counts-Test")
    .insertOne({ date: "2026-12-14", habitName: "Dhun", count: 808, minutes: 10 });
  await db
    .collection("HabitRecords-Test")
    .insertOne({ taskName: "Run", bestStreak: 19 });
  await db
    .collection("JournalPages-Test")
    .insertOne({ date: "2026-12-14", habits: ["Run"], achieved: [], notes: "" });
}

/** Everything in the history collections, as it is stored. */
async function readHistory() {
  const db = await getDatabase();
  return Object.fromEntries(
    await Promise.all(
      HISTORY.map(async (name) => [
        name,
        await db.collection(name).find({}).sort({ _id: 1 }).toArray(),
      ]),
    ),
  );
}

describe("Restart", () => {
  beforeAll(async () => {
    await connectDB();
  });

  beforeEach(async () => {
    await clearCollections();
  });

  describe("GET /restart", () => {
    test("returns null when there has never been a restart", async () => {
      const res = await request(app).get("/restart").expect(200);
      expect(res.body).toBeNull();
    });

    test("returns the most recent restart", async () => {
      const db = await getDatabase();
      await db.collection("Restarts-Test").insertMany([
        { date: "2026-10-01", restartedAt: "2026-10-01T12:00:00.000Z" },
        { date: "2026-11-20", restartedAt: "2026-11-20T12:00:00.000Z" },
        { date: "2026-09-05", restartedAt: "2026-09-05T12:00:00.000Z" },
      ]);

      const res = await request(app).get("/restart").expect(200);
      expect(res.body.date).toBe("2026-11-20");
    });
  });

  describe("POST /restart", () => {
    test("refuses without confirm: true and records nothing", async () => {
      await seedHistory();

      for (const body of [undefined, {}, { confirm: "yes" }, { confirm: false }]) {
        const res = await request(app).post("/restart").send(body).expect(400);
        expect(res.body.error).toMatch(/confirm: true/);
      }

      const db = await getDatabase();
      expect(await db.collection("Restarts-Test").countDocuments()).toBe(0);
    });

    test("deletes nothing: history, counts, bests and journal are untouched", async () => {
      await seedHistory();
      const before = await readHistory();

      const res = await request(app)
        .post("/restart")
        .send({ confirm: true })
        .expect(201);

      expect(res.body.cleared).toBeUndefined();
      expect(await readHistory()).toEqual(before);
    });

    test("records today in JOURNAL_TIMEZONE as the restart date", async () => {
      const res = await request(app)
        .post("/restart")
        .send({ confirm: true })
        .expect(201);

      expect(res.body._id).toBeDefined();
      expect(res.body.date).toBe(JournalPage.todayIn());
      expect(new Date(res.body.restartedAt).toISOString()).toBe(
        res.body.restartedAt,
      );

      const latest = await request(app).get("/restart").expect(200);
      expect(latest.body.date).toBe(res.body.date);
    });

    test("leaves headers and tasks alone", async () => {
      const header = (await request(app).post("/headers").send({ name: "Home" }))
        .body;
      await request(app)
        .post("/tasks")
        .send({ headerId: header._id, name: "Water plants" })
        .expect(201);

      await request(app).post("/restart").send({ confirm: true }).expect(201);

      const tasks = await request(app).get(`/tasks?headerId=${header._id}`);
      expect(tasks.body.map((t) => t.name)).toEqual(["Water plants"]);
      const headers = await request(app).get("/headers");
      expect(headers.body.map((h) => h.name)).toEqual(["Home"]);
    });

    test("keeps earlier restarts in the log", async () => {
      await request(app).post("/restart").send({ confirm: true }).expect(201);
      await request(app).post("/restart").send({ confirm: true }).expect(201);

      const db = await getDatabase();
      expect(await db.collection("Restarts-Test").countDocuments()).toBe(2);
    });
  });
});
