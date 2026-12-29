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
const { getDatabase } = require("../src/config/db");
const { retry } = require("../src/services/daySummaryService");
const {
  calendarFrom,
  cleanSuggestion,
  MAX_TEXT_LENGTH,
} = require("../src/services/taskSuggestionService");

/** A model answer in the shape Gemini returns it. */
const answer = (value) => ({
  id: "interaction-1",
  model: "gemini-test",
  output_text: JSON.stringify(value),
});

describe("Task suggestion — unit", () => {
  test("calendarFrom labels two weeks from the given day, across a year end", () => {
    const days = calendarFrom("2026-12-29");
    expect(days).toHaveLength(14);
    expect(days.slice(0, 4)).toEqual([
      "today: Tue, Dec 29",
      "tomorrow: Wed, Dec 30",
      "Thu, Dec 31",
      "Fri, Jan 1",
    ]);
  });

  test("cleanSuggestion makes a plain one-line name and one note per line", () => {
    expect(
      cleanSuggestion({
        name: "  Call the\n**dentist**. ",
        notes: ["- Ask about the crown", "", "Phone:  555-0142", 7],
      }),
    ).toEqual({
      name: "Call the dentist",
      notes: "Ask about the crown\nPhone: 555-0142",
    });
  });

  test("cleanSuggestion drops a note that only repeats the name", () => {
    expect(cleanSuggestion({ name: "Buy milk", notes: ["buy milk"] })).toEqual({
      name: "Buy milk",
      notes: "",
    });
  });

  test("cleanSuggestion escapes text the notes markup would swallow", () => {
    const { notes } = cleanSuggestion({
      name: "Read the page",
      notes: ["https://example.com/a__b", "C:\\files"],
    });
    expect(notes).toBe("https://example.com/a\\__b\nC:\\\\files");
  });

  test("cleanSuggestion is null without a usable name", () => {
    expect(cleanSuggestion({ name: "  ", notes: ["x"] })).toBeNull();
    expect(cleanSuggestion({ notes: [] })).toBeNull();
    expect(cleanSuggestion(null)).toBeNull();
  });
});

describe("POST /tasks/suggest", () => {
  const savedKey = process.env.GEMINI_API_KEY;
  const savedDelays = retry.delaysMs;
  let errorLog;

  beforeEach(() => {
    process.env.GEMINI_API_KEY = "test-key";
    retry.delaysMs = [0, 0, 0];
    mockCreate.mockReset();
    errorLog = jest.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    errorLog.mockRestore();
    retry.delaysMs = savedDelays;
    if (savedKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = savedKey;
  });

  test("returns a name and notes, and stores nothing", async () => {
    mockCreate.mockResolvedValue(
      answer({ name: "Call the dentist", notes: ["On Wed, Dec 30", "Ask about the crown"] }),
    );
    const res = await request(app).post("/tasks/suggest").send({
      text: "  call dentist tmrw re crown ",
      headerName: "Health",
      date: "2026-12-29",
    });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      name: "Call the dentist",
      notes: "On Wed, Dec 30\nAsk about the crown",
    });

    const sent = JSON.parse(mockCreate.mock.calls[0][0].input);
    expect(sent.description).toBe("call dentist tmrw re crown");
    expect(sent.list).toBe("Health");
    expect(sent.calendar[1]).toBe("tomorrow: Wed, Dec 30");

    const db = await getDatabase();
    expect(await db.collection("Tasks-Test").countDocuments()).toBe(0);
  });

  test("headerName and date are optional", async () => {
    mockCreate.mockResolvedValue(answer({ name: "Buy milk", notes: [] }));
    const res = await request(app).post("/tasks/suggest").send({ text: "buy milk" });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ name: "Buy milk", notes: "" });
    const sent = JSON.parse(mockCreate.mock.calls[0][0].input);
    expect(sent).not.toHaveProperty("list");
    expect(sent.calendar).toHaveLength(14);
  });

  test("400 for missing, blank or overlong text and a bad date, without asking the model", async () => {
    const bad = [
      {},
      { text: "   " },
      { text: 5 },
      { text: "x".repeat(MAX_TEXT_LENGTH + 1) },
      { text: "ok", date: "tomorrow" },
      { text: "ok", date: "2026-99-99" },
      { text: "ok", headerName: 3 },
    ];
    for (const body of bad) {
      const res = await request(app).post("/tasks/suggest").send(body);
      expect(res.status).toBe(400);
      expect(res.body.error).toBeTruthy();
    }
    expect(mockCreate).not.toHaveBeenCalled();
  });

  test("503 without GEMINI_API_KEY", async () => {
    delete process.env.GEMINI_API_KEY;
    const res = await request(app).post("/tasks/suggest").send({ text: "buy milk" });
    expect(res.status).toBe(503);
    expect(res.body.error).toMatch(/GEMINI_API_KEY/);
  });

  test("a busy model hands over to the next one", async () => {
    mockCreate
      .mockRejectedValueOnce(Object.assign(new Error("high demand"), { status: 503 }))
      .mockResolvedValueOnce(answer({ name: "Buy milk", notes: [] }));
    const res = await request(app).post("/tasks/suggest").send({ text: "buy milk" });
    expect(res.status).toBe(200);
    expect(mockCreate).toHaveBeenCalledTimes(2);
  });

  test("503 when every model is busy, or the answer has no name", async () => {
    mockCreate.mockRejectedValue(Object.assign(new Error("high demand"), { status: 503 }));
    let res = await request(app).post("/tasks/suggest").send({ text: "buy milk" });
    expect(res.status).toBe(503);
    expect(res.body.error).toMatch(/busy/);

    mockCreate.mockReset();
    mockCreate.mockResolvedValue(answer({ name: "", notes: [] }));
    res = await request(app).post("/tasks/suggest").send({ text: "buy milk" });
    expect(res.status).toBe(503);
  });
});
