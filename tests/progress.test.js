const request = require("supertest");
const app = require("../src/server");
const { connectDB, getDatabase } = require("../src/config/db");
const Count = require("../src/models/Count");
const {
  habitDetail,
  daysKept,
  longestDayRun,
  numbersIn,
} = require("../src/utils/journalHabits");
const { computeStats, refreshStatsSnapshot } = require("../src/services/insightsService");
const { importCounts } = require("../scripts/import-journal-counts");

/** "YYYY-MM-DD", n days from today (UTC). */
const day = (n) =>
  new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);

const habit = (dueDate, completed, taskName = "Run") => ({
  type: "habit_result",
  taskId: taskName,
  taskName,
  headerName: "One Step At A Time",
  dueDate,
  completed,
  at: new Date(`${dueDate}T23:59:00Z`),
});

const USED = [
  "TaskArchive-Test",
  "ArchiveSummary-Test",
  "InsightStats-Test",
  "HabitRecords-Test",
  "Restarts-Test",
  "Counts-Test",
  "JournalPages-Test",
  "Goals-Test",
  "Tasks-Test",
  "Headers-Test",
  "Vacations-Test",
];

let db;
beforeAll(async () => {
  await connectDB();
  db = await getDatabase();
});
beforeEach(() =>
  Promise.all(USED.map((name) => db.collection(name).deleteMany({}))),
);

describe("Saved counts", () => {
  const post = (body) => request(app).post("/counts").send(body);

  test("saves a count, ten minutes by default", async () => {
    const res = await post({ date: "2026-12-24", count: 785, habitName: " Dhun " }).expect(201);
    expect(res.body).toMatchObject({
      date: "2026-12-24",
      count: 785,
      minutes: 10,
      habitName: "Dhun",
      source: "app",
    });
  });

  test("rejects a day that hasn't come yet, new or changed", async () => {
    const dayFromNow = (n) =>
      new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
    await post({ date: dayFromNow(2), count: 785 }).expect(400);
    const { body } = await post({ date: dayFromNow(0), count: 785 }).expect(201);
    await request(app).put(`/counts/${body._id}`).send({ date: dayFromNow(2) }).expect(400);
    await request(app).put(`/counts/${body._id}`).send({ date: dayFromNow(-1) }).expect(200);
  });

  test("keeps several counts for one day, oldest day first", async () => {
    await post({ date: "2026-12-18", count: 784 }).expect(201);
    await post({ date: "2026-12-14", count: 808 }).expect(201);
    await post({ date: "2026-12-14", count: 786 }).expect(201);
    const res = await request(app).get("/counts").expect(200);
    expect(res.body.map((c) => c.count)).toEqual([808, 786, 784]);
  });

  test.each([
    [{ count: 5 }],
    [{ date: "24/12/2026", count: 5 }],
    [{ date: "2026-12-24" }],
    [{ date: "2026-12-24", count: 0 }],
    [{ date: "2026-12-24", count: 7.5 }],
    [{ date: "2026-12-24", count: "7" }],
    [{ date: "2026-12-24", count: 7, minutes: 0 }],
    [{ date: "2026-12-24", count: 7, habitName: 3 }],
  ])("refuses %j", async (body) => {
    await post(body).expect(400);
  });

  test("averages only the counts that exist, of one length and habit", async () => {
    await post({ date: "2026-12-14", count: 780, habitName: "Dhun" });
    // Nothing on the 15th to 17th: unknown, not zero
    await post({ date: "2026-12-18", count: 791, habitName: "dhun" });
    await post({ date: "2026-12-18", count: 1600, minutes: 20, habitName: "Dhun" });
    await post({ date: "2026-12-18", count: 9000, minutes: null, habitName: "Dhun" });
    await post({ date: "2026-12-18", count: 12, habitName: "Push-ups" });

    const res = await request(app).get("/counts/summary?habitName=Dhun").expect(200);
    expect(res.body).toEqual({
      minutes: 10,
      counted: 2,
      average: 786, // 785.5
      lowest: 780,
      highest: 791,
    });
  });

  test("a summary of nothing is nulls, not zeros", async () => {
    const res = await request(app).get("/counts/summary").expect(200);
    expect(res.body).toEqual({
      minutes: 10,
      counted: 0,
      average: null,
      lowest: null,
      highest: null,
    });
    await request(app).get("/counts/summary?minutes=soon").expect(400);
  });

  test("corrects and deletes a count", async () => {
    const { body } = await post({ date: "2026-12-24", count: 78 });
    const fixed = await request(app).put(`/counts/${body._id}`).send({ count: 780 }).expect(200);
    expect(fixed.body).toMatchObject({ count: 780, date: "2026-12-24", minutes: 10 });
    await request(app).delete(`/counts/${body._id}`).expect(200, { deleted: body._id });
    await request(app).delete(`/counts/${body._id}`).expect(404);
    await request(app).put(`/counts/${body._id}`).send({ count: 1 }).expect(404);
  });

  test("a restart and a cron run leave every count alone", async () => {
    await post({ date: "2026-12-14", count: 808, habitName: "Dhun" });
    const before = (await request(app).get("/counts")).body;

    await request(app).post("/restart").send({ confirm: true }).expect(201);
    await request(app).post("/cron/run").send({ skipInsights: true }).expect(200);

    expect((await request(app).get("/counts")).body).toEqual(before);
    expect((await request(app).get("/counts/summary")).body.average).toBe(808);
  });
});

