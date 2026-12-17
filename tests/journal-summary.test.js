const request = require("supertest");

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
  groupEntries,
  modelInput,
  lineBudget,
  summaryLines,
  plainName,
  notesForModel,
  retry,
  UNGROUPED,
} = require("../src/services/journalSummaryService");
const { insightModel } = require("../src/services/insightsService");

const DATE = "2026-12-16";

/** A model answer in the shape Gemini returns it. */
const answer = (groups) => ({
  id: "interaction-1",
  output_text: JSON.stringify({ groups }),
});

describe("Journal summary — grouping and line format (unit)", () => {
  test("plainName removes the escapes a captured task name carries", () => {
    expect(plainName("snake\\_case 2\\*3 \\~ok\\~ back\\\\slash")).toBe("snake_case 2*3 ~ok~ back\\slash");
    expect(plainName(undefined)).toBe("");
  });

  test("notesForModel drops formatting markers, collapses whitespace and caps the length", () => {
    expect(notesForModel("**What was seen:**\n\n  a __bad__ row")).toBe("What was seen: a bad row");
    expect(notesForModel(null)).toBe("");
    const long = notesForModel("x".repeat(900));
    expect(long).toHaveLength(601);
    expect(long.endsWith("…")).toBe(true);
  });

  test("groups by header in the order each header first appears", () => {
    const groups = groupEntries([
      { taskId: "1", text: "Cleaner dates", header: "Task At Hand", notes: "" },
      { taskId: "2", text: "Fix CSV quotes", header: "Kitchen", notes: "**Seen:** broken rows" },
      { taskId: "3", text: "On-call copy", header: "Task At Hand" },
    ]);
    expect(groups).toEqual([
      {
        name: "Task At Hand",
        tasks: [
          { taskId: "1", name: "Cleaner dates", notes: "" },
          { taskId: "3", name: "On-call copy", notes: "" },
        ],
      },
      { name: "Kitchen", tasks: [{ taskId: "2", name: "Fix CSV quotes", notes: "Seen: broken rows" }] },
    ]);
  });

  test("leaves out One Step At A Time and puts header-less tasks in Other, last", () => {
    const groups = groupEntries([
      { taskId: "1", text: "Loose end", header: null },
      { taskId: "2", text: "Wake up at 6", header: "One Step At A Time" },
      { taskId: "3", text: "Pay rent", header: "Home" },
      { taskId: "4", text: "   ", header: "Home" },
    ]);
    expect(groups.map((g) => g.name)).toEqual(["Home", UNGROUPED]);
    expect(groups[0].tasks.map((t) => t.taskId)).toEqual(["3"]);
    expect(groups[1].tasks.map((t) => t.taskId)).toEqual(["1"]);
  });

  test("modelInput numbers the groups, sets each one's line budget and sends notes only when there are any", () => {
    const input = modelInput(
      groupEntries([
        { taskId: "1", text: "A", header: "H1", notes: "why" },
        { taskId: "2", text: "B", header: "H2", notes: "" },
      ]),
    );
    expect(input).toEqual({
      groups: [
        { id: 0, name: "H1", maxLines: 1, tasks: [{ name: "A", notes: "why" }] },
        { id: 1, name: "H2", maxLines: 1, tasks: [{ name: "B" }] },
      ],
    });
  });

  test.each([
    [1, 1],
    [3, 1],
    [4, 2],
    [8, 2],
    [9, 3],
    [15, 3],
    [16, 4],
    [60, 4],
  ])("lineBudget: %i done tasks may take %i line(s)", (tasks, lines) => {
    expect(lineBudget(tasks)).toBe(lines);
  });

  describe("summaryLines", () => {
    const groups = groupEntries([
      { taskId: "1", text: "Reach out to Priya", header: "Visa" },
      { taskId: "2", text: "Reach out to the law firm", header: "Visa" },
      { taskId: "3", text: "Fix snake\\_case export", header: "Kitchen_App" },
    ]);

    test("writes an underlined heading line, then the group's sentences", () => {
      const lines = summaryLines(groups, {
        groups: [
          { id: 0, lines: ["Contacted both Priya and the law firm about premium processing."] },
          { id: 1, lines: ["Downloads open correctly.", "Numbers are clean."] },
        ],
      });
      expect(lines).toEqual([
        "__Visa__:",
        "Contacted both Priya and the law firm about premium processing.",
        "__Kitchen\\_App__:",
        "Downloads open correctly.",
        "Numbers are clean.",
      ]);
    });

    test("escapes marker characters, joins line breaks and strips bullets", () => {
      const lines = summaryLines(groups.slice(0, 1), {
        groups: [{ id: 0, lines: ["- Fixed **two**\n things in my_file", "  ", 7] }],
      });
      expect(lines).toEqual(["__Visa__:", "Fixed \\*\\*two\\*\\* things in my\\_file"]);
    });

    test("a group the model skipped or left empty keeps its task names", () => {
      expect(summaryLines(groups, { groups: [{ id: 1, lines: [] }] })).toEqual([
        "__Visa__:",
        "Reach out to Priya",
        "Reach out to the law firm",
        "__Kitchen\\_App__:",
        "Fix snake\\_case export",
      ]);
      expect(summaryLines(groups.slice(0, 1), null)).toEqual([
        "__Visa__:",
        "Reach out to Priya",
        "Reach out to the law firm",
      ]);
    });

    test("ignores ids it never sent and repeats of an id", () => {
      const lines = summaryLines(groups.slice(0, 1), {
        groups: [
          { id: 5, lines: ["Made up"] },
          { id: 0, lines: ["First answer."] },
          { id: 0, lines: ["Second answer."] },
        ],
      });
      expect(lines).toEqual(["__Visa__:", "First answer."]);
    });

    test("caps a group at four lines and a line at 400 characters", () => {
      const lines = summaryLines(groups.slice(0, 1), {
        groups: [{ id: 0, lines: [...Array(9).fill("One."), "x"] }],
      });
      expect(lines).toHaveLength(5);
      const [, long] = summaryLines(groups.slice(0, 1), {
        groups: [{ id: 0, lines: ["y".repeat(900)] }],
      });
      expect(long).toHaveLength(400);
      expect(long.endsWith("…")).toBe(true);
    });
  });
});

