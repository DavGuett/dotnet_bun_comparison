import type { Lesson } from "./types.ts";

export const di: Lesson = {
  id: "dependency-injection",
  title: "Dependency Injection",
  tagline: "No container, no lifetimes — just functions and closures",
  icon: "🔌",
  minutes: 12,
  blocks: [
    {
      kind: "prose",
      text: "`IServiceCollection` is so central to .NET that its absence is disorienting. Node has no built-in container and the ecosystem mostly does not want one. The replacement is **manual composition**: build your dependencies once at startup and pass them in. It is less magic, more typing, and considerably easier to trace.",
    },
    {
      kind: "compare",
      title: "Registering and resolving a service",
      verdict: "Constructor injection becomes a factory function that closes over its dependencies. The composition root is a file, not a container.",
      csharp: {
        label: "C# — Program.cs + constructor injection",
        code: `// Registration
builder.Services.AddSingleton<IClock, SystemClock>();
builder.Services.AddScoped<IOrderRepository, SqlOrderRepository>();
builder.Services.AddScoped<IOrderService, OrderService>();

// Consumption — the container resolves the graph
public sealed class OrderService : IOrderService
{
    private readonly IOrderRepository _repo;
    private readonly IClock _clock;
    private readonly ILogger<OrderService> _log;

    public OrderService(IOrderRepository repo, IClock clock,
                        ILogger<OrderService> log)
        => (_repo, _clock, _log) = (repo, clock, log);

    public async Task<Order> CreateAsync(CreateOrder cmd, CancellationToken ct)
    {
        var order = new Order(Guid.NewGuid(), cmd.Sku, _clock.UtcNow);
        await _repo.AddAsync(order, ct);
        _log.LogInformation("Created {OrderId}", order.Id);
        return order;
    }
}`,
      },
      ts: {
        label: "TypeScript — a factory that closes over deps",
        code: `// The "interface" is structural — no \`implements\` needed anywhere.
export interface Clock { now(): Date }
export interface OrderRepository {
  add(o: Order): Promise<void>;
  find(id: string): Promise<Order | null>;
}

export interface Deps {
  repo: OrderRepository;
  clock: Clock;
  log: Logger;
}

// This is "constructor injection". The closure IS the private field set.
export function createOrderService({ repo, clock, log }: Deps) {
  return {
    async create(cmd: CreateOrder): Promise<Order> {
      const order = { id: crypto.randomUUID(), sku: cmd.sku, at: clock.now() };
      await repo.add(order);
      log.info({ orderId: order.id }, "created");
      return order;
    },

    find: (id: string) => repo.find(id),
  };
}

// The return type is inferred — this is your \`IOrderService\`.
export type OrderService = ReturnType<typeof createOrderService>;`,
      },
      notes: [
        "`ReturnType<typeof factory>` gives you the interface for free, and it can never drift from the implementation.",
        "Destructuring the deps in the parameter list (`{ repo, clock }`) reads like a constructor and keeps call sites named rather than positional.",
        "A class works too, and is perfectly idiomatic if you prefer it. The factory is just more common in modern Node.",
      ],
    },
    { kind: "heading", text: "Lifetimes, without a container" },
    {
      kind: "table",
      title: "The three lifetimes",
      headers: ["ASP.NET Core", "Node equivalent", "How"],
      rows: [
        ["`AddSingleton<T>`", "A value created once in the composition root", "Build it at startup; module-level `const` also works"],
        ["`AddScoped<T>`", "A value created per request", "Create it inside the handler, or pass a per-request context object"],
        ["`AddTransient<T>`", "Call the factory again", "Just call the function"],
      ],
    },
    {
      kind: "compare",
      title: "Per-request (scoped) dependencies",
      verdict: "Scoped becomes 'created inside the request handler and passed down'. Explicit, and impossible to leak into a singleton by accident.",
      csharp: {
        label: "C# — the container manages the scope",
        code: `builder.Services.AddScoped<IUnitOfWork, EfUnitOfWork>();
builder.Services.AddScoped<ICurrentUser, HttpCurrentUser>();

// Every service in the request graph gets the SAME instance,
// disposed when the request ends.
public OrdersController(IUnitOfWork uow, ICurrentUser user) { ... }`,
      },
      ts: {
        label: "TypeScript — build the scope yourself",
        code: `// Singletons: built once, at startup.
const singletons = {
  db: new Database("app.db"),
  clock: { now: () => new Date() },
  log: createLogger(),
};

// Scoped: a small factory called per request.
function requestScope(req: Request) {
  const uow = singletons.db.transaction();   // per-request
  const user = authenticate(req);            // per-request
  return { ...singletons, uow, user, signal: req.signal };
}
export type Ctx = ReturnType<typeof requestScope>;

// Handlers take the scope as their first argument.
async function createOrder(ctx: Ctx, body: CreateOrder) {
  const svc = createOrderService(ctx);
  return svc.create(body);
}

// Disposal is your job — the equivalent of the scope's Dispose().
async function handle(req: Request) {
  const ctx = requestScope(req);
  try {
    return await route(ctx, req);
  } finally {
    await ctx.uow.dispose();
  }
}`,
      },
      notes: [
        "The classic ASP.NET bug — injecting a scoped `DbContext` into a singleton — is structurally impossible here, because you can only pass what you already have.",
        "`try/finally` is your `using` scope. `await using` exists too, via `Symbol.asyncDispose` in newer runtimes.",
        "Threading `ctx` through every function feels verbose at first. It is also the thing that makes the code trivially testable.",
      ],
    },
    {
      kind: "callout",
      variant: "gotcha",
      title: "`AsyncLocal<T>` does exist — use it sparingly",
      body: "`AsyncLocalStorage` from `node:async_hooks` is the direct analogue and is the right tool for ambient concerns that would pollute every signature: request IDs, trace context, the current tenant. Reaching for it to avoid passing your services around, though, just rebuilds a service locator — with the same testability problems it has in C#.",
    },
    {
      kind: "code",
      lang: "ts",
      title: "AsyncLocalStorage — the `AsyncLocal<T>` / `HttpContext.Current` analogue",
      code: `import { AsyncLocalStorage } from "node:async_hooks";

interface RequestContext { requestId: string; userId?: string }

const als = new AsyncLocalStorage<RequestContext>();

export const currentRequest = () => als.getStore();

export function withRequestContext(next: Handler): Handler {
  return (req) =>
    als.run({ requestId: crypto.randomUUID() }, () => next(req));
}

// Anywhere deeper in the call stack, with no parameter threading:
function log(msg: string) {
  console.log(\`[\${currentRequest()?.requestId ?? "-"}] \${msg}\`);
}`,
    },
    { kind: "heading", text: "Testing: the actual payoff" },
    {
      kind: "compare",
      title: "Substituting a dependency in a test",
      verdict: "No mocking framework, no container configuration — a fake is any object with the right shape.",
      csharp: {
        label: "C# — Moq + a service provider",
        code: `var repo = new Mock<IOrderRepository>();
repo.Setup(r => r.AddAsync(It.IsAny<Order>(), default))
    .Returns(Task.CompletedTask);

var clock = new Mock<IClock>();
clock.SetupGet(c => c.UtcNow).Returns(new DateTime(2026, 1, 1));

var svc = new OrderService(repo.Object, clock.Object,
                           NullLogger<OrderService>.Instance);

var order = await svc.CreateAsync(new CreateOrder("SKU-1", 2), default);

repo.Verify(r => r.AddAsync(order, default), Times.Once);`,
      },
      ts: {
        label: "TypeScript — object literals are the mocks",
        code: `import { test, expect } from "bun:test";

test("create stamps the current time and persists", async () => {
  const saved: Order[] = [];

  const svc = createOrderService({
    repo: {
      add: async (o) => { saved.push(o); },
      find: async () => null,
    },
    clock: { now: () => new Date("2026-01-01") },
    log: { info() {}, error() {} },
  });

  const order = await svc.create({ sku: "SKU-1", quantity: 2 });

  expect(saved).toHaveLength(1);
  expect(order.at.toISOString()).toBe("2026-01-01T00:00:00.000Z");
});`,
      },
      notes: [
        "Structural typing means an object literal satisfying the interface *is* an implementation. No `Mock<T>`, no proxy generation.",
        "If a fake needs call-tracking, `bun:test` ships `mock()` / `spyOn()` — but a captured array is usually clearer.",
      ],
    },
    {
      kind: "callout",
      variant: "tip",
      title: "When you genuinely want a container",
      body: "For very large graphs, `tsyringe`, `InversifyJS`, and `Awilix` exist and behave much like `IServiceCollection` (Awilix even does scoped lifetimes properly). Most Node teams find manual wiring scales further than expected — try it first, and adopt a container when the composition root actually becomes painful, not before.",
    },
  ],
  quiz: [
    {
      id: "di-1",
      prompt: "What is the closest Node equivalent of `AddSingleton<IClock, SystemClock>()`?",
      options: [
        "A class with a static constructor",
        "A value created once in the composition root and passed to whatever needs it",
        "An `AsyncLocalStorage` store",
        "`Object.freeze` on the instance",
      ],
      answer: 1,
      explain:
        "Singleton means 'one instance for the process'. Creating it once at startup — or as module-level state — achieves exactly that, without a container.",
    },
    {
      id: "di-2",
      prompt: "`export type OrderService = ReturnType<typeof createOrderService>;` — why is this idiomatic?",
      options: [
        "It makes the service a singleton",
        "It derives the interface from the implementation, so the two can never drift apart",
        "It enables runtime reflection over the service",
        "It is required for the factory to be exported",
      ],
      answer: 1,
      explain:
        "Same spirit as `z.infer` for schemas: one source of truth. Write a hand-maintained interface only when you need several implementations to conform to a contract you control.",
    },
    {
      id: "di-3",
      prompt: "Which ASP.NET Core bug class disappears with manual composition?",
      options: [
        "Circular dependencies",
        "Captive dependencies — a scoped service accidentally captured by a singleton",
        "Missing registrations",
        "Constructor over-injection",
      ],
      answer: 1,
      explain:
        "You cannot capture a per-request value in a startup-time object without writing code that obviously does so. The lifetime mismatch becomes visible rather than resolved at runtime.",
    },
    {
      id: "di-4",
      prompt: "You need a request ID available deep in the call stack without adding a parameter to twenty functions. The Node tool is:",
      options: [
        "A global mutable variable",
        "`AsyncLocalStorage` from `node:async_hooks`",
        "`process.env`",
        "A singleton service",
      ],
      answer: 1,
      explain:
        "It is the `AsyncLocal<T>` analogue and it correctly follows async continuations. A global would be shared across all in-flight requests — a real bug, since many requests interleave on one thread.",
    },
    {
      id: "di-5",
      prompt: "To fake `IOrderRepository` in a Bun test you need:",
      options: [
        "A mocking library that generates a proxy",
        "A class that explicitly `implements OrderRepository`",
        "Any object literal with matching method shapes",
        "A registered test container",
      ],
      answer: 2,
      explain:
        "Structural typing again: `{ add: async () => {}, find: async () => null }` is a valid `OrderRepository` because it has the right members.",
    },
  ],
};
