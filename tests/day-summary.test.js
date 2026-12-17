const request = require("supertest");
const { ObjectId } = require("mongodb");

// The Gemini SDK is replaced wholesale: no test reaches the API. `mockCreate`
// stands in for `client.interactions.create`.
const mockCreate = jest.fn();
jest.mock("@google/genai", () => ({
  GoogleGenAI: jest.fn().mockImplementation(() => ({
    interactions: { create: mockCreate },
  })),
}));

const app = require("../src/server");
const { connectDB, getDatabase } = require("../src/config/db");
const {
  groupTasks,
  modelInput,
  lineBudget,
  summaryGroups,
  cleanLine,
  dayKey,
  retry,
  daySummaryModel,
  UNGROUPED,
} = require("../src/services/daySummaryService");

const DATE = "2026-12-16";
const TZ = "America/New_York";

/** A model answer in the shape Gemini returns it. */
const answer = (groups) => ({
  id: "interaction-1",
  model: "gemini-test",
  output_text: JSON.stringify({ groups }),
});

async function clearCollections() {
  const db = await getDatabase();
  await Promise.all(
    ["Headers-Test", "Tasks-Test", "TaskArchive-Test", "DaySummaries-Test", "JournalPages-Test"].map(
      (c) => db.collection(c).deleteMany({}),
    ),
  );
}

async function seedHeader(name) {
  const db = await getDatabase();
  const { insertedId } = await db.collection("Headers-Test").insertOne({ name, priority: 0 });
  return insertedId.toString();
}

async function seedTask(fields) {
  const db = await getDatabase();
  const { insertedId } = await db.collection("Tasks-Test").insertOne({
    notes: "",
    ecd: null,
    done: true,
    priority: 0,
    ...fields,
  });
  return insertedId.toString();
}

async function seedCompleted(fields) {
  const db = await getDatabase();
  await db.collection("TaskArchive-Test").insertOne({
    type: "task_completed",
    taskId: new ObjectId().toString(),
    ecdType: "date",
    at: new Date(),
    ...fields,
  });
}

describe("Insights Journal — unit", () => {
  test("dayKey reads an instant in the given zone", () => {
    // 03:00 UTC on the 17th is still the evening of the 16th in New York
    expect(dayKey(new Date("2026-12-17T03:00:00Z"), TZ)).toBe("2026-12-16");
    expect(dayKey(new Date("2026-12-17T03:00:00Z"), "UTC")).toBe("2026-12-17");
    expect(dayKey(null, TZ)).toBeNull();
    expect(dayKey("not a date", TZ)).toBeNull();
  });

  test("groupTasks keeps first-worked order and puts header-less tasks in Other, last", () => {
    const groups = groupTasks([
      { taskId: "1", name: "Loose end", header: null, notes: "" },
      { taskId: "2", name: "Cleaner dates", header: "Task At Hand", notes: "**Seen:** messy" },
      { taskId: "3", name: "Fix CSV", header: "Kitchen", notes: "" },
      { taskId: "4", name: "On-call copy", header: "Task At Hand", notes: "" },
    ]);
    expect(groups.map((g) => g.name)).toEqual(["Task At Hand", "Kitchen", UNGROUPED]);
    expect(groups[0].tasks).toEqual([
      { taskId: "2", name: "Cleaner dates", notes: "Seen: messy" },
      { taskId: "4", name: "On-call copy", notes: "" },
    ]);
  });

  test("lineBudget grows with the group, capped at three", () => {
    expect([1, 3, 4, 10, 11, 40].map(lineBudget)).toEqual([1, 1, 2, 2, 3, 3]);
  });

  test("modelInput numbers groups, sets budgets and sends notes only when present", () => {
    const input = modelInput([
      { name: "Visa", tasks: [{ taskId: "1", name: "Call law firm", notes: "" }] },
      { name: "Home", tasks: [{ taskId: "2", name: "Pay rent", notes: "via bank" }] },
    ]);
    expect(input).toEqual({
      groups: [
        { id: 0, name: "Visa", maxLines: 1, tasks: [{ name: "Call law firm" }] },
        { id: 1, name: "Home", maxLines: 1, tasks: [{ name: "Pay rent", notes: "via bank" }] },
      ],
    });
  });

  test("cleanLine makes one plain line", () => {
    expect(cleanLine("- **Paid**  the\nrent ")).toBe("Paid the rent");
    expect(cleanLine(42)).toBe("");
    expect(cleanLine("x".repeat(500))).toHaveLength(300);
  });

  test("summaryGroups falls back to task names for a group the model skipped", () => {
    const groups = [
      { name: "A", tasks: [{ taskId: "1", name: "one" }] },
      { name: "B", tasks: [{ taskId: "2", name: "two" }, { taskId: "3", name: "three" }] },
    ];
    expect(summaryGroups(groups, { groups: [{ id: 0, lines: ["Did one."] }] })).toEqual([
      { name: "A", lines: ["Did one."] },
      { name: "B", lines: ["two", "three"] },
    ]);
    expect(summaryGroups(groups, null)[0].lines).toEqual(["one"]);
  });
});

