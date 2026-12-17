const request = require("supertest");
const app = require("../src/server");
const { connectDB, getDatabase } = require("../src/config/db");

async function clearCollection() {
  const db = await getDatabase();
  await db.collection("JournalPages-Test").deleteMany({});
}

async function countPages(query = {}) {
  const db = await getDatabase();
  return db.collection("JournalPages-Test").countDocuments(query);
}

describe("Journal pages", () => {
  beforeAll(async () => {
    await connectDB();
  });

  beforeEach(async () => {
    await clearCollection();
  });

  describe("GET /journal/:date", () => {
    test("returns a blank page for a day nothing was written on", async () => {
      const res = await request(app).get("/journal/2026-12-04").expect(200);
      expect(res.body).toEqual({
        _id: null,
        date: "2026-12-04",
        habits: [],
        shortTasks: [],
        longTasks: [],
        notes: "",
        unsorted: [],
        capturedTaskIds: [],
        createdAt: null,
        updatedAt: null,
      });
      expect(await countPages()).toBe(0);
    });

    test("returns the stored page", async () => {
      await request(app)
        .put("/journal/2026-12-04")
        .send({ habits: ["**Dhun** - 100ct"] })
        .expect(200);
      const res = await request(app).get("/journal/2026-12-04").expect(200);
      expect(res.body._id).toBeTruthy();
      expect(res.body.habits).toEqual(["**Dhun** - 100ct"]);
    });

    test.each(["2026-13-01", "2026-02-30", "04-12-2026", "today"])(
      "rejects invalid date %s",
      async (date) => {
        const res = await request(app).get(`/journal/${date}`).expect(400);
        expect(res.body.error).toMatch(/valid YYYY-MM-DD/);
      },
    );
  });

  describe("PUT /journal/:date", () => {
    test("creates a page with all four sections", async () => {
      const body = {
        habits: ["**Dhun** - 100ct", "Walk"],
        shortTasks: ["Call the bank"],
        longTasks: ["__Tax__ documents"],
        notes: "Quiet day.\n~~Gym~~ tomorrow.",
      };
      const res = await request(app).put("/journal/2026-12-04").send(body).expect(200);
      expect(res.body).toMatchObject({ date: "2026-12-04", ...body });
      expect(res.body._id).toBeTruthy();
      expect(res.body.createdAt).toBeTruthy();
      expect(res.body.updatedAt).toBeTruthy();
      expect(await countPages({ date: "2026-12-04" })).toBe(1);
    });

    test("only changes the fields sent", async () => {
      await request(app)
        .put("/journal/2026-12-04")
        .send({ habits: ["Walk"], notes: "Keep me" })
        .expect(200);
      const res = await request(app)
        .put("/journal/2026-12-04")
        .send({ shortTasks: ["Groceries"] })
        .expect(200);
      expect(res.body.habits).toEqual(["Walk"]);
      expect(res.body.notes).toBe("Keep me");
      expect(res.body.shortTasks).toEqual(["Groceries"]);
      expect(res.body.longTasks).toEqual([]);
    });

    test("a partial first save starts the other sections blank", async () => {
      const res = await request(app)
        .put("/journal/2026-12-04")
        .send({ notes: "Only notes" })
        .expect(200);
      expect(res.body.habits).toEqual([]);
      expect(res.body.shortTasks).toEqual([]);
      expect(res.body.longTasks).toEqual([]);
    });

    test("keeps one document per day across saves", async () => {
      await request(app).put("/journal/2026-12-04").send({ habits: ["A"] });
      await request(app).put("/journal/2026-12-04").send({ habits: ["A", "B"] });
      expect(await countPages({ date: "2026-12-04" })).toBe(1);
    });

    test("pages for different days are independent (nothing carries over)", async () => {
      await request(app).put("/journal/2026-12-03").send({ habits: ["Walk"], longTasks: ["Tax"] });
      const res = await request(app).get("/journal/2026-12-04").expect(200);
      expect(res.body._id).toBeNull();
      expect(res.body.habits).toEqual([]);
      expect(res.body.longTasks).toEqual([]);
    });

    test("trims lines, joins newlines and drops blank lines", async () => {
      const res = await request(app)
        .put("/journal/2026-12-04")
        .send({ habits: ["  Walk  ", "", "   ", "Line\nbreak"] })
        .expect(200);
      expect(res.body.habits).toEqual(["Walk", "Line break"]);
    });

    test("normalises CRLF and trims trailing space in notes", async () => {
      const res = await request(app)
        .put("/journal/2026-12-04")
        .send({ notes: "One\r\nTwo\n\n  " })
        .expect(200);
      expect(res.body.notes).toBe("One\nTwo");
    });

    test("stores formatting markers verbatim", async () => {
      const line = "**b** __u__ ~~s~~ \\*literal\\*";
      const res = await request(app).put("/journal/2026-12-04").send({ shortTasks: [line] }).expect(200);
      expect(res.body.shortTasks).toEqual([line]);
    });

    test("deletes the page when it is saved empty", async () => {
      await request(app).put("/journal/2026-12-04").send({ habits: ["Walk"] }).expect(200);
      const res = await request(app)
        .put("/journal/2026-12-04")
        .send({ habits: [], shortTasks: [], longTasks: [], notes: "" })
        .expect(200);
      expect(res.body._id).toBeNull();
      expect(await countPages()).toBe(0);
    });

    test("saving only blank content for a new day stores nothing", async () => {
      const res = await request(app)
        .put("/journal/2026-12-04")
        .send({ habits: ["  "], notes: "   " })
        .expect(200);
      expect(res.body._id).toBeNull();
      expect(await countPages()).toBe(0);
    });

    test("an empty body on an existing page returns it unchanged", async () => {
      const first = await request(app).put("/journal/2026-12-04").send({ habits: ["Walk"] });
      const res = await request(app).put("/journal/2026-12-04").send({}).expect(200);
      expect(res.body.updatedAt).toBe(first.body.updatedAt);
    });

    test.each([
      [{ habits: "Walk" }, /habits must be an array of strings/],
      [{ shortTasks: [1] }, /shortTasks must be an array of strings/],
      [{ longTasks: [null] }, /longTasks must be an array of strings/],
      [{ notes: 5 }, /notes must be a string/],
      [{ habits: ["x".repeat(2001)] }, /at most 2000 characters/],
      [{ habits: Array(201).fill("x") }, /at most 200 lines/],
      [{ notes: "x".repeat(20001) }, /at most 20000 characters/],
    ])("rejects %j", async (body, message) => {
      const res = await request(app).put("/journal/2026-12-04").send(body).expect(400);
      expect(res.body.error).toMatch(message);
      expect(await countPages()).toBe(0);
    });

    test("rejects an invalid date", async () => {
      await request(app).put("/journal/2026-02-30").send({ habits: ["x"] }).expect(400);
    });
  });

  describe("GET /journal", () => {
    beforeEach(async () => {
      for (const date of ["2026-11-30", "2026-12-02", "2026-12-01", "2027-01-01"]) {
        await request(app).put(`/journal/${date}`).send({ notes: date });
      }
    });

    test("lists every page oldest first", async () => {
      const res = await request(app).get("/journal").expect(200);
      expect(res.body.map((p) => p.date)).toEqual([
        "2026-11-30",
        "2026-12-01",
        "2026-12-02",
        "2027-01-01",
      ]);
    });

    test("filters by an inclusive from/to range", async () => {
      const res = await request(app)
        .get("/journal?from=2026-12-01&to=2026-12-31")
        .expect(200);
      expect(res.body.map((p) => p.date)).toEqual(["2026-12-01", "2026-12-02"]);
    });

    test("accepts a single bound", async () => {
      const res = await request(app).get("/journal?from=2026-12-02").expect(200);
      expect(res.body.map((p) => p.date)).toEqual(["2026-12-02", "2027-01-01"]);
    });

    test("rejects an invalid bound", async () => {
      const res = await request(app).get("/journal?from=2026-1-1").expect(400);
      expect(res.body.error).toMatch(/from must be a valid/);
    });
  });

  describe("DELETE /journal/:date", () => {
    test("deletes a stored page", async () => {
      await request(app).put("/journal/2026-12-04").send({ habits: ["Walk"] });
      const res = await request(app).delete("/journal/2026-12-04").expect(200);
      expect(res.body).toEqual({ deleted: "2026-12-04" });
      expect(await countPages()).toBe(0);
    });

    test("returns 404 when no page is stored", async () => {
      await request(app).delete("/journal/2026-12-04").expect(404);
    });

    test("rejects an invalid date (DELETE)", async () => {
      await request(app).delete("/journal/nope").expect(400);
    });
  });
});

