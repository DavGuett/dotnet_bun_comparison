import type { Lesson } from "./types.ts";

export const types: Lesson = {
  id: "types-and-dtos",
  title: "Classes, Records & DTOs",
  tagline: "Structural typing, erasure, and why you need a validator",
  icon: "🧬",
  minutes: 16,
  blocks: [
    {
      kind: "prose",
      text: "This is the module where .NET instincts hurt the most. Two things are different in ways that cascade through an entire codebase: TypeScript types are **structural**, not nominal — and they are **erased**, so nothing survives to runtime.",
    },
    { kind: "heading", text: "1. Structural typing: shape is identity" },
    {
      kind: "compare",
      title: "Two unrelated types that are interchangeable",
      verdict: "C# asks 'does it declare that it implements this?'. TypeScript asks 'does it have these members?'",
      csharp: {
        label: "C# — nominal. This does not compile.",
        code: `public record Point(int X, int Y);
public record Vector(int X, int Y);

Point p = new Vector(1, 2);
// error CS0029: cannot implicitly convert Vector to Point
// Identical shape, different name, therefore different type.`,
      },
      ts: {
        label: "TypeScript — structural. This compiles.",
        code: `interface Point  { x: number; y: number }
interface Vector { x: number; y: number }

const p: Point = { x: 1, y: 2 } satisfies Vector;  // fine
const v: Vector = p;                                // also fine

// Nothing declares a relationship. The shapes match, so
// the types are compatible. Full stop.`,
      },
      notes: [
        "You never write `implements` to satisfy an interface — matching the shape is enough. `implements` on a class is only a compile-time assertion that you did.",
        "Excess properties are allowed when passing a variable, but rejected on an *object literal* assigned directly. That surprising asymmetry is a deliberate typo-catcher.",
        "If you genuinely need nominal typing (e.g. `UserId` must not be assignable to `OrderId`), use a branded type — shown below.",
      ],
    },
    {
      kind: "code",
      lang: "ts",
      title: "Branded types — nominal typing when you actually want it",
      code: `type Brand<T, B extends string> = T & { readonly __brand: B };

type UserId  = Brand<string, "UserId">;
type OrderId = Brand<string, "OrderId">;

const asUserId = (s: string) => s as UserId;

function loadUser(id: UserId) { /* ... */ }

loadUser(asUserId("u_1"));       // ok
loadUser("u_1");                 // error: string is not UserId
declare const o: OrderId;
loadUser(o);                     // error: OrderId is not UserId

// The \`__brand\` property does not exist at runtime. It is a
// phantom marker that only the type-checker can see.`,
    },
    { kind: "heading", text: "2. Erasure: your DTO does not exist at runtime" },
    {
      kind: "prose",
      text: "In .NET, `typeof(CreateOrder)` gives you a `Type` with properties, attributes, and everything ASP.NET Core needs to bind and validate a request body automatically. In TypeScript, `interface CreateOrder` compiles to **nothing**. There is no reflection, no attribute metadata, and therefore **no automatic model validation**. You must validate explicitly at the boundary.",
    },
    {
      kind: "compare",
      title: "Request DTO + validation",
      verdict: "Same guarantee, different mechanism: attributes + reflection vs. a schema object that is simultaneously a validator and the source of the type.",
      csharp: {
        label: "C# — DataAnnotations, validated by the framework",
        code: `public sealed record CreateOrder
{
    [Required, StringLength(64)]
    public string Sku { get; init; } = default!;

    [Range(1, 100)]
    public int Quantity { get; init; }

    [EmailAddress]
    public string? NotifyEmail { get; init; }
}

// [ApiController] triggers automatic 400 responses
// when ModelState is invalid. You write nothing.`,
      },
      ts: {
        label: "TypeScript — a schema you call yourself",
        code: `import { z } from "zod";

export const CreateOrder = z.object({
  sku:         z.string().min(1).max(64),
  quantity:    z.number().int().min(1).max(100),
  notifyEmail: z.string().email().optional(),
});

// The type is DERIVED from the schema — one source of truth.
export type CreateOrder = z.infer<typeof CreateOrder>;
// => { sku: string; quantity: number; notifyEmail?: string }

const parsed = CreateOrder.safeParse(await req.json());
if (!parsed.success) {
  return Response.json(
    { errors: parsed.error.flatten().fieldErrors },
    { status: 400 },
  );
}
parsed.data; // fully typed, fully validated`,
      },
      notes: [
        "`z.infer<typeof Schema>` is the key move: declare the schema once, get the static type for free. Never hand-write both.",
        "Zod is the common choice; Valibot and ArkType are lighter alternatives. Bun ships no validator, so pick one.",
        "Naming the type and the schema the same is idiomatic — TypeScript keeps types and values in separate namespaces.",
      ],
    },
    {
      kind: "callout",
      variant: "trap",
      title: "`as CreateOrder` is a lie, not a cast",
      body: "`const body = await req.json() as CreateOrder` compiles and does absolutely nothing at runtime. It is not a cast — it is you telling the compiler to stop asking questions. Untrusted JSON typed this way will happily flow through your app as `undefined` until it explodes three layers down. This is the single most common bug .NET developers write in their first TypeScript month.",
    },
    {
      kind: "live",
      demo: "validation",
      title: "Try it: cast vs. parse",
      description:
        "Send a deliberately malformed payload to two real endpoints on this server — one that casts with `as`, one that parses with a schema. Watch where the failure surfaces.",
    },
    { kind: "heading", text: "3. The type toolbox" },
    {
      kind: "table",
      title: "C# construct → TypeScript equivalent",
      headers: ["C#", "TypeScript", "Notes"],
      rows: [
        ["`class Foo { }`", "`class Foo { }`", "Exists, but is used far less — plain objects dominate"],
        ["`record Point(int X, int Y)`", "`type Point = { x: number; y: number }`", "No value equality; compare fields yourself"],
        ["`interface IRepo`", "`interface Repo`", "Drop the `I` prefix — it is not the convention"],
        ["`enum Status { Active }`", "`type Status = \"active\" | \"archived\"`", "String unions beat `enum` — see the gotcha below"],
        ["`int?` / `string?`", "`number \\| undefined` / `?:`", "`null` and `undefined` are *both* nullish; pick one and be consistent"],
        ["`Dictionary<string, T>`", "`Record<string, T>` or `Map<string, T>`", "`Record` is a plain object; `Map` preserves key order and non-string keys"],
        ["`List<T>`", "`T[]`", "Arrays are dynamic; there is no fixed-size array type"],
        ["`Tuple<int, string>`", "`[number, string]`", "Structural, destructurable"],
        ["Generic constraint `where T : IFoo`", "`<T extends Foo>`", "Same idea, structural check"],
        ["`object`", "`unknown`", "`any` is the escape hatch; `unknown` is the safe one"],
        ["`nameof(x)`", "— (no equivalent)", "Use `keyof` and string literals"],
        ["`partial class`", "— (no equivalent)", "`Partial<T>` is unrelated: it makes all properties optional"],
      ],
    },
    {
      kind: "callout",
      variant: "gotcha",
      title: "Prefer string unions over `enum`",
      body: "TypeScript's `enum` is one of the few features that emits real runtime code, which breaks type-erasure tooling and is awkward across module boundaries. `type Status = \"active\" | \"archived\"` gives you exhaustive switch checking, autocomplete, and JSON-native values with no runtime footprint. Use `as const` objects if you need a named value list.",
    },
    {
      kind: "compare",
      title: "Exhaustive switching",
      verdict: "TypeScript has no `switch` completeness check by default — the `never` assignment is the idiom that adds one.",
      csharp: {
        label: "C# — switch expression with exhaustiveness",
        code: `public static decimal Fee(Status s) => s switch
{
    Status.Active   => 0m,
    Status.Archived => 5m,
    _ => throw new ArgumentOutOfRangeException(nameof(s)),
};`,
      },
      ts: {
        label: "TypeScript — the `never` exhaustiveness trick",
        code: `type Status = "active" | "archived";

function fee(s: Status): number {
  switch (s) {
    case "active":   return 0;
    case "archived": return 5;
    default: {
      // If a new Status is added, \`s\` is no longer \`never\`
      // here and this line becomes a COMPILE ERROR.
      const _exhaustive: never = s;
      throw new Error(\`Unhandled status: \${_exhaustive}\`);
    }
  }
}`,
      },
      notes: [
        "The `never` assignment is the standard way to make the compiler enforce exhaustiveness — memorise it.",
        "Discriminated unions (`{ kind: \"a\" } | { kind: \"b\" }`) narrow the same way, and are the TypeScript answer to a class hierarchy with pattern matching.",
      ],
    },
    {
      kind: "code",
      lang: "ts",
      title: "Discriminated unions — the polymorphism replacement",
      code: `// In C# you might reach for an abstract base + subclasses, or
// a OneOf<T1,T2>. In TypeScript this is the ergonomic default.

type Result<T> =
  | { ok: true;  value: T }
  | { ok: false; error: string };

function handle(r: Result<number>) {
  if (r.ok) {
    r.value;   // narrowed: number. \`r.error\` is a compile error here.
  } else {
    r.error;   // narrowed: string. \`r.value\` is a compile error here.
  }
}`,
    },
    { kind: "heading", text: "4. Serialization" },
    {
      kind: "compare",
      title: "Object ↔ JSON",
      verdict: "JSON is JavaScript's native format. No serializer to configure, no attributes — but also no type safety on the way in.",
      csharp: {
        label: "C# — System.Text.Json",
        code: `var opts = new JsonSerializerOptions
{
    PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
    DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull,
};

string json = JsonSerializer.Serialize(order, opts);
var back = JsonSerializer.Deserialize<Order>(json, opts)!;
//         ^ reflection reconstructs a real Order instance`,
      },
      ts: {
        label: "TypeScript — JSON.stringify / parse",
        code: `const json = JSON.stringify(order);
const back = JSON.parse(json);   // type: any  ← danger

// \`back\` is a plain object. It is NOT an instance of anything.
// Methods, class identity, and prototypes are all gone.

// Dates do not survive either:
JSON.stringify({ at: new Date() });
// => {"at":"2026-08-15T00:00:00.000Z"}   string, not Date
JSON.parse(json).at instanceof Date;      // false

// Validate on the way back in:
const order = OrderSchema.parse(JSON.parse(json)); // typed + checked`,
      },
      notes: [
        "`JSON.parse` returns `any`. Every trust boundary — HTTP body, queue message, cache read, config file — deserves a schema parse.",
        "There is no `[JsonPropertyName]`. Rename in the schema (`z.object({ user_id: ... }).transform(...)`) or just use the wire names.",
        "`undefined` properties are dropped by `stringify`; `null` is kept. That asymmetry matters for PATCH semantics.",
      ],
    },
    {
      kind: "callout",
      variant: "tip",
      title: "Rule of thumb for the boundary",
      body: "Inside your module, trust the types. At every boundary — HTTP, queue, database rows, `process.env` — parse. `unknown` in, validated type out. If you adopt exactly one habit from this module, make it that one.",
    },
  ],
  quiz: [
    {
      id: "ty-1",
      prompt: "What happens at runtime?",
      lang: "ts",
      code: `interface User { id: string; email: string }\nconst u = JSON.parse('{"id":1}') as User;\nconsole.log(u.email.toLowerCase());`,
      options: [
        "A validation error is thrown when the cast happens",
        "It logs `undefined`",
        "It throws `TypeError: Cannot read properties of undefined`",
        "It fails to compile",
      ],
      answer: 2,
      explain:
        "`as` is erased — no check runs. `u.email` is `undefined`, and calling `.toLowerCase()` on it throws. Note that the crash happens at *use*, far from the cause. Parse with a schema instead.",
    },
    {
      id: "ty-2",
      prompt: "Does `const p: Point = v;` compile, given `interface Point { x: number }` and `interface Vector { x: number }` with `const v: Vector`?",
      options: [
        "No — `Vector` does not implement `Point`",
        "Yes — TypeScript is structurally typed, so matching shapes are compatible",
        "Only with an explicit `as Point`",
        "Only if `Vector extends Point`",
      ],
      answer: 1,
      explain:
        "Structural typing means the declared name is irrelevant. If you need names to matter, use a branded type.",
    },
    {
      id: "ty-3",
      prompt: "You want `type Status = \"active\" | \"archived\"` and a `switch` that fails to compile when a third status is added later. What do you add?",
      options: [
        "`[Flags]`-style bit checks",
        "A `default` branch assigning the value to a `never`-typed local",
        "`strictSwitch: true` in tsconfig",
        "A runtime `throw` in the default branch",
      ],
      answer: 1,
      explain:
        "`const _x: never = s;` only type-checks when `s` has been narrowed to nothing. Add a variant and the assignment breaks — compile-time exhaustiveness.",
    },
    {
      id: "ty-4",
      prompt: "`JSON.stringify({ createdAt: new Date() })` then `JSON.parse(...)`. What is `createdAt`?",
      options: [
        "A `Date`",
        "An ISO-8601 `string`",
        "A number of milliseconds",
        "`null`",
      ],
      answer: 1,
      explain:
        "`Date` serialises to an ISO string and does not revive. Convert explicitly (`new Date(s)`) or let your schema library do it — `z.coerce.date()` is the usual fix.",
    },
    {
      id: "ty-5",
      prompt: "The idiomatic way to keep a validation schema and its TypeScript type in sync is:",
      options: [
        "Write the interface, then write matching schema code by hand",
        "Write the schema, then derive the type with `z.infer<typeof Schema>`",
        "Generate both from a JSON Schema at build time",
        "Use decorators on a class, like DataAnnotations",
      ],
      answer: 1,
      explain:
        "Deriving the type from the schema gives one source of truth: the runtime check and the compile-time type can never drift apart.",
    },
    {
      id: "ty-6",
      prompt: "Which C# construct has NO direct TypeScript equivalent?",
      options: [
        "`Dictionary<string, T>`",
        "Generic constraints",
        "`partial class`",
        "Tuples",
      ],
      answer: 2,
      explain:
        "There is no way to split a class across files. (`Partial<T>` is a different thing entirely — a mapped type that makes every property optional.)",
    },
  ],
};
