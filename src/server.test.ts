/**
 * End-to-end tests against a real server.
 *
 * The .NET equivalent is `WebApplicationFactory<Program>` plus a `HttpClient`.
 * Here the "factory" is importing the module — it calls `Bun.serve`, binds a
 * random port, and hands back the server object. No test host package, no
 * `IClassFixture`, no `Startup` substitution.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { unlinkSync } from "node:fs";

// Point the app at a throwaway database *before* importing it, so the real
// course.db is never touched. Static imports hoist, hence the dynamic import.
const DB_PATH = join(tmpdir(), `course-test-${crypto.randomUUID()}.db`);
process.env.DATABASE_PATH = DB_PATH;
process.env.PORT = "0"; // let the OS pick a free port

const { server } = await import("./server.ts");
const { demoQueue } = await import("./demos.ts");
const { lessons } = await import("./content/index.ts");

const url = (path: string) => new URL(path, server.url).href;

/** A fetch that carries the progress cookie, like a browser would. */
let cookie = "";
async function client(path: string, init: RequestInit = {}) {
  const res = await fetch(url(path), {
    ...init,
    headers: {
      ...(init.body ? { "Content-Type": "application/json" } : {}),
      ...(cookie ? { Cookie: cookie } : {}),
      ...init.headers,
    },
  });
  const setCookie = res.headers.get("set-cookie");
  if (setCookie) cookie = setCookie.split(";")[0]!;
  return res;
}

const postJson = (path: string, body: unknown) =>
  client(path, { method: "POST", body: JSON.stringify(body) });

afterAll(async () => {
  await server.stop(true);
  await demoQueue.stop();
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(DB_PATH + suffix);
    } catch {
      /* never existed */
    }
  }
});

describe("static shell", () => {
  test("GET / serves the app", async () => {
    const res = await client("/");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/html");
    expect(await res.text()).toContain("<title>.NET → Bun</title>");
  });

  test("an unknown page falls back to the shell, an unknown API does not", async () => {
    expect((await client("/whatever")).headers.get("content-type")).toContain("text/html");
    expect((await client("/api/whatever")).status).toBe(404);
  });
});

describe("GET /api/lessons", () => {
  test("returns every lesson", async () => {
    const body = await (await client("/api/lessons")).json();
    expect(body.lessons).toHaveLength(lessons.length);
    expect(body.totalQuestions).toBeGreaterThan(0);
  });

  test("never ships the quiz answers to the browser", async () => {
    const body = await (await client("/api/lessons")).json();
    for (const lesson of body.lessons) {
      for (const question of lesson.quiz) {
        expect(question).not.toHaveProperty("answer");
        expect(question).not.toHaveProperty("explain");
        expect(question.options.length).toBeGreaterThan(1);
      }
    }
  });
});

describe("progress", () => {
  const lesson = lessons[0]!;
  const question = lesson.quiz[0]!;
  const wrongChoice = question.answer === 0 ? 1 : 0;

  test("grading happens on the server", async () => {
    const wrong = await (
      await postJson("/api/progress", {
        lessonId: lesson.id,
        questionId: question.id,
        choice: wrongChoice,
      })
    ).json();
    expect(wrong.correct).toBe(false);
    expect(wrong.answer).toBe(question.answer);
    expect(wrong.explain).toBe(question.explain);

    const right = await (
      await postJson("/api/progress", {
        lessonId: lesson.id,
        questionId: question.id,
        choice: question.answer,
      })
    ).json();
    expect(right.correct).toBe(true);
  });

  test("the answer is persisted, and attempts accumulate", async () => {
    const body = await (await client("/api/progress")).json();
    const record = body.answers.find((a: any) => a.questionId === question.id);
    expect(record).toBeDefined();
    // Once correct, always correct — but both attempts are counted.
    expect(record.correct).toBe(true);
    expect(record.attempts).toBe(2);
  });

  test("DELETE clears it", async () => {
    expect((await client("/api/progress", { method: "DELETE" })).status).toBe(204);
    const body = await (await client("/api/progress")).json();
    expect(body.answers).toHaveLength(0);
  });

  test("rejects an unknown question with 404 and a bad body with 400", async () => {
    expect(
      (await postJson("/api/progress", { lessonId: lesson.id, questionId: "nope", choice: 0 }))
        .status,
    ).toBe(404);

    expect((await postJson("/api/progress", { lessonId: lesson.id })).status).toBe(400);

    const malformed = await client("/api/progress", { method: "POST", body: "{oops" });
    expect(malformed.status).toBe(400);
  });
});

