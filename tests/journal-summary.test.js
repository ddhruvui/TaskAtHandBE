const request = require("supertest");

// The Gemini SDK is replaced wholesale: no test reaches the API.
const mockCreate = jest.fn();
jest.mock("@google/genai", () => ({
  GoogleGenAI: jest.fn().mockImplementation(() => ({
    interactions: { create: mockCreate },
  })),
}));
// The nightly report is another feature; only its place in the run matters
jest.mock("../src/services/insightsService", () => ({
  ...jest.requireActual("../src/services/insightsService"),
  isInsightDue: jest.fn().mockResolvedValue(false),
}));

const app = require("../src/server");
const { connectDB, getDatabase } = require("../src/config/db");
const JournalPage = require("../src/models/JournalPage");
const { retry } = require("../src/services/daySummaryService");
const {
  writeJournalSummaries,
  mergeSummary,
  finishedDays,
  lineKey,
} = require("../src/services/journalSummaryService");

const DATE = "2026-12-16";
/** 12:05 AM in New York on the 17th: the 16th has just ended. */
const NIGHT = new Date("2026-12-17T05:05:00Z");
const NEXT_NIGHT = new Date("2026-12-18T05:05:00Z");

describe("Journal summary — unit", () => {
  const groups = [{ name: "I-140", lines: ["Reached out to BAL.", "Filed the form."] }];

  test("adds each group as an underlined heading with nested lines, below the user's", () => {
    expect(mergeSummary(["Groceries", "\tMilk"], groups)).toEqual([
      "Groceries",
      "\tMilk",
      "__I-140__:",
      "\tReached out to BAL.",
      "\tFiled the form.",
    ]);
  });

  test("uses the user's own heading instead of repeating it", () => {
    expect(mergeSummary(["**i-140**", "\tCalled Olena", "Groceries"], groups)).toEqual([
      "**i-140**",
      "\tCalled Olena",
      "\tReached out to BAL.",
      "\tFiled the form.",
      "Groceries",
    ]);
  });

  test("skips lines already there, and the heading when nothing is left", () => {
    expect(mergeSummary(["reached out to **BAL**"], groups)).toEqual([
      "reached out to **BAL**",
      "__I-140__:",
      "\tFiled the form.",
    ]);
    const own = ["Reached out to BAL", "Filed the form"];
    expect(mergeSummary(own, groups)).toEqual(own);
  });

  test("escapes formatting characters", () => {
    expect(mergeSummary([], [{ name: "my_app", lines: ["2*3 works"] }])).toEqual([
      "__my\\_app__:",
      "\t2\\*3 works",
    ]);
  });

  test("lineKey ignores nesting, markers, case and closing punctuation", () => {
    expect(lineKey("\t__Task At\\_Hand__:")).toBe("task at_hand");
  });

  test("finishedDays never includes today, in the user's zone", () => {
    expect(finishedDays(NIGHT, "America/New_York")).toEqual([
      "2026-12-16",
      "2026-12-15",
      "2026-12-14",
    ]);
    // 8 PM in New York: already the 17th in UTC, still the 16th for the user
    expect(finishedDays(new Date("2026-12-17T01:00:00Z"), "America/New_York")[0]).toBe("2026-12-15");
  });
});

