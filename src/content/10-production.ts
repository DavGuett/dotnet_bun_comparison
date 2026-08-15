import type { Lesson } from "./types.ts";

export const production: Lesson = {
  id: "production",
  title: "Config, Logging & Shipping",
  tagline: "appsettings.json → env vars, ILogger → pino, and scaling out",
  icon: "🚢",
  minutes: 12,
  blocks: [
    { kind: "heading", text: "Configuration" },
    {
      kind: "prose",
      text: "`IConfiguration` layers JSON files, environment variables, user secrets, and Key Vault into one typed tree. Node has `process.env` — a flat `Record<string, string | undefined>` and nothing else. Bun improves the ergonomics by loading `.env` files automatically, but the typing and validation are still yours to build.",
    },
    {
      kind: "compare",
      title: "Typed, validated configuration",
      verdict: "Replace the options pattern with a single schema parsed at startup, so a missing variable is a boot failure rather than a 3am `undefined`.",
      csharp: {
        label: "C# — options pattern",
        code: `// appsettings.json
// { "Database": { "ConnectionString": "...", "PoolSize": 20 } }

public sealed class DatabaseOptions
{
    [Required] public string ConnectionString { get; init; } = default!;
    [Range(1, 100)] public int PoolSize { get; init; } = 10;
}

builder.Services
    .AddOptions<DatabaseOptions>()
    .Bind(builder.Configuration.GetSection("Database"))
    .ValidateDataAnnotations()
    .ValidateOnStart();

// Injected as IOptions<DatabaseOptions>`,
      },
      ts: {
        label: "TypeScript — parse env once, at boot",
        code: `import { z } from "zod";

const Env = z.object({
  NODE_ENV: z.enum(["development", "test", "production"])
             .default("development"),
  PORT: z.coerce.number().int().default(3000),
  DATABASE_URL: z.string().url(),
  DB_POOL_SIZE: z.coerce.number().int().min(1).max(100).default(10),
  LOG_LEVEL: z.enum(["debug", "info", "warn", "error"]).default("info"),
});

// Throws at import time if anything is missing or malformed:
// the ValidateOnStart() equivalent. Fail loudly, before serving.
export const env = Env.parse(process.env);

// \`env\` is fully typed everywhere. env.PORT is a number, not a string.`,
      },
      notes: [
        "Everything in `process.env` is a **string** — `z.coerce.number()` does the binding conversion.",
        "Bun loads `.env`, `.env.local`, and `.env.<NODE_ENV>` automatically. No `dotenv` package needed.",
        "There is no user-secrets store; in development use `.env.local` and add it to `.gitignore`.",
        "Import `env` rather than reading `process.env` in scattered places — one validated source, one failure point.",
      ],
    },
    {
      kind: "callout",
      variant: "gotcha",
      title: "`NODE_ENV` is a convention, not a framework feature",
      body: "There is no `IWebHostEnvironment` and no `ASPNETCORE_ENVIRONMENT` magic. Nothing changes behaviour based on `NODE_ENV` except the libraries that choose to read it (React, Express). Branch on it yourself, explicitly.",
    },
    { kind: "heading", text: "Logging" },
    {
      kind: "compare",
      title: "Structured logging",
      verdict: "`pino` is the `Serilog` of Node: structured, JSON-first, fast. `console.log` is `Console.WriteLine` — fine for scripts, not for a service.",
      csharp: {
        label: "C# — ILogger + Serilog",
        code: `_log.LogInformation(
    "Order {OrderId} created for {CustomerId} at {Total:C}",
    order.Id, order.CustomerId, order.Total);

_log.LogError(ex, "Failed to charge {OrderId}", order.Id);

// Scopes attach context to everything logged inside
using (_log.BeginScope(new Dictionary<string, object>
       { ["RequestId"] = ctx.TraceIdentifier }))
{
    ...
}`,
      },
      ts: {
        label: "TypeScript — pino",
        code: `import pino from "pino";

export const log = pino({
  level: env.LOG_LEVEL,
  // Pretty output in dev, raw JSON in production (for the log shipper)
  transport: env.NODE_ENV === "development"
    ? { target: "pino-pretty" }
    : undefined,
  redact: ["req.headers.authorization", "*.password"],
});

// Structured fields go in the FIRST argument, message second —
// the opposite order from ILogger. This trips everyone up once.
log.info({ orderId: order.id, customerId, total }, "order created");

log.error({ err, orderId: order.id }, "failed to charge");

// Child loggers = BeginScope: context inherited by every call
const reqLog = log.child({ requestId: crypto.randomUUID() });
reqLog.info("handling");   // includes requestId automatically`,
      },
      notes: [
        "Object first, message second. `log.info(\"user\", obj)` logs the object as an unnamed extra field — a common silent mistake.",
        "`log.child({...})` is `BeginScope` and is the right way to attach a request ID; combine it with `AsyncLocalStorage` to avoid threading the logger everywhere.",
        "`err` is a special key: pino serialises `Error` objects (stack included) only when they are under `err`.",
      ],
    },
    { kind: "heading", text: "Scaling out" },
    {
      kind: "prose",
      text: "This is the structural difference that shapes deployment. ASP.NET Core uses every core in one process, so one container often suffices. **A Node process uses one core.** To use a 4-core box you run 4 processes — via a cluster module, or (more commonly today) 4 replicas behind a load balancer.",
    },
    {
      kind: "table",
      title: "Operational translation",
      headers: ["Concern", ".NET", "Node / Bun"],
      rows: [
        ["Use all cores", "Automatic — thread pool", "N processes: `reusePort`, `cluster`, or N replicas"],
        ["Health checks", "`AddHealthChecks()` + `/health`", "A route you write returning 200"],
        ["Graceful shutdown", "`IHostApplicationLifetime`", "`process.on(\"SIGTERM\", ...)` — you write it"],
        ["Metrics", "`System.Diagnostics.Metrics`", "`prom-client`, or OpenTelemetry"],
        ["Tracing", "OpenTelemetry .NET", "`@opentelemetry/sdk-node` (works on Bun)"],
        ["In-process cache", "`IMemoryCache`", "A `Map` — remember it is per process"],
        ["Distributed cache", "`IDistributedCache`", "`ioredis` / `redis`"],
        ["Container base", "`mcr.microsoft.com/dotnet/aspnet`", "`oven/bun:1-slim`"],
        ["Single-file deploy", "`PublishSingleFile`", "`bun build --compile`"],
      ],
    },
    {
      kind: "code",
      lang: "ts",
      title: "Using every core with Bun's reusePort",
      code: `// Each process binds the SAME port; the kernel load-balances
// incoming connections across them. No proxy, no cluster module.
import { cpus } from "node:os";

if (env.NODE_ENV === "production" && !process.env.WORKER) {
  for (let i = 0; i < cpus().length; i++) {
    Bun.spawn([process.execPath, import.meta.path], {
      env: { ...process.env, WORKER: String(i) },
      stdio: ["inherit", "inherit", "inherit"],
    });
  }
} else {
  Bun.serve({
    port: env.PORT,
    reusePort: true,      // SO_REUSEPORT — the key flag
    fetch: handler,
  });
}

// Consequence: in-memory state is now per-process. Sessions,
// caches, rate limiters, and queues must move to Redis.`,
    },
    {
      kind: "code",
      lang: "text",
      title: "A production Dockerfile",
      code: `# --- build ---
FROM oven/bun:1 AS build
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile
COPY . .
RUN bunx tsc --noEmit                 # the type-check Bun skips at runtime
RUN bun build ./src/server.ts --target=bun --outdir ./dist

# --- run ---
FROM oven/bun:1-slim
WORKDIR /app
COPY --from=build /app/dist ./dist
COPY --from=build /app/node_modules ./node_modules
ENV NODE_ENV=production
USER bun
EXPOSE 3000
CMD ["bun", "run", "dist/server.js"]`,
    },
    {
      kind: "callout",
      variant: "trap",
      title: "In-memory state stops working the moment you scale",
      body: "The rate limiter in a `Map`, the session store, the in-process job queue, the cached config — all of them silently become per-replica. In .NET this bites you at the second container; in Node it bites you at the second **process on the same machine**, which arrives much sooner. Assume multi-process from day one.",
    },
    {
      kind: "callout",
      variant: "tip",
      title: "The health endpoint you should ship",
      body: "Two routes, not one: `/health/live` returns 200 as long as the process is up (restart me if this fails), and `/health/ready` checks dependencies like the database (stop sending me traffic if this fails). That is exactly the liveness/readiness split `AddHealthChecks` gives you, and Kubernetes expects both.",
    },
    {
      kind: "code",
      lang: "ts",
      title: "Putting it together — a complete server",
      code: `import { env } from "./env.ts";
import { log } from "./log.ts";
import { createQueue } from "./queue.ts";
import { Database } from "bun:sqlite";

const db = new Database(env.DATABASE_URL);
const queue = createQueue({ /* ... */ });

const server = Bun.serve({
  port: env.PORT,
  reusePort: true,
  routes: {
    "/health/live":  () => new Response("ok"),
    "/health/ready": () => {
      try {
        db.query("SELECT 1").get();
        return Response.json({ status: "ready" });
      } catch (err) {
        log.error({ err }, "readiness failed");
        return Response.json({ status: "degraded" }, { status: 503 });
      }
    },
    "/api/orders": ordersController(orders),
  },
  error(err) {
    log.error({ err }, "unhandled");
    return Response.json({ error: "Internal Server Error" }, { status: 500 });
  },
});

log.info({ port: server.port, pid: process.pid }, "listening");

for (const sig of ["SIGTERM", "SIGINT"] as const) {
  process.on(sig, () => {
    void (async () => {
      log.info({ sig }, "draining");
      await server.stop(false);   // finish in-flight requests
      await queue.stop();
      db.close();
      process.exit(0);
    })();
  });
}`,
    },
  ],
  quiz: [
    {
      id: "p-1",
      prompt: "`process.env.PORT` is `\"3000\"`. You pass it to a function expecting `number`. TypeScript:",
      options: [
        "Catches it — `process.env` is typed `Record<string, string | undefined>`, so it will not compile",
        "Coerces it automatically",
        "Allows it silently",
        "Throws at runtime",
      ],
      answer: 0,
      explain:
        "The type is right, but it only helps if you read env through typed code. Parse and coerce once at startup — that is the `ValidateOnStart` equivalent.",
    },
    {
      id: "p-2",
      prompt: "You have a 4-core machine and one Bun process. How much CPU can it use?",
      options: [
        "All 4 cores — the runtime parallelises",
        "One core — JavaScript execution is single-threaded; run multiple processes",
        "2 cores, one for I/O",
        "It depends on `UV_THREADPOOL_SIZE`",
      ],
      answer: 1,
      explain:
        "I/O uses background threads, but *your code* runs on one. Use `reusePort` with N processes, or N replicas, to use the whole box.",
    },
    {
      id: "p-3",
      prompt: "In pino, the correct call is:",
      options: [
        "`log.info(\"order created\", { orderId })`",
        "`log.info({ orderId }, \"order created\")`",
        "`log.info(\"order created {orderId}\", orderId)`",
        "`log.info(orderId, \"order created\")`",
      ],
      answer: 1,
      explain:
        "Structured fields first, message second — the reverse of `ILogger`'s template-then-args order. The wrong order still 'works', which is what makes it easy to miss.",
    },
    {
      id: "p-4",
      prompt: "The `IHostApplicationLifetime` / graceful-shutdown equivalent in Node is:",
      options: [
        "Automatic on SIGTERM",
        "A `process.on(\"SIGTERM\")` handler you write, draining connections before exiting",
        "`server.close()` called by the runtime",
        "A Dockerfile setting",
      ],
      answer: 1,
      explain:
        "Nothing is automatic. Without the handler, SIGTERM kills the process instantly and every in-flight request is dropped during a rolling deploy.",
    },
    {
      id: "p-5",
      prompt: "A rate limiter stored in a `Map` breaks when you switch to `reusePort` with 4 processes because:",
      options: [
        "`Map` is not thread-safe",
        "Each process has its own `Map`, so the effective limit becomes 4x",
        "`Map` cannot hold enough entries",
        "`reusePort` clears memory",
      ],
      answer: 1,
      explain:
        "Per-process state stops being global the instant there is more than one process. Move shared state to Redis — the same reasoning as `IDistributedCache` over `IMemoryCache`.",
    },
  ],
};
