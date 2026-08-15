import type { Lesson } from "./types.ts";

export const runtime: Lesson = {
  id: "runtime",
  title: "The Runtime Model",
  tagline: "One thread, one loop — and why that is fine",
  icon: "⚙️",
  minutes: 12,
  blocks: [
    {
      kind: "prose",
      text: "You already know a runtime: the CLR JITs IL, manages a generational GC, and hands your work to a **thread pool**. Node and Bun also JIT and also GC — the difference that actually changes your code is the concurrency model. ASP.NET Core answers requests on many threads. Node answers them on **one**.",
    },
    {
      kind: "table",
      title: "Runtime cheat sheet",
      headers: [".NET", "Node", "Bun"],
      rows: [
        ["CLR (CoreCLR)", "V8", "JavaScriptCore (WebKit)"],
        ["IL + tiered JIT", "Bytecode + TurboFan JIT", "Bytecode + FTL JIT"],
        ["Generational GC, compacting", "Generational GC (scavenger + Orinoco)", "Generational GC (Riptide)"],
        ["Thread pool + `async` state machines", "Single-threaded event loop (libuv)", "Single-threaded event loop (custom, libuv-compatible)"],
        ["`dotnet run`", "`node index.js`", "`bun index.ts` — TS runs directly, no build step"],
        ["`Task<T>` scheduled on a `TaskScheduler`", "`Promise<T>` drained by the microtask queue", "same as Node"],
      ],
    },
    { kind: "heading", text: "The single thread is not a downgrade" },
    {
      kind: "prose",
      text: "In ASP.NET Core, a request that calls the database occupies a thread pool thread only while it is doing CPU work; `await` releases the thread back to the pool. Node does the same thing with one crucial simplification: because there is only one thread, **it never context-switches mid-function**. Between two lines of synchronous code, no other request can observe your state. Half the locking you write in C# simply has no reason to exist.",
    },
    {
      kind: "compare",
      title: "A counter that needs a lock in C# — and does not in TS",
      verdict: "Same correctness guarantee, opposite reasons: C# needs the lock because threads interleave; JS is safe because they cannot.",
      csharp: {
        label: "C# — shared state across thread pool threads",
        code: `public sealed class HitCounter
{
    private readonly object _gate = new();
    private int _hits;

    public int Increment()
    {
        lock (_gate)          // or Interlocked.Increment
        {
            _hits++;          // read-modify-write is NOT atomic
            return _hits;
        }
    }
}`,
      },
      ts: {
        label: "TypeScript — module-level state, single thread",
        code: `let hits = 0;

export function increment(): number {
  hits++;           // cannot be interrupted: no other code runs
  return hits;      // between these two lines
}

// Module scope is the closest thing to a C# static field.
// It is per-process, and it is a singleton by construction.`,
      },
      notes: [
        "A module's top-level state is created once per process, like a `static` field or a DI singleton.",
        "The guarantee ends at the first `await`. Anything after an `await` runs later, and other requests *will* have run in between.",
        "`worker_threads` and `Bun.spawn` give you real parallelism — and with it, real need for message passing (no shared heap).",
      ],
    },
    {
      kind: "callout",
      variant: "gotcha",
      title: "The re-entrancy trap `await` reintroduces",
      body: "`const n = count; await save(); count = n + 1;` is a lost-update bug in Node exactly as it would be in C#. The single thread protects the code *between* suspension points, not across them. Treat every `await` as a `lock` release.",
    },
    {
      kind: "heading", text: "The event loop, concretely",
    },
    {
      kind: "prose",
      text: "One iteration of the loop drains phases in a fixed order: timers, pending I/O callbacks, poll, check (`setImmediate`), close. Between **every** callback the runtime drains the **microtask queue** — that is where resolved promises live. Microtasks therefore always beat timers, which is the single most common interview question and the single most common source of surprise.",
    },
    {
      kind: "predict",
      title: "Predict the output order",
      lang: "ts",
      code: `console.log("1 sync");

setTimeout(() => console.log("2 timeout"), 0);

queueMicrotask(() => console.log("3 microtask"));

Promise.resolve().then(() => console.log("4 promise"));

(async () => {
  console.log("5 async body is sync until the first await");
  await null;
  console.log("6 after await");
})();

console.log("7 sync end");`,
      answer: [
        "1 sync",
        "5 async body is sync until the first await",
        "7 sync end",
        "3 microtask",
        "4 promise",
        "6 after await",
        "2 timeout",
      ],
      pool: [
        "2 timeout",
        "7 sync end",
        "4 promise",
        "1 sync",
        "6 after await",
        "3 microtask",
        "5 async body is sync until the first await",
      ],
      explain:
        "All synchronous code runs first — and the body of an `async function` is synchronous up to its first `await`, exactly like a C# `async` method runs synchronously until its first incomplete await. Then the microtask queue drains in FIFO order (queueMicrotask, then .then, then the continuation after `await null`). Only when microtasks are exhausted does the loop reach the timers phase.",
    },
    {
      kind: "live",
      demo: "event-loop",
      title: "Run it for real",
      description:
        "This executes the snippet above in the Bun server process and streams back the observed order with timestamps. Change nothing, or click the variants to see how a blocking loop starves the whole process.",
    },
    {
      kind: "callout",
      variant: "trap",
      title: "Blocking the loop blocks everyone",
      body: "There is no thread pool to absorb a tight CPU loop. A 200ms `JSON.parse` on a huge payload adds 200ms of latency to every other in-flight request. In ASP.NET Core the same code would only hurt one thread. Push CPU work to `worker_threads`, a child process, or out of the request path entirely.",
    },
    { kind: "heading", text: "Where Bun differs from Node" },
    {
      kind: "list",
      items: [
        "**TypeScript and JSX run natively.** `bun src/server.ts` — no `tsc`, no `ts-node`, no build step in dev. Types are stripped, not checked; run `tsc --noEmit` in CI for the checking half.",
        "**The toolchain is one binary.** Runtime, package manager, bundler, and test runner ship together — think `dotnet` CLI rather than `node` + `npm` + `webpack` + `jest`.",
        "**Web APIs are built in.** `fetch`, `Request`, `Response`, `URL`, `WebSocket`, `FormData` — no `node-fetch`, no `express` needed for a basic server.",
        "**Bun-specific fast paths:** `Bun.serve`, `bun:sqlite`, `Bun.file`, `Bun.password`. These are the ones that do not run on Node, so isolate them if portability matters.",
        "**Node compatibility is the goal, not an accident.** `node:fs`, `node:path`, `node:crypto` and most of npm work unchanged.",
      ],
    },
  ],
  quiz: [
    {
      id: "rt-1",
      prompt: "An incoming request handler runs `const a = cache.count; cache.count = a + 1;`. Under load, can two concurrent requests lose an update?",
      options: [
        "Yes — Node schedules handlers on a thread pool",
        "No — there is no `await` between the read and the write, so nothing can interleave",
        "Only if the object is frozen",
        "Yes, unless you wrap it in `Atomics`",
      ],
      answer: 1,
      explain:
        "Synchronous code runs to completion on the single thread. Insert an `await` between the two lines and the answer flips to 'yes' — that is the real rule to memorise.",
    },
    {
      id: "rt-2",
      prompt: "What is the output order?",
      lang: "ts",
      code: `setTimeout(() => console.log("A"), 0);\nPromise.resolve().then(() => console.log("B"));\nconsole.log("C");`,
      options: ["A, B, C", "C, B, A", "C, A, B", "B, C, A"],
      answer: 1,
      explain:
        "Sync first (C), then the microtask queue drains fully (B), then the timers phase (A). Microtasks always run before the next timer.",
    },
    {
      id: "rt-3",
      prompt: "The closest .NET analogue to a module's top-level `let` variable is:",
      options: [
        "A `[ThreadStatic]` field",
        "A scoped DI registration",
        "A `static` field / DI singleton — one instance per process",
        "An `AsyncLocal<T>`",
      ],
      answer: 2,
      explain:
        "Modules are evaluated once and cached per process, so top-level state behaves like a singleton. The `AsyncLocal<T>` analogue is `AsyncLocalStorage` from `node:async_hooks`.",
    },
    {
      id: "rt-4",
      prompt: "Which statement about Bun and TypeScript is correct?",
      options: [
        "Bun type-checks your code before running it",
        "Bun strips types and runs the JavaScript; type-checking is a separate `tsc --noEmit` step",
        "Bun requires a build step to run `.ts` files",
        "Bun compiles TypeScript to IL",
      ],
      answer: 1,
      explain:
        "Type erasure is fast but blind — a type error will happily run. Keep `bunx tsc --noEmit` in CI, the way you would keep the compiler in a .NET build.",
    },
    {
      id: "rt-5",
      prompt: "A request handler needs to hash a 50MB file with a CPU-bound algorithm. The correct instinct is:",
      options: [
        "Do it inline — `await` makes it non-blocking",
        "Wrap it in `Promise.resolve().then(...)` so it becomes a microtask",
        "Move it to a `worker_thread` or a separate process",
        "Increase the libuv thread pool size and call it done",
      ],
      answer: 2,
      explain:
        "`await` only helps if the work is I/O. Wrapping CPU work in a promise still runs it on the one thread. Workers are Node's answer to `Task.Run` for genuinely CPU-bound work.",
    },
  ],
};
