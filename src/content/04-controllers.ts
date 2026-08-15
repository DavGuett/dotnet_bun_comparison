import type { Lesson } from "./types.ts";

export const controllers: Lesson = {
  id: "controllers",
  title: "Controllers & Routing",
  tagline: "[ApiController] → Request in, Response out",
  icon: "🛣️",
  minutes: 15,
  blocks: [
    {
      kind: "prose",
      text: "ASP.NET Core gives you a lot for free: routing by attribute, model binding, validation, content negotiation, `IActionResult` mapped to status codes. In Node the framework does much less and you see the wiring. The mental shift: **a handler is a function from `Request` to `Response`.** Everything else is a convenience built on top of that.",
    },
    {
      kind: "compare",
      title: "A CRUD controller, side by side",
      verdict: "Same routes, same status codes. The C# version infers binding and validation from types; the Bun version does both explicitly.",
      csharp: {
        label: "OrdersController.cs — ASP.NET Core",
        code: `[ApiController]
[Route("api/orders")]
public sealed class OrdersController : ControllerBase
{
    private readonly IOrderService _orders;

    public OrdersController(IOrderService orders) => _orders = orders;

    [HttpGet("{id:guid}")]
    public async Task<ActionResult<OrderDto>> GetById(Guid id, CancellationToken ct)
    {
        var order = await _orders.FindAsync(id, ct);
        return order is null ? NotFound() : Ok(order);
    }

    [HttpGet]
    public async Task<ActionResult<IReadOnlyList<OrderDto>>> List(
        [FromQuery] int page = 1,
        [FromQuery] int size = 20,
        CancellationToken ct = default)
        => Ok(await _orders.ListAsync(page, size, ct));

    [HttpPost]
    public async Task<ActionResult<OrderDto>> Create(
        CreateOrder body, CancellationToken ct)
    {
        // [ApiController] already returned 400 if body is invalid
        var created = await _orders.CreateAsync(body, ct);
        return CreatedAtAction(nameof(GetById),
            new { id = created.Id }, created);
    }

    [HttpDelete("{id:guid}")]
    public async Task<IActionResult> Delete(Guid id, CancellationToken ct)
    {
        var removed = await _orders.DeleteAsync(id, ct);
        return removed ? NoContent() : NotFound();
    }
}`,
      },
      ts: {
        label: "orders.controller.ts — Bun.serve routes",
        code: `import { z } from "zod";
import type { OrderService } from "./order.service.ts";

const CreateOrder = z.object({
  sku: z.string().min(1).max(64),
  quantity: z.number().int().positive(),
});

const ListQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  size: z.coerce.number().int().min(1).max(100).default(20),
});

// A "controller" is just an object of handlers. There is no base
// class to inherit and no attributes to discover.
export function ordersController(orders: OrderService) {
  return {
    "/api/orders": {
      async GET(req: Bun.BunRequest) {
        const q = ListQuery.safeParse(
          Object.fromEntries(new URL(req.url).searchParams),
        );
        if (!q.success) return badRequest(q.error);
        return Response.json(await orders.list(q.data.page, q.data.size));
      },

      async POST(req: Bun.BunRequest) {
        const body = CreateOrder.safeParse(await req.json());
        if (!body.success) return badRequest(body.error);

        const created = await orders.create(body.data, req.signal);
        return Response.json(created, {
          status: 201,
          headers: { Location: \`/api/orders/\${created.id}\` },
        });
      },
    },

    // ":id" is a path parameter, typed on req.params
    "/api/orders/:id": {
      async GET(req: Bun.BunRequest<"/api/orders/:id">) {
        const order = await orders.find(req.params.id);
        return order
          ? Response.json(order)
          : new Response(null, { status: 404 });
      },

      async DELETE(req: Bun.BunRequest<"/api/orders/:id">) {
        const removed = await orders.remove(req.params.id);
        return new Response(null, { status: removed ? 204 : 404 });
      },
    },
  };
}

const badRequest = (e: z.ZodError) =>
  Response.json({ errors: e.flatten().fieldErrors }, { status: 400 });`,
      },
      notes: [
        "`ControllerBase` helpers map directly: `Ok(x)` → `Response.json(x)`, `NotFound()` → `new Response(null, { status: 404 })`, `NoContent()` → status 204, `CreatedAtAction` → status 201 + a `Location` header you write yourself.",
        "Model binding is manual: `req.json()`, `req.params`, `new URL(req.url).searchParams`, `req.headers.get(...)`.",
        "Query strings are always strings — `z.coerce.number()` does the `[FromQuery] int` conversion that ASP.NET Core did silently.",
        "`req.signal` is an `AbortSignal` — the `CancellationToken` of the web platform. It aborts when the client disconnects.",
        "Everything returns a `Response`. There is no `IActionResult` abstraction to learn, because there is only one return type.",
      ],
    },
    {
      kind: "live",
      demo: "controller",
      title: "Call the real endpoints",
      description:
        "These routes are actually mounted on the server you are talking to right now. Fire requests and inspect the status codes, headers, and validation errors that come back.",
    },
    { kind: "heading", text: "Routing options" },
    {
      kind: "prose",
      text: "`Bun.serve` has routing built in — no framework required for a simple API. For bigger apps most teams still reach for a router, and **Hono** is the current default: tiny, web-standard, works on Bun, Node, Deno, and edge runtimes alike. **Express** is the old guard; you will meet it in every legacy codebase.",
    },
    {
      kind: "compare",
      title: "Same endpoint, three flavours",
      verdict: "Hono is the sweet spot for anything non-trivial: middleware composition, typed params, and portable across runtimes.",
      csharp: {
        label: "ASP.NET Core Minimal API — for scale",
        code: `var app = WebApplication.Create(args);

app.MapGet("/api/orders/{id:guid}",
    async (Guid id, IOrderService svc) =>
        await svc.FindAsync(id) is { } o
            ? Results.Ok(o)
            : Results.NotFound());

app.Run();`,
      },
      ts: {
        label: "Hono — the ASP.NET-shaped option",
        code: `import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";

const app = new Hono();

// Middleware = the ASP.NET Core pipeline. \`next()\` is \`await next(context)\`.
app.use("*", async (c, next) => {
  const start = performance.now();
  await next();
  c.header("X-Elapsed-Ms", (performance.now() - start).toFixed(1));
});

app.get("/api/orders/:id", async (c) => {
  const order = await orders.find(c.req.param("id"));
  return order ? c.json(order) : c.notFound();
});

app.post("/api/orders", zValidator("json", CreateOrder), async (c) => {
  const body = c.req.valid("json");   // typed AND validated
  return c.json(await orders.create(body), 201);
});

export default app;   // Bun.serve picks this up automatically`,
      },
      notes: [
        "`app.use` is `app.UseX()` — middleware runs in registration order, wrapping the handlers.",
        "`await next()` is the pivot: code before it runs on the way in, code after it runs on the way out. Same as .NET's `RequestDelegate`.",
        "`zValidator` restores the `[ApiController]` behaviour: validate and 400 automatically, then hand you a typed body.",
      ],
    },
    { kind: "heading", text: "The middleware pipeline" },
    {
      kind: "compare",
      title: "Cross-cutting concerns",
      verdict: "Structurally identical. `await next()` is `await _next(context)`.",
      csharp: {
        label: "C# — custom middleware",
        code: `public sealed class TimingMiddleware
{
    private readonly RequestDelegate _next;
    private readonly ILogger<TimingMiddleware> _log;

    public TimingMiddleware(RequestDelegate next,
                            ILogger<TimingMiddleware> log)
        => (_next, _log) = (next, log);

    public async Task InvokeAsync(HttpContext ctx)
    {
        var sw = Stopwatch.StartNew();
        try
        {
            await _next(ctx);              // <- rest of the pipeline
        }
        finally
        {
            _log.LogInformation("{Method} {Path} -> {Status} in {Ms}ms",
                ctx.Request.Method, ctx.Request.Path,
                ctx.Response.StatusCode, sw.ElapsedMilliseconds);
        }
    }
}

app.UseMiddleware<TimingMiddleware>();`,
      },
      ts: {
        label: "TypeScript — a function that wraps a function",
        code: `type Handler = (req: Request) => Response | Promise<Response>;

export function withTiming(next: Handler): Handler {
  return async (req) => {
    const start = performance.now();
    try {
      return await next(req);            // <- rest of the pipeline
    } finally {
      const ms = (performance.now() - start).toFixed(1);
      console.log(\`\${req.method} \${new URL(req.url).pathname} \${ms}ms\`);
    }
  };
}

// Composition is just nesting — the order reads outside-in,
// exactly like consecutive app.UseX() calls.
const handler = withTiming(withAuth(withErrors(routes)));`,
      },
      notes: [
        "There is no `IMiddleware` interface to implement. A middleware is a higher-order function, and composition is function application.",
        "Order matters identically: the first wrapper sees the request first and the response last.",
      ],
    },
    {
      kind: "callout",
      variant: "gotcha",
      title: "Error handling is opt-in",
      body: "There is no `UseExceptionHandler` by default. An unhandled rejection in a handler yields a bare 500 — or, worse, a hung request. Wrap your pipeline in a try/catch middleware that maps domain errors to status codes, and always return a `Response`.",
    },
    {
      kind: "code",
      lang: "ts",
      title: "The exception-handler middleware you should always write",
      code: `export class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
    this.name = "HttpError";
  }
}

export function withErrors(next: Handler): Handler {
  return async (req) => {
    try {
      return await next(req);
    } catch (err) {
      if (err instanceof HttpError) {
        return Response.json({ error: err.message }, { status: err.status });
      }
      // Log the real thing, return something safe.
      console.error("unhandled", err);
      return Response.json({ error: "Internal Server Error" }, { status: 500 });
    }
  };
}

// Usage in a service — reads like throwing from a C# controller:
// throw new HttpError(404, "Order not found");`,
    },
    {
      kind: "table",
      title: "ASP.NET Core → web-standard translation",
      headers: ["ASP.NET Core", "Node / Bun"],
      rows: [
        ["`HttpContext.Request`", "`Request` (a Fetch API object)"],
        ["`HttpContext.Response`", "the `Response` you return"],
        ["`[FromBody] T body`", "`await req.json()` + schema parse"],
        ["`[FromQuery] int page`", "`new URL(req.url).searchParams.get(\"page\")` + coerce"],
        ["`[FromRoute] Guid id`", "`req.params.id` (string — validate it)"],
        ["`Request.Headers[\"X\"]`", "`req.headers.get(\"x\")` (case-insensitive)"],
        ["`Ok(obj)`", "`Response.json(obj)`"],
        ["`BadRequest(errors)`", "`Response.json(errors, { status: 400 })`"],
        ["`NotFound()`", "`new Response(null, { status: 404 })`"],
        ["`File(stream, type)`", "`new Response(Bun.file(path))`"],
        ["`CancellationToken ct`", "`req.signal` (`AbortSignal`)"],
        ["`app.UseCors()`", "set `Access-Control-*` headers in middleware, or `hono/cors`"],
        ["`app.UseExceptionHandler()`", "your own try/catch wrapper"],
      ],
    },
    {
      kind: "callout",
      variant: "tip",
      title: "`Bun.file` streams for free",
      body: "`new Response(Bun.file(\"./big.zip\"))` sets `Content-Type` from the extension, supports range requests, and streams with `sendfile(2)` where possible. It is the `PhysicalFileResult` you did not have to configure.",
    },
  ],
  quiz: [
    {
      id: "ctl-1",
      prompt: "In `Bun.serve` routes, what type does `req.params.id` have for the route `\"/api/orders/:id\"`?",
      options: ["`Guid`", "`number`", "`string` — always", "`unknown`"],
      answer: 2,
      explain:
        "Route segments are text. Unlike `[HttpGet(\"{id:guid}\")]`, there is no route constraint doing conversion or rejection — validate the shape yourself.",
    },
    {
      id: "ctl-2",
      prompt: "The Node equivalent of `CancellationToken ct` on an action method is:",
      options: ["`req.timeout`", "`req.signal` (an `AbortSignal`)", "`process.abort`", "There is no equivalent"],
      answer: 1,
      explain:
        "`AbortSignal` is the web-standard cancellation primitive and it aborts when the client disconnects. Pass it to `fetch` and to your own long-running work.",
    },
    {
      id: "ctl-3",
      prompt: "Your POST handler does `const body = await req.json()` and reads `body.quantity`. A client sends `{}`. What happens?",
      options: [
        "Automatic 400 from the framework",
        "`body.quantity` is `undefined` and the bug surfaces later, wherever it is used",
        "The request throws before reaching the handler",
        "TypeScript prevents this at compile time",
      ],
      answer: 1,
      explain:
        "There is no `[ApiController]` doing model validation. `req.json()` returns whatever parsed — you must schema-parse it at the boundary.",
    },
    {
      id: "ctl-4",
      prompt: "In middleware `async (c, next) => { A(); await next(); B(); }`, when does `B()` run?",
      options: [
        "Before the request reaches the handler",
        "After the downstream handler has produced its response — on the way out",
        "Only if the handler throws",
        "In parallel with the handler",
      ],
      answer: 1,
      explain:
        "Exactly like `await _next(context)` in ASP.NET Core: before-`next` is the inbound path, after-`next` is the outbound path.",
    },
    {
      id: "ctl-5",
      prompt: "You want to return 201 with a `Location` header. Which is correct?",
      options: [
        "`return Response.created(order)`",
        "`return Response.json(order, { status: 201, headers: { Location: url } })`",
        "`return new Response(order, 201)`",
        "`ctx.Response.StatusCode = 201`",
      ],
      answer: 1,
      explain:
        "`Response.json(body, init)` takes a standard `ResponseInit`. There is no `CreatedAtAction` helper — you build the URL yourself.",
    },
  ],
};
