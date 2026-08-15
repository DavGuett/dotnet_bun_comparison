/**
 * The course app itself.
 *
 * Note for the .NET reader: this file is `Program.cs`. There is no `Startup`,
 * no `IHostBuilder`, no `services.AddControllers()` — the whole application is
 * an object of routes handed to `Bun.serve`, and every handler is a plain
 * function from `Request` to `Response`.
 *
 * It is also the app the lessons talk about: the demo endpoints below are the
 * ones the interactive widgets call, so the numbers on screen are real.
 */
import { lessons, lessonById, totalQuestions } from "./content/index.ts";
import type { QuizQuestion } from "./content/types.ts";
import { loadProgress, recordAnswer, resetProgress, closeDb } from "./lib/db.ts";
import { z } from "./lib/mini-zod.ts";
import {
  CreateOrderBody,
  ListQuery,
  catalogue,
  createOrder,
  deleteOrder,
  findOrder,
  listOrders,
} from "./orders.ts";
import {
  demoQueue,
  getRun,
  handleWithCast,
  handleWithParse,
  pruneRuns,
  resetQueueDemo,
  runCancellableWork,
  runEventLoopDemo,
  runQuery,
  sampleQueries,
  type LoopVariant,
} from "./demos.ts";

const PUBLIC = `${import.meta.dir}/public`;
const startedAt = Date.now();

// ---------------------------------------------------------------------------
// Helpers — the bits ASP.NET Core would hand you for free
// ---------------------------------------------------------------------------

/** `BadRequest(ModelState)`, spelled out. */
function badRequest(fieldErrors: Record<string, string[]>) {
  return Response.json(
    { title: "One or more validation errors occurred.", status: 400, errors: fieldErrors },
    { status: 400 },
  );
}

const noContent = () => new Response(null, { status: 204 });
const notFound = () => Response.json({ status: 404, title: "Not Found" }, { status: 404 });

/** Body parsing that returns a 400 instead of throwing on malformed JSON. */
async function readJson(req: Request): Promise<{ ok: true; value: unknown } | { ok: false }> {
  try {
    return { ok: true, value: await req.json() };
  } catch {
    return { ok: false };
  }
}

/**
 * Identify the learner with a cookie. No auth, no session store — just enough
 * to keep two browsers' progress apart in the SQLite table.
 */
const COOKIE = "course_uid";

function userIdOf(req: Request): string {
  const raw = req.headers.get("cookie") ?? "";
  for (const part of raw.split(";")) {
    const [name, ...rest] = part.trim().split("=");
    if (name === COOKIE && rest.length > 0) return decodeURIComponent(rest.join("="));
  }
  return "";
}

function withUser(req: Request): { userId: string; setCookie?: string } {
  const existing = userIdOf(req);
  if (existing) return { userId: existing };
  const userId = crypto.randomUUID();
  return {
    userId,
    setCookie: `${COOKIE}=${userId}; Path=/; Max-Age=31536000; SameSite=Lax`,
  };
}

function json(data: unknown, init: ResponseInit = {}, setCookie?: string) {
  const res = Response.json(data, init);
  if (setCookie) res.headers.append("Set-Cookie", setCookie);
  return res;
}

function file(name: string, type: string) {
  return new Response(Bun.file(`${PUBLIC}/${name}`), {
    headers: { "Content-Type": type, "Cache-Control": "no-cache" },
  });
}

// ---------------------------------------------------------------------------
// The lesson payload
//
// The quiz answers are stripped before the content goes over the wire — the
// browser cannot mark its own homework. Grading happens in POST /api/progress.
// ---------------------------------------------------------------------------
type PublicQuestion = Omit<QuizQuestion, "answer" | "explain">;

const publicLessons = lessons.map((lesson) => ({
  ...lesson,
  quiz: lesson.quiz.map(({ answer: _answer, explain: _explain, ...rest }) => rest as PublicQuestion),
}));

const outline = {
  lessons: publicLessons,
  totalQuestions,
  totalMinutes: lessons.reduce((n, l) => n + l.minutes, 0),
};

// ---------------------------------------------------------------------------
// Request schemas
// ---------------------------------------------------------------------------
const AnswerBody = z.object({
  lessonId: z.string().min(1),
  questionId: z.string().min(1),
  choice: z.number().int().min(0).max(50),
});

const EventLoopBody = z.object({
  variant: z.enum(["ordering", "blocking", "sequential", "concurrent"] as const),
});

const EnqueueBody = z.object({
  name: z.string().min(1).max(40).default("job"),
  count: z.number().int().min(1).max(20).default(1),
  durationMs: z.number().int().min(0).max(5000).default(600),
  failTimes: z.number().int().min(0).max(5).default(0),
});

