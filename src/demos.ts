/**
 * Server-side implementations of the interactive demos.
 *
 * Every one of these runs for real in this Bun process — the numbers the UI
 * shows are measured here, not simulated in the browser.
 */
import { z, type Infer } from "./lib/mini-zod.ts";
import { db } from "./lib/db.ts";
import { createQueue } from "./lib/queue.ts";

// ---------------------------------------------------------------------------
// 1. Event loop ordering
// ---------------------------------------------------------------------------

export type LoopVariant = "ordering" | "blocking" | "sequential" | "concurrent";

interface TraceLine {
  t: number;
  text: string;
}

/** Runs the real snippet and records the order things actually happened in. */
export async function runEventLoopDemo(variant: LoopVariant) {
  const started = performance.now();
  const lines: TraceLine[] = [];
  const put = (text: string) =>
    lines.push({ t: Number((performance.now() - started).toFixed(3)), text });

  switch (variant) {
    case "ordering": {
      await new Promise<void>((done) => {
        put("1 sync");
        setTimeout(() => {
          put("2 timeout");
          done();
        }, 0);
        queueMicrotask(() => put("3 microtask"));
        void Promise.resolve().then(() => put("4 promise"));
        void (async () => {
          put("5 async body is sync until the first await");
          await null;
          put("6 after await");
        })();
        put("7 sync end");
      });
      break;
    }

    case "blocking": {
      await new Promise<void>((done) => {
        put("timer scheduled for 0ms");
        setTimeout(() => {
          put("timer fired — look how late it is");
          done();
        }, 0);
        put("starting a 250ms synchronous loop");
        const until = performance.now() + 250;
        // A deliberate CPU burn: nothing else in the process can run.
        while (performance.now() < until) {
          /* blocking the one thread */
        }
        put("synchronous loop finished");
      });
      break;
    }

    case "sequential": {
      const work = (ms: number) => Bun.sleep(ms);
      put("start");
      await work(120);
      put("first await done");
      await work(120);
      put("second await done");
      await work(120);
      put("third await done");
      break;
    }

    case "concurrent": {
      const work = (ms: number) => Bun.sleep(ms);
      put("start");
      await Promise.all([
        work(120).then(() => put("a done")),
        work(120).then(() => put("b done")),
        work(120).then(() => put("c done")),
      ]);
      put("Promise.all resolved");
      break;
    }
  }

  return {
    variant,
    totalMs: Number((performance.now() - started).toFixed(3)),
    lines,
  };
}

// ---------------------------------------------------------------------------
// 2. Validation: `as` cast vs. schema parse
// ---------------------------------------------------------------------------

export const CreateOrderSchema = z.object({
  sku: z.string().min(3).max(64),
  quantity: z.number().int().min(1).max(100),
  customer: z.string().min(1),
});

export type CreateOrder = Infer<typeof CreateOrderSchema>;

/** The naive version: `as CreateOrder` is erased, so nothing is checked. */
export function handleWithCast(body: unknown) {
  const order = body as CreateOrder;
  try {
    // Typical downstream code. Looks safe, compiles fine, explodes at runtime.
    const normalizedSku = order.sku.trim().toUpperCase();
    const lineTotal = order.quantity * 10;
    return {
      ok: true as const,
      status: 200,
      result: { normalizedSku, lineTotal, customer: order.customer },
      note: "No validation ran. The value flowed straight through.",
    };
  } catch (err) {
    return {
      ok: false as const,
      status: 500,
      error: err instanceof Error ? `${err.name}: ${err.message}` : String(err),
      note:
        "The cast did nothing. The failure surfaced deep in business logic, " +
        "as a 500 — with no indication that the client sent bad input.",
    };
  }
}

/** The correct version: parse at the boundary. */
export function handleWithParse(body: unknown) {
  const parsed = CreateOrderSchema.safeParse(body);
  if (!parsed.success) {
    return {
      ok: false as const,
      status: 400,
      errors: parsed.error.fieldErrors,
      note:
        "Rejected at the boundary with a 400 and a per-field message — " +
        "the [ApiController] behaviour, made explicit.",
    };
  }
  return {
    ok: true as const,
    status: 200,
    result: {
      normalizedSku: parsed.data.sku.trim().toUpperCase(),
      lineTotal: parsed.data.quantity * 10,
      customer: parsed.data.customer,
    },
    note: "Parsed and typed. Everything downstream can trust this value.",
  };
}

// ---------------------------------------------------------------------------
// 3. The job queue (the implementation from the Queues lesson)
// ---------------------------------------------------------------------------

export interface DemoJob {
  name: string;
  durationMs: number;
  /** Fail this many attempts before succeeding. */
  failTimes: number;
}

