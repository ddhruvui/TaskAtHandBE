const request = require("supertest");
const app = require("../src/server");
const { connectDB, getDatabase } = require("../src/config/db");

async function clearCollection() {
  const db = await getDatabase();
  await db.collection("Events-Test").deleteMany({});
}

describe("Events CRUD", () => {
  beforeAll(async () => {
    await connectDB();
    await clearCollection();
  });

  describe("GET /events (empty)", () => {
    test("returns empty array when no events exist", async () => {
      await clearCollection();
      const res = await request(app).get("/events").expect(200);
      expect(res.body).toEqual([]);
    });
  });

  let eventId;

  describe("POST /events", () => {
    test("creates an event with a task list", async () => {
      const res = await request(app)
        .post("/events")
        .send({
          name: "Burger Night",
          tasks: ["Procure onion", "Procure bun", "Procure patty"],
        })
        .expect(201);

      expect(res.body).toHaveProperty("_id");
      expect(res.body.name).toBe("Burger Night");
      expect(res.body.tasks).toEqual([
        "Procure onion",
        "Procure bun",
        "Procure patty",
      ]);
      expect(res.body).toHaveProperty("createdAt");
      expect(res.body).toHaveProperty("updatedAt");
      eventId = res.body._id;
    });

    test("rejects missing name", async () => {
      await request(app)
        .post("/events")
        .send({ tasks: ["A"] })
        .expect(400);
    });

    test("rejects empty name", async () => {
      await request(app)
        .post("/events")
        .send({ name: "  ", tasks: ["A"] })
        .expect(400);
    });

    test("rejects missing tasks", async () => {
      await request(app)
        .post("/events")
        .send({ name: "No tasks" })
        .expect(400);
    });

    test("rejects empty tasks array", async () => {
      await request(app)
        .post("/events")
        .send({ name: "No tasks", tasks: [] })
        .expect(400);
    });

    test("rejects tasks containing empty strings", async () => {
      await request(app)
        .post("/events")
        .send({ name: "Bad tasks", tasks: ["Fine", "  "] })
        .expect(400);
    });

    test("trims whitespace from name and tasks", async () => {
      const res = await request(app)
        .post("/events")
        .send({ name: "  Trimmed  ", tasks: ["  Task A  "] })
        .expect(201);
      expect(res.body.name).toBe("Trimmed");
      expect(res.body.tasks).toEqual(["Task A"]);
    });
  });

  describe("GET /events", () => {
    test("returns all events in priority order (order added for new events)", async () => {
      const res = await request(app).get("/events").expect(200);
      expect(Array.isArray(res.body)).toBe(true);
      expect(res.body.length).toBe(2);
      expect(res.body.map((e) => e.priority)).toEqual([0, 1]);
    });
  });

  describe("PUT /events/:id", () => {
    test("updates event name", async () => {
      const res = await request(app)
        .put(`/events/${eventId}`)
        .send({ name: "Taco Night" })
        .expect(200);
      expect(res.body.name).toBe("Taco Night");
      expect(res.body.tasks).toEqual([
        "Procure onion",
        "Procure bun",
        "Procure patty",
      ]);
    });

    test("updates event tasks", async () => {
      const res = await request(app)
        .put(`/events/${eventId}`)
        .send({ tasks: ["Procure tortilla", "Procure salsa"] })
        .expect(200);
      expect(res.body.name).toBe("Taco Night");
      expect(res.body.tasks).toEqual(["Procure tortilla", "Procure salsa"]);
    });

    test("rejects empty tasks array", async () => {
      await request(app)
        .put(`/events/${eventId}`)
        .send({ tasks: [] })
        .expect(400);
    });

    test("rejects empty name", async () => {
      await request(app)
        .put(`/events/${eventId}`)
        .send({ name: "" })
        .expect(400);
    });

    test("returns 404 for unknown id", async () => {
      await request(app)
        .put("/events/507f1f77bcf86cd799439011")
        .send({ name: "Ghost" })
        .expect(404);
    });
  });

  describe("DELETE /events/:id", () => {
    test("deletes an event", async () => {
      const res = await request(app).delete(`/events/${eventId}`).expect(200);
      expect(res.body.deleted).toBe(eventId);
    });

    test("returns 404 when deleting again", async () => {
      await request(app).delete(`/events/${eventId}`).expect(404);
    });
  });
});

describe("Events ordering", () => {
  beforeAll(async () => {
    await connectDB();
  });

  beforeEach(async () => {
    await clearCollection();
  });

  async function make(names) {
    const ids = [];
    for (const name of names) {
      const res = await request(app)
        .post("/events")
        .send({ name, tasks: ["One task"] })
        .expect(201);
      ids.push(res.body._id);
    }
    return ids;
  }

  const order = async () =>
    (await request(app).get("/events").expect(200)).body.map((e) => [
      e.name,
      e.priority,
    ]);

  test("new events append at the end with contiguous priorities", async () => {
    await make(["Pizza Night", "Burger Night", "Taco Night"]);
    expect(await order()).toEqual([
      ["Pizza Night", 0],
      ["Burger Night", 1],
      ["Taco Night", 2],
    ]);
  });

  test("PUT priority moves an event and shifts the ones in between", async () => {
    const [, , taco] = await make(["Pizza Night", "Burger Night", "Taco Night"]);
    const res = await request(app)
      .put(`/events/${taco}`)
      .send({ priority: 0 })
      .expect(200);
    expect(res.body.priority).toBe(0);
    expect(await order()).toEqual([
      ["Taco Night", 0],
      ["Pizza Night", 1],
      ["Burger Night", 2],
    ]);
  });

  test("rejects an out-of-range or non-integer priority with 400", async () => {
    const [pizza] = await make(["Pizza Night", "Burger Night"]);
    const res = await request(app)
      .put(`/events/${pizza}`)
      .send({ priority: 9 })
      .expect(400);
    expect(res.body.error).toMatch(/Priority must be between 0 and 1/);
    await request(app).put(`/events/${pizza}`).send({ priority: -1 }).expect(400);
    await request(app).put(`/events/${pizza}`).send({ priority: "1" }).expect(400);
  });

  test("DELETE closes the gap", async () => {
    const [, burger] = await make(["Pizza Night", "Burger Night", "Taco Night"]);
    await request(app).delete(`/events/${burger}`).expect(200);
    expect(await order()).toEqual([
      ["Pizza Night", 0],
      ["Taco Night", 1],
    ]);
  });

  test("numbers legacy events (no priority) in name order, keeping the old look", async () => {
    const db = await getDatabase();
    await db.collection("Events-Test").insertMany([
      { name: "Taco Night", tasks: ["Shells"], createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" },
      { name: "Burger Night", tasks: ["Buns"], createdAt: "2026-02-01T00:00:00.000Z", updatedAt: "2026-02-01T00:00:00.000Z" },
    ]);
    expect(await order()).toEqual([
      ["Burger Night", 0],
      ["Taco Night", 1],
    ]);
    // A new event goes after them
    await make(["Pizza Night"]);
    expect((await order()).at(-1)).toEqual(["Pizza Night", 2]);
  });
});