describe("POST /journal/:date/summary", () => {
  const savedKey = process.env.GEMINI_API_KEY;
  const savedRetry = { attempts: retry.attempts, delaysMs: retry.delaysMs };
  let home;
  let project;

  async function makeHeader(name) {
    return (await request(app).post("/headers").send({ name }).expect(201)).body._id;
  }

  async function makeTask(headerId, name, notes = "") {
    const res = await request(app).post("/tasks").send({ headerId, name, notes }).expect(201);
    return res.body._id;
  }

  async function tick(id, journalDate = DATE) {
    return request(app).put(`/tasks/${id}`).send({ done: true, journalDate }).expect(200);
  }

  const getPage = async (date = DATE) => (await request(app).get(`/journal/${date}`)).body;

  beforeAll(async () => {
    await connectDB();
  });

  beforeEach(async () => {
    const db = await getDatabase();
    await Promise.all(
      ["JournalPages-Test", "Headers-Test", "Tasks-Test", "TaskArchive-Test"].map((c) =>
        db.collection(c).deleteMany({}),
      ),
    );
    home = await makeHeader("Home");
    project = await makeHeader("Kitchen Organizer");
    mockCreate.mockReset();
    process.env.GEMINI_API_KEY = "test-key";
    retry.delaysMs = [0, 0];
    retry.attempts = savedRetry.attempts;
  });

  afterAll(() => {
    Object.assign(retry, savedRetry);
    if (savedKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = savedKey;
  });

  test("files a summary grouped by header and empties the tray", async () => {
    const a = await makeTask(project, "INV-56: Export CSV breaks names with a quote mark", "**What was seen:** broken rows");
    const b = await makeTask(home, "Call the bank");
    const c = await makeTask(project, "INV-59: Export shows messy numbers");
    await tick(a);
    await tick(b);
    await tick(c);
    await request(app).put(`/journal/${DATE}`).send({ shortTasks: ["Groceries"], notes: "Long day" });
    mockCreate.mockResolvedValue(
      answer([
        { id: 0, lines: ["Spreadsheet downloads now open correctly, with clean numbers."] },
        { id: 1, lines: ["Called the bank."] },
      ]),
    );

    const res = await request(app).post(`/journal/${DATE}/summary`).expect(200);

    const lines = [
      "__Kitchen Organizer__:",
      "Spreadsheet downloads now open correctly, with clean numbers.",
      "__Home__:",
      "Called the bank.",
    ];
    expect(res.body.lines).toEqual(lines);
    expect(res.body.page.shortTasks).toEqual(["Groceries", ...lines]);
    expect(res.body.page.unsorted).toEqual([]);
    expect(res.body.page.notes).toBe("Long day");
    // Stored, not just returned — and the tasks stay captured for the day.
    const page = await getPage();
    expect(page.shortTasks).toEqual(["Groceries", ...lines]);
    expect(page.unsorted).toEqual([]);
    expect(page.capturedTaskIds).toEqual([a, b, c]);
  });

  test("sends the model each group's task names and notes, with a JSON schema", async () => {
    const a = await makeTask(project, "Fix snake_case export", "**Seen:** a __bad__ row");
    const b = await makeTask(home, "Call the bank");
    await tick(a);
    await tick(b);
    mockCreate.mockResolvedValue(answer([{ id: 0, lines: ["Fixed."] }, { id: 1, lines: ["Called."] }]));

    await request(app).post(`/journal/${DATE}/summary`).expect(200);

    expect(mockCreate).toHaveBeenCalledTimes(1);
    const sent = mockCreate.mock.calls[0][0];
    expect(JSON.parse(sent.input)).toEqual({
      groups: [
        {
          id: 0,
          name: "Kitchen Organizer",
          maxLines: 1,
          tasks: [{ name: "Fix snake_case export", notes: "Seen: a bad row" }],
        },
        { id: 1, name: "Home", maxLines: 1, tasks: [{ name: "Call the bank" }] },
      ],
    });
    expect(sent.response_format.mime_type).toBe("application/json");
    expect(sent.response_format.schema.required).toEqual(["groups"]);
    expect(sent.system_instruction).toMatch(/no technical or professional background/);
    // Written by the insight report's model (GEMINI_MODEL), with its defaults.
    expect(sent.model).toBe(insightModel());
    expect(sent.generation_config).toBeUndefined();
  });

  test("habits are never summarised — they are not in the tray", async () => {
    const oneStep = await makeHeader("One Step At A Time");
    await tick(await makeTask(oneStep, "Morning walk"));
    const repeating = (
      await request(app)
        .post("/tasks")
        .send({ headerId: home, name: "Water plants", ecd: { type: "day_of_week", value: ["Wed"] } })
        .expect(201)
    ).body._id;
    await tick(repeating);
    await tick(await makeTask(home, "Call the bank"));
    mockCreate.mockResolvedValue(answer([{ id: 0, lines: ["Called the bank."] }]));

    const res = await request(app).post(`/journal/${DATE}/summary`).expect(200);

    expect(JSON.parse(mockCreate.mock.calls[0][0].input).groups).toEqual([
      { id: 0, name: "Home", maxLines: 1, tasks: [{ name: "Call the bank" }] },
    ]);
    expect(res.body.page.habits).toEqual(["Morning walk", "Water plants"]);
    expect(res.body.page.shortTasks).toEqual(["__Home__:", "Called the bank."]);
  });

  test("a group the model leaves out keeps its task names, so nothing done is lost", async () => {
    await tick(await makeTask(project, "Fix export"));
    await tick(await makeTask(home, "Call the bank"));
    await tick(await makeTask(home, "Pay rent"));
    mockCreate.mockResolvedValue(answer([{ id: 0, lines: ["Downloads work again."] }]));

    const res = await request(app).post(`/journal/${DATE}/summary`).expect(200);

    expect(res.body.page.shortTasks).toEqual([
      "__Kitchen Organizer__:",
      "Downloads work again.",
      "__Home__:",
      "Call the bank",
      "Pay rent",
    ]);
    expect(res.body.page.unsorted).toEqual([]);
  });

  test("a task ticked while the model is writing stays in the tray", async () => {
    await tick(await makeTask(home, "Call the bank"));
    const late = await makeTask(home, "Pay rent");
    mockCreate.mockImplementation(async () => {
      await tick(late);
      return answer([{ id: 0, lines: ["Called the bank."] }]);
    });

    const res = await request(app).post(`/journal/${DATE}/summary`).expect(200);

    expect(res.body.page.shortTasks).toEqual(["__Home__:", "Called the bank."]);
    expect(res.body.page.unsorted.map((e) => e.taskId)).toEqual([late]);
  });

  describe("tray entries captured before the header was stored", () => {
    /** Rewrite the stored tray to the old `{ taskId, text }` shape. */
    async function stripHeaders() {
      const db = await getDatabase();
      const pages = db.collection("JournalPages-Test");
      const page = await pages.findOne({ date: DATE });
      await pages.updateOne(
        { date: DATE },
        { $set: { unsorted: page.unsorted.map(({ taskId, text }) => ({ taskId, text })) } },
      );
    }

    test("looks the header up from the live task", async () => {
      await tick(await makeTask(project, "Fix export", "Rows were broken"));
      await stripHeaders();
      mockCreate.mockResolvedValue(answer([{ id: 0, lines: ["Downloads work again."] }]));

      const res = await request(app).post(`/journal/${DATE}/summary`).expect(200);

      expect(JSON.parse(mockCreate.mock.calls[0][0].input).groups).toEqual([
        {
          id: 0,
          name: "Kitchen Organizer",
          maxLines: 1,
          tasks: [{ name: "Fix export", notes: "Rows were broken" }],
        },
      ]);
      expect(res.body.lines[0]).toBe("__Kitchen Organizer__:");
    });

    test("falls back to the archive once the task is gone, then to Other", async () => {
      const archived = await makeTask(project, "Fix export");
      const lost = await makeTask(home, "Mystery chore");
      await tick(archived);
      await tick(lost);
      await stripHeaders();
      const db = await getDatabase();
      await db.collection("Tasks-Test").deleteMany({});
      await db.collection("TaskArchive-Test").insertOne({
        type: "task_completed",
        taskId: archived,
        taskName: "Fix export",
        headerName: "Kitchen Organizer",
        at: new Date(),
      });
      mockCreate.mockResolvedValue(answer([{ id: 0, lines: ["Downloads work again."] }, { id: 1, lines: ["Did a chore."] }]));

      const res = await request(app).post(`/journal/${DATE}/summary`).expect(200);

      expect(res.body.lines).toEqual([
        "__Kitchen Organizer__:",
        "Downloads work again.",
        "__Other__:",
        "Did a chore.",
      ]);
    });
  });

  test("400 when no done tasks are waiting, without calling the model", async () => {
    const blank = await request(app).post(`/journal/${DATE}/summary`).expect(400);
    expect(blank.body.error).toMatch(/No done tasks are waiting/);

    await request(app).put(`/journal/${DATE}`).send({ shortTasks: ["Groceries"] });
    await request(app).post(`/journal/${DATE}/summary`).expect(400);
    expect(mockCreate).not.toHaveBeenCalled();
    expect((await getPage()).shortTasks).toEqual(["Groceries"]);
  });

  test("rejects an invalid date", async () => {
    const res = await request(app).post("/journal/2026-02-30/summary").expect(400);
    expect(res.body.error).toMatch(/valid YYYY-MM-DD/);
  });

  test("503 without GEMINI_API_KEY, and the tray is left alone", async () => {
    const id = await makeTask(home, "Call the bank");
    await tick(id);
    delete process.env.GEMINI_API_KEY;

    const res = await request(app).post(`/journal/${DATE}/summary`).expect(503);

    expect(res.body.error).toMatch(/GEMINI_API_KEY/);
    expect(mockCreate).not.toHaveBeenCalled();
    expect((await getPage()).unsorted.map((e) => e.taskId)).toEqual([id]);
  });

  test("a busy model is retried, and the summary still lands", async () => {
    await tick(await makeTask(home, "Call the bank"));
    const quiet = jest.spyOn(console, "error").mockImplementation(() => {});
    const overloaded = Object.assign(new Error("high demand"), { status: 503 });
    mockCreate
      .mockRejectedValueOnce(overloaded)
      // What @google/genai 2.17 throws when its own retry breaks
      .mockRejectedValueOnce(new Error("Unexpected HTTP client error: TypeError: unusable"))
      .mockResolvedValue(answer([{ id: 0, lines: ["Called the bank."] }]));

    const res = await request(app).post(`/journal/${DATE}/summary`).expect(200);
    quiet.mockRestore();

    expect(mockCreate).toHaveBeenCalledTimes(3);
    expect(res.body.page.shortTasks).toEqual(["__Home__:", "Called the bank."]);
  });

  test("an attempt that never answers is given up on, and the next one is used", async () => {
    await tick(await makeTask(home, "Call the bank"));
    const quiet = jest.spyOn(console, "error").mockImplementation(() => {});
    retry.attempts = [{ timeoutMs: 40 }, { timeoutMs: 5000 }];
    let aborted = false;
    mockCreate
      .mockImplementationOnce(
        (request, options) =>
          new Promise(() => {
            options.fetchOptions.signal.addEventListener("abort", () => (aborted = true));
          }),
      )
      .mockResolvedValue(answer([{ id: 0, lines: ["Called the bank."] }]));

    const res = await request(app).post(`/journal/${DATE}/summary`).expect(200);
    quiet.mockRestore();

    expect(mockCreate).toHaveBeenCalledTimes(2);
    expect(aborted).toBe(true);
    expect(res.body.page.shortTasks).toEqual(["__Home__:", "Called the bank."]);
  });

  test("503 when the model stays busy, and the tray is left alone", async () => {
    const id = await makeTask(home, "Call the bank");
    await tick(id);
    const quiet = jest.spyOn(console, "error").mockImplementation(() => {});
    mockCreate.mockRejectedValue(Object.assign(new Error("rate limited"), { status: 429 }));

    const res = await request(app).post(`/journal/${DATE}/summary`).expect(503);
    quiet.mockRestore();

    expect(res.body.error).toMatch(/busy right now — nothing was changed/);
    expect(mockCreate).toHaveBeenCalledTimes(3);
    const page = await getPage();
    expect(page.unsorted.map((e) => e.taskId)).toEqual([id]);
    expect(page.shortTasks).toEqual([]);
  });

  test("an answer with no text counts as a failed attempt, not an empty summary", async () => {
    await tick(await makeTask(home, "Call the bank"));
    const quiet = jest.spyOn(console, "error").mockImplementation(() => {});
    mockCreate.mockResolvedValue({ id: "interaction-9", output_text: "" });

    await request(app).post(`/journal/${DATE}/summary`).expect(503);
    quiet.mockRestore();

    expect(mockCreate).toHaveBeenCalledTimes(3);
    expect((await getPage()).unsorted).toHaveLength(1);
  });

  test("a request the model rejects answers 500 at once, with no retry", async () => {
    const id = await makeTask(home, "Call the bank");
    await tick(id);
    const quiet = jest.spyOn(console, "error").mockImplementation(() => {});
    mockCreate.mockRejectedValue(Object.assign(new Error("API key not valid"), { status: 400 }));

    const res = await request(app).post(`/journal/${DATE}/summary`).expect(500);
    quiet.mockRestore();

    expect(res.body).toEqual({ error: "Failed to summarise done tasks", message: "API key not valid" });
    expect(mockCreate).toHaveBeenCalledTimes(1);
    const page = await getPage();
    expect(page.unsorted.map((e) => e.taskId)).toEqual([id]);
    expect(page.shortTasks).toEqual([]);
  });
});
