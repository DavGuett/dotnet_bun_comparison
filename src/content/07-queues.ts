import type { Lesson } from "./types.ts";

export const queues: Lesson = {
  id: "queues",
  title: "Background Work & Queues",
  tagline: "BackgroundService, Channel<T>, and why you need Redis sooner",
  icon: "📮",
  minutes: 16,
  blocks: [
    {
      kind: "prose",
      text: "In .NET you can get quite far with in-process background work: `IHostedService`, `Channel<T>`, `BackgroundService`, and a thread pool that absorbs the load. Node can do all of this too — but the single thread changes the calculus. **In-process queues in Node are for I/O-bound, low-volume work.** Anything CPU-heavy or durability-sensitive goes to a worker or an external broker earlier than it would in .NET.",
    },
    { kind: "heading", text: "1. Fire-and-forget: the naive version" },
    {
      kind: "compare",
      title: "Doing work after the response is sent",
      verdict: "Both are unsafe on their own: a process restart loses the work. The difference is that Node punishes an unhandled rejection with a crash.",
      csharp: {
        label: "C# — a detached Task (don't ship this)",
        code: `[HttpPost]
public IActionResult Enqueue(SendEmail cmd)
{
    // Unobserved exceptions vanish; a shutdown loses the work.
    _ = Task.Run(() => _mailer.SendAsync(cmd));
    return Accepted();
}

// The correct .NET version:
_queue.Writer.TryWrite(cmd);   // a Channel<T> drained by a BackgroundService`,
      },
      ts: {
        label: "TypeScript — a floating promise (don't ship this either)",
        code: `async function enqueue(req: Request) {
  const cmd = SendEmail.parse(await req.json());

  // WRONG: an unhandled rejection here kills the whole process.
  mailer.send(cmd);

  // Least-bad inline version — explicit, and it cannot crash you:
  void mailer.send(cmd).catch((err) => log.error({ err }, "send failed"));

  return new Response(null, { status: 202 });
}`,
      },
      notes: [
        "`void` before the call is the idiomatic marker for 'I know this is fire-and-forget'. Linters flag floating promises without it.",
        "Neither version survives a deploy. Both are fine for genuinely disposable work (a metrics ping) and wrong for anything a user paid for.",
      ],
    },
    { kind: "heading", text: "2. The in-process queue: Channel<T> → an async generator" },
    {
      kind: "compare",
      title: "Producer/consumer with backpressure",
      verdict: "Same architecture. `Channel<T>` becomes a bounded array plus a promise the consumer parks on; `BackgroundService` becomes a long-running loop started at boot.",
      csharp: {
        label: "C# — Channel<T> + BackgroundService",
        code: `// Registration
builder.Services.AddSingleton(Channel.CreateBounded<SendEmail>(
    new BoundedChannelOptions(1000)
    {
        FullMode = BoundedChannelFullMode.Wait,
    }));
builder.Services.AddHostedService<EmailWorker>();

public sealed class EmailWorker : BackgroundService
{
    private readonly Channel<SendEmail> _channel;
    private readonly IMailer _mailer;
    private readonly ILogger<EmailWorker> _log;

    protected override async Task ExecuteAsync(CancellationToken ct)
    {
        await foreach (var cmd in _channel.Reader.ReadAllAsync(ct))
        {
            try
            {
                await _mailer.SendAsync(cmd, ct);
            }
            catch (Exception ex)
            {
                _log.LogError(ex, "Failed to send to {To}", cmd.To);
            }
        }
    }
}`,
      },
      ts: {
        label: "TypeScript — a bounded queue + a worker loop",
        code: `export interface Job<T> { id: string; payload: T; attempts: number }

export function createQueue<T>(opts: {
  capacity: number;
  concurrency: number;
  maxAttempts: number;
  handler: (payload: T, signal: AbortSignal) => Promise<void>;
  onError?: (job: Job<T>, err: unknown) => void;
}) {
  const pending: Job<T>[] = [];
  let waiter: (() => void) | null = null;   // parks the workers when idle
  const controller = new AbortController();
  let active = 0;

  function enqueue(payload: T): Job<T> {
    if (pending.length >= opts.capacity) {
      throw new Error("Queue is full");     // = BoundedChannelFullMode.DropWrite
    }
    const job = { id: crypto.randomUUID(), payload, attempts: 0 };
    pending.push(job);
    waiter?.();                             // wake a parked worker
    waiter = null;
    return job;
  }

  // The BackgroundService.ExecuteAsync equivalent.
  async function worker() {
    while (!controller.signal.aborted) {
      const job = pending.shift();
      if (!job) {
        // Nothing to do: park until enqueue() wakes us. No busy-wait.
        await new Promise<void>((resolve) => { waiter = resolve; });
        continue;
      }
      active++;
      try {
        job.attempts++;
        await opts.handler(job.payload, controller.signal);
      } catch (err) {
        if (job.attempts < opts.maxAttempts) {
          // Exponential backoff, then requeue.
          setTimeout(() => { pending.push(job); waiter?.(); },
                     100 * 2 ** job.attempts);
        } else {
          opts.onError?.(job, err);          // -> dead letter
        }
      } finally {
        active--;
      }
    }
  }

  // \`concurrency\` loops = MaxDegreeOfParallelism. They interleave at
  // every await, which is all the parallelism I/O work needs.
  const workers = Array.from({ length: opts.concurrency }, worker);

  return {
    enqueue,
    stats: () => ({ pending: pending.length, active }),
    /** Graceful shutdown — the IHostApplicationLifetime hook. */
    async stop() {
      controller.abort();
      waiter?.();
      await Promise.allSettled(workers);
    },
  };
}`,
      },
      notes: [
        "The `waiter` promise is the whole trick: an idle worker awaits a promise that `enqueue` resolves. No polling, no `setInterval`, no CPU burn.",
        "Running N worker loops gives you concurrency for I/O-bound jobs — they interleave at each `await`. It gives you **zero** speedup for CPU-bound jobs.",
        "Retry-with-backoff and a dead-letter callback are ~10 lines here. In .NET you would usually reach for Polly.",
      ],
    },
    {
      kind: "live",
      demo: "queue",
      title: "Drive a real queue",
      description:
        "This is the queue above, running in the server process. Enqueue jobs, watch concurrency limit throughput, make jobs fail to see retry and backoff, and trigger a dead letter.",
    },
    {
      kind: "callout",
      variant: "trap",
      title: "In-process means in-memory means lost on restart",
      body: "Same as a `Channel<T>`: a deploy, a crash, or a scale-to-zero drops every queued job. It is also invisible to your other instances — three pods means three independent queues, so 'run this once per hour' runs three times. The moment a job matters, move it to Redis or a real broker.",
    },
    { kind: "heading", text: "3. Real queues: the ecosystem" },
    {
      kind: "table",
      title: ".NET stack → Node stack",
      headers: [".NET", "Node / Bun", "Notes"],
      rows: [
        ["`Channel<T>` + `BackgroundService`", "an in-process queue (above)", "Same durability: none"],
        ["Hangfire", "**BullMQ** (Redis)", "The default choice — retries, delays, cron, priorities, a dashboard"],
        ["Quartz.NET", "BullMQ repeatable jobs, or `node-cron`", "Cron scheduling"],
        ["MassTransit / NServiceBus", "**RabbitMQ** via `amqplib`, or a cloud SDK", "No comparable all-in-one bus abstraction"],
        ["Azure Service Bus / SQS", "official SDKs, same semantics", "Visibility timeouts, DLQs, FIFO"],
        ["Polly (retry, circuit breaker)", "`cockatiel`, or hand-rolled", "BullMQ handles job-level retries itself"],
        ["`IHostedService`", "code that runs at import time + a shutdown hook", "There is no host lifecycle abstraction"],
      ],
    },
    {
      kind: "compare",
      title: "The production shape: Hangfire → BullMQ",
      verdict: "BullMQ is the closest thing to Hangfire: durable in Redis, retries, backoff, delayed and repeating jobs, and a UI.",
      csharp: {
        label: "C# — Hangfire",
        code: `// Enqueue from a controller
BackgroundJob.Enqueue<IMailer>(m => m.SendAsync(cmd, default));

// Delayed
BackgroundJob.Schedule<IMailer>(
    m => m.SendAsync(cmd, default), TimeSpan.FromMinutes(10));

// Recurring
RecurringJob.AddOrUpdate<IReports>(
    "nightly", r => r.RunAsync(), Cron.Daily);

// Retries are attribute-driven
[AutomaticRetry(Attempts = 5)]
public Task SendAsync(SendEmail cmd, CancellationToken ct) { ... }`,
      },
      ts: {
        label: "TypeScript — BullMQ",
        code: `import { Queue, Worker } from "bullmq";

const connection = { host: "localhost", port: 6379 };

// --- Producer (in your API process) ---
export const emails = new Queue<SendEmail>("emails", { connection });

await emails.add("send", cmd, {
  attempts: 5,
  backoff: { type: "exponential", delay: 1_000 },
  removeOnComplete: 1_000,
});

// Delayed
await emails.add("send", cmd, { delay: 10 * 60_000 });

// Recurring (= RecurringJob)
await emails.add("nightly", {}, {
  repeat: { pattern: "0 3 * * *" },   // cron
});

// --- Consumer (usually a SEPARATE process) ---
new Worker<SendEmail>("emails", async (job) => {
  // Throwing schedules a retry with backoff automatically.
  await mailer.send(job.data);
}, { connection, concurrency: 10 });`,
      },
      notes: [
        "Producer and consumer are normally separate processes — that is how you stop background work from stealing latency from your API.",
        "Throwing from the worker function is the retry signal, like letting Hangfire see the exception.",
        "`concurrency: 10` is per worker process; total throughput is that times the number of processes.",
      ],
    },
    { kind: "heading", text: "4. CPU-bound work: workers" },
    {
      kind: "prose",
      text: "This is where the models genuinely diverge. `Task.Run` moves CPU work to another thread that shares your heap. Node's `worker_threads` gives you a **separate JS heap** — you communicate by message passing, and objects are structured-cloned rather than shared. It is closer to spinning up a process than to queueing a work item.",
    },
    {
      kind: "compare",
      title: "Offloading a CPU-bound computation",
      verdict: "`Task.Run` shares memory and is nearly free. A worker copies data across an isolate boundary and costs milliseconds to start — pool them, and only pay it for genuinely heavy work.",
      csharp: {
        label: "C# — Task.Run onto the thread pool",
        code: `// Shared heap, cheap, no serialization.
var hash = await Task.Run(() => ExpensiveHash(bytes), ct);`,
      },
      ts: {
        label: "TypeScript — a Worker",
        code: `// --- main.ts ---
const worker = new Worker(new URL("./hash.worker.ts", import.meta.url));

const hash = await new Promise<string>((resolve, reject) => {
  worker.onmessage = (e) => resolve(e.data);
  worker.onerror = reject;
  worker.postMessage(bytes);   // structured clone (or transfer)
});

// --- hash.worker.ts ---
declare const self: Worker;
self.onmessage = (e: MessageEvent<Uint8Array>) => {
  self.postMessage(expensiveHash(e.data));   // blocks only THIS thread
};`,
      },
      notes: [
        "No shared heap: `postMessage` copies. Use `ArrayBuffer` transfers or `SharedArrayBuffer` to avoid the copy for large binary payloads.",
        "Worker startup is milliseconds, not microseconds — keep a pool alive rather than creating one per job.",
        "Often the better answer is not a worker at all: use a native binding (`Bun.password`, `node:crypto`) that already releases the loop while it works.",
      ],
    },
    {
      kind: "callout",
      variant: "tip",
      title: "Graceful shutdown is your job",
      body: "There is no `IHostApplicationLifetime`. Listen for the signals yourself: stop accepting connections, wait for in-flight jobs, then exit. Without this, a rolling deploy drops requests mid-flight.",
    },
    {
      kind: "code",
      lang: "ts",
      title: "The shutdown hook every Node service needs",
      code: `const server = Bun.serve({ port: 3000, fetch: handler });

async function shutdown(signal: string) {
  console.log(\`\${signal} received, draining...\`);

  // Stop accepting new work; wait for in-flight requests.
  await server.stop(/* closeActiveConnections */ false);
  await queue.stop();
  await db.close();

  process.exit(0);
}

process.on("SIGTERM", () => void shutdown("SIGTERM")); // Kubernetes / Docker
process.on("SIGINT", () => void shutdown("SIGINT"));   // Ctrl-C

// Last-resort logging so a crash is never silent.
process.on("unhandledRejection", (err) => {
  console.error("unhandledRejection", err);
  process.exit(1);
});`,
    },
  ],
  quiz: [
    {
      id: "q-1",
      prompt: "You run four worker loops over an in-process queue whose jobs are CPU-bound. Throughput:",
      options: [
        "Roughly quadruples",
        "Stays the same — they all share the one thread and never yield",
        "Quadruples only on multi-core machines",
        "Depends on the queue's capacity",
      ],
      answer: 1,
      explain:
        "Concurrency via multiple async loops only helps when tasks `await` I/O and yield. CPU work never yields, so the loops run strictly one after another. Use `worker_threads` for that.",
    },
    {
      id: "q-2",
      prompt: "The closest Node equivalent of Hangfire is:",
      options: ["`setInterval`", "BullMQ", "`worker_threads`", "`node-cron`"],
      answer: 1,
      explain:
        "BullMQ stores jobs in Redis and provides retries, backoff, delayed and repeating jobs, priorities, and a dashboard — the same feature surface.",
    },
    {
      id: "q-3",
      prompt: "Your in-process queue idles between jobs. Which design avoids burning CPU?",
      options: [
        "`setInterval(poll, 10)`",
        "A `while (true)` loop that checks the array",
        "Awaiting a promise that `enqueue()` resolves when it adds an item",
        "`Bun.sleep(1)` in a loop",
      ],
      answer: 2,
      explain:
        "Parking on a promise means the worker is off the loop entirely until woken. Polling wakes the process needlessly and adds latency up to the poll interval.",
    },
    {
      id: "q-4",
      prompt: "You deploy three replicas of a service with an in-memory queue holding a nightly report job. What goes wrong?",
      options: [
        "Nothing — the queue is shared",
        "The job runs three times, once per replica, and any queued work is lost on deploy",
        "Only the leader replica runs it",
        "Redis is required for the code to start",
      ],
      answer: 1,
      explain:
        "In-process state is per-process. Coordination and durability are exactly what an external broker buys you — the same reason you would not use `Channel<T>` for this in .NET.",
    },
    {
      id: "q-5",
      prompt: "`postMessage(bigObject)` to a `worker_thread` differs from passing an object to `Task.Run` because:",
      options: [
        "The object is structured-cloned — workers have separate heaps and share no memory",
        "It is faster",
        "The worker can mutate the original",
        "Only strings can be sent",
      ],
      answer: 0,
      explain:
        "Isolate boundaries mean copying. Transfer an `ArrayBuffer` (zero-copy handoff) or use `SharedArrayBuffer` when the payload is large.",
    },
    {
      id: "q-6",
      prompt: "A handler calls `mailer.send(cmd)` without `await` or `.catch()`, and the send rejects. Result:",
      options: [
        "The rejection is logged and ignored",
        "The response fails with a 500",
        "`unhandledRejection` fires and the process exits by default",
        "It retries automatically",
      ],
      answer: 2,
      explain:
        "One unhandled rejection can take down the whole process — and with it every other in-flight request. Always `void x().catch(...)` for fire-and-forget.",
    },
  ],
};