describe("the orders controller", () => {
  let createdId = "";

  test("POST returns 201 with a Location header", async () => {
    const res = await postJson("/api/orders", {
      sku: "monitor-27",
      quantity: 3,
      customer: "initech",
    });
    expect(res.status).toBe(201);

    const order = await res.json();
    createdId = order.id;
    expect(res.headers.get("Location")).toBe(`/api/orders/${order.id}`);
    expect(order.sku).toBe("MONITOR-27"); // normalised by the service
    expect(order.total).toBeCloseTo(349 * 3, 2);
  });

  test("GET by id returns it; a missing id is 404", async () => {
    expect((await client(`/api/orders/${createdId}`)).status).toBe(200);
    expect((await client("/api/orders/ord_missing")).status).toBe(404);
  });

  test("the list is paginated", async () => {
    const page = await (await client("/api/orders?page=1&size=2")).json();
    expect(page.items).toHaveLength(2);
    expect(page.page).toBe(1);
    expect(page.total).toBeGreaterThan(2);
    expect(page.totalPages).toBe(Math.ceil(page.total / 2));
  });

  test("query strings are coerced, and defaults apply", async () => {
    const defaults = await (await client("/api/orders")).json();
    expect(defaults.size).toBe(10);

    // `page=abc` cannot be coerced — that is a 400, not a silent page 1.
    expect((await client("/api/orders?page=abc")).status).toBe(400);
  });

  test("an invalid body is rejected with per-field errors", async () => {
    const res = await postJson("/api/orders", { sku: "A", quantity: 0 });
    expect(res.status).toBe(400);

    const problem = await res.json();
    expect(Object.keys(problem.errors).sort()).toEqual(["customer", "quantity", "sku"]);
  });

  test("DELETE is 204 once and 404 after", async () => {
    expect((await client(`/api/orders/${createdId}`, { method: "DELETE" })).status).toBe(204);
    expect((await client(`/api/orders/${createdId}`, { method: "DELETE" })).status).toBe(404);
  });
});

describe("cast vs. parse", () => {
  const badBody = { quantity: 2, customer: "acme" }; // sku missing

  test("the cast endpoint blows up at runtime with a 500", async () => {
    const res = await postJson("/api/demo/validation/cast", badBody);
    expect(res.status).toBe(500);
    expect((await res.json()).error).toContain("TypeError");
  });

  test("the parse endpoint answers 400 before the logic runs", async () => {
    const res = await postJson("/api/demo/validation/parse", badBody);
    expect(res.status).toBe(400);
    expect((await res.json()).errors.sku).toBeDefined();
  });

  test("both agree on a valid payload", async () => {
    const good = { sku: "KEYBOARD-87", quantity: 2, customer: "acme" };
    const cast = await (await postJson("/api/demo/validation/cast", good)).json();
    const parsed = await (await postJson("/api/demo/validation/parse", good)).json();
    expect(cast.result).toEqual(parsed.result);
  });
});

describe("the event loop demo", () => {
  test("microtasks really do run before timers", async () => {
    const res = await postJson("/api/demo/event-loop", { variant: "ordering" });
    const order = (await res.json()).lines.map((l: any) => l.text);

    expect(order[0]).toBe("1 sync");
    expect(order.at(-1)).toBe("2 timeout"); // the timer is last, every time
    expect(order.indexOf("3 microtask")).toBeLessThan(order.indexOf("2 timeout"));
  });

  test("Promise.all beats sequential awaits", async () => {
    const [sequential, concurrent] = await Promise.all([
      postJson("/api/demo/event-loop", { variant: "sequential" }).then((r) => r.json()),
      postJson("/api/demo/event-loop", { variant: "concurrent" }).then((r) => r.json()),
    ]);
    expect(sequential.totalMs).toBeGreaterThan(340); // 3 × 120ms
    expect(concurrent.totalMs).toBeLessThan(sequential.totalMs);
  });

  test("an unknown variant is a 400", async () => {
    expect((await postJson("/api/demo/event-loop", { variant: "nope" })).status).toBe(400);
  });
});

