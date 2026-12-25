const crypto = require("crypto");
const request = require("supertest");
const app = require("../src/server");
const { connectDB, getDatabase } = require("../src/config/db");
const imagekit = require("../src/services/imagekitService");

const ENDPOINT = "https://ik.imagekit.io/demo";
const KEYS = {
  IMAGEKIT_PUBLIC_KEY: "public_test",
  IMAGEKIT_PRIVATE_KEY: "private_test",
  IMAGEKIT_URL_ENDPOINT: `${ENDPOINT}/`,
  IMAGEKIT_FOLDER: "/TaskAtHand/",
};
const saved = Object.fromEntries(Object.keys(KEYS).map((k) => [k, process.env[k]]));
const picture = (n) => ({
  url: `${ENDPOINT}/TaskAtHand-test/p${n}.jpg`,
  fileId: `file${n}`,
});

let db;
let realFetch;
beforeAll(async () => {
  await connectDB();
  db = await getDatabase();
  realFetch = global.fetch;
});
beforeEach(async () => {
  Object.assign(process.env, KEYS);
  // No test may reach the real ImageKit
  global.fetch = jest.fn().mockResolvedValue({ ok: true, status: 204 });
  await Promise.all(
    ["Photos-Test", "Dreams-Test", "Goals-Test", "ReminderSettings-Test"].map((name) =>
      db.collection(name).deleteMany({}),
    ),
  );
});
afterAll(() => {
  global.fetch = realFetch;
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

describe("Signing uploads", () => {
  test("signs for ten minutes and never sends the private key", async () => {
    const res = await request(app).get("/photos/upload-auth").expect(200);
    const { token, expire, signature, publicKey, urlEndpoint, folder } = res.body;
    expect(signature).toBe(
      crypto.createHmac("sha1", "private_test").update(token + expire).digest("hex"),
    );
    expect(expire - Date.now() / 1000).toBeLessThanOrEqual(600);
    expect({ publicKey, urlEndpoint, folder }).toEqual({
      publicKey: "public_test",
      urlEndpoint: ENDPOINT,
      folder: "/TaskAtHand-test",
    });
    expect(res.text).not.toContain("private_test");
    expect(res.headers["cache-control"]).toBe("no-store");
  });

  test("answers 503 when ImageKit isn't set up", async () => {
    delete process.env.IMAGEKIT_PRIVATE_KEY;
    const res = await request(app).get("/photos/upload-auth").expect(503);
    expect(res.body.error).toMatch(/not configured/);
  });
});

describe("Pictures", () => {
  const add = async (n, extra = {}) =>
    (await request(app).post("/photos").send({ ...picture(n), ...extra }).expect(201)).body;

  test("adds pictures in order", async () => {
    const first = await add(1, { caption: " A garden ", width: 800, height: 600 });
    await add(2);
    expect(first).toMatchObject({ caption: "A garden", goalId: null, width: 800, priority: 0 });
    const { body } = await request(app).get("/photos").expect(200);
    expect(body.map((p) => [p.fileId, p.priority])).toEqual([["file1", 0], ["file2", 1]]);
  });

  test.each([
    [{ fileId: "x" }],
    [{ url: `${ENDPOINT}/TaskAtHand-test/a.jpg` }],
    [{ url: "https://example.com/a.jpg", fileId: "x" }],
    [{ url: `${ENDPOINT}/TaskAtHand/real.jpg`, fileId: "x" }],
    [{ ...picture(1), width: -1 }],
    [{ ...picture(1), goalId: 4 }],
  ])("refuses %j", async (body) => {
    await request(app).post("/photos").send(body).expect(400);
  });

  test("changes caption, goal and place", async () => {
    const first = await add(1);
    await add(2);
    const res = await request(app)
      .put(`/photos/${first._id}`)
      .send({ caption: "Sea", goalId: "g1", priority: 1 })
      .expect(200);
    expect(res.body).toMatchObject({ caption: "Sea", goalId: "g1", priority: 1 });
    await request(app).put(`/photos/${first._id}`).send({ priority: 5 }).expect(400);
  });

  test("deleting one closes the gap and deletes its file", async () => {
    const first = await add(1);
    await add(2);
    await request(app)
      .delete(`/photos/${first._id}`)
      .expect(200, { deleted: first._id, fileDeleted: true });
    expect(global.fetch).toHaveBeenCalledTimes(1);
    expect(global.fetch.mock.calls[0][0]).toBe("https://api.imagekit.io/v1/files/file1");
    const { body } = await request(app).get("/photos");
    expect(body.map((p) => p.priority)).toEqual([0]);
    await request(app).delete(`/photos/${first._id}`).expect(404);
  });

  test("comes off the board even when ImageKit is unreachable", async () => {
    const log = jest.spyOn(console, "error").mockImplementation(() => {});
    global.fetch.mockRejectedValue(new Error("offline"));
    const photo = await add(1);
    const res = await request(app).delete(`/photos/${photo._id}`).expect(200);
    expect(res.body.fileDeleted).toBe(false);
    expect((await request(app).get("/photos")).body).toEqual([]);
    log.mockRestore();
  });

  test("a copy of the real board can't delete the real files", async () => {
    const url = `${ENDPOINT}/TaskAtHand/real.jpg`;
    expect(await imagekit.deleteFile({ url, fileId: "real" })).toBe(false);
    expect(global.fetch).not.toHaveBeenCalled();
  });

  test("deleting a goal keeps its pictures", async () => {
    const goal = (await request(app).post("/goals").send({ name: "Home" })).body;
    await add(1, { goalId: goal._id });
    await request(app).delete(`/goals/${goal._id}`).expect(200);
    const { body } = await request(app).get("/photos");
    expect(body).toHaveLength(1);
    expect(body[0].goalId).toBeNull();
  });
});

describe("Dreams", () => {
  test("adds, renames, moves and deletes", async () => {
    const add = async (name) =>
      (await request(app).post("/dreams").send({ name }).expect(201)).body;
    const book = await add("Write a book");
    const club = await add("Supper club");
    await request(app).put(`/dreams/${club._id}`).send({ priority: 0 }).expect(200);
    await request(app).put(`/dreams/${book._id}`).send({ name: "Write a novel" }).expect(200);
    let list = (await request(app).get("/dreams").expect(200)).body;
    expect(list.map((d) => d.name)).toEqual(["Supper club", "Write a novel"]);
    await request(app).delete(`/dreams/${club._id}`).expect(200, { deleted: club._id });
    list = (await request(app).get("/dreams")).body;
    expect(list.map((d) => [d.name, d.priority])).toEqual([["Write a novel", 0]]);
  });

  test("validates", async () => {
    await request(app).post("/dreams").send({ name: " " }).expect(400);
    await request(app).delete("/dreams/507f1f77bcf86cd799439011").expect(404);
  });
});

describe("Reminders", () => {
  const defaults = {
    morning: { on: true, time: "08:30" },
    afternoon: { on: true, time: "16:00" },
    evening: { on: true, time: "20:00" },
  };

  test("starts with the defaults and changes only what is sent", async () => {
    await request(app).get("/reminders").expect(200, defaults);
    await request(app).put("/reminders").send({ evening: { time: "21:15" } }).expect(200);
    await request(app).put("/reminders").send({ evening: { on: false } }).expect(200);
    await request(app)
      .get("/reminders")
      .expect(200, { ...defaults, evening: { on: false, time: "21:15" } });
  });

  test.each([
    [{ morning: { time: "25:00" } }],
    [{ morning: { time: "8:30" } }],
    [{ morning: { on: "yes" } }],
    [{ morning: true }],
  ])("refuses %j", async (body) => {
    await request(app).put("/reminders").send(body).expect(400);
  });
});