describe("Journal capture of done tasks", () => {
  let headerId;

  async function makeTask(name, ecd = null, header = headerId) {
    const res = await request(app).post("/tasks").send({ headerId: header, name, ecd }).expect(201);
    return res.body._id;
  }

  async function tick(id, journalDate = "2026-12-04", done = true) {
    return request(app).put(`/tasks/${id}`).send({ done, journalDate }).expect(200);
  }

  beforeAll(async () => {
    await connectDB();
  });

  beforeEach(async () => {
    const db = await getDatabase();
    await db.collection("JournalPages-Test").deleteMany({});
    await db.collection("Headers-Test").deleteMany({});
    await db.collection("Tasks-Test").deleteMany({});
    const res = await request(app).post("/headers").send({ name: "Home" }).expect(201);
    headerId = res.body._id;
  });

  test("a repeating task ticked done becomes a habit line", async () => {
    const id = await makeTask("Dhun - 100ct", { type: "day_of_week", value: ["Mon", "Fri"] });
    await tick(id);
    const page = (await request(app).get("/journal/2026-12-04")).body;
    expect(page.habits).toEqual(["Dhun - 100ct"]);
    expect(page.unsorted).toEqual([]);
    expect(page.capturedTaskIds).toEqual([id]);
  });

  test.each([
    ["day_of_month", [1, 15]],
    ["day_of_year", "4/12/2026"],
  ])("a %s task is a habit too", async (type, value) => {
    const id = await makeTask("Repeat", { type, value });
    await tick(id);
    expect((await request(app).get("/journal/2026-12-04")).body.habits).toEqual(["Repeat"]);
  });

  test("a task under One Step At A Time is a habit", async () => {
    const h = await request(app).post("/headers").send({ name: "One Step At A Time" }).expect(201);
    const id = await makeTask("Wake up at 6", null, h.body._id);
    await tick(id);
    expect((await request(app).get("/journal/2026-12-04")).body.habits).toEqual(["Wake up at 6"]);
  });

  test("a one-time task waits in the unsorted tray", async () => {
    const id = await makeTask("Call the bank", { type: "date", value: "2026-12-04" });
    const undated = await makeTask("Fix tap");
    await tick(id);
    await tick(undated);
    const page = (await request(app).get("/journal/2026-12-04")).body;
    expect(page.unsorted).toEqual([
      { taskId: id, text: "Call the bank", header: "Home", notes: "" },
      { taskId: undated, text: "Fix tap", header: "Home", notes: "" },
    ]);
    expect(page.shortTasks).toEqual([]);
    expect(page.habits).toEqual([]);
  });

  test("a tray entry remembers the header it was done under and the task's notes", async () => {
    const project = await request(app).post("/headers").send({ name: "Kitchen Organizer" }).expect(201);
    const res = await request(app)
      .post("/tasks")
      .send({ headerId: project.body._id, name: "Fix export", notes: "**Seen:** broken rows" })
      .expect(201);
    await tick(res.body._id);
    const long = await request(app)
      .post("/tasks")
      .send({ headerId: headerId, name: "Long one", notes: "n".repeat(2500) })
      .expect(201);
    await tick(long.body._id);
    const page = (await request(app).get("/journal/2026-12-04")).body;
    expect(page.unsorted[0]).toEqual({
      taskId: res.body._id,
      text: "Fix export",
      header: "Kitchen Organizer",
      notes: "**Seen:** broken rows",
    });
    // Notes are context for the AI summary, not a copy of the task: capped.
    expect(page.unsorted[1].header).toBe("Home");
    expect(page.unsorted[1].notes).toHaveLength(2000);
  });

  test("capture goes onto the page for the journalDate sent", async () => {
    const id = await makeTask("Walk", { type: "day_of_week", value: ["Sun"] });
    await tick(id, "2026-11-30");
    expect((await request(app).get("/journal/2026-11-30")).body.habits).toEqual(["Walk"]);
    expect((await request(app).get("/journal/2026-12-04")).body._id).toBeNull();
  });

  test("appends to a page that already has writing", async () => {
    await request(app).put("/journal/2026-12-04").send({ habits: ["Read"], notes: "Hi" });
    const id = await makeTask("Walk", { type: "day_of_week", value: ["Sun"] });
    await tick(id);
    const page = (await request(app).get("/journal/2026-12-04")).body;
    expect(page.habits).toEqual(["Read", "Walk"]);
    expect(page.notes).toBe("Hi");
  });

  test("un-ticking leaves the line, re-ticking does not add it twice", async () => {
    const id = await makeTask("Walk", { type: "day_of_week", value: ["Sun"] });
    await tick(id);
    await tick(id, "2026-12-04", false);
    await tick(id);
    expect((await request(app).get("/journal/2026-12-04")).body.habits).toEqual(["Walk"]);
  });

  test("a save from the client does not wipe the tray", async () => {
    const id = await makeTask("Call the bank");
    await tick(id);
    const res = await request(app)
      .put("/journal/2026-12-04")
      .send({ habits: [], shortTasks: [], longTasks: [], notes: "" })
      .expect(200);
    expect(res.body.unsorted).toEqual([{ taskId: id, text: "Call the bank", header: "Home", notes: "" }]);
  });

  test("escapes formatting characters in task names", async () => {
    const id = await makeTask("snake_case *2* ~x~ a\\b", { type: "day_of_week", value: ["Sun"] });
    await tick(id);
    expect((await request(app).get("/journal/2026-12-04")).body.habits).toEqual([
      "snake\\_case \\*2\\* \\~x\\~ a\\\\b",
    ]);
  });

  test("updates that don't mark a task done capture nothing", async () => {
    const id = await makeTask("Walk");
    await request(app).put(`/tasks/${id}`).send({ name: "Walk far", journalDate: "2026-12-04" }).expect(200);
    expect((await request(app).get("/journal/2026-12-04")).body._id).toBeNull();
  });

  test("without a journalDate the page for today in JOURNAL_TIMEZONE is used", async () => {
    const JournalPage = require("../src/models/JournalPage");
    const id = await makeTask("Walk", { type: "day_of_week", value: ["Sun"] });
    await request(app).put(`/tasks/${id}`).send({ done: true }).expect(200);
    const today = JournalPage.todayIn();
    expect(today).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect((await request(app).get(`/journal/${today}`)).body.habits).toEqual(["Walk"]);
  });

  test("rejects a malformed journalDate", async () => {
    const id = await makeTask("Walk");
    const res = await request(app).put(`/tasks/${id}`).send({ done: true, journalDate: "4/12" }).expect(400);
    expect(res.body.error).toMatch(/journalDate/);
  });

  test("journalDate is never stored on the task", async () => {
    const id = await makeTask("Walk");
    const res = await tick(id);
    expect(res.body).not.toHaveProperty("journalDate");
  });

  describe("POST /journal/:date/sort", () => {
    let taskId;
    beforeEach(async () => {
      taskId = await makeTask("Call the bank");
      await tick(taskId);
    });

    test.each([
      ["shortTasks", "shortTasks"],
      ["longTasks", "longTasks"],
    ])("files a task under %s", async (to, field) => {
      const res = await request(app).post("/journal/2026-12-04/sort").send({ taskId, to }).expect(200);
      expect(res.body[field]).toEqual(["Call the bank"]);
      expect(res.body.unsorted).toEqual([]);
    });

    test("appends after lines already written", async () => {
      await request(app).put("/journal/2026-12-04").send({ shortTasks: ["Groceries"] });
      const res = await request(app)
        .post("/journal/2026-12-04/sort")
        .send({ taskId, to: "shortTasks" })
        .expect(200);
      expect(res.body.shortTasks).toEqual(["Groceries", "Call the bank"]);
    });

    test("skip drops it, and deletes a page left empty", async () => {
      const res = await request(app).post("/journal/2026-12-04/sort").send({ taskId, to: "skip" }).expect(200);
      expect(res.body._id).toBeNull();
      expect(await countPages()).toBe(0);
    });

    test("404 when the task isn't waiting on that day", async () => {
      await request(app).post("/journal/2026-12-04/sort").send({ taskId, to: "shortTasks" }).expect(200);
      await request(app).post("/journal/2026-12-04/sort").send({ taskId, to: "shortTasks" }).expect(404);
      await request(app).post("/journal/2026-12-05/sort").send({ taskId, to: "longTasks" }).expect(404);
    });

    test.each([
      [{ to: "shortTasks" }, /taskId/],
      [{ taskId: "x", to: "habits" }, /to must be one of/],
    ])("rejects %j", async (body, message) => {
      const res = await request(app).post("/journal/2026-12-04/sort").send(body).expect(400);
      expect(res.body.error).toMatch(message);
    });
  });
});