describe("the SQL playground", () => {
  test("runs a SELECT", async () => {
    const body = await (await postJson("/api/demo/sql", { sql: "SELECT 1 AS one" })).json();
    expect(body.ok).toBe(true);
    expect(body.rows).toEqual([{ one: 1 }]);
    expect(body.columns).toEqual(["one"]);
  });

  test.each([
    "DELETE FROM orders",
    "DROP TABLE orders",
    "SELECT 1; DROP TABLE orders",
    "UPDATE orders SET total = 0",
    "PRAGMA table_info(orders)",
  ])("refuses %p", async (sql) => {
    const res = await postJson("/api/demo/sql", { sql });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toContain("read-only");

    // …and the table is still standing.
    const check = await (await postJson("/api/demo/sql", { sql: "SELECT count(*) AS n FROM orders" })).json();
    expect(check.ok).toBe(true);
    expect(check.rows[0].n).toBeGreaterThan(0);
  });

  test("a broken query returns the SQLite error, not a 500", async () => {
    const res = await postJson("/api/demo/sql", { sql: "SELECT nope FROM orders" });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toContain("no such column");
  });
});

describe("the queue demo", () => {
  test("enqueues, runs, and reports through the stats endpoint", async () => {
    await postJson("/api/demo/queue/reset", {});

    const accepted = await (
      await postJson("/api/demo/queue/jobs", {
        name: "test",
        count: 3,
        durationMs: 20,
        failTimes: 0,
      })
    ).json();
    expect(accepted.accepted).toBe(3);

    const deadline = Date.now() + 4000;
    let stats = accepted.stats;
    while (stats.completed < 3 && Date.now() < deadline) {
      await Bun.sleep(25);
      stats = (await (await client("/api/demo/queue/stats")).json()).stats;
    }
    expect(stats.completed).toBeGreaterThanOrEqual(3);
  });

  test("concurrency outside the worker pool is a 400", async () => {
    expect((await postJson("/api/demo/queue/concurrency", { concurrency: 99 })).status).toBe(400);

    const body = await (await postJson("/api/demo/queue/concurrency", { concurrency: 4 })).json();
    expect(body.concurrency).toBe(4);
    await postJson("/api/demo/queue/concurrency", { concurrency: 2 });
  });

  test("the SSE endpoint streams events as they happen", async () => {
    // Start a slow job *first*: Bun's fetch pools one connection per origin, so
    // a request issued while the stream is open would queue behind it. A browser
    // opens several connections, which is why the live demo can poll and stream
    // at the same time.
    await postJson("/api/demo/queue/jobs", { name: "sse", count: 1, durationMs: 1500 });

    const controller = new AbortController();
    const res = await fetch(url("/api/demo/queue/events"), { signal: controller.signal });
    expect(res.headers.get("content-type")).toContain("text/event-stream");

    // The job is still running, so its "succeeded" event is yet to be emitted.
    const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
    let received = "";
    while (!received.includes("succeeded")) {
      const { value, done } = await reader.read();
      if (done) break;
      received += value;
    }

    expect(received).toStartWith("data: ");
    expect(JSON.parse(received.slice("data: ".length)).type).toBe("succeeded");

    controller.abort();
  }, 10_000);
});

describe("cancellation", () => {
  test("a handler that honours the signal stops early", async () => {
    const controller = new AbortController();
    const id = `test_${crypto.randomUUID().slice(0, 8)}`;

    const request = fetch(url("/api/demo/cancellation"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id, respectsSignal: 1 }),
      signal: controller.signal,
    }).catch(() => null); // the abort rejects the fetch; that is the point

    await Bun.sleep(900); // ~2 of the 10 steps
    controller.abort();
    await request;

    // Poll the side channel to see what the server actually did after we hung up.
    const deadline = Date.now() + 5000;
    let run: any;
    do {
      await Bun.sleep(100);
      run = await (await client(`/api/demo/cancellation/${id}`)).json();
    } while (run.finishedAt === null && Date.now() < deadline);

    expect(run.stoppedEarly).toBe(true);
    expect(run.steps.length).toBeLessThan(10);
  }, 15_000);

  test("an unknown run id is a 404", async () => {
    expect((await client("/api/demo/cancellation/nope")).status).toBe(404);
  });
});

describe("ops", () => {
  test("/health reports the runtime and the queue", async () => {
    const body = await (await client("/health")).json();
    expect(body.status).toBe("ok");
    expect(body.bun).toBe(Bun.version);
    expect(body.queue.workers).toBeGreaterThan(0);
    expect(body.uptimeSeconds).toBeGreaterThanOrEqual(0);
  });
});
