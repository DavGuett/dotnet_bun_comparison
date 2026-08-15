import type { Lesson } from "./types.ts";

export const testing: Lesson = {
  id: "testing",
  title: "Testing",
  tagline: "xUnit → bun:test, and integration tests without WebApplicationFactory",
  icon: "🧪",
  minutes: 10,
  blocks: [
    {
      kind: "prose",
      text: "`bun test` needs no configuration, no test SDK package, and no separate test project. It discovers `*.test.ts` files, runs them in the Bun runtime, and is Jest-API-compatible — which matters because the whole ecosystem's documentation is written in Jest.",
    },
    {
      kind: "compare",
      title: "A unit test",
      verdict: "Same structure. `[Theory]` becomes `test.each`, `[Fact]` becomes `test`, and assertions are fluent rather than static.",
      csharp: {
        label: "C# — xUnit",
        code: `public sealed class DiscountTests
{
    [Fact]
    public void NoDiscount_UnderThreshold()
    {
        var result = Pricing.Apply(50m);
        Assert.Equal(50m, result);
    }

    [Theory]
    [InlineData(100, 90)]
    [InlineData(200, 180)]
    public void TenPercent_OverThreshold(decimal input, decimal expected)
        => Assert.Equal(expected, Pricing.Apply(input));

    [Fact]
    public async Task Throws_OnNegative()
        => await Assert.ThrowsAsync<ArgumentException>(
               () => Pricing.ApplyAsync(-1m));
}`,
      },
      ts: {
        label: "TypeScript — bun:test",
        code: `import { describe, test, expect, beforeEach, mock } from "bun:test";
import { apply, applyAsync } from "./pricing.ts";

describe("discount", () => {
  test("no discount under threshold", () => {
    expect(apply(50)).toBe(50);
  });

  // = [Theory] + [InlineData]
  test.each([
    [100, 90],
    [200, 180],
  ])("10%% over threshold: %i -> %i", (input, expected) => {
    expect(apply(input)).toBe(expected);
  });

  test("throws on negative", async () => {
    expect(applyAsync(-1)).rejects.toThrow("negative");
  });
});`,
      },
      notes: [
        "`describe` groups; there is no test class and no constructor-as-setup. `beforeEach` is the `IClassFixture`/constructor analogue.",
        "`expect(x).toBe(y)` is reference/`Object.is` equality; `toEqual` is deep structural equality — the one you usually want for objects.",
        "Assertions on promises use `.resolves` / `.rejects`. Forgetting to `await` or `return` them makes the test pass vacuously.",
      ],
    },
    {
      kind: "table",
      title: "Assertion translation",
      headers: ["xUnit / FluentAssertions", "bun:test"],
      rows: [
        ["`Assert.Equal(a, b)` (value)", "`expect(b).toBe(a)` for primitives"],
        ["`a.Should().BeEquivalentTo(b)`", "`expect(b).toEqual(a)` (deep)"],
        ["`Assert.True(x)`", "`expect(x).toBe(true)`"],
        ["`Assert.Null(x)`", "`expect(x).toBeNull()` / `.toBeUndefined()`"],
        ["`Assert.Contains(x, list)`", "`expect(list).toContain(x)`"],
        ["`Assert.Throws<T>(...)`", "`expect(fn).toThrow(...)`"],
        ["`await Assert.ThrowsAsync<T>(...)`", "`await expect(p).rejects.toThrow(...)`"],
        ["`Assert.Empty(list)`", "`expect(list).toHaveLength(0)`"],
        ["`[Fact(Skip = \"...\")]`", "`test.skip(...)` / `test.todo(...)`"],
        ["`Mock<T>.Verify(...)`", "`expect(spy).toHaveBeenCalledWith(...)`"],
        ["Approval / snapshot testing", "`expect(x).toMatchSnapshot()`"],
      ],
    },
    { kind: "heading", text: "Integration tests" },
    {
      kind: "prose",
      text: "`WebApplicationFactory<T>` spins up your app in memory with a test `HttpClient`. In Bun the equivalent is simpler than you expect, because a handler is just a function from `Request` to `Response` — **you can call it directly, with no server at all.**",
    },
    {
      kind: "compare",
      title: "Testing an endpoint end to end",
      verdict: "No test host, no fixture, no port. Construct a `Request`, call the handler, assert on the `Response`.",
      csharp: {
        label: "C# — WebApplicationFactory",
        code: `public sealed class OrdersApiTests
    : IClassFixture<WebApplicationFactory<Program>>
{
    private readonly HttpClient _client;

    public OrdersApiTests(WebApplicationFactory<Program> factory)
        => _client = factory.WithWebHostBuilder(b =>
               b.ConfigureServices(s =>
                   s.AddSingleton<IMailer, FakeMailer>()))
           .CreateClient();

    [Fact]
    public async Task Post_Returns400_ForInvalidBody()
    {
        var res = await _client.PostAsJsonAsync("/api/orders",
            new { sku = "", quantity = 0 });

        Assert.Equal(HttpStatusCode.BadRequest, res.StatusCode);
    }
}`,
      },
      ts: {
        label: "TypeScript — call the handler",
        code: `import { test, expect } from "bun:test";
import { createApp } from "../src/app.ts";

// Dependencies are parameters, so substituting is trivial —
// this IS the ConfigureServices override, without a container.
const app = createApp({
  mailer: { send: async () => {} },
  clock: { now: () => new Date("2026-01-01") },
});

test("POST /api/orders rejects an invalid body", async () => {
  const res = await app.fetch(
    new Request("http://test/api/orders", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sku: "", quantity: 0 }),
    }),
  );

  expect(res.status).toBe(400);
  expect(await res.json()).toMatchObject({
    errors: { sku: expect.any(Array) },
  });
});`,
      },
      notes: [
        "`app.fetch(request)` runs the entire middleware pipeline in-process. It is faster than a test host and has no ports or lifetimes to manage.",
        "If you do need a real socket (testing WebSockets, keep-alive), `Bun.serve({ port: 0 })` binds a random free port and `server.url` gives you the address.",
        "Use `bun:sqlite` with `:memory:` for a per-test database — the equivalent of the EF in-memory provider, except it is real SQLite.",
      ],
    },
    {
      kind: "code",
      lang: "ts",
      title: "Mocks, spies, and fake timers",
      code: `import { test, expect, mock, spyOn, setSystemTime } from "bun:test";

// A mock function = Mock<T>.Setup(...).Returns(...)
const send = mock(async (to: string) => ({ id: "msg_1" }));

await notify({ mailer: { send } }, "a@b.com");

expect(send).toHaveBeenCalledTimes(1);
expect(send).toHaveBeenCalledWith("a@b.com");

// Spy on a real object's method, keeping the original behaviour
const spy = spyOn(console, "error").mockImplementation(() => {});

// Deterministic time — the ISystemClock injection you'd do in C#,
// but applied globally.
setSystemTime(new Date("2026-01-01T00:00:00Z"));
expect(new Date().getFullYear()).toBe(2026);
setSystemTime();   // restore

// Module-level substitution (= replacing a registration):
mock.module("./mailer.ts", () => ({ send: async () => {} }));`,
    },
    {
      kind: "callout",
      variant: "gotcha",
      title: "A forgotten `await` makes a test pass for the wrong reason",
      body: "`expect(p).rejects.toThrow()` without `await` returns a promise nobody checks — the test passes even when the assertion fails. There is no compiler warning. Enable a lint rule for floating promises, or make it muscle memory to `await` every assertion touching a promise.",
    },
    {
      kind: "code",
      lang: "bash",
      title: "Running tests",
      code: `bun test                      # every *.test.ts / *.spec.ts
bun test orders               # filter by filename
bun test -t "rejects"         # filter by test name (= --filter)
bun test --watch              # rerun on change
bun test --coverage           # built in, no extra package
bun test --bail=1             # stop at the first failure`,
    },
    {
      kind: "callout",
      variant: "tip",
      title: "Tests live next to the code",
      body: "There is no separate test project. `src/pricing.ts` and `src/pricing.test.ts` sit side by side, and test files are excluded from the production build by the bundler. It feels wrong for about a week, then it feels obviously right.",
    },
  ],
  quiz: [
    {
      id: "t-1",
      prompt: "The `bun:test` equivalent of `[Theory]` + `[InlineData]` is:",
      options: ["`describe.each`", "`test.each([[a, b], ...])`", "`test.parameterized`", "A loop around `test`"],
      answer: 1,
      explain:
        "`test.each` takes a table of cases and a name template. (A plain loop calling `test()` also works and is common.)",
    },
    {
      id: "t-2",
      prompt: "To integration-test an HTTP endpoint in Bun, the simplest approach is:",
      options: [
        "Start a server on a fixed port and use `fetch`",
        "Construct a `Request` and call `app.fetch(req)` directly — no server needed",
        "Use `WebApplicationFactory`",
        "Mock the HTTP layer entirely",
      ],
      answer: 1,
      explain:
        "Because handlers are `Request => Response` functions, the whole pipeline runs in-process with no port binding or lifetime management.",
    },
    {
      id: "t-3",
      prompt: "`expect(a).toBe(b)` vs `expect(a).toEqual(b)` for two objects with identical contents:",
      options: [
        "Both pass",
        "`toBe` fails (reference equality), `toEqual` passes (deep equality)",
        "`toBe` passes, `toEqual` fails",
        "Both fail",
      ],
      answer: 1,
      explain:
        "`toBe` is `Object.is`. For objects and arrays you almost always want `toEqual`, or `toMatchObject` for a partial check.",
    },
    {
      id: "t-4",
      prompt: "`test(\"x\", () => { expect(p).rejects.toThrow(); })` with no `await`. What is wrong?",
      options: [
        "Nothing",
        "The assertion is never observed, so the test passes even when it should fail",
        "It throws a syntax error",
        "It times out",
      ],
      answer: 1,
      explain:
        "The test function returns before the assertion settles. Always `await` (or `return`) promise-based assertions.",
    },
    {
      id: "t-5",
      prompt: "How do you substitute a dependency in a Bun integration test, given the DI module's advice?",
      options: [
        "Register a fake in a container",
        "Pass a fake object into the app factory — the parameters are the composition root",
        "Use reflection to patch the type",
        "You cannot; use the real one",
      ],
      answer: 1,
      explain:
        "This is the payoff of manual composition: `createApp({ mailer: fake })` replaces `ConfigureServices` entirely, with no framework involved.",
    },
  ],
};
