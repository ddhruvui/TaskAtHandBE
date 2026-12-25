const request = require("supertest");
const app = require("../src/server");
const { connectDB, getDatabase } = require("../src/config/db");
const { foldEvents, emptySummary } = require("../src/models/ArchiveSummary");

beforeAll(connectDB);
beforeEach(async () => {
  const db = await getDatabase();
  await Promise.all(
    ["Goals-Test", "Projects-Test", "Vacations-Test", "JournalPages-Test", "Headers-Test"].map(
      (name) => db.collection(name).deleteMany({}),
    ),
  );
});

describe("Goal steps: cue and smaller days", () => {
  const create = (step) =>
    request(app).post("/goals").send({ name: "Health", steps: [{ name: "Run", ...step }] });

  test("keeps what the habit follows, and a lighter version per weekday", async () => {
    const res = await create({
      cue: " after breakfast ",
      smaller: [
        { day: "Wed", text: "20 minutes" },
        { day: "Mon", text: "Just the shoes on" },
        { day: "Wed", text: "10 minutes is enough" },
      ],
    }).expect(201);
    expect(res.body.steps[0]).toMatchObject({
      cue: "after breakfast",
      smaller: [
        { day: "Mon", text: "Just the shoes on" },
        { day: "Wed", text: "10 minutes is enough" },
      ],
    });
  });

  test("stores neither when they are blank", async () => {
    const res = await create({ cue: " ", smaller: [] }).expect(201);
    expect(res.body.steps[0]).not.toHaveProperty("cue");
    expect(res.body.steps[0]).not.toHaveProperty("smaller");
  });

  test.each([
    [{ cue: 4 }],
    [{ cue: "x".repeat(121) }],
    [{ smaller: "Wed" }],
    [{ smaller: [{ day: "Wednesday", text: "10" }] }],
    [{ smaller: [{ day: "Wed", text: " " }] }],
  ])("refuses %j", async (step) => {
    await create(step).expect(400);
  });
});

describe("Goal check-in", () => {
  test("keeps one answer a month, the latest", async () => {
    const { body: goal } = await request(app).post("/goals").send({ name: "Health" });
    const answer = (month, value) =>
      request(app).put(`/goals/${goal._id}`).send({ checkin: { month, answer: value } });
    await answer("2026-12", "not_yet").expect(200);
    await answer("2026-11", "yes").expect(200);
    const res = await answer("2026-12", "a_little").expect(200);
    expect(res.body.checkins).toEqual([
      { month: "2026-11", answer: "yes" },
      { month: "2026-12", answer: "a_little" },
    ]);
    // Changing something else leaves the answers alone
    const renamed = await request(app).put(`/goals/${goal._id}`).send({ name: "Strong" });
    expect(renamed.body.checkins).toHaveLength(2);
    await answer("2026-13", "yes").expect(400);
    await answer("2026-12", "maybe").expect(400);
  });
});

describe("Finished projects", () => {
  test("go on the shelf and can come back", async () => {
    const { body: project } = await request(app)
      .post("/projects")
      .send({ name: "Shelves", tasks: [{ name: "Buy wood", done: true }] });
    const put = (body) => request(app).put(`/projects/${project._id}`).send(body);

    const shelved = await put({ finished: true }).expect(200);
    expect(Date.parse(shelved.body.finishedAt)).not.toBeNaN();
    expect(shelved.body.tasks).toHaveLength(1);
    // Other edits don't take it off the shelf
    expect((await put({ name: "Kitchen shelves" })).body.finishedAt).toBe(shelved.body.finishedAt);
    expect((await put({ finished: false })).body.finishedAt).toBeNull();
    await put({ finished: "yes" }).expect(400);
  });
});

describe("Packing lists on a trip", () => {
  test("are kept with the trip and marked once added", async () => {
    const { body: trip } = await request(app)
      .post("/vacations")
      .send({ startDate: "2027-01-07", endDate: "2027-01-11", packLists: ["a", "b", "a"] })
      .expect(201);
    expect(trip.packLists).toEqual(["a", "b"]);

    const put = (body) => request(app).put(`/vacations/${trip._id}`).send(body);
    const packed = await put({ packed: true }).expect(200);
    expect(packed.body.packedAt).toBeTruthy();
    expect(packed.body.packLists).toEqual(["a", "b"]);
    const changed = await put({ packLists: ["c"], packed: false }).expect(200);
    expect(changed.body).toMatchObject({ packLists: ["c"], packedAt: null });
    await put({ packLists: "a" }).expect(400);
    await put({ packLists: [""] }).expect(400);
  });
});

describe("The evening part of a Journal page", () => {
  const put = (body) => request(app).put("/journal/2026-12-24").send(body);

  test("saves what worked and tomorrow's first task", async () => {
    const res = await put({
      worked: " Started before\nbreakfast ",
      tomorrow: { name: "Dhun", when: "after waking" },
    }).expect(200);
    expect(res.body).toMatchObject({
      worked: "Started before breakfast",
      tomorrow: { name: "Dhun", when: "after waking" },
      habits: [],
    });
    // A later save of the notes keeps both
    const after = await put({ notes: "Good day" }).expect(200);
    expect(after.body.tomorrow).toEqual({ name: "Dhun", when: "after waking" });
  });

  test("a page holding only the evening part is not empty, and clears", async () => {
    await put({ tomorrow: { name: "Dhun" } }).expect(200);
    expect((await request(app).get("/journal")).body).toHaveLength(1);
    const cleared = await put({ tomorrow: null }).expect(200);
    expect(cleared.body._id).toBeNull();
    expect((await request(app).get("/journal")).body).toHaveLength(0);
  });

  test.each([
    [{ worked: 3 }],
    [{ worked: "x".repeat(2001) }],
    [{ tomorrow: "Dhun" }],
    [{ tomorrow: { when: "8:00" } }],
  ])("refuses %j", async (body) => {
    await put(body).expect(400);
  });
});

describe("Monthly summaries keep why things were postponed", () => {
  test("counts each stated reason once the events are folded", () => {
    const at = "2026-10-05T10:00:00.000Z";
    const move = (reason) => ({ type: "task_rescheduled", pushedLater: true, reason, at });
    const { summary } = foldEvents(emptySummary("2026-10"), [
      move("Low energy"),
      move("Low energy"),
      move("Waiting"),
      move(null),
    ]);
    expect(summary.postponeReasons).toEqual([
      { reason: "Low energy", count: 2 },
      { reason: "Waiting", count: 1 },
    ]);
    expect(summary.reschedules.pushedLaterNoReason).toBe(1);
  });
});