const ConcurrencyBody = z.object({ concurrency: z.number().int().min(1).max(8) });
const SqlBody = z.object({ sql: z.string().min(1).max(2000) });
const CancelBody = z.object({
  id: z.string().min(1).max(64),
  respectsSignal: z.number().int().min(0).max(1),
});

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------
const server = Bun.serve({
  port: Number(process.env.PORT ?? 3000),
  // `idleTimeout` matters for the SSE stream below.
  idleTimeout: 60,

  routes: {
    "/": () => file("index.html", "text/html; charset=utf-8"),
    "/styles.css": () => file("styles.css", "text/css; charset=utf-8"),
    "/app.js": () => file("app.js", "text/javascript; charset=utf-8"),

    // -- Course content ----------------------------------------------------
    "/api/lessons": (req) => {
      const { setCookie } = withUser(req);
      return json(outline, {}, setCookie);
    },

    // -- Progress ----------------------------------------------------------
    "/api/progress": {
      GET(req) {
        const { userId, setCookie } = withUser(req);
        return json({ userId, answers: loadProgress(userId) }, {}, setCookie);
      },

      async POST(req) {
        const { userId, setCookie } = withUser(req);
        const body = await readJson(req);
        if (!body.ok) return badRequest({ $: ["Body was not valid JSON."] });

        const parsed = AnswerBody.safeParse(body.value);
        if (!parsed.success) return badRequest(parsed.error.fieldErrors);

        const lesson = lessonById.get(parsed.data.lessonId);
        const question = lesson?.quiz.find((q) => q.id === parsed.data.questionId);
        if (!lesson || !question) return notFound();

        const correct = parsed.data.choice === question.answer;
        recordAnswer(userId, lesson.id, question.id, correct);

        return json(
          { correct, answer: question.answer, explain: question.explain },
          {},
          setCookie,
        );
      },

      DELETE(req) {
        const { userId, setCookie } = withUser(req);
        resetProgress(userId);
        return setCookie
          ? json({ ok: true }, {}, setCookie)
          : noContent();
      },
    },

    // -- Demo 1: the event loop -------------------------------------------
    "/api/demo/event-loop": {
      async POST(req) {
        const body = await readJson(req);
        if (!body.ok) return badRequest({ $: ["Body was not valid JSON."] });

        const parsed = EventLoopBody.safeParse(body.value);
        if (!parsed.success) return badRequest(parsed.error.fieldErrors);

        return Response.json(await runEventLoopDemo(parsed.data.variant as LoopVariant));
      },
    },

    // -- Demo 2: `as` cast vs. schema parse -------------------------------
    // Two endpoints, one payload. The only difference is the first line of
    // each handler, which is exactly the point the lesson is making.
    "/api/demo/validation/cast": {
      async POST(req) {
        const body = await readJson(req);
        if (!body.ok) return badRequest({ $: ["Body was not valid JSON."] });
        const result = handleWithCast(body.value);
        return Response.json(result, { status: result.status });
      },
    },

    "/api/demo/validation/parse": {
      async POST(req) {
        const body = await readJson(req);
        if (!body.ok) return badRequest({ $: ["Body was not valid JSON."] });
        const result = handleWithParse(body.value);
        return Response.json(result, { status: result.status });
      },
    },

    // -- Demo 3: the real CRUD controller ---------------------------------
    "/api/orders": {
      GET(req) {
        const query = ListQuery.safeParse(
          Object.fromEntries(new URL(req.url).searchParams),
        );
        if (!query.success) return badRequest(query.error.fieldErrors);
        return Response.json(listOrders(query.data.page, query.data.size));
      },

      async POST(req) {
        const body = await readJson(req);
        if (!body.ok) return badRequest({ $: ["Body was not valid JSON."] });

        const parsed = CreateOrderBody.safeParse(body.value);
        if (!parsed.success) return badRequest(parsed.error.fieldErrors);

        const created = createOrder(parsed.data);
        // `CreatedAtAction(...)` — the 201 and the Location header, by hand.
        return Response.json(created, {
          status: 201,
          headers: { Location: `/api/orders/${created.id}` },
        });
      },
    },

    "/api/orders/:id": {
      GET(req) {
        const order = findOrder(req.params.id);
        return order ? Response.json(order) : notFound();
      },

      DELETE(req) {
        return deleteOrder(req.params.id) ? noContent() : notFound();
      },
    },

    "/api/catalogue": () => Response.json(catalogue),

    // -- Demo 4: the job queue --------------------------------------------
    "/api/demo/queue/stats": () =>
      Response.json({ stats: demoQueue.stats(), events: demoQueue.recent() }),

    "/api/demo/queue/jobs": {
      async POST(req) {
        const body = await readJson(req);
        if (!body.ok) return badRequest({ $: ["Body was not valid JSON."] });

        const parsed = EnqueueBody.safeParse(body.value);
        if (!parsed.success) return badRequest(parsed.error.fieldErrors);

        const { name, count, durationMs, failTimes } = parsed.data;
        let accepted = 0;
        let rejected = 0;

        for (let i = 0; i < count; i++) {
          const suffix = count > 1 ? `-${i + 1}` : "";
          const job = demoQueue.enqueue({
            name: `${name}${suffix}-${Math.trunc(performance.now()) % 100000}`,
            durationMs,
            failTimes,
          });
          job ? accepted++ : rejected++;
        }

        return Response.json(
          { accepted, rejected, stats: demoQueue.stats() },
          { status: accepted > 0 ? 202 : 429 },
        );
      },
    },

    "/api/demo/queue/concurrency": {
      async POST(req) {
        const body = await readJson(req);
        if (!body.ok) return badRequest({ $: ["Body was not valid JSON."] });

        const parsed = ConcurrencyBody.safeParse(body.value);
        if (!parsed.success) return badRequest(parsed.error.fieldErrors);

        return Response.json({ concurrency: demoQueue.setConcurrency(parsed.data.concurrency) });
      },
    },

    "/api/demo/queue/reset": {
      POST() {
        resetQueueDemo();
        return Response.json({ stats: demoQueue.stats() });
      },
    },

    /**
     * Server-sent events: the queue pushes, the browser listens. This is a
     * `ReadableStream` returned as a `Response` — the same primitive the
     * Streams part of the Async lesson describes.
     */
    "/api/demo/queue/events": (req) => {
      const encoder = new TextEncoder();

      const stream = new ReadableStream({
        start(controller) {
          const send = (event: unknown) => {
            try {
              controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
            } catch {
              // Client vanished mid-write; the abort handler below cleans up.
            }
          };

          const unsubscribe = demoQueue.subscribe(send);
          // A comment line every 20s keeps proxies from closing the stream.
          const ping = setInterval(() => {
            try {
              controller.enqueue(encoder.encode(": ping\n\n"));
            } catch {
              /* ignore */
            }
          }, 20_000);

          // `req.signal` fires when the browser disconnects. Forgetting this
          // is the classic SSE leak: listeners pile up for every reload.
          req.signal.addEventListener("abort", () => {
            unsubscribe();
            clearInterval(ping);
            try {
              controller.close();
            } catch {
              /* already closed */
            }
          });
        },
      });

      return new Response(stream, {
        headers: {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-cache",
          Connection: "keep-alive",
        },
      });
    },

    // -- Demo 5: the SQL playground ---------------------------------------
    "/api/demo/sql/samples": () => Response.json(sampleQueries),

    "/api/demo/sql": {
      async POST(req) {
        const body = await readJson(req);
        if (!body.ok) return badRequest({ $: ["Body was not valid JSON."] });

        const parsed = SqlBody.safeParse(body.value);
        if (!parsed.success) return badRequest(parsed.error.fieldErrors);

        const result = runQuery(parsed.data.sql);
        return Response.json(result, { status: result.ok ? 200 : 400 });
      },
    },

    // -- Demo 6: cancellation ---------------------------------------------
    /**
     * Deliberately long-running. Hit "Cancel" in the UI and the browser aborts
     * the fetch, which aborts `req.signal`, which this handler passes down —
     * or doesn't, depending on the toggle. That difference is the whole lesson.
     */
    "/api/demo/cancellation": {
      async POST(req) {
        const body = await readJson(req);
        if (!body.ok) return badRequest({ $: ["Body was not valid JSON."] });

        const parsed = CancelBody.safeParse(body.value);
        if (!parsed.success) return badRequest(parsed.error.fieldErrors);

        pruneRuns();
        const run = await runCancellableWork(
          parsed.data.id,
          parsed.data.respectsSignal === 1,
          req.signal,
        );
        return Response.json(run);
      },
    },

    "/api/demo/cancellation/:id": (req) => {
      const run = getRun(req.params.id);
      return run ? Response.json(run) : notFound();
    },

    // -- Ops ---------------------------------------------------------------
    // The Production lesson's health endpoint, for real.
    "/health": () =>
      Response.json({
        status: "ok",
        uptimeSeconds: Math.round((Date.now() - startedAt) / 1000),
        rssMb: Number((process.memoryUsage.rss() / 1024 / 1024).toFixed(1)),
        bun: Bun.version,
        queue: demoQueue.stats(),
      }),
  },

  // Anything unmatched. `routes` handles the rest.
  fetch(req) {
    const { pathname } = new URL(req.url);
    if (pathname.startsWith("/api/")) return notFound();
    // Unknown page: hand back the shell so client-side routing can take over.
    return file("index.html", "text/html; charset=utf-8");
  },

  error(err) {
    console.error("Unhandled error:", err);
    return Response.json(
      { status: 500, title: "Internal Server Error", detail: err.message },
      { status: 500 },
    );
  },
});

console.log(`\n  .NET → Bun course running at ${server.url}`);
console.log(`  ${lessons.length} lessons · ${totalQuestions} quiz questions\n`);

// ---------------------------------------------------------------------------
// Graceful shutdown — `IHostApplicationLifetime.ApplicationStopping`
// ---------------------------------------------------------------------------
let shuttingDown = false;

async function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`\n  ${signal} received — draining…`);

  await server.stop(false); // stop accepting, let in-flight requests finish
  await demoQueue.stop();
  closeDb();

  console.log("  clean exit");
  process.exit(0);
}

process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));

export { server };