describe("Counts written in the Journal", () => {
  test("reads the detail beside a habit's name", () => {
    expect(habitDetail("10 Min Dhun - 808, 786", "10 min dhun")).toBe("808, 786");
    expect(habitDetail("\t**10 Min Dhun**: 779", "10 Min Dhun")).toBe("779");
    expect(habitDetail("10 Min Dhun", "10 Min Dhun")).toBe("");
    expect(habitDetail("2\\*3 reps", "2*3 reps")).toBe("");
    expect(habitDetail("10 Min Dhun with family", "10 Min Dhun")).toBeNull();
    expect(habitDetail("Read", "10 Min Dhun")).toBeNull();
  });

  test("numbersIn keeps whole numbers only", () => {
    expect(numbersIn("808, 786 and 763")).toEqual([808, 786, 763]);
    expect(numbersIn("7.5 km")).toEqual([]);
    expect(numbersIn("")).toEqual([]);
  });

  test("imports each day once, and only when asked to", async () => {
    await db.collection("JournalPages-Test").insertMany([
      { date: "2026-12-14", habits: ["Dhun - 808, 786", "Read 5"], achieved: [], notes: "" },
      { date: "2026-12-15", habits: ["Dhun"], achieved: [], notes: "" },
      { date: "2026-12-17", habits: ["Dhun - 779"], achieved: [], notes: "" },
      // Saved in the app, which wrote it here too
      { date: "2026-12-18", habits: ["Dhun - 2,400 total"], achieved: [], notes: "" },
    ]);
    const saved = await Count.create({
      date: "2026-12-18",
      habitName: "Dhun",
      count: 2400,
      minutes: null,
    });

    expect(await importCounts("Dhun")).toHaveLength(3);
    expect(await Count.findAll()).toHaveLength(1);

    await importCounts("Dhun", { apply: true });
    await importCounts("Dhun", { apply: true });
    const stored = (await Count.findAll()).filter((c) => c.date !== saved.date);
    expect(stored.map((c) => [c.date, c.count, c.source])).toEqual([
      ["2026-12-14", 808, "journal"],
      ["2026-12-14", 786, "journal"],
      ["2026-12-17", 779, "journal"],
    ]);
  });
});

