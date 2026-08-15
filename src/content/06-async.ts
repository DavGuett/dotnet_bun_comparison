import type { Lesson } from "./types.ts";

export const async: Lesson = {
  id: "async",
  title: "Task<T> vs Promise<T>",
  tagline: "Hot by default, no ConfigureAwait, and AbortSignal",
  icon: "⏳",
  minutes: 14,
  blocks: [
    {
      kind: "prose",
      text: "`async`/`await` came to C# in 2012 and to JavaScript in 2017 — and JavaScript borrowed the syntax deliberately. Most of your intuition transfers. The differences are few but sharp, and every one of them causes a production bug at least once.",
    },
    {
      kind: "table",
      title: "Direct translation",
      headers: ["C#", "TypeScript", "Note"],
      rows: [
        ["`Task<T>`", "`Promise<T>`", "Promises are **always** hot — they start on creation"],
        ["`Task`", "`Promise<void>`", ""],
        ["`await t`", "`await p`", "Same"],
        ["`Task.WhenAll(a, b)`", "`Promise.all([a, b])`", "Rejects on the **first** failure"],
        ["`Task.WhenAll` + inspect all", "`Promise.allSettled([a, b])`", "Never rejects; returns status per item"],
        ["`Task.WhenAny`", "`Promise.race([a, b])`", "First to settle — success **or** failure"],
        ["— (no equivalent)", "`Promise.any([a, b])`", "First to *succeed*"],
        ["`Task.FromResult(x)`", "`Promise.resolve(x)`", ""],
        ["`Task.Delay(ms)`", "`Bun.sleep(ms)` / `setTimeout` promise", ""],
        ["`Task.Run(cpuWork)`", "a `Worker`", "No thread pool — see the trap below"],
        ["`CancellationToken`", "`AbortSignal`", "Passed as an option, not a parameter"],
        ["`CancellationTokenSource`", "`AbortController`", ""],
        ["`IAsyncEnumerable<T>`", "`AsyncIterable<T>` / `for await`", "Direct analogue"],
        ["`ConfigureAwait(false)`", "— (nothing)", "No synchronization context to capture"],
        ["`.Result` / `.Wait()`", "— (impossible)", "You genuinely cannot block on a promise"],
      ],
    },
    { kind: "heading", text: "1. Promises are hot" },
    {
      kind: "compare",
      title: "The moment work starts",
      verdict: "A `Task` from an async method is already running; a `Promise` always is. But `Task.Run` vs. a cold `Func<Task>` has no JS equivalent — to defer, you keep a function.",
      csharp: {
        label: "C# — you can hold a cold delegate",
        code: `Func<Task<int>> cold = () => FetchAsync();   // nothing running
Task<int> hot = FetchAsync();                // running now

// Retry needs the COLD version, or you just await
// the same finished (failed) Task three times.
async Task<T> Retry<T>(Func<Task<T>> factory, int times)
{
    for (var i = 0; ; i++)
    {
        try { return await factory(); }
        catch when (i < times - 1) { await Task.Delay(100); }
    }
}`,
      },
      ts: {
        label: "TypeScript — same rule, same fix",
        code: `const cold = () => fetchThing();   // nothing running
const hot = fetchThing();          // ALREADY running

// A promise is a value that settles ONCE. Awaiting it twice
// gives the same result twice — it does not re-run anything.
await hot;   // 1st
await hot;   // instant, cached result (or the same rejection)

async function retry<T>(factory: () => Promise<T>, times: number): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await factory();       // a NEW promise each attempt
    } catch (err) {
      if (i >= times - 1) throw err;
      await Bun.sleep(100 * 2 ** i);
    }
  }
}`,
      },
      notes: [
        "Anything that may need to run more than once — retry, timeout-and-redo, lazy init — must be a **function returning a promise**, not a promise.",
        "Memoisation gets easier for the same reason: cache the promise itself and every caller awaits the one in-flight operation.",
      ],
    },
    { kind: "heading", text: "2. Parallelism: the most common review comment" },
    {
      kind: "compare",
      title: "Sequential vs. concurrent awaits",
      verdict: "Identical mistake in both languages. `await` in a loop is sequential; collect the promises and await them together.",
      csharp: {
        label: "C#",
        code: `// Sequential — 3 x latency
var a = await GetUserAsync(1);
var b = await GetUserAsync(2);
var c = await GetUserAsync(3);

// Concurrent — 1 x latency
var results = await Task.WhenAll(
    GetUserAsync(1), GetUserAsync(2), GetUserAsync(3));

// In a loop
var tasks = ids.Select(id => GetUserAsync(id));
var users = await Task.WhenAll(tasks);`,
      },
      ts: {
        label: "TypeScript",
        code: `// Sequential — 3 x latency
const a = await getUser(1);
const b = await getUser(2);
const c = await getUser(3);

// Concurrent — 1 x latency
const [x, y, z] = await Promise.all([
  getUser(1), getUser(2), getUser(3),
]);

// In a loop: map to promises FIRST, then await
const users = await Promise.all(ids.map((id) => getUser(id)));

// vs. the accidental serial version:
for (const id of ids) {
  users.push(await getUser(id));   // one at a time
}`,
      },
      notes: [
        "`Promise.all` rejects as soon as any input rejects — but the others keep running. Unhandled rejections from the losers can crash the process; use `allSettled` when partial failure is acceptable.",
        "`Promise.all` has no concurrency limit. `ids.map(fetch)` over 10,000 ids opens 10,000 sockets. Batch, or use a small pool.",
        "`for await (const x of iterable)` is deliberately sequential — that is the `IAsyncEnumerable` analogue, and it is the right tool for backpressure.",
      ],
    },
    {
      kind: "code",
      lang: "ts",
      title: "A bounded-concurrency map — the `Parallel.ForEachAsync` analogue",
      code: `export async function mapLimit<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;

  // \`limit\` workers pulling from a shared cursor. Safe without a lock:
  // cursor++ is synchronous, so no two workers can read the same index.
  const workers = Array.from({ length: Math.min(limit, items.length) },
    async () => {
      while (cursor < items.length) {
        const i = cursor++;
        results[i] = await fn(items[i]!, i);
      }
    });

  await Promise.all(workers);
  return results;
}

// await mapLimit(ids, 8, (id) => getUser(id));
// ≈ Parallel.ForEachAsync(ids, new() { MaxDegreeOfParallelism = 8 }, ...)`,
    },
    { kind: "heading", text: "3. Cancellation and timeouts" },
    {
      kind: "compare",
      title: "CancellationToken → AbortSignal",
      verdict: "Same design, different plumbing: the signal rides in an options object rather than a parameter, and cancellation surfaces as a rejection you must catch.",
      csharp: {
        label: "C#",
        code: `using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(5));

try
{
    var res = await http.GetAsync(url, cts.Token);
}
catch (OperationCanceledException)
{
    // timed out or caller cancelled
}

// Linking tokens
using var linked = CancellationTokenSource
    .CreateLinkedTokenSource(cts.Token, requestAborted);`,
      },
      ts: {
        label: "TypeScript",
        code: `const ctrl = new AbortController();
const timer = setTimeout(() => ctrl.abort(), 5_000);

try {
  const res = await fetch(url, { signal: ctrl.signal });
} catch (err) {
  if (err instanceof Error && err.name === "AbortError") {
    // timed out or caller cancelled
  }
  throw err;
} finally {
  clearTimeout(timer);
}

// Shortcuts that replace the boilerplate above:
await fetch(url, { signal: AbortSignal.timeout(5_000) });

// Linking signals (= CreateLinkedTokenSource):
const signal = AbortSignal.any([req.signal, AbortSignal.timeout(5_000)]);`,
      },
      notes: [
        "`AbortSignal.timeout(ms)` and `AbortSignal.any([...])` cover almost every real case — reach for them before hand-rolling an `AbortController`.",
        "Honour cancellation in your own loops: `if (signal.aborted) throw signal.reason;` is `ct.ThrowIfCancellationRequested()`.",
        "`req.signal` in a handler aborts when the client disconnects — pass it down so abandoned work stops.",
      ],
    },
    {
      kind: "live",
      demo: "cancellation",
      title: "Watch a request get cancelled",
      description:
        "Start a slow server-side operation, then abort it. The server logs whether the work actually stopped — the difference between passing the signal down and ignoring it.",
    },
    { kind: "heading", text: "4. The traps" },
    {
      kind: "callout",
      variant: "trap",
      title: "`async` in `forEach` silently does nothing",
      body: "`items.forEach(async (x) => { await save(x); })` returns immediately and awaits nothing — `forEach` ignores the returned promises. The function finishes before any save completes, and failures become unhandled rejections. Use `for...of` with `await` (sequential) or `Promise.all(items.map(...))` (concurrent). This is the single most common async bug in JavaScript.",
    },
    {
      kind: "callout",
      variant: "trap",
      title: "Floating promises crash the process",
      body: "A promise that rejects with no `.catch` and no `await` triggers `unhandledRejection`, which **terminates the process by default** in modern Node. There is no `TaskScheduler.UnobservedTaskException` shrug. Either `await` it, `.catch` it, or explicitly mark it fire-and-forget with a handler: `void doThing().catch(log)`.",
    },
    {
      kind: "callout",
      variant: "gotcha",
      title: "There is no `.Result`, and that is a feature",
      body: "Blocking on a promise is impossible — there is no second thread to make progress, so it would deadlock forever. The deadlock class you know from `ConfigureAwait(false)` cannot occur, because there is no synchronization context to capture. Delete that mental overhead: `ConfigureAwait` has no analogue and needs none.",
    },
    {
      kind: "predict",
      title: "Predict the output",
      lang: "ts",
      code: `const ids = [1, 2, 3];

async function save(id: number) {
  await Bun.sleep(10);
  console.log("saved " + id);
}

async function main() {
  ids.forEach(async (id) => { await save(id); });
  console.log("forEach done");

  await Promise.all(ids.map(save));
  console.log("Promise.all done");
}
await main();`,
      answer: [
        "forEach done",
        "saved 1",
        "saved 2",
        "saved 3",
        "saved 1",
        "saved 2",
        "saved 3",
        "Promise.all done",
      ],
      pool: [
        "saved 1",
        "saved 2",
        "saved 3",
        "forEach done",
        "saved 1",
        "saved 2",
        "saved 3",
        "Promise.all done",
      ],
      explain:
        "`forEach` does not await, so 'forEach done' prints first while three saves are still in flight. Those three land next (they were started earlier than the Promise.all batch). Then the Promise.all batch resolves, and only after all of them does 'Promise.all done' print — because that one is actually awaited.",
    },
    { kind: "heading", text: "5. Async iteration and streams" },
    {
      kind: "compare",
      title: "IAsyncEnumerable → AsyncIterable",
      verdict: "Nearly a one-to-one mapping, down to the generator syntax.",
      csharp: {
        label: "C#",
        code: `async IAsyncEnumerable<Order> StreamOrdersAsync(
    [EnumeratorCancellation] CancellationToken ct = default)
{
    await foreach (var row in _db.QueryAsync(ct))
        yield return Map(row);
}

await foreach (var order in StreamOrdersAsync(ct))
    Console.WriteLine(order.Id);`,
      },
      ts: {
        label: "TypeScript",
        code: `async function* streamOrders(signal: AbortSignal) {
  for await (const row of db.query()) {
    if (signal.aborted) return;
    yield map(row);
  }
}

for await (const order of streamOrders(signal)) {
  console.log(order.id);
}

// Response bodies are async iterables too:
const res = await fetch(url);
for await (const chunk of res.body!) {
  process.stdout.write(chunk);       // backpressure handled for you
}`,
      },
      notes: [
        "`async function*` is `async IAsyncEnumerable<T>` with `yield return`.",
        "`for await` applies backpressure naturally — the producer waits while you process.",
      ],
    },
  ],
  quiz: [
    {
      id: "as-1",
      prompt: "What does this print?",
      lang: "ts",
      code: `const items = [1, 2, 3];\nitems.forEach(async (i) => { await save(i); });\nconsole.log("done");`,
      options: [
        "`done` after all three saves complete",
        "`done` immediately, with the saves still in flight and unawaited",
        "A compile error",
        "`done` three times",
      ],
      answer: 1,
      explain:
        "`forEach` discards the returned promises. Use `for...of` + `await`, or `await Promise.all(items.map(save))`.",
    },
    {
      id: "as-2",
      prompt: "You need results from all three calls, and you want to know which ones failed rather than aborting on the first failure. Use:",
      options: ["`Promise.all`", "`Promise.race`", "`Promise.allSettled`", "`Promise.any`"],
      answer: 2,
      explain:
        "`allSettled` never rejects; it returns `{ status: \"fulfilled\", value }` or `{ status: \"rejected\", reason }` per input — the closest thing to inspecting a faulted `Task.WhenAll`.",
    },
    {
      id: "as-3",
      prompt: "`const p = fetchData();` then later `await p;` twice. What happens on the second await?",
      options: [
        "The fetch runs again",
        "It returns the already-settled result immediately",
        "It throws 'promise already consumed'",
        "It hangs",
      ],
      answer: 1,
      explain:
        "A promise settles once and caches its result. To repeat the work you need a function that creates a new promise each call — the same cold/hot distinction as `Func<Task<T>>` vs `Task<T>`.",
    },
    {
      id: "as-4",
      prompt: "The equivalent of `new CancellationTokenSource(TimeSpan.FromSeconds(5)).Token` is:",
      options: [
        "`setTimeout(5000)`",
        "`AbortSignal.timeout(5000)`",
        "`Promise.race([p, delay(5000)])`",
        "`fetch(url, { timeout: 5000 })`",
      ],
      answer: 1,
      explain:
        "`AbortSignal.timeout` produces a signal that aborts itself. (`Promise.race` with a delay *appears* to work, but the underlying operation keeps running — it does not cancel anything.)",
    },
    {
      id: "as-5",
      prompt: "Why is there no `ConfigureAwait(false)` in JavaScript?",
      options: [
        "Because promises always resume on the original thread",
        "Because there is no synchronization context to capture — there is one thread and one loop",
        "Because it is the default behaviour and was removed",
        "Because `await` is synchronous",
      ],
      answer: 1,
      explain:
        "The deadlock class it exists to prevent cannot occur. Continuations are queued as microtasks on the same loop, always.",
    },
    {
      id: "as-6",
      prompt: "A rejected promise with no `.catch()` and no `await`, in modern Node, causes:",
      options: [
        "A silent no-op",
        "A warning only",
        "An `unhandledRejection` that terminates the process by default",
        "The rejection to be retried",
      ],
      answer: 2,
      explain:
        "Unlike unobserved `Task` exceptions in .NET, this is fatal by default. Always attach a handler to fire-and-forget work.",
    },
  ],
};
