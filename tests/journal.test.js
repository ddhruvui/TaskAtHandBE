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
        achieved: [],
        notes: "",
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
    test("creates a page with all three sections", async () => {
      const body = {
        habits: ["**Dhun** - 100ct", "Walk"],
        achieved: ["Call the bank", "__Tax__ documents"],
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
        .send({ achieved: ["Groceries"] })
        .expect(200);
      expect(res.body.habits).toEqual(["Walk"]);
      expect(res.body.notes).toBe("Keep me");
      expect(res.body.achieved).toEqual(["Groceries"]);
    });

    test("a partial first save starts the other sections blank", async () => {
      const res = await request(app)
        .put("/journal/2026-12-04")
        .send({ notes: "Only notes" })
        .expect(200);
      expect(res.body.habits).toEqual([]);
      expect(res.body.achieved).toEqual([]);
    });

    test("keeps one document per day across saves", async () => {
      await request(app).put("/journal/2026-12-04").send({ habits: ["A"] });
      await request(app).put("/journal/2026-12-04").send({ habits: ["A", "B"] });
      expect(await countPages({ date: "2026-12-04" })).toBe(1);
    });

    test("pages for different days are independent (nothing carries over)", async () => {
      await request(app).put("/journal/2026-12-03").send({ habits: ["Walk"], achieved: ["Tax"] });
      const res = await request(app).get("/journal/2026-12-04").expect(200);
      expect(res.body._id).toBeNull();
      expect(res.body.habits).toEqual([]);
      expect(res.body.achieved).toEqual([]);
    });

    test("trims lines, joins newlines and drops blank lines", async () => {
      const res = await request(app)
        .put("/journal/2026-12-04")
        .send({ habits: ["  Walk  ", "", "   ", "Line\nbreak"] })
        .expect(200);
      expect(res.body.habits).toEqual(["Walk", "Line break"]);
    });

    test("keeps up to two leading tabs as a line's nesting level", async () => {
      const res = await request(app)
        .put("/journal/2026-12-04")
        .send({ achieved: ["Project", "\t Web  ", "\t\tDates", "\t\t\t\tToo deep", "\t\t  ", "\tLine\nbreak"] })
        .expect(200);
      expect(res.body.achieved).toEqual(["Project", "\tWeb", "\t\tDates", "\t\tToo deep", "\tLine break"]);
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
      const res = await request(app).put("/journal/2026-12-04").send({ achieved: [line] }).expect(200);
      expect(res.body.achieved).toEqual([line]);
    });

    test("deletes the page when it is saved empty", async () => {
      await request(app).put("/journal/2026-12-04").send({ habits: ["Walk"] }).expect(200);
      const res = await request(app)
        .put("/journal/2026-12-04")
        .send({ habits: [], achieved: [], notes: "" })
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
      [{ achieved: [1] }, /achieved must be an array of strings/],
      [{ achieved: [null] }, /achieved must be an array of strings/],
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

  describe("PUT /journal/:date with the lists as last seen (base)", () => {
    const DAY = "/journal/2026-12-04";
    const put = async (body) => (await request(app).put(DAY).send(body).expect(200)).body;

    test("keeps a line added since, in both lists", async () => {
      await put({ habits: ["Walk"], achieved: ["Groceries"] });
      // Another device, or the nightly summary
      await put({ habits: ["Walk", "Dhun"], achieved: ["Groceries", "Taxes"] });
      const page = await put({
        habits: ["Walk far"],
        achieved: ["Groceries", "Called Mum"],
        base: { habits: ["Walk"], achieved: ["Groceries"] },
      });
      expect(page.habits).toEqual(["Walk far", "Dhun"]);
      expect(page.achieved).toEqual(["Groceries", "Called Mum", "Taxes"]);
      expect(page).not.toHaveProperty("base");
    });

    test("removes a line deleted on the page", async () => {
      await put({ habits: ["Walk", "Dhun"] });
      expect((await put({ habits: ["Dhun"], base: { habits: ["Walk", "Dhun"] } })).habits).toEqual(["Dhun"]);
    });

    test("clearing the page keeps what was added since, and else deletes it", async () => {
      await put({ habits: ["Walk", "Dhun"] });
      expect((await put({ habits: [], base: { habits: ["Walk"] } })).habits).toEqual(["Dhun"]);
      expect((await put({ habits: [], base: { habits: ["Dhun"] } }))._id).toBeNull();
      expect(await countPages()).toBe(0);
    });

    test("compares lines as they are stored", async () => {
      await put({ habits: ["Walk"] });
      const page = await put({ habits: ["Walk ", "Dhun"], base: { habits: [" Walk  "] } });
      expect(page.habits).toEqual(["Walk", "Dhun"]);
    });

    test("without it, the list sent replaces the stored one", async () => {
      await put({ habits: ["Walk", "Dhun"] });
      expect((await put({ habits: ["Read"] })).habits).toEqual(["Read"]);
    });

    test("saves made at the same moment all land", async () => {
      await put({ habits: ["Walk"] });
      const names = ["A", "B", "C"];
      await Promise.all(names.map((n) => put({ habits: ["Walk", n], base: { habits: ["Walk"] } })));
      const { body } = await request(app).get(DAY).expect(200);
      expect([...body.habits].sort()).toEqual(["A", "B", "C", "Walk"]);
      expect(await countPages()).toBe(1);
    });

    test("first saves made at the same moment make one page", async () => {
      await Promise.all(["A", "B", "C"].map((n) => put({ habits: [n], base: { habits: [] } })));
      const { body } = await request(app).get(DAY).expect(200);
      expect([...body.habits].sort()).toEqual(["A", "B", "C"]);
      expect(await countPages()).toBe(1);
    });

    test.each([["a list"], [[]], [{ habits: "Walk" }], [{ achieved: [1] }]])(
      "rejects base %j",
      async (base) => {
        await request(app).put(DAY).send({ habits: ["Walk"], base }).expect(400);
      },
    );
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
    expect(page.achieved).toEqual([]);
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

  test("a one-time or undated task is not written as it is ticked", async () => {
    await request(app).put("/journal/2026-12-04").send({ achieved: ["Groceries"] });
    await tick(await makeTask("Call the bank", { type: "date", value: "2026-12-04" }));
    await tick(await makeTask("Fix tap"));
    const page = (await request(app).get("/journal/2026-12-04")).body;
    expect(page.achieved).toEqual(["Groceries"]);
    expect(page.habits).toEqual([]);
    expect(page.capturedTaskIds).toEqual([]);
  });

  test("ticking only one-time tasks creates no page", async () => {
    await tick(await makeTask("Call the bank"));
    expect((await request(app).get("/journal/2026-12-04")).body._id).toBeNull();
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

  test("a habit ticked while its page is open elsewhere survives that page's save", async () => {
    const day = "2026-12-04";
    await tick(await makeTask("Dhun", { type: "day_of_week", value: ["Fri"] }), day);
    // The open page never saw the tick
    const res = await request(app)
      .put(`/journal/${day}`)
      .send({ habits: ["Walk"], base: { habits: [] } })
      .expect(200);
    expect(res.body.habits).toEqual(["Walk", "Dhun"]);
  });

  test("un-ticking leaves the line, re-ticking does not add it twice", async () => {
    const id = await makeTask("Walk", { type: "day_of_week", value: ["Sun"] });
    await tick(id);
    await tick(id, "2026-12-04", false);
    await tick(id);
    expect((await request(app).get("/journal/2026-12-04")).body.habits).toEqual(["Walk"]);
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

  test("POST /journal/:date/sort is gone", async () => {
    await request(app).post("/journal/2026-12-04/sort").send({ taskId: "x", to: "skip" }).expect(404);
  });
});

describe("Journal pages saved before Achieved Today", () => {
  const legacy = {
    date: "2026-12-04",
    habits: ["Walk"],
    shortTasks: ["Call the bank", "\tAsk about fees"],
    longTasks: ["Tax"],
    notes: "Old page",
    unsorted: [{ taskId: "t1", text: "Fix tap" }],
    capturedTaskIds: ["t1"],
    createdAt: new Date("2026-12-04T10:00:00Z"),
    updatedAt: new Date("2026-12-04T10:00:00Z"),
  };

  async function storeLegacy(page = legacy) {
    const db = await getDatabase();
    await db.collection("JournalPages-Test").insertOne({ ...page });
  }

  async function stored() {
    const db = await getDatabase();
    return db.collection("JournalPages-Test").findOne({ date: "2026-12-04" });
  }

  beforeAll(async () => {
    await connectDB();
  });

  beforeEach(async () => {
    await clearCollection();
  });

  test("GET folds short, long and unsorted tasks into achieved", async () => {
    await storeLegacy();
    const res = await request(app).get("/journal/2026-12-04").expect(200);
    expect(res.body.achieved).toEqual(["Call the bank", "\tAsk about fees", "Tax", "Fix tap"]);
    expect(res.body.habits).toEqual(["Walk"]);
    for (const f of ["shortTasks", "longTasks", "unsorted"]) expect(res.body).not.toHaveProperty(f);
  });

  test("GET /journal lists legacy pages folded too", async () => {
    await storeLegacy();
    const res = await request(app).get("/journal").expect(200);
    expect(res.body[0].achieved).toEqual(["Call the bank", "\tAsk about fees", "Tax", "Fix tap"]);
    expect(res.body[0]).not.toHaveProperty("shortTasks");
  });

  test("a save that doesn't send achieved keeps the folded lines and drops the legacy fields", async () => {
    await storeLegacy();
    const res = await request(app).put("/journal/2026-12-04").send({ notes: "New" }).expect(200);
    expect(res.body.achieved).toEqual(["Call the bank", "\tAsk about fees", "Tax", "Fix tap"]);
    expect(res.body.notes).toBe("New");
    const doc = await stored();
    expect(doc.achieved).toEqual(["Call the bank", "\tAsk about fees", "Tax", "Fix tap"]);
    for (const f of ["shortTasks", "longTasks", "unsorted"]) expect(doc).not.toHaveProperty(f);
  });

  test("a save that sends achieved replaces it", async () => {
    await storeLegacy();
    const res = await request(app).put("/journal/2026-12-04").send({ achieved: ["Tax"] }).expect(200);
    expect(res.body.achieved).toEqual(["Tax"]);
    expect(await stored()).not.toHaveProperty("shortTasks");
  });

  test("a legacy page holding only unsorted tasks is not empty", async () => {
    await storeLegacy({ date: "2026-12-04", habits: [], shortTasks: [], longTasks: [], notes: "", unsorted: [{ taskId: "t1", text: "Fix tap" }], capturedTaskIds: ["t1"] });
    const res = await request(app).put("/journal/2026-12-04").send({ habits: [] }).expect(200);
    expect(res.body._id).toBeTruthy();
    expect(res.body.achieved).toEqual(["Fix tap"]);
  });
});
