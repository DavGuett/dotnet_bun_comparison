# .NET → Bun

An interactive course that teaches Node/Bun to .NET developers. Ten lessons of
side-by-side C# and TypeScript, six live demos that run real code on the server,
and a quiz that is graded server-side and stored in SQLite.

```bash
bun dev        # http://localhost:3000, hot reload
bun start      # no reload
bun test       # 57 tests
bun typecheck  # tsc --noEmit
```

No dependencies. `bun install` only fetches TypeScript and the Bun type
definitions; everything the app uses — the HTTP server, SQLite, the test runner,
the bundler — ships with Bun itself.

## The curriculum

| # | Lesson | The .NET question it answers |
|---|--------|------------------------------|
| 1 | The Runtime Model | One thread? Where did my `lock` go? |
| 2 | Projects & Tooling | What replaces `.csproj`, NuGet, and `dotnet build`? |
| 3 | Classes, Records & DTOs | Where did my runtime types go? |
| 4 | Controllers & Routing | What happened to `[ApiController]`? |
| 5 | Dependency Injection | Do I need a container? (No.) |
| 6 | `Task<T>` vs `Promise<T>` | Same idea, different rules |
| 7 | Background Work & Queues | `Channel<T>` + `BackgroundService`, and the Redis version |
| 8 | Data Access | EF Core → Drizzle, and raw `bun:sqlite` |
| 9 | Testing | xUnit → `bun test` |
| 10 | Config, Logging & Shipping | `appsettings.json`, `ILogger`, and the Dockerfile |

## The live demos

Each one calls a real endpoint on the server you have open — the numbers are
measured in the Bun process, not simulated in the browser.

| Demo | Endpoint | What you see |
|------|----------|--------------|
| Event loop | `POST /api/demo/event-loop` | The real interleaving of sync code, microtasks, and timers, timestamped. Includes a 250ms blocking loop that starves the whole process. |
| Cast vs. parse | `POST /api/demo/validation/{cast,parse}` | The same bad payload sent to two handlers: one `as`-casts (500, deep in the business logic), one parses (400, per-field). |
| CRUD controller | `GET/POST /api/orders`, `GET/DELETE /api/orders/:id` | Real requests with real status codes — 201 + `Location`, 400 with field errors, 404, 204. |
| Job queue | `/api/demo/queue/*` + SSE | Concurrency, exponential backoff, retries, dead letters, and back-pressure when the buffer fills. Events stream over server-sent events. |
| SQL playground | `POST /api/demo/sql` | Read-only SQL against the app's own `bun:sqlite` database — including the table holding your quiz answers. |
| Cancellation | `POST /api/demo/cancellation` | Abort the request and watch whether the handler stops. With the signal honoured it returns early; without it, the work runs on for nobody. |

Also: `GET /health` reports uptime, RSS, and queue stats.

## Layout

```
src/
  server.ts            Bun.serve — every route in the app (this is Program.cs)
  orders.ts            the orders service behind the controller demo
  demos.ts             server-side implementations of the interactive demos
  content/
    types.ts           the content model (Block, Lesson, QuizQuestion)
    01-runtime.ts …    one file per lesson, plain data
    index.ts           the ordered outline
  lib/
    db.ts              bun:sqlite — progress store + demo `orders` table
    queue.ts           the in-process job queue the Queues lesson teaches
    mini-zod.ts        a ~150-line Zod-shaped validator, so there are no deps
  public/
    index.html         the shell
    app.js             renderer + demo widgets (plain ES modules, no build)
    styles.css
```

Lessons are data, not markup: add a file under `src/content/`, export a `Lesson`,
and register it in `index.ts`. The renderer handles every block kind in
`types.ts` — `prose`, `heading`, `list`, `code`, `compare`, `callout`, `table`,
`predict`, and `live`.

Quiz answers never reach the browser. `/api/lessons` strips `answer` and
`explain` from every question; `POST /api/progress` grades the choice and
returns the explanation. Progress is keyed by a cookie — no login.

## Notes

- The database file defaults to `./course.db`; set `DATABASE_PATH` to move it,
  `PORT` to change the port (`0` picks a free one, which is what the tests use).
- Orders you create in the controller demo land in the same table the SQL
  playground queries, so they show up there.
- `src/server.test.ts` boots the real server on a random port against a
  throwaway database — the equivalent of `WebApplicationFactory<Program>`,
  minus the factory.