describe("Fresh start", () => {
  test("only the current streak ignores earlier days", () => {
    const events = [
      habit("2026-12-10", true),
      habit("2026-12-11", true),
      habit("2026-12-12", true),
      habit("2026-12-13", true),
    ];
    const [plain] = computeStats(events).habits;
    const [fresh] = computeStats(events, { streaksFrom: "2026-12-13" }).habits;
    expect(plain.currentStreak).toBe(4);
    expect(fresh.currentStreak).toBe(1);
    expect({ ...fresh, currentStreak: 4 }).toEqual(plain);
  });

  test("a miss from before it can no longer be made up", () => {
    const events = [habit("2026-12-12", true), habit("2026-12-13", false)];
    const today = "2026-12-14";
    expect(computeStats(events, { today }).habits[0].makeUp).not.toBeNull();
    expect(
      computeStats(events, { today, streaksFrom: today }).habits[0].makeUp,
    ).toBeNull();
  });

  test("beads and the best streak survive it", async () => {
    await db.collection("TaskArchive-Test").insertMany([
      habit(day(-5), true),
      habit(day(-4), true),
      habit(day(-3), true),
      habit(day(-2), false),
      habit(day(-1), true),
      { type: "habit_makeup", taskId: "Run", taskName: "Run", dueDate: day(-2), at: new Date() },
    ]);
    await refreshStatsSnapshot(); // the nightly run records the best
    await request(app).post("/restart").send({ confirm: true }).expect(201);

    const { body } = await request(app).get("/insights/stats").expect(200);
    expect(body.restartedOn).not.toBeNull();
    // 4 days done and 1 made up are 5 days kept
    expect(body.habits[0]).toMatchObject({ currentStreak: 0, bestStreak: 5, beads: 5 });
  });

  test("the best streak outlives the window it happened in", async () => {
    await db.collection("HabitRecords-Test").insertOne({ taskName: "Run", bestStreak: 40 });
    await db.collection("TaskArchive-Test").insertOne(habit(day(-1), true));
    await refreshStatsSnapshot();
    const { body } = await request(app).get("/insights/stats").expect(200);
    expect(body.habits[0].bestStreak).toBe(40);
    const [record] = await db.collection("HabitRecords-Test").find({}).toArray();
    expect(record.bestStreak).toBe(40);
  });
});

describe("Days erased by restarts that used to delete history", () => {
  test("daysKept and longestDayRun", () => {
    const pages = [
      { date: "2026-12-03", habits: ["Run - 3 km"] },
      { date: "2026-12-01", habits: ["Run"] },
      { date: "2026-12-02", habits: ["run", "Run"] },
      { date: "2026-12-05", habits: ["Run"] },
      { date: "2026-12-06", habits: ["Read"] },
    ];
    const days = daysKept(pages, "Run");
    expect(days).toEqual(["2026-12-01", "2026-12-02", "2026-12-03", "2026-12-05"]);
    expect(longestDayRun(days)).toBe(3);
    expect(longestDayRun([])).toBe(0);
  });

  test("beads count the Journal's days before the last erasing restart only", async () => {
    const page = (n) => ({ date: day(n), habits: ["Run"], achieved: [], notes: "" });
    await db.collection("JournalPages-Test").insertMany([page(-6), page(-5), page(-2)]);
    await db.collection("Restarts-Test").insertMany([
      { date: day(-4), restartedAt: `${day(-4)}T12:00:00.000Z`, cleared: { taskArchive: 9 } },
      { date: day(-1), restartedAt: `${day(-1)}T12:00:00.000Z` },
    ]);
    // Day -2 is in both the Journal and the archive, and is one bead.
    await db.collection("TaskArchive-Test").insertOne(habit(day(-2), true));

    const { body } = await request(app).get("/insights/stats").expect(200);
    expect(body.habits[0].beads).toBe(3);
  });

  test("a goal step with no recent day still reports its beads", async () => {
    await request(app)
      .post("/goals")
      .send({ name: "Health", steps: [{ name: "Swim" }] })
      .expect(201);
    await db.collection("ArchiveSummary-Test").insertOne({
      month: "2026-05",
      days: [],
      habits: [{ taskName: "Swim", completed: 12, madeUp: 1 }],
    });
    const { body } = await request(app).get("/insights/stats").expect(200);
    expect(body.habitTotals).toEqual([{ taskName: "Swim", beads: 13, bestStreak: 0 }]);
  });
});