describe("Insights Journal — API", () => {
  const savedKey = process.env.GEMINI_API_KEY;
  const savedRetry = { attempts: retry.attempts, delaysMs: retry.delaysMs };

  beforeAll(async () => {
    await connectDB();
  });

  beforeEach(async () => {
    await clearCollections();
    mockCreate.mockReset();
    process.env.GEMINI_API_KEY = "test-key";
    retry.attempts = [{ timeoutMs: 500 }, { timeoutMs: 500 }];
    retry.delaysMs = [0];
  });

  afterAll(() => {
    if (savedKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = savedKey;
    retry.attempts = savedRetry.attempts;
    retry.delaysMs = savedRetry.delaysMs;
  });

  /** A day with work under two headers, plus everything that must be left out. */
  async function seedDay() {
    const tah = await seedHeader("Task At Hand");
    const visa = await seedHeader("I-140");
    const goals = await seedHeader("One Step At A Time");

    const first = await seedTask({
      name: "Duplicate a task",
      notes: "One click copy",
      headerId: tah,
      ecd: { type: "date", value: DATE },
      doneAt: new Date("2026-12-16T15:00:00Z"),
    });
    const second = await seedTask({
      name: "Email BAL",
      headerId: visa,
      doneAt: new Date("2026-12-16T18:00:00Z"),
    });
    // Late evening in New York, already the 17th in UTC
    const third = await seedTask({
      name: "Readable dates",
      headerId: tah,
      doneAt: new Date("2026-12-17T03:00:00Z"),
    });

    // Left out: a habit, a goal habit, another day, an undone task
    await seedTask({
      name: "Workout",
      headerId: tah,
      ecd: { type: "day_of_week", value: ["Wed"] },
      doneAt: new Date("2026-12-16T16:00:00Z"),
    });
    await seedTask({ name: "Read 10 pages", headerId: goals, doneAt: new Date("2026-12-16T16:00:00Z") });
    await seedTask({ name: "Yesterday's", headerId: tah, doneAt: new Date("2026-12-15T16:00:00Z") });
    await seedTask({ name: "Not yet", headerId: tah, done: false, doneAt: null });

    // Already archived by the nightly cron (no live task, no notes)
    await seedCompleted({
      taskName: "Contacted Olena",
      headerName: "I-140",
      doneAt: new Date("2026-12-16T14:00:00Z"),
    });
    // Archived but done on another day
    await seedCompleted({
      taskName: "Old one",
      headerName: "I-140",
      doneAt: new Date("2026-12-14T14:00:00Z"),
    });
    return { first, second, third };
  }

  test("GET groups the day's done one-time tasks by header, in the user's zone", async () => {
    const { first, second, third } = await seedDay();
    const res = await request(app).get(`/insights/journal?date=${DATE}&tz=${TZ}`).expect(200);

    expect(res.body).toMatchObject({ date: DATE, timeZone: TZ, taskCount: 4, summary: null, stale: false });
    expect(res.body.groups).toEqual([
      {
        name: "I-140",
        tasks: [
          { taskId: expect.any(String), name: "Contacted Olena" },
          { taskId: second, name: "Email BAL" },
        ],
      },
      {
        name: "Task At Hand",
        tasks: [
          { taskId: first, name: "Duplicate a task" },
          { taskId: third, name: "Readable dates" },
        ],
      },
    ]);
    expect(mockCreate).not.toHaveBeenCalled();
  });

  test("the same instant belongs to the next day in UTC", async () => {
    await seedDay();
    const res = await request(app).get(`/insights/journal?date=${DATE}&tz=UTC`).expect(200);
    const names = res.body.groups.flatMap((g) => g.tasks.map((t) => t.name));
    expect(names).not.toContain("Readable dates");
  });

  test("a live task wins over its own archive event", async () => {
    const tah = await seedHeader("Task At Hand");
    const id = await seedTask({ name: "Live name", headerId: tah, doneAt: new Date("2026-12-16T15:00:00Z") });
    await seedCompleted({
      taskId: id,
      taskName: "Archived name",
      headerName: "Task At Hand",
      doneAt: new Date("2026-12-16T15:00:00Z"),
    });
    const res = await request(app).get(`/insights/journal?date=${DATE}&tz=${TZ}`).expect(200);
    expect(res.body.taskCount).toBe(1);
    expect(res.body.groups[0].tasks[0].name).toBe("Live name");
  });

  test("rejects a bad date or time zone", async () => {
    await request(app).get("/insights/journal?date=12-16-2026").expect(400);
    await request(app).get("/insights/journal?tz=Mars/Base").expect(400);
  });

  test("defaults to today when no date is sent", async () => {
    const res = await request(app).get(`/insights/journal?tz=${TZ}`).expect(200);
    expect(res.body.date).toBe(dayKey(new Date(), TZ));
    expect(res.body.taskCount).toBe(0);
  });

  test("POST writes the summary with the notes, stores it, and GET serves it", async () => {
    await seedDay();
    mockCreate.mockResolvedValue(
      answer([
        { id: 0, lines: ["Contacted both Olena and BAL about premium processing."] },
        { id: 1, lines: ["- Web: any task can be **duplicated**, and dates are easier to read."] },
      ]),
    );

    const res = await request(app).post("/insights/journal").send({ date: DATE, tz: TZ }).expect(201);
    expect(res.body.stale).toBe(false);
    expect(res.body.summary.model).toBe("gemini-test");
    expect(res.body.summary.groups).toEqual([
      { name: "I-140", lines: ["Contacted both Olena and BAL about premium processing."] },
      { name: "Task At Hand", lines: ["Web: any task can be duplicated, and dates are easier to read."] },
    ]);

    const sent = JSON.parse(mockCreate.mock.calls[0][0].input);
    expect(sent.groups[1].tasks[0]).toEqual({ name: "Duplicate a task", notes: "One click copy" });

    const again = await request(app).get(`/insights/journal?date=${DATE}&tz=${TZ}`).expect(200);
    expect(again.body.summary.groups).toEqual(res.body.summary.groups);
    expect(again.body.stale).toBe(false);

    // Never touches the journal page
    const db = await getDatabase();
    expect(await db.collection("JournalPages-Test").countDocuments()).toBe(0);
  });

  test("the summary goes stale when another task is ticked that day", async () => {
    await seedDay();
    mockCreate.mockResolvedValue(answer([]));
    await request(app).post("/insights/journal").send({ date: DATE, tz: TZ }).expect(201);

    const tah = await seedHeader("Later");
    await seedTask({ name: "One more", headerId: tah, doneAt: new Date("2026-12-16T20:00:00Z") });
    const res = await request(app).get(`/insights/journal?date=${DATE}&tz=${TZ}`).expect(200);
    expect(res.body.stale).toBe(true);
    expect(res.body.summary).not.toBeNull();
  });

  test("POST is 400 when nothing was done that day", async () => {
    const res = await request(app).post("/insights/journal").send({ date: DATE, tz: TZ }).expect(400);
    expect(res.body.error).toMatch(/Nothing was done/);
    expect(mockCreate).not.toHaveBeenCalled();
  });

  test("POST is 503 without GEMINI_API_KEY", async () => {
    await seedDay();
    delete process.env.GEMINI_API_KEY;
    await request(app).post("/insights/journal").send({ date: DATE, tz: TZ }).expect(503);
    expect(mockCreate).not.toHaveBeenCalled();
  });

  test("POST retries a busy model, then answers 503 and stores nothing", async () => {
    await seedDay();
    mockCreate.mockRejectedValue(Object.assign(new Error("high demand"), { status: 503 }));
    const res = await request(app).post("/insights/journal").send({ date: DATE, tz: TZ }).expect(503);
    expect(res.body.error).toMatch(/busy/);
    expect(mockCreate).toHaveBeenCalledTimes(2);
    const db = await getDatabase();
    expect(await db.collection("DaySummaries-Test").countDocuments()).toBe(0);
  });

  test("a busy model hands over to the next model in the chain", async () => {
    await seedDay();
    retry.attempts = [{ timeoutMs: 500 }, { timeoutMs: 500, model: "backup-model" }];
    mockCreate
      .mockRejectedValueOnce(Object.assign(new Error("high demand"), { status: 503 }))
      .mockResolvedValueOnce({ id: "i2", output_text: JSON.stringify({ groups: [] }) });
    const res = await request(app).post("/insights/journal").send({ date: DATE, tz: TZ }).expect(201);
    expect(mockCreate.mock.calls.map((c) => c[0].model)).toEqual([
      daySummaryModel(),
      "backup-model",
    ]);
    expect(mockCreate.mock.calls[0][1]).toMatchObject({ maxRetries: 0 });
    expect(res.body.summary.model).toBe("backup-model");
  });

  test("asks again for a group the model left out", async () => {
    await seedDay();
    mockCreate
      .mockResolvedValueOnce(answer([{ id: 0, lines: ["Contacted Olena and BAL."] }]))
      .mockResolvedValueOnce(answer([{ id: 0, lines: ["Dates read better, and tasks can be copied."] }]));
    const res = await request(app).post("/insights/journal").send({ date: DATE, tz: TZ }).expect(201);
    expect(mockCreate).toHaveBeenCalledTimes(2);
    expect(JSON.parse(mockCreate.mock.calls[1][0].input).groups.map((g) => g.name)).toEqual([
      "Task At Hand",
    ]);
    expect(res.body.summary.groups).toEqual([
      { name: "I-140", lines: ["Contacted Olena and BAL."] },
      { name: "Task At Hand", lines: ["Dates read better, and tasks can be copied."] },
    ]);
  });

  test("keeps the task names when the second ask is busy too", async () => {
    await seedDay();
    mockCreate
      .mockResolvedValueOnce(answer([{ id: 0, lines: ["Contacted Olena and BAL."] }]))
      .mockRejectedValue(Object.assign(new Error("high demand"), { status: 503 }));
    const res = await request(app).post("/insights/journal").send({ date: DATE, tz: TZ }).expect(201);
    expect(res.body.summary.groups[1]).toEqual({
      name: "Task At Hand",
      lines: ["Duplicate a task", "Readable dates"],
    });
  });

  test("a rejected key fails at once without trying other models", async () => {
    await seedDay();
    mockCreate.mockRejectedValue(Object.assign(new Error("bad key"), { status: 401 }));
    await request(app).post("/insights/journal").send({ date: DATE, tz: TZ }).expect(500);
    expect(mockCreate).toHaveBeenCalledTimes(1);
  });

  test("a second POST replaces the stored summary", async () => {
    await seedDay();
    mockCreate.mockResolvedValueOnce(answer([{ id: 0, lines: ["First."] }]));
    await request(app).post("/insights/journal").send({ date: DATE, tz: TZ }).expect(201);
    mockCreate.mockResolvedValueOnce(answer([{ id: 0, lines: ["Second."] }]));
    const res = await request(app).post("/insights/journal").send({ date: DATE, tz: TZ }).expect(201);
    expect(res.body.summary.groups[0].lines).toEqual(["Second."]);
    const db = await getDatabase();
    expect(await db.collection("DaySummaries-Test").countDocuments()).toBe(1);
  });
});
