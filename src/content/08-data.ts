import type { Lesson } from "./types.ts";

export const data: Lesson = {
  id: "data",
  title: "Data Access",
  tagline: "EF Core → Drizzle, Prisma, or plain SQL",
  icon: "🗄️",
  minutes: 13,
  blocks: [
    {
      kind: "prose",
      text: "EF Core is a full ORM: change tracking, migrations, LINQ translated to SQL, lazy loading. The Node ecosystem deliberately sits one level lower. The popular tools are **query builders with types** rather than object-graph mappers — you write something very close to SQL and get a typed result. Most teams find they miss less than expected, because the mapping layer was the part that surprised them.",
    },
    {
      kind: "table",
      title: "The landscape",
      headers: ["Tool", "Closest .NET analogue", "Use when"],
      rows: [
        ["**Drizzle**", "Dapper + FluentMigrator, with LINQ-ish typing", "Default pick: SQL-shaped, fully typed, tiny runtime"],
        ["**Prisma**", "EF Core", "You want migrations, a schema DSL, and a generated client"],
        ["**Kysely**", "A typed SQL builder", "You want SQL with zero abstraction and perfect types"],
        ["`bun:sqlite` / `pg`", "`SqlConnection` + Dapper", "Raw driver — full control, manual mapping"],
        ["**TypeORM**", "EF Core (older, decorator-based)", "Legacy codebases; not recommended for new work"],
      ],
    },
    {
      kind: "compare",
      title: "A query with a filter, a join, and paging",
      verdict: "Drizzle reads like LINQ but maps 1:1 to SQL — there is no query provider deciding what is translatable.",
      csharp: {
        label: "C# — EF Core + LINQ",
        code: `var orders = await _db.Orders
    .Where(o => o.CustomerId == customerId && o.Total > 100m)
    .Include(o => o.Lines)
    .OrderByDescending(o => o.CreatedAt)
    .Skip((page - 1) * size)
    .Take(size)
    .Select(o => new OrderDto(o.Id, o.Total, o.Lines.Count))
    .ToListAsync(ct);`,
      },
      ts: {
        label: "TypeScript — Drizzle",
        code: `import { and, eq, gt, desc, sql } from "drizzle-orm";

const rows = await db
  .select({
    id: orders.id,
    total: orders.total,
    lineCount: sql<number>\`count(\${orderLines.id})\`,
  })
  .from(orders)
  .leftJoin(orderLines, eq(orderLines.orderId, orders.id))
  .where(and(eq(orders.customerId, customerId), gt(orders.total, 100)))
  .groupBy(orders.id)
  .orderBy(desc(orders.createdAt))
  .limit(size)
  .offset((page - 1) * size);

// \`rows\` is typed { id: string; total: number; lineCount: number }[]
// — inferred from the select object, not from a DTO class.`,
      },
      notes: [
        "No `Include`: joins are explicit, so N+1 problems are visible in the code rather than hidden behind lazy loading.",
        "No change tracking. There is no `SaveChanges()` that figures out what you mutated — you write the update.",
        "The result type is inferred from the select shape. Your DTO is the query, not a separate class.",
      ],
    },
    { kind: "heading", text: "Schema and migrations" },
    {
      kind: "compare",
      title: "Defining the model",
      verdict: "Drizzle's schema is TypeScript that both generates the SQL migration and types every query. One definition, both jobs.",
      csharp: {
        label: "C# — entity + DbContext + migration",
        code: `public sealed class Order
{
    public Guid Id { get; set; }
    public string Sku { get; set; } = default!;
    public decimal Total { get; set; }
    public DateTime CreatedAt { get; set; }
}

public sealed class AppDb : DbContext
{
    public DbSet<Order> Orders => Set<Order>();

    protected override void OnModelCreating(ModelBuilder b)
    {
        b.Entity<Order>().Property(o => o.Sku).HasMaxLength(64);
        b.Entity<Order>().HasIndex(o => o.CreatedAt);
    }
}

// dotnet ef migrations add AddOrders
// dotnet ef database update`,
      },
      ts: {
        label: "TypeScript — Drizzle schema",
        code: `import { pgTable, uuid, varchar, numeric, timestamp, index }
  from "drizzle-orm/pg-core";

export const orders = pgTable("orders", {
  id:        uuid("id").primaryKey().defaultRandom(),
  sku:       varchar("sku", { length: 64 }).notNull(),
  total:     numeric("total", { precision: 12, scale: 2 }).notNull(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t) => [index("orders_created_at_idx").on(t.createdAt)]);

// The row types come out of the schema — no separate entity class:
export type Order    = typeof orders.$inferSelect;
export type NewOrder = typeof orders.$inferInsert;

// bunx drizzle-kit generate    (= migrations add)
// bunx drizzle-kit migrate     (= database update)`,
      },
      notes: [
        "`$inferSelect` / `$inferInsert` are the `z.infer` pattern again: derive the type from the definition.",
        "Insert and select types differ — defaults and generated columns are optional on insert. EF hides this; Drizzle makes it a type.",
      ],
    },
    {
      kind: "heading",
      text: "bun:sqlite — batteries included",
    },
    {
      kind: "prose",
      text: "Bun ships a synchronous SQLite driver built into the runtime. It is genuinely fast, needs no dependency, and is perfect for local development, tests, caches, and small services. **This course app uses it** to store your quiz progress — the demo below queries the real database.",
    },
    {
      kind: "code",
      lang: "ts",
      title: "bun:sqlite in full",
      code: `import { Database } from "bun:sqlite";

const db = new Database("app.db", { create: true });
db.exec("PRAGMA journal_mode = WAL");   // concurrent readers

db.run(\`
  CREATE TABLE IF NOT EXISTS orders (
    id         TEXT PRIMARY KEY,
    sku        TEXT NOT NULL,
    total      REAL NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  )
\`);

// Prepared statements — parameterised, cached, reusable.
const insert = db.prepare(
  "INSERT INTO orders (id, sku, total) VALUES ($id, $sku, $total)",
);
const byCustomer = db.query<Order, [string]>(
  "SELECT * FROM orders WHERE customer_id = ? ORDER BY created_at DESC",
);

insert.run({ $id: crypto.randomUUID(), $sku: "SKU-1", $total: 19.99 });
const rows = byCustomer.all("cus_1");   // typed Order[]
const one  = byCustomer.get("cus_1");   // Order | null

// Transactions: the callback is atomic, and nests correctly.
const importAll = db.transaction((items: NewOrder[]) => {
  for (const it of items) insert.run(it);
  return items.length;
});
importAll(batch);   // BEGIN ... COMMIT, or ROLLBACK if it throws`,
    },
    {
      kind: "live",
      demo: "sqlite",
      title: "Query the live database",
      description:
        "Run real SQL against this app's `bun:sqlite` database — the one holding your quiz progress. Read-only, and the timing is measured server-side.",
    },
    {
      kind: "callout",
      variant: "gotcha",
      title: "`bun:sqlite` is synchronous — on purpose",
      body: "SQLite reads are microseconds, so the driver skips the async overhead entirely. That is fine, but remember it blocks the loop: a query scanning a million rows freezes every other request. Index properly, and keep long analytical queries out of the request path.",
    },
    {
      kind: "compare",
      title: "Transactions and units of work",
      verdict: "No `SaveChanges()`, no implicit unit of work — the transaction is a function you wrap your writes in.",
      csharp: {
        label: "C# — EF Core",
        code: `using var tx = await _db.Database.BeginTransactionAsync(ct);
try
{
    _db.Orders.Add(order);
    _db.Inventory.Update(item);
    await _db.SaveChangesAsync(ct);    // one round trip, one tx
    await tx.CommitAsync(ct);
}
catch
{
    await tx.RollbackAsync(ct);
    throw;
}`,
      },
      ts: {
        label: "TypeScript — Drizzle / node-postgres",
        code: `await db.transaction(async (tx) => {
  await tx.insert(orders).values(order);
  await tx.update(inventory)
          .set({ qty: sql\`\${inventory.qty} - \${order.quantity}\` })
          .where(eq(inventory.sku, order.sku));

  // Throwing rolls back. Returning commits. No explicit commit call.
  if (order.quantity > 100) throw new Error("too large");
});`,
      },
      notes: [
        "Every statement inside the callback goes through `tx`, not `db`. Using `db` by mistake escapes the transaction silently — the one real footgun here.",
        "There is no identity map or change tracker, so no surprise UPDATEs on commit. What you wrote is what runs.",
      ],
    },
    {
      kind: "callout",
      variant: "tip",
      title: "Connection pooling still applies",
      body: "For Postgres, use `pg`'s `Pool` (or Bun's `Bun.sql`) and create it **once** at startup — the same rule as a `DbContext` factory over a pooled `SqlConnection`. Creating a client per request exhausts the server's connection slots in exactly the way you would expect.",
    },
  ],
  quiz: [
    {
      id: "d-1",
      prompt: "The biggest conceptual difference between EF Core and Drizzle is:",
      options: [
        "Drizzle does not support joins",
        "Drizzle has no change tracking or identity map — you write every write explicitly",
        "Drizzle only works with SQLite",
        "Drizzle requires raw SQL strings",
      ],
      answer: 1,
      explain:
        "There is no `SaveChanges()` diffing a graph of tracked entities. That removes a large class of surprises, at the cost of writing the updates yourself.",
    },
    {
      id: "d-2",
      prompt: "In Drizzle, where does the result type of a query come from?",
      options: [
        "A DTO class you declare",
        "Inferred from the `.select({...})` shape and the table schema",
        "`any`, then cast",
        "A code generator run at build time",
      ],
      answer: 1,
      explain:
        "Types flow from the schema through the builder. Change a column and every query that touches it fails to compile — the payoff for defining the schema in TypeScript.",
    },
    {
      id: "d-3",
      prompt: "`bun:sqlite` queries are synchronous. What follows?",
      options: [
        "They run on a background thread",
        "A slow query blocks the event loop and therefore every concurrent request",
        "They cannot be used in an async handler",
        "They are always faster than async drivers",
      ],
      answer: 1,
      explain:
        "Sync means no yield point. Fine for indexed microsecond lookups, dangerous for table scans.",
    },
    {
      id: "d-4",
      prompt: "Inside `db.transaction(async (tx) => { ... })`, you accidentally write `db.insert(...)` instead of `tx.insert(...)`. What happens?",
      options: [
        "A compile error",
        "It joins the transaction anyway",
        "It runs outside the transaction and is not rolled back on failure",
        "It deadlocks",
      ],
      answer: 2,
      explain:
        "The transaction is bound to the `tx` handle, not ambient like a `TransactionScope`. This is the classic bug — grep for it in review.",
    },
    {
      id: "d-5",
      prompt: "Why do Drizzle's insert and select types differ (`$inferInsert` vs `$inferSelect`)?",
      options: [
        "Insert types are always partial",
        "Columns with defaults or generated values are optional on insert but always present on select",
        "Select types include navigation properties",
        "They are identical aliases",
      ],
      answer: 1,
      explain:
        "It encodes in the type system what EF handles at runtime: you need not supply `id` or `created_at`, but you will always get them back.",
    },
  ],
};