describe("GET /insights/alltime", () => {
  test("is empty, not an error, before anything has happened", async () => {
    const { body } = await request(app).get("/insights/alltime").expect(200);
    expect(body).toEqual({ months: [], reasons: [], mostMoved: [], repeating: [], calls: [] });
  });

  test("adds folded months, raw events and erased Journal days", async () => {
    const month = day(0).slice(0, 7);
    await db.collection("ArchiveSummary-Test").insertOne({
      month: "2026-05",
      days: ["2026-05-01"],
      habits: [{ taskName: "Run", completed: 20, madeUp: 2 }],
      recurring: [{ taskName: "Bins", scheduled: 4, completed: 3 }],
      calls: [{ callName: "Mom", scheduled: 2, completed: 2 }],
      oneTimeTasks: { completed: 5, onTime: 4, late: 1 },
      postponeReasons: [{ reason: "No time", count: 2 }],
    });
    await db.collection("Restarts-Test").insertOne({
      date: "2026-06-10",
      restartedAt: "2026-06-10T12:00:00.000Z",
      cleared: { taskArchive: 3 },
    });
    await db.collection("JournalPages-Test").insertMany([
      { date: "2026-06-02", habits: ["Run", "\tfelt good", "Read"], achieved: [], notes: "" },
      { date: "2026-06-20", habits: ["Run"], achieved: [], notes: "" },
    ]);
    const now = new Date();
    await db.collection("TaskArchive-Test").insertMany([
      { ...habit(day(0), true), at: now },
      { type: "task_result", taskName: "Bins", completed: true, dueDate: day(0), at: now },
      { type: "call_result", callName: "Mom", frequency: "monthly", completed: false, dueDate: day(0), at: now },
      { type: "task_completed", taskName: "Rent", plannedFor: day(0), doneAt: now, at: now },
      { type: "task_rescheduled", taskId: "x", pushedLater: true, reason: "No time", at: now },
    ]);

    const { body } = await request(app).get("/insights/alltime").expect(200);
    expect(body.months).toEqual([
      { month, habitDays: 1, tasksFinished: 2, onTime: 1, late: 0, callsMade: 0 },
      { month: "2026-06", habitDays: 2, tasksFinished: 0, onTime: 0, late: 0, callsMade: 0 },
      { month: "2026-05", habitDays: 22, tasksFinished: 8, onTime: 4, late: 1, callsMade: 2 },
    ]);
    expect(body.reasons).toEqual([{ reason: "No time", count: 3 }]);
    expect(body.repeating).toEqual([{ taskName: "Bins", scheduled: 5, completed: 4 }]);
    expect(body.calls).toEqual([{ callName: "Mom", scheduled: 3, completed: 2 }]);
    // Reading must not store the current month as if it were folded
    expect(await db.collection("ArchiveSummary-Test").countDocuments()).toBe(1);
  });

  test("most moved lists open tasks put off more than once", async () => {
    const header = (await request(app).post("/headers").send({ name: "Home" })).body;
    const add = async (name) =>
      (await request(app).post("/tasks").send({ headerId: header._id, name })).body;
    const [tap, once, done] = [await add("Fix tap"), await add("Once"), await add("Done")];
    await request(app).put(`/tasks/${done._id}`).send({ done: true }).expect(200);
    const move = (task, reason = null, extra = {}) => ({
      type: "task_rescheduled",
      taskId: task._id,
      taskName: task.name,
      pushedLater: true,
      reason,
      at: new Date(),
      ...extra,
    });
    await db.collection("TaskArchive-Test").insertMany([
      move(tap, "Waiting"),
      move(tap, "Waiting"),
      move(tap),
      move(tap, null, { vacationMove: true }),
      move(once),
      move(done),
      move(done),
    ]);
    const { body } = await request(app).get("/insights/alltime").expect(200);
    expect(body.mostMoved).toEqual([
      { taskId: tap._id, taskName: "Fix tap", headerId: header._id, times: 3, reason: "Waiting" },
    ]);
  });
});
