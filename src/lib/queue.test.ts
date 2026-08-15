/**
 * Tests for the in-process queue.
 *
 * These are the tests a .NET dev would write against a `BackgroundService`
 * — except there is no host to spin up and no `IHostedService` lifetime to
 * fight: the queue is a function call, so each test gets a fresh one.
 */
import { describe, expect, test } from "bun:test";
import { createQueue, type QueueEvent } from "./queue.ts";

/** Waits until `predicate` holds, or fails the test with a useful message. */
async function until(predicate: () => boolean, label: string, timeoutMs = 4000) {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for: ${label}`);
    await Bun.sleep(10);
  }
}

function harness(overrides: Partial<Parameters<typeof createQueue<string>>[0]> = {}) {
  const events: QueueEvent[] = [];
  const queue = createQueue<string>({
    capacity: 5,
    concurrency: 1,
    maxAttempts: 3,
    backoffMs: 20,
    label: (payload) => payload,
    handler: async () => {},
    ...overrides,
  });
  queue.subscribe((e) => events.push(e));
  return { queue, events, types: () => events.map((e) => e.type) };
}

describe("createQueue", () => {
  test("runs a job and reports it completed", async () => {
    const seen: string[] = [];
    const { queue, types } = harness({
      handler: async (payload) => {
        seen.push(payload);
      },
    });

    queue.enqueue("first");
    await until(() => queue.stats().completed === 1, "the job to complete");

    expect(seen).toEqual(["first"]);
    expect(types()).toEqual(["enqueued", "started", "succeeded"]);
    await queue.stop();
  });

  test("retries with backoff, then dead-letters", async () => {
    let attempts = 0;
    const { queue, events, types } = harness({
      backoffMs: 10,
      handler: async () => {
        attempts++;
        throw new Error("always fails");
      },
    });

    queue.enqueue("doomed");
    await until(() => queue.stats().dead === 1, "the job to dead-letter");

    expect(attempts).toBe(3); // maxAttempts
    expect(types()).toEqual([
      "enqueued",
      "started", "failed", "retrying",
      "started", "failed", "retrying",
      "started", "failed", "dead",
    ]);

    // Exponential: 10ms then 20ms.
    const delays = events.filter((e) => e.type === "retrying").map((e) => e.delayMs);
    expect(delays).toEqual([10, 20]);
    await queue.stop();
  });

  test("a job that fails once still succeeds on the retry", async () => {
    let attempts = 0;
    const { queue } = harness({
      backoffMs: 5,
      handler: async () => {
        if (++attempts === 1) throw new Error("transient");
      },
    });

    queue.enqueue("flaky");
    await until(() => queue.stats().completed === 1, "the retry to succeed");

    expect(queue.stats().dead).toBe(0);
    expect(attempts).toBe(2);
    await queue.stop();
  });

  test("rejects writes past capacity instead of growing without bound", async () => {
    // Handlers block, so nothing drains while we fill the buffer.
    const { queue, events } = harness({
      capacity: 3,
      concurrency: 1,
      handler: () => new Promise(() => {}),
    });

    const accepted = [1, 2, 3, 4, 5, 6].map((n) => queue.enqueue(`job-${n}`));

    // One is picked up by the single worker; three fit in the buffer.
    expect(accepted.filter(Boolean).length).toBeLessThanOrEqual(4);
    expect(accepted.filter((j) => j === null).length).toBeGreaterThan(0);
    expect(events.some((e) => e.type === "rejected")).toBe(true);
    await queue.stop();
  });

  test("concurrency caps how many jobs run at once", async () => {
    let running = 0;
    let peak = 0;
    const { queue } = harness({
      capacity: 20,
      concurrency: 3,
      handler: async () => {
        peak = Math.max(peak, ++running);
        await Bun.sleep(60);
        running--;
      },
    });

    for (let i = 0; i < 9; i++) queue.enqueue(`job-${i}`);
    await until(() => queue.stats().completed === 9, "all nine jobs", 6000);

    expect(peak).toBe(3);
    await queue.stop();
  });

  test("setConcurrency is clamped to the worker pool", () => {
    const { queue } = harness();
    expect(queue.setConcurrency(4)).toBe(4);
    expect(queue.setConcurrency(0)).toBe(1);
    expect(queue.setConcurrency(999)).toBe(8);
    return queue.stop();
  });

  test("subscribers can unsubscribe", async () => {
    const seen: QueueEvent[] = [];
    const { queue } = harness();
    const unsubscribe = queue.subscribe((e) => seen.push(e));

    queue.enqueue("a");
    await until(() => queue.stats().completed === 1, "the first job");
    const countWhileSubscribed = seen.length;

    unsubscribe();
    queue.enqueue("b");
    await until(() => queue.stats().completed === 2, "the second job");

    expect(seen.length).toBe(countWhileSubscribed);
    await queue.stop();
  });

  test("stop() aborts the handler's signal and settles the workers", async () => {
    let sawAbort = false;
    const { queue } = harness({
      handler: async (_payload, signal) => {
        await new Promise<void>((resolve) => {
          signal.addEventListener("abort", () => {
            sawAbort = true;
            resolve();
          });
        });
      },
    });

    queue.enqueue("long-running");
    await until(() => queue.stats().active === 1, "the handler to start");

    await queue.stop(); // resolves only once every worker loop has exited
    expect(sawAbort).toBe(true);
  });
});