describe("Journal summary — nightly run", () => {
  const saved = {
    key: process.env.GEMINI_API_KEY,
    env: process.env.NODE_ENV,
    tz: process.env.JOURNAL_TIMEZONE,
    attempts: retry.attempts,
    delaysMs: retry.delaysMs,
  };
  let db;
  /** Task names the "model" says the journal already mentions. */
  let mentioned;

  const page = () => db.collection("JournalPages-Test").findOne({ date: DATE });
  const write = (achieved, extra = {}) =>
    request(app).put(`/journal/${DATE}`).send({ achieved, ...extra }).expect(200);
  const calls = (kind) =>
    mockCreate.mock.calls
      .map(([req]) => JSON.parse(req.input))
      .filter((input) => (kind === "compare" ? input.journal : input.groups));

  async function header(name) {
    const { insertedId } = await db.collection("Headers-Test").insertOne({ name, priority: 0 });
    return insertedId.toString();
  }
  async function done(name, headerId, fields = {}) {
    const { insertedId } = await db.collection("Tasks-Test").insertOne({
      name,
      headerId,
      notes: "",
      ecd: null,
      done: true,
      priority: 0,
      doneAt: new Date("2026-12-16T18:00:00Z"),
      ...fields,
    });
    return insertedId.toString();
  }

  beforeAll(async () => {
    await connectDB();
    db = await getDatabase();
  });

  beforeEach(async () => {
    await Promise.all(
      ["Headers", "Tasks", "TaskArchive", "DaySummaries", "JournalPages"].map((c) =>
        db.collection(`${c}-Test`).deleteMany({}),
      ),
    );
    mentioned = [];
    process.env.GEMINI_API_KEY = "test-key";
    process.env.JOURNAL_TIMEZONE = "America/New_York";
    retry.attempts = [{ timeoutMs: 500 }, { timeoutMs: 500 }];
    retry.delaysMs = [0];
    mockCreate.mockReset();
    // Writes "Did a + b." per group; compares by the `mentioned` names
    mockCreate.mockImplementation(async (req) => {
      const input = JSON.parse(req.input);
      const answer = input.journal
        ? { covered: input.tasks.filter((t) => mentioned.includes(t.name)).map((t) => t.id) }
        : {
            groups: input.groups.map((g) => ({
              id: g.id,
              lines: [`Did ${g.tasks.map((t) => t.name).join(" + ")}.`],
            })),
          };
      return { id: "i", model: "gemini-test", output_text: JSON.stringify(answer) };
    });
  });

  afterEach(() => {
    process.env.NODE_ENV = saved.env;
  });

  afterAll(() => {
    if (saved.key === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = saved.key;
    if (saved.tz === undefined) delete process.env.JOURNAL_TIMEZONE;
    else process.env.JOURNAL_TIMEZONE = saved.tz;
    retry.attempts = saved.attempts;
    retry.delaysMs = saved.delaysMs;
  });

  test("writes the finished day's summary, not its task names or habits", async () => {
    const tah = await header("Task At Hand");
    const a = await done("Dates", tah);
    const b = await done("Copy", tah);
    await done("Workout", tah, { ecd: { type: "day_of_week", value: ["Wed"] } });

    expect(await writeJournalSummaries({ now: NIGHT })).toEqual({ days: [DATE] });
    const stored = await page();
    expect(stored.achieved).toEqual(["__Task At Hand__:", "\tDid Dates + Copy."]);
    expect(stored.habits).toEqual([]);
    expect(stored.capturedTaskIds.sort()).toEqual([a, b].sort());
  });

  test("adds the very lines Insights shows when they are up to date", async () => {
    const visa = await header("I-140");
    await done("Email BAL", visa);
    await request(app).post("/insights/journal").send({ date: DATE, tz: "America/New_York" }).expect(201);
    mockCreate.mockClear();

    await writeJournalSummaries({ now: NIGHT });
    expect((await page()).achieved).toEqual(["__I-140__:", "\tDid Email BAL."]);
    expect(mockCreate).not.toHaveBeenCalled();
  });

  test("the user's lines, habits and notes stay exactly as written, on top", async () => {
    await write(["**Big** day", "\tslept well"], { habits: ["Walk"], notes: "Hi" });
    await done("Dates", await header("Task At Hand"));

    await writeJournalSummaries({ now: NIGHT });
    const stored = await page();
    expect(stored.achieved).toEqual([
      "**Big** day",
      "\tslept well",
      "__Task At Hand__:",
      "\tDid Dates.",
    ]);
    expect(stored.habits).toEqual(["Walk"]);
    expect(stored.notes).toBe("Hi");
  });

  test("leaves out work the user wrote about, rewriting only that group", async () => {
    const tah = await header("Task At Hand");
    const visa = await header("I-140");
    await done("Dates", tah);
    await done("Copy", tah);
    await done("Email BAL", visa);
    await write(["Made the dates readable"]);
    mentioned = ["Dates"];

    await writeJournalSummaries({ now: NIGHT });
    expect((await page()).achieved).toEqual([
      "Made the dates readable",
      "__Task At Hand__:",
      "\tDid Copy.",
      "__I-140__:",
      "\tDid Email BAL.",
    ]);
    const rewritten = calls("write").at(-1).groups;
    expect(rewritten.map((g) => g.name)).toEqual(["Task At Hand"]);
  });

  test("adds nothing when the user covered everything, then or later", async () => {
    await done("Dates", await header("Task At Hand"));
    await write(["Made the dates readable"]);
    mentioned = ["Dates"];

    expect(await writeJournalSummaries({ now: NIGHT })).toEqual({ days: [], skipped: "nothing-new" });
    mentioned = [];
    await writeJournalSummaries({ now: NEXT_NIGHT });
    expect((await page()).achieved).toEqual(["Made the dates readable"]);
  });

  test("a summary the user pasted in is not added again, without asking the model", async () => {
    await done("Dates", await header("Task At Hand"));
    await request(app).post("/insights/journal").send({ date: DATE, tz: "America/New_York" }).expect(201);
    await write(["Task At Hand:", "\tDid Dates"]);
    mockCreate.mockClear();

    await writeJournalSummaries({ now: NIGHT });
    expect((await page()).achieved).toEqual(["Task At Hand:", "\tDid Dates"]);
    expect(mockCreate).not.toHaveBeenCalled();
  });

  test("a second run adds nothing, even after the lines were edited", async () => {
    await done("Dates", await header("Task At Hand"));
    await writeJournalSummaries({ now: NIGHT });
    await write(["My own wording"]);
    mockCreate.mockClear();

    await writeJournalSummaries({ now: NIGHT });
    await writeJournalSummaries({ now: NEXT_NIGHT });
    expect((await page()).achieved).toEqual(["My own wording"]);
    expect(mockCreate).not.toHaveBeenCalled();
  });

  test("a page the user cleared stays cleared", async () => {
    await done("Dates", await header("Task At Hand"));
    await writeJournalSummaries({ now: NIGHT });
    await write([]);
    expect(await page()).toBeNull();

    await writeJournalSummaries({ now: NEXT_NIGHT });
    expect(await page()).toBeNull();
  });

  test("tasks already on the page as lines from before are not summarised again", async () => {
    const tah = await header("Task At Hand");
    const old = await done("Dates", tah);
    await done("Copy", tah);
    await db.collection("JournalPages-Test").insertOne({
      date: DATE, habits: [], achieved: ["Dates"], notes: "", capturedTaskIds: [old],
    });

    await writeJournalSummaries({ now: NIGHT });
    expect((await page()).achieved).toEqual(["Dates", "__Task At Hand__:", "\tDid Copy."]);
  });

  test("today is left alone until it is over", async () => {
    await done("Dates", await header("Task At Hand"));
    // 8 PM in New York on the 16th
    await writeJournalSummaries({ now: new Date("2026-12-17T01:00:00Z") });
    expect(await page()).toBeNull();
  });

  test("a busy model writes nothing; the next night catches up from the archive", async () => {
    await done("Dates", await header("Task At Hand"));
    await write(["Groceries"]);
    const answering = mockCreate.getMockImplementation();
    mockCreate.mockRejectedValue(Object.assign(new Error("high demand"), { status: 503 }));

    expect(await writeJournalSummaries({ now: NIGHT })).toEqual({ days: [], skipped: "busy" });
    expect((await page()).achieved).toEqual(["Groceries"]);

    await db.collection("Tasks-Test").deleteMany({});
    await db.collection("TaskArchive-Test").insertOne({
      type: "task_completed", taskId: "t1", taskName: "Dates", headerName: "Task At Hand",
      ecdType: null, doneAt: new Date("2026-12-16T18:00:00Z"), at: new Date("2026-12-17T05:06:00Z"),
    });
    mockCreate.mockImplementation(answering);
    expect(await writeJournalSummaries({ now: NEXT_NIGHT })).toEqual({ days: [DATE] });
    expect((await page()).achieved).toEqual(["Groceries", "__Task At Hand__:", "\tDid Dates."]);
  });

  test("a failure is reported, never thrown", async () => {
    await done("Dates", await header("Task At Hand"));
    mockCreate.mockRejectedValue(Object.assign(new Error("bad key"), { status: 400 }));
    expect(await writeJournalSummaries({ now: NIGHT })).toEqual({
      days: [], skipped: "error", error: "bad key",
    });
  });

  test("a line the user saves at the same moment is kept", async () => {
    await write(["First"]);
    const real = await JournalPage.getCollection();
    let raced = false;
    // The user's save lands between addSummary's read and its write
    const spy = jest.spyOn(JournalPage, "getCollection").mockResolvedValueOnce({
      findOne: async (query) => {
        const stored = await real.findOne(query);
        if (!raced) {
          raced = true;
          await write(["First", "Second"]);
        }
        return stored;
      },
      updateOne: (...args) => real.updateOne(...args),
    });
    try {
      expect(await JournalPage.addSummary(DATE, (l) => [...l, "Summary"], ["t1"])).toBe(true);
    } finally {
      spy.mockRestore();
    }
    expect(raced).toBe(true);
    expect((await page()).achieved).toEqual(["First", "Second", "Summary"]);
  });

  test("a page still in the old shape keeps its lines", async () => {
    await db.collection("JournalPages-Test").insertOne({
      date: DATE, habits: [], shortTasks: ["Tax"], longTasks: [], notes: "", capturedTaskIds: [],
    });
    await done("Dates", await header("Task At Hand"));
    await writeJournalSummaries({ now: NIGHT });
    const stored = await page();
    expect(stored.achieved).toEqual(["Tax", "__Task At Hand__:", "\tDid Dates."]);
    expect(stored).not.toHaveProperty("shortTasks");
  });

  describe("inside the cron", () => {
    const yesterday = () => finishedDays(new Date(), "America/New_York")[0];

    test("runs before the done tasks are deleted, so their notes are used", async () => {
      process.env.NODE_ENV = "development";
      const date = yesterday();
      await done("Dates", await header("Task At Hand"), {
        notes: "They were messy",
        doneAt: new Date(`${date}T17:00:00Z`),
      });

      const res = await request(app).post("/cron/run").send({}).expect(200);
      expect(res.body.journalDaysWritten).toEqual([date]);
      expect(res.body).not.toHaveProperty("journalSkipped");
      expect(res.body.tasksDeleted).toBe(1);
      expect(calls("write")[0].groups[0].tasks).toEqual([{ name: "Dates", notes: "They were messy" }]);
      const stored = await db.collection("JournalPages-Test").findOne({ date });
      expect(stored.achieved).toEqual(["__Task At Hand__:", "\tDid Dates."]);
    });

    test("a failing summary does not stop the rest of the run", async () => {
      process.env.NODE_ENV = "development";
      await done("Dates", await header("Task At Hand"), {
        doneAt: new Date(`${yesterday()}T17:00:00Z`),
      });
      mockCreate.mockRejectedValue(Object.assign(new Error("bad key"), { status: 400 }));

      const res = await request(app).post("/cron/run").send({}).expect(200);
      expect(res.body).toMatchObject({
        journalDaysWritten: [], journalSkipped: "error", journalError: "bad key", tasksDeleted: 1,
      });
    });

    test.each([
      ["opted-out", { skipInsights: true }, {}],
      ["test-env", {}, { NODE_ENV: "test" }],
      ["no-api-key", {}, { GEMINI_API_KEY: "" }],
    ])("is skipped and says so: %s", async (reason, body, env) => {
      process.env.NODE_ENV = "development";
      Object.assign(process.env, env);
      const res = await request(app).post("/cron/run").send(body).expect(200);
      expect(res.body).toMatchObject({ journalDaysWritten: [], journalSkipped: reason });
      expect(mockCreate).not.toHaveBeenCalled();
    });
  });
});
