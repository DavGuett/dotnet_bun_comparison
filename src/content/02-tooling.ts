import type { Lesson } from "./types.ts";

export const tooling: Lesson = {
  id: "tooling",
  title: "Projects & Tooling",
  tagline: "csproj → package.json, NuGet → npm, dotnet → bun",
  icon: "🧰",
  minutes: 10,
  blocks: [
    {
      kind: "prose",
      text: "The .NET toolchain is unusually integrated: one `dotnet` CLI restores, builds, tests, and publishes. The Node ecosystem historically split that across a dozen tools. **Bun's pitch is that it puts it back together** — runtime, package manager, bundler, and test runner in one binary.",
    },
    {
      kind: "table",
      title: "Command translation",
      headers: ["You want to…", ".NET", "Bun"],
      rows: [
        ["Create a project", "`dotnet new webapi -n Api`", "`bun init`"],
        ["Add a dependency", "`dotnet add package Serilog`", "`bun add pino`"],
        ["Add a dev-only dependency", "`<PrivateAssets>` gymnastics", "`bun add -d @types/bun`"],
        ["Restore", "`dotnet restore`", "`bun install`"],
        ["Run", "`dotnet run`", "`bun src/server.ts`"],
        ["Watch / hot reload", "`dotnet watch run`", "`bun --hot src/server.ts`"],
        ["Run a tool without installing", "`dotnet tool run` / `dnx`", "`bunx <pkg>`"],
        ["Test", "`dotnet test`", "`bun test`"],
        ["Single-file publish", "`dotnet publish -p:PublishSingleFile=true`", "`bun build --compile ./src/server.ts`"],
        ["Lock file", "`packages.lock.json` (opt-in)", "`bun.lock` (always, commit it)"],
      ],
    },
    {
      kind: "compare",
      title: "The project file",
      verdict: "`package.json` is manifest *and* script runner *and* entrypoint map. It has no build-system semantics — there is no equivalent of MSBuild targets.",
      csharp: {
        label: "Api.csproj",
        code: `<Project Sdk="Microsoft.NET.Sdk.Web">
  <PropertyGroup>
    <TargetFramework>net9.0</TargetFramework>
    <Nullable>enable</Nullable>
    <ImplicitUsings>enable</ImplicitUsings>
  </PropertyGroup>

  <ItemGroup>
    <PackageReference Include="Serilog.AspNetCore" Version="8.0.*" />
  </ItemGroup>
</Project>`,
      },
      ts: {
        label: "package.json",
        code: `{
  "name": "api",
  "type": "module",          // use ESM \`import\`, not CommonJS \`require\`
  "scripts": {
    "dev":   "bun --hot src/server.ts",
    "start": "bun src/server.ts",
    "test":  "bun test"
  },
  "dependencies": {
    "pino": "^9.0.0"
  },
  "devDependencies": {
    "@types/bun": "latest"
  }
}`,
      },
      notes: [
        "`\"type\": \"module\"` is the single most important line. Without it you are in CommonJS and `import` will not work.",
        "`scripts` are shell aliases run with `bun run <name>`. They are the Makefile you never got in .NET.",
        "`^9.0.0` means \"any 9.x\" — semver ranges resolve at install time, which is why the lock file matters.",
      ],
    },
    {
      kind: "callout",
      variant: "dotnet",
      title: "There is no solution file",
      body: "The `.sln` analogue is a **workspace**: a root `package.json` with `\"workspaces\": [\"packages/*\"]`. Each package is its own `package.json`, and `bun install` links them together on disk — like `ProjectReference`, but symlinked into `node_modules` instead of resolved by MSBuild.",
    },
    { kind: "heading", text: "Where the dependencies live" },
    {
      kind: "prose",
      text: "NuGet installs into a **global** package cache and the compiler resolves against it. npm installs into a **local** `node_modules/` folder per project, and the runtime resolves at import time by walking up the directory tree. That is why `node_modules` is enormous, why it is in `.gitignore`, and why the lock file is the actual source of truth.",
    },
    {
      kind: "table",
      title: "Dependency model",
      headers: ["Concept", "NuGet", "npm / Bun"],
      rows: [
        ["Install location", "`~/.nuget/packages` (global)", "`./node_modules` (per project)"],
        ["Version conflicts", "One version wins per assembly", "Each package can get its own copy — no diamond problem"],
        ["Manifest", "`<PackageReference>`", "`dependencies` in `package.json`"],
        ["Lock", "`packages.lock.json`", "`bun.lock` / `package-lock.json`"],
        ["Transitive types", "Included in the package", "Often a separate `@types/x` package"],
        ["Private feed", "`nuget.config`", "`.npmrc` with a scoped registry"],
      ],
    },
    {
      kind: "callout",
      variant: "gotcha",
      title: "Two packages, one for code and one for types",
      body: "Many older npm packages ship plain JavaScript. Their type definitions live in a community package named `@types/<pkg>`. If TypeScript says *\"Could not find a declaration file\"*, the fix is usually `bun add -d @types/<pkg>`. Modern packages bundle their own types and need nothing extra.",
    },
    {
      kind: "code",
      lang: "bash",
      title: "The five commands you will actually type",
      code: `bun install                 # restore (reads bun.lock)
bun add hono                # add a runtime dependency
bun add -d @types/bun       # add a dev dependency
bun --hot src/server.ts     # dev server with hot reload
bun test                    # run every *.test.ts`,
    },
    {
      kind: "callout",
      variant: "tip",
      title: "Keep the type-checker in the loop",
      body: "Because Bun strips types instead of checking them, add `\"typecheck\": \"bunx tsc --noEmit\"` to your scripts and run it in CI. This is the step that gives you back the compiler you are used to.",
    },
  ],
  quiz: [
    {
      id: "tool-1",
      prompt: "You add `\"type\": \"module\"` to package.json. What changes?",
      options: [
        "TypeScript strict mode is enabled",
        "`.js` files are treated as ES modules, so `import`/`export` work and `require` does not",
        "The package is published as a library",
        "Bun starts type-checking at runtime",
      ],
      answer: 1,
      explain:
        "It switches the module system from CommonJS to ESM. Roughly analogous to picking a language version in your csproj — it changes what syntax is legal.",
    },
    {
      id: "tool-2",
      prompt: "TypeScript reports 'Could not find a declaration file for module \"lodash\"'. The idiomatic fix is:",
      options: [
        "Write the library yourself",
        "`bun add -d @types/lodash`",
        "Set `\"strict\": false`",
        "Rename the import to `.js`",
      ],
      answer: 1,
      explain:
        "The library ships JavaScript only; DefinitelyTyped publishes its types separately under the `@types` scope. Casting to `any` works too, but you lose everything the types would have caught.",
    },
    {
      id: "tool-3",
      prompt: "Which is the closest analogue of a `.sln` with several `ProjectReference`s?",
      options: [
        "A monolithic `tsconfig.json`",
        "A workspace: a root `package.json` with `\"workspaces\": [\"packages/*\"]`",
        "A `.npmrc` file",
        "Multiple entries in `bun.lock`",
      ],
      answer: 1,
      explain:
        "Workspaces let several packages live in one repo and reference each other by name, with the package manager symlinking them locally.",
    },
    {
      id: "tool-4",
      prompt: "Why is `node_modules` typically hundreds of megabytes when `~/.nuget` is shared?",
      options: [
        "npm packages are uncompressed source, installed per project, and each dependency may keep its own copy of a transitive dependency",
        "npm stores every historical version of each package",
        "Bun duplicates the runtime into each project",
        "It contains compiled binaries for every platform",
      ],
      answer: 0,
      explain:
        "Per-project installation plus per-dependency version resolution is the tradeoff that eliminates NuGet's single-version-per-assembly conflicts.",
    },
  ],
};
