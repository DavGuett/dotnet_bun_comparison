/**
 * A real, working in-process job queue — the `Channel<T>` + `BackgroundService`
 * analogue described in the "Background Work & Queues" lesson.
 *
 * The demo UI drives this exact implementation, so what you see in the lesson
 * is what actually runs.
 */

export interface Job<T> {
  id: string;
  payload: T;
  attempts: number;
  enqueuedAt: number;
}

export type QueueEventType =
  | "enqueued"
  | "started"
  | "succeeded"
  | "failed"
  | "retrying"
  | "dead"
  | "rejected";

export interface QueueEvent {
  seq: number;
  at: number;
  type: QueueEventType;
  jobId: string;
  label: string;
  worker?: number;
  attempt?: number;
  error?: string;
  delayMs?: number;
}

export interface QueueOptions<T> {
  capacity: number;
  concurrency: number;
  maxAttempts: number;
  /** Base delay for exponential backoff, in ms. */
  backoffMs: number;
  handler: (payload: T, signal: AbortSignal, worker: number) => Promise<void>;
  label: (payload: T) => string;
}

export function createQueue<T>(opts: QueueOptions<T>) {
  const pending: Job<T>[] = [];
  const controller = new AbortController();

  /** Parked workers waiting for work — resolved by `enqueue`. */
  const waiters: Array<() => void> = [];

  let seq = 0;
  let active = 0;
  let completed = 0;
  let dead = 0;
  let concurrency = opts.concurrency;

  const listeners = new Set<(e: QueueEvent) => void>();
  /** Ring buffer so a late subscriber still sees recent history. */
  const history: QueueEvent[] = [];
  const HISTORY_LIMIT = 200;

  function emit(e: Omit<QueueEvent, "seq" | "at">) {
    const event: QueueEvent = { ...e, seq: ++seq, at: Date.now() };
    history.push(event);
    if (history.length > HISTORY_LIMIT) history.shift();
    for (const fn of listeners) fn(event);
  }

  function wake() {
    const next = waiters.shift();
    next?.();
  }

  function enqueue(payload: T): Job<T> | null {
    const label = opts.label(payload);
    if (pending.length >= opts.capacity) {
      // = BoundedChannelFullMode.DropWrite
      emit({ type: "rejected", jobId: "-", label, error: "queue full" });
      return null;
    }
    const job: Job<T> = {
      id: crypto.randomUUID().slice(0, 8),
      payload,
      attempts: 0,
      enqueuedAt: Date.now(),
    };
    pending.push(job);
    emit({ type: "enqueued", jobId: job.id, label });
    wake();
    return job;
  }

  /** One `BackgroundService.ExecuteAsync` loop. */
  async function worker(index: number): Promise<void> {
    while (!controller.signal.aborted) {
      // Only run if this worker is within the current concurrency setting,
      // so the UI can dial parallelism up and down live.
      if (index >= concurrency) {
        await new Promise<void>((r) => setTimeout(r, 50));
        continue;
      }

      const job = pending.shift();
      if (!job) {
        // Park until enqueue() wakes us. No polling, no CPU burn.
        await new Promise<void>((resolve) => {
          waiters.push(resolve);
          // Safety net: never park forever, so concurrency changes apply.
          setTimeout(resolve, 250);
        });
        continue;
      }

      active++;
      job.attempts++;
      const label = opts.label(job.payload);
      emit({
        type: "started",
        jobId: job.id,
        label,
        worker: index,
        attempt: job.attempts,
      });

      try {
        await opts.handler(job.payload, controller.signal, index);
        completed++;
        emit({
          type: "succeeded",
          jobId: job.id,
          label,
          worker: index,
          attempt: job.attempts,
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        emit({
          type: "failed",
          jobId: job.id,
          label,
          worker: index,
          attempt: job.attempts,
          error: message,
        });

        if (job.attempts < opts.maxAttempts) {
          const delayMs = opts.backoffMs * 2 ** (job.attempts - 1);
          emit({
            type: "retrying",
            jobId: job.id,
            label,
            attempt: job.attempts,
            delayMs,
          });
          setTimeout(() => {
            if (controller.signal.aborted) return;
            pending.push(job);
            wake();
          }, delayMs);
        } else {
          dead++;
          emit({
            type: "dead",
            jobId: job.id,
            label,
            attempt: job.attempts,
            error: message,
          });
        }
      } finally {
        active--;
      }
    }
  }

  // Start the maximum number of loops; `concurrency` gates how many work.
  const MAX_WORKERS = 8;
  const workers = Array.from({ length: MAX_WORKERS }, (_, i) => worker(i));

  return {
    enqueue,
    stats: () => ({
      pending: pending.length,
      active,
      completed,
      dead,
      concurrency,
      capacity: opts.capacity,
      maxAttempts: opts.maxAttempts,
      workers: MAX_WORKERS,
    }),
    setConcurrency(n: number) {
      concurrency = Math.max(1, Math.min(MAX_WORKERS, Math.trunc(n)));
      for (let i = 0; i < concurrency; i++) wake();
      return concurrency;
    },
    recent: () => history.slice(-60),
    subscribe(fn: (e: QueueEvent) => void) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    reset() {
      pending.length = 0;
      completed = 0;
      dead = 0;
      history.length = 0;
    },
    /** Graceful shutdown. */
    async stop() {
      controller.abort();
      for (const w of waiters.splice(0)) w();
      await Promise.allSettled(workers);
    },
  };
}

export type Queue<T> = ReturnType<typeof createQueue<T>>;