const attemptCounts = new Map<string, number>();

export const demoQueue = createQueue<DemoJob>({
  capacity: 25,
  concurrency: 2,
  maxAttempts: 3,
  backoffMs: 400,
  label: (j) => j.name,
  handler: async (job, signal) => {
    await Bun.sleep(job.durationMs);
    if (signal.aborted) throw new Error("aborted during shutdown");

    if (job.failTimes > 0) {
      const seen = (attemptCounts.get(job.name) ?? 0) + 1;
      attemptCounts.set(job.name, seen);
      if (seen <= job.failTimes) {
        throw new Error(`simulated failure ${seen}/${job.failTimes}`);
      }
    }
  },
});

export function resetQueueDemo() {
  attemptCounts.clear();
  demoQueue.reset();
}

// ---------------------------------------------------------------------------
// 4. SQL playground (read-only)
// ---------------------------------------------------------------------------

const FORBIDDEN = /\b(insert|update|delete|drop|alter|create|attach|pragma|vacuum|replace)\b/i;

export function runQuery(sql: string) {
  const trimmed = sql.trim().replace(/;+\s*$/, "");

  if (!/^\s*(select|with)\b/i.test(trimmed) || FORBIDDEN.test(trimmed)) {
    return {
      ok: false as const,
      error:
        "This playground is read-only: only a single SELECT (or WITH … SELECT) is allowed.",
    };
  }

  const started = performance.now();
  try {
    // `bun:sqlite` is synchronous — this blocks the event loop for its duration,
    // which is exactly the tradeoff the lesson describes.
    const rows = db.query(`${trimmed} LIMIT 200`).all() as Record<string, unknown>[];
    const elapsedMs = Number((performance.now() - started).toFixed(3));
    const columns = rows.length > 0 ? Object.keys(rows[0]!) : [];
    return { ok: true as const, rows, columns, elapsedMs, rowCount: rows.length };
  } catch (err) {
    return {
      ok: false as const,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export const sampleQueries: { label: string; sql: string }[] = [
  {
    label: "All columns, newest first",
    sql: "SELECT id, sku, quantity, customer, total, created_at\nFROM orders\nORDER BY created_at DESC",
  },
  {
    label: "Group by customer (the LINQ GroupBy)",
    sql: "SELECT customer,\n       count(*)      AS order_count,\n       round(sum(total), 2) AS revenue\nFROM orders\nGROUP BY customer\nORDER BY revenue DESC",
  },
  {
    label: "Filter + aggregate (Where + Sum)",
    sql: "SELECT sku, sum(quantity) AS units, round(sum(total), 2) AS revenue\nFROM orders\nWHERE total > 100\nGROUP BY sku\nORDER BY revenue DESC",
  },
  {
    label: "Your quiz progress (a real join)",
    sql: "SELECT lesson_id,\n       count(*)                    AS answered,\n       sum(correct)                AS correct,\n       round(avg(attempts), 2)     AS avg_attempts\nFROM answers\nGROUP BY lesson_id\nORDER BY answered DESC",
  },
];

// ---------------------------------------------------------------------------
// 5. Cancellation: AbortSignal honoured vs. ignored
// ---------------------------------------------------------------------------

export interface CancellationRun {
  id: string;
  respectsSignal: boolean;
  steps: { step: number; at: number }[];
  finishedAt: number | null;
  stoppedEarly: boolean;
  startedAt: number;
}

const runs = new Map<string, CancellationRun>();

export async function runCancellableWork(
  id: string,
  respectsSignal: boolean,
  signal: AbortSignal,
): Promise<CancellationRun> {
  const run: CancellationRun = {
    id,
    respectsSignal,
    steps: [],
    finishedAt: null,
    stoppedEarly: false,
    startedAt: Date.now(),
  };
  runs.set(id, run);

  const TOTAL = 10;
  for (let step = 1; step <= TOTAL; step++) {
    await Bun.sleep(400);
    run.steps.push({ step, at: Date.now() - run.startedAt });

    // `signal.aborted` is `ct.IsCancellationRequested`.
    if (respectsSignal && signal.aborted) {
      run.stoppedEarly = true;
      run.finishedAt = Date.now() - run.startedAt;
      return run;
    }
  }

  run.finishedAt = Date.now() - run.startedAt;
  return run;
}

export function getRun(id: string): CancellationRun | undefined {
  return runs.get(id);
}

/** Keep the map from growing without bound. */
export function pruneRuns() {
  if (runs.size <= 50) return;
  const sorted = [...runs.entries()].sort((a, b) => a[1].startedAt - b[1].startedAt);
  for (const [key] of sorted.slice(0, runs.size - 50)) runs.delete(key);
}
