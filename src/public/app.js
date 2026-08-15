// @ts-check
/**
 * The browser half of the course.
 *
 * Plain ES modules, no framework, no build step — Bun serves this file as-is.
 * It renders the lesson content that `/api/lessons` returns and wires up the
 * interactive demos, each of which talks to a real endpoint on the server.
 */

// ---------------------------------------------------------------------------
// Tiny DOM helpers
// ---------------------------------------------------------------------------

/**
 * @param {string} tag
 * @param {Record<string, any>} [attrs]
 * @param {(Node | string | null | undefined)[]} [children]
 */
function h(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === "class") node.className = value;
    else if (key === "html") node.innerHTML = value;
    else if (key === "text") node.textContent = value;
    else if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
    else node.setAttribute(key, value === true ? "" : String(value));
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

const $ = (sel) => /** @type {HTMLElement} */ (document.querySelector(sel));

const escapeHtml = (s) =>
  String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** The markdown subset the content model promises: **bold**, `code`, [text](url). */
function inlineMarkdown(text) {
  return escapeHtml(text)
    .replace(/`([^`]+)`/g, (_, code) => `<code>${code}</code>`)
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(
      /\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g,
      '<a href="$2" target="_blank" rel="noreferrer">$1</a>',
    );
}

const fmtMs = (ms) => `${Number(ms).toFixed(ms < 10 ? 2 : 1)}ms`;

// ---------------------------------------------------------------------------
// Syntax highlighting
//
// A deliberately small regex highlighter: comments, strings, numbers, keywords,
// PascalCase types, and call sites. It covers C# and TypeScript well enough to
// make the side-by-side panes readable without pulling in a dependency.
// ---------------------------------------------------------------------------

const KEYWORDS = [
  // shared
  "return", "if", "else", "for", "foreach", "while", "switch", "case", "default",
  "break", "continue", "new", "class", "interface", "enum", "try", "catch",
  "finally", "throw", "await", "async", "static", "public", "private",
  "protected", "internal", "readonly", "const", "using", "namespace", "var",
  "void", "null", "true", "false", "this", "base", "override", "virtual",
  "sealed", "abstract", "record", "struct", "partial", "yield", "in", "out",
  "ref", "params", "get", "set", "init", "where", "select", "from", "is", "as",
  // TypeScript / JS
  "let", "function", "type", "import", "export", "extends", "implements",
  "typeof", "keyof", "instanceof", "of", "delete", "satisfies", "declare",
  "unknown", "never", "string", "number", "boolean", "any", "object", "symbol",
  "bigint", "undefined", "readonly",
];

const TOKEN_RE = new RegExp(
  [
    "(\\/\\/[^\\n]*|\\/\\*[\\s\\S]*?\\*\\/|^\\s*#[^\\n]*)", // 1 comment / preprocessor
    "(`(?:\\\\[\\s\\S]|[^`\\\\])*`|\"(?:\\\\[\\s\\S]|[^\"\\\\\\n])*\"|'(?:\\\\[\\s\\S]|[^'\\\\\\n])*')", // 2 string
    `\\b(${KEYWORDS.join("|")})\\b`, // 3 keyword
    "\\b(0x[\\da-fA-F]+|\\d[\\d_]*(?:\\.\\d+)?)\\b", // 4 number
    "\\b([A-Z][A-Za-z0-9_]*)\\b", // 5 type-ish
    "\\b([a-z_$][\\w$]*)(?=\\()", // 6 call
  ].join("|"),
  "gm",
);

function highlight(code, lang) {
  if (lang === "bash" || lang === "text") return escapeHtml(code);

  return escapeHtml(code).replace(
    TOKEN_RE,
    (match, comment, str, keyword, num, type, fn) => {
      if (comment) return `<span class="t-com">${comment}</span>`;
      if (str) return `<span class="t-str">${str}</span>`;
      if (keyword) return `<span class="t-key">${keyword}</span>`;
      if (num) return `<span class="t-num">${num}</span>`;
      if (type) return `<span class="t-typ">${type}</span>`;
      if (fn) return `<span class="t-fn">${fn}</span>`;
      return match;
    },
  );
}

const LANG_LABEL = { csharp: "C#", ts: "TypeScript", bash: "shell", json: "JSON", text: "" };

function codeBlock(code, lang, title) {
  const pre = h("pre", { html: highlight(code, lang) });
  return h("div", { class: "code" }, [
    title || LANG_LABEL[lang]
      ? h("div", { class: "code-head" }, [
          h("span", { text: title ?? "" }),
          h("span", { class: `lang-chip ${lang}`, text: LANG_LABEL[lang] ?? lang }),
        ])
      : null,
    pre,
  ]);
}

// ---------------------------------------------------------------------------
// API client
// ---------------------------------------------------------------------------

const api = {
  async get(path) {
    const res = await fetch(path);
    return res.json();
  },
  /** Returns the parsed body *and* the envelope, because the demos show both. */
  async send(method, path, body, signal) {
    const started = performance.now();
    const res = await fetch(path, {
      method,
      signal,
      headers: body === undefined ? undefined : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = text;
    }
    return {
      status: res.status,
      ok: res.ok,
      location: res.headers.get("Location"),
      elapsedMs: performance.now() - started,
      data,
    };
  },
  post(path, body, signal) {
    return this.send("POST", path, body, signal);
  },
};

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

const state = {
  /** @type {any[]} */ lessons: [],
  totalQuestions: 0,
  /** questionId -> { correct, attempts } */ answers: new Map(),
  current: 0,
  /** Teardown for anything the current lesson started (SSE, timers, fetches). */
  /** @type {(() => void)[]} */ cleanups: [],
};

function onLeave(fn) {
  state.cleanups.push(fn);
}

function runCleanups() {
  for (const fn of state.cleanups.splice(0)) {
    try {
      fn();
    } catch {
      /* a teardown that throws must not block navigation */
    }
  }
}

// ---------------------------------------------------------------------------
// Block renderers
// ---------------------------------------------------------------------------

/** @type {Record<string, (block: any, lesson: any) => Node>} */
const renderers = {
  prose: (b) => h("p", { class: "prose", html: inlineMarkdown(b.text) }),

  heading: (b) => h("h2", { class: "block-heading", text: b.text }),

  list: (b) =>
    h(
      b.ordered ? "ol" : "ul",
      { class: "list" },
      b.items.map((item) => h("li", { html: inlineMarkdown(item) })),
    ),

  code: (b) => codeBlock(b.code, b.lang, b.title),

  compare: (b) =>
    h("section", { class: "compare" }, [
      h("header", { class: "compare-head" }, [h("h3", { text: b.title })]),
      h("div", { class: "compare-grid" }, [
        h("div", { class: "compare-pane" }, [
          h("div", { class: "pane-label" }, [
            h("span", { class: "pane-dot cs" }),
            h("span", { text: b.csharp.label }),
          ]),
          h("pre", { html: highlight(b.csharp.code, "csharp") }),
        ]),
        h("div", { class: "compare-pane" }, [
          h("div", { class: "pane-label" }, [
            h("span", { class: "pane-dot ts" }),
            h("span", { text: b.ts.label }),
          ]),
          h("pre", { html: highlight(b.ts.code, "ts") }),
        ]),
      ]),
      b.verdict
        ? h("div", {
            class: "compare-verdict",
            html: `<strong>The difference:</strong> ${inlineMarkdown(b.verdict)}`,
          })
        : null,
      b.notes?.length
        ? h(
            "ul",
            { class: "compare-notes" },
            b.notes.map((n) => h("li", { html: inlineMarkdown(n) })),
          )
        : null,
    ]),

  callout: (b) => {
    const icon = { tip: "💡", gotcha: "⚠️", trap: "🪤", info: "ℹ️", dotnet: "🟣" }[b.variant] ?? "•";
    return h("aside", { class: `callout ${b.variant}` }, [
      h("div", { class: "callout-title" }, [h("span", { text: icon }), h("span", { text: b.title })]),
      h("div", { class: "callout-body", html: inlineMarkdown(b.body) }),
    ]);
  },

  table: (b) =>
    h("div", { class: "table-wrap" }, [
      b.title ? h("div", { class: "table-title", text: b.title }) : null,
      h("table", {}, [
        h("thead", {}, [h("tr", {}, b.headers.map((th) => h("th", { html: inlineMarkdown(th) })))]),
        h(
          "tbody",
          {},
          b.rows.map((row) => h("tr", {}, row.map((td) => h("td", { html: inlineMarkdown(td) })))),
        ),
      ]),
    ]),

  predict: (b) => predictWidget(b),

  live: (b) => {
    const build = demos[b.demo];
    const body = build
      ? build()
      : h("div", { class: "output output-empty", text: `No demo registered for "${b.demo}".` });

    return h("section", { class: "demo" }, [
      h("header", { class: "demo-head" }, [
        h("h3", {}, [h("span", { text: b.title }), h("span", { class: "demo-badge", text: "live" })]),
        h("p", { html: inlineMarkdown(b.description) }),
      ]),
      h("div", { class: "demo-body" }, [body]),
    ]);
  },
};

// ---------------------------------------------------------------------------
// Predict-the-output widget
// ---------------------------------------------------------------------------

function predictWidget(block) {
  /** @type {(string | null)[]} */
  const slots = block.answer.map(() => null);
  const used = new Set();
  let checked = false;

  const slotsEl = h("div", { class: "predict-slots" });
  const poolEl = h("div", { class: "pool" });
  const resultEl = h("div", { class: "hint" });

  const checkBtn = h("button", {
    class: "btn btn-primary btn-sm",
    onclick: () => {
      checked = true;
      const right = slots.every((s, i) => s === block.answer[i]);
      resultEl.innerHTML = right
        ? `<span class="status-pill ok">correct</span> ${inlineMarkdown(block.explain)}`
        : `<span class="status-pill bad">not quite</span> ${inlineMarkdown(block.explain)}`;
      draw();
    },
  }, ["Check"]);

  const resetBtn = h("button", {
    class: "btn btn-sm",
    onclick: () => {
      slots.fill(null);
      used.clear();
      checked = false;
      resultEl.textContent = "";
      draw();
    },
  }, ["Clear"]);

  function place(line) {
    const next = slots.indexOf(null);
    if (next === -1) return;
    slots[next] = line;
    used.add(line);
    draw();
  }

  function remove(index) {
    const line = slots[index];
    if (line === null) return;
    slots.splice(index, 1);
    slots.push(null);
    used.delete(line);
    checked = false;
    resultEl.textContent = "";
    draw();
  }

  function draw() {
    slotsEl.replaceChildren(
      ...slots.map((line, i) => {
        const cls = ["slot"];
        if (line) cls.push("filled");
        if (checked && line) cls.push(line === block.answer[i] ? "correct" : "wrong");
        return h(
          "div",
          { class: cls.join(" "), onclick: () => remove(i), title: line ? "Click to remove" : "" },
          [h("span", { class: "slot-index", text: `${i + 1}.` }), h("span", { text: line ?? "" })],
        );
      }),
    );

    poolEl.replaceChildren(
      ...block.pool.map((line) =>
        h("button", {
          class: "chip",
          disabled: used.has(line) || slots.every((s) => s !== null),
          onclick: () => place(line),
        }, [line]),
      ),
    );

    checkBtn.disabled = slots.some((s) => s === null);
  }

  draw();

  return h("section", { class: "demo" }, [
    h("header", { class: "demo-head" }, [
      h("h3", {}, [h("span", { text: block.title }), h("span", { class: "demo-badge", text: "quiz" })]),
      h("p", { text: "Click the lines in the order they are printed." }),
    ]),
    h("div", { class: "demo-body" }, [
      codeBlock(block.code, block.lang),
      slotsEl,
      poolEl,
      h("div", { class: "controls", style: "margin: 14px 0 0" }, [checkBtn, resetBtn]),
      resultEl,
    ]),
  ]);
}

// ---------------------------------------------------------------------------
// Demo 1 — the event loop
// ---------------------------------------------------------------------------

const LOOP_VARIANTS = [
  { id: "ordering", label: "Ordering", hint: "sync → microtasks → timers" },
  { id: "blocking", label: "Blocking loop", hint: "a 250ms CPU burn starves the timer" },
  { id: "sequential", label: "Sequential awaits", hint: "three 120ms awaits, one after another" },
  { id: "concurrent", label: "Promise.all", hint: "the same three, started together" },
];

function eventLoopDemo() {
  let variant = "ordering";
  const out = h("div", { class: "output output-empty", text: "Nothing run yet." });
  const meta = h("div", { class: "hint", text: LOOP_VARIANTS[0].hint });

  const buttons = LOOP_VARIANTS.map((v, index) =>
    h("button", {
      class: `btn btn-sm${v.id === variant ? " active" : ""}`,
      onclick: () => {
        variant = v.id;
        buttons.forEach((b, i) => b.classList.toggle("active", i === index));
        meta.textContent = v.hint;
      },
    }, [v.label]),
  );

  const run = h("button", {
    class: "btn btn-primary",
    onclick: async () => {
      run.disabled = true;
      out.className = "output";
      out.textContent = "running on the server…";
      try {
        const { data } = await api.post("/api/demo/event-loop", { variant });
        out.replaceChildren(
          ...data.lines.map((line, i) =>
            h("div", { class: "trace-line" }, [
              h("span", { class: "trace-time", text: fmtMs(line.t) }),
              h("span", { class: "trace-idx", text: `${i + 1}.` }),
              h("span", { class: "trace-text", text: line.text }),
            ]),
          ),
          h("div", { class: "hint", text: `total ${fmtMs(data.totalMs)} — measured in the Bun process` }),
        );
      } finally {
        run.disabled = false;
      }
    },
  }, ["Run on the server"]);

  return h("div", {}, [h("div", { class: "controls" }, [...buttons, run]), meta, h("div", { style: "height:10px" }), out]);
}

// ---------------------------------------------------------------------------
// Demo 2 — `as` cast vs. schema parse
// ---------------------------------------------------------------------------

const PAYLOAD_PRESETS = [
  {
    label: "Valid",
    body: { sku: "KEYBOARD-87", quantity: 2, customer: "acme" },
  },
  {
    label: "quantity as a string",
    body: { sku: "KEYBOARD-87", quantity: "2", customer: "acme" },
  },
  {
    label: "sku missing",
    body: { quantity: 2, customer: "acme" },
  },
  {
    label: "sku is null",
    body: { sku: null, quantity: 2, customer: "acme" },
  },
  {
    label: "Everything wrong",
    body: { sku: 12, quantity: -4, customer: "" },
  },
];

function validationDemo() {
  const editor = h("textarea", { rows: 6, spellcheck: "false" });
  editor.value = JSON.stringify(PAYLOAD_PRESETS[0].body, null, 2);

  const castOut = h("div", { class: "output output-empty", text: "not sent yet" });
  const parseOut = h("div", { class: "output output-empty", text: "not sent yet" });

  function render(target, result) {
    const pill = h("span", {
      class: `status-pill ${result.status < 300 ? "ok" : result.status < 500 ? "warn" : "bad"}`,
      text: `${result.status}`,
    });
    target.className = "output";
    target.replaceChildren(
      h("div", { style: "margin-bottom:8px" }, [pill, " ", h("span", { class: "trace-idx", text: fmtMs(result.elapsedMs) })]),
      h("div", { text: JSON.stringify(result.data, null, 2) }),
    );
  }

  const send = h("button", {
    class: "btn btn-primary",
    onclick: async () => {
      let body;
      try {
        body = JSON.parse(editor.value);
      } catch (err) {
        castOut.className = parseOut.className = "output";
        castOut.textContent = parseOut.textContent = `That is not valid JSON: ${err.message}`;
        return;
      }

      send.disabled = true;
      castOut.textContent = parseOut.textContent = "…";
      try {
        const [cast, parsed] = await Promise.all([
          api.post("/api/demo/validation/cast", body),
          api.post("/api/demo/validation/parse", body),
        ]);
        render(castOut, cast);
        render(parseOut, parsed);
      } finally {
        send.disabled = false;
      }
    },
  }, ["Send to both endpoints"]);

  return h("div", {}, [
    h("div", { class: "controls" }, [
      ...PAYLOAD_PRESETS.map((p) =>
        h("button", {
          class: "btn btn-sm",
          onclick: () => {
            editor.value = JSON.stringify(p.body, null, 2);
          },
        }, [p.label]),
      ),
    ]),
    editor,
    h("div", { class: "controls", style: "margin-top:12px" }, [send]),
    h("div", { class: "split-2" }, [
      h("div", {}, [
        h("div", { class: "pane-label", style: "border-radius:6px 6px 0 0" }, [
          h("span", { class: "pane-dot cs" }),
          h("span", { text: "POST /api/demo/validation/cast — body as CreateOrder" }),
        ]),
        castOut,
      ]),
      h("div", {}, [
        h("div", { class: "pane-label", style: "border-radius:6px 6px 0 0" }, [
          h("span", { class: "pane-dot ts" }),
          h("span", { text: "POST /api/demo/validation/parse — schema.safeParse(body)" }),
        ]),
        parseOut,
      ]),
    ]),
    h("div", {
      class: "hint",
      html: inlineMarkdown(
        "The cast endpoint fails with a **500** somewhere inside the business logic — or silently succeeds with garbage. The parse endpoint answers **400** with a per-field message, before any logic runs.",
      ),
    }),
  ]);
}

// ---------------------------------------------------------------------------
// Demo 3 — the real CRUD controller
// ---------------------------------------------------------------------------

function controllerDemo() {
  let page = 1;
  const size = 5;

  const skuInput = h("input", { type: "text", value: "MONITOR-27", size: 14 });
  const qtyInput = h("input", { type: "number", value: "1", min: "1", max: "1000", style: "width:70px" });
  const custInput = h("input", { type: "text", value: "acme", size: 10 });

  const tableWrap = h("div", { class: "output output-empty", text: "loading…" });
  const log = h("div", { class: "event-log" });
  const pageLabel = h("span", { class: "trace-idx" });

  function logRequest(method, path, result) {
    const cls =
      result.status < 300 ? "ev-succeeded" : result.status < 500 ? "ev-failed" : "ev-dead";
    log.prepend(
      h("div", { class: `event ${cls}` }, [
        h("span", { class: "event-type", text: `${method} ${result.status}` }),
        h("span", { class: "event-worker", text: fmtMs(result.elapsedMs) }),
        h("span", {
          class: "event-detail",
          text: `${path}${result.location ? ` → Location: ${result.location}` : ""}`,
        }),
      ]),
    );
    while (log.childElementCount > 40) log.lastElementChild?.remove();
  }

  async function refresh() {
    const path = `/api/orders?page=${page}&size=${size}`;
    const result = await api.send("GET", path);
    logRequest("GET", path, result);

    const { items, total, totalPages } = result.data;
    page = Math.min(page, totalPages);
    pageLabel.textContent = `page ${result.data.page} / ${totalPages} · ${total} orders`;

    tableWrap.className = "table-wrap";
    tableWrap.replaceChildren(
      h("table", {}, [
        h("thead", {}, [
          h("tr", {}, ["id", "sku", "qty", "customer", "total", "created", ""].map((t) => h("th", { text: t }))),
        ]),
        h(
          "tbody",
          {},
          items.map((o) =>
            h("tr", {}, [
              h("td", {}, [h("code", { text: o.id })]),
              h("td", { text: o.sku }),
              h("td", { text: o.quantity }),
              h("td", { text: o.customer }),
              h("td", { text: o.total.toFixed(2) }),
              h("td", { class: "trace-idx", text: o.created_at }),
              h("td", {}, [
                h("button", {
                  class: "btn btn-sm btn-ghost",
                  title: `DELETE /api/orders/${o.id}`,
                  onclick: async () => {
                    const p = `/api/orders/${o.id}`;
                    logRequest("DELETE", p, await api.send("DELETE", p));
                    await refresh();
                  },
                }, ["delete"]),
              ]),
            ]),
          ),
        ),
      ]),
    );
  }

  const createBtn = h("button", {
    class: "btn btn-primary btn-sm",
    onclick: async () => {
      const result = await api.post("/api/orders", {
        sku: skuInput.value,
        quantity: Number(qtyInput.value),
        customer: custInput.value,
      });
      logRequest("POST", "/api/orders", result);
      page = 1;
      await refresh();
    },
  }, ["POST /api/orders"]);

  const badBtn = h("button", {
    class: "btn btn-sm",
    title: "Sends { sku: 'A', quantity: 0 } — watch the 400 and the field errors",
    onclick: async () => {
      const result = await api.post("/api/orders", { sku: "A", quantity: 0 });
      logRequest("POST", "/api/orders", result);
      detail.className = "output";
      detail.textContent = JSON.stringify(result.data, null, 2);
    },
  }, ["Send an invalid body"]);

  const missingBtn = h("button", {
    class: "btn btn-sm",
    onclick: async () => {
      const result = await api.send("GET", "/api/orders/ord_does_not_exist");
      logRequest("GET", "/api/orders/ord_does_not_exist", result);
      detail.className = "output";
      detail.textContent = `${result.status} — ${JSON.stringify(result.data)}`;
    },
  }, ["GET a missing id (404)"]);

  const detail = h("div", { class: "output output-empty", text: "Response bodies show up here." });

  refresh();

  return h("div", {}, [
    h("div", { class: "controls" }, [
      h("span", { class: "control-group" }, ["sku", skuInput]),
      h("span", { class: "control-group" }, ["qty", qtyInput]),
      h("span", { class: "control-group" }, ["customer", custInput]),
      createBtn,
    ]),
    h("div", { class: "controls" }, [
      badBtn,
      missingBtn,
      h("button", {
        class: "btn btn-sm",
        onclick: () => {
          page = Math.max(1, page - 1);
          refresh();
        },
      }, ["← prev"]),
      h("button", {
        class: "btn btn-sm",
        onclick: () => {
          page += 1;
          refresh();
        },
      }, ["next →"]),
      pageLabel,
    ]),
    tableWrap,
    h("div", { class: "split-2", style: "margin-top:14px" }, [
      h("div", {}, [h("div", { class: "hint", text: "Request log" }), log]),
      h("div", {}, [h("div", { class: "hint", text: "Last response body" }), detail]),
    ]),
    h("div", {
      class: "hint",
      html: inlineMarkdown(
        "These rows live in the same `bun:sqlite` table the SQL playground queries — create one here and it shows up there.",
      ),
    }),
  ]);
}

// ---------------------------------------------------------------------------
// Demo 4 — the job queue
// ---------------------------------------------------------------------------

function queueDemo() {
  const statEls = {};
  const statRow = h(
    "div",
    { class: "stat-row" },
    [
      ["pending", "pending", ""],
      ["active", "running", "active"],
      ["completed", "done", "done"],
      ["dead", "dead letter", "dead"],
      ["concurrency", "workers", ""],
    ].map(([key, label, cls]) => {
      const value = h("div", { class: "stat-value", text: "0" });
      statEls[key] = value;
      return h("div", { class: `stat ${cls}` }, [value, h("div", { class: "stat-label", text: label })]);
    }),
  );

  const log = h("div", { class: "event-log" });
  const durationInput = h("input", { type: "number", value: "700", min: "0", max: "5000", step: "100", style: "width:76px" });
  const failInput = h("input", { type: "number", value: "0", min: "0", max: "5", style: "width:56px" });
  const countInput = h("input", { type: "number", value: "3", min: "1", max: "20", style: "width:56px" });

  const concurrency = h("input", { type: "range", min: "1", max: "8", value: "2" });
  const concurrencyLabel = h("span", { class: "trace-idx", text: "2" });

  function applyStats(stats) {
    statEls.pending.textContent = stats.pending;
    statEls.active.textContent = stats.active;
    statEls.completed.textContent = stats.completed;
    statEls.dead.textContent = stats.dead;
    statEls.concurrency.textContent = `${stats.concurrency}/${stats.workers}`;
    if (document.activeElement !== concurrency) {
      concurrency.value = String(stats.concurrency);
      concurrencyLabel.textContent = String(stats.concurrency);
    }
  }

  function appendEvent(ev) {
    const detail =
      ev.type === "retrying"
        ? `${ev.label} — retry in ${ev.delayMs}ms`
        : ev.error
          ? `${ev.label} — ${ev.error}`
          : ev.label;

    log.prepend(
      h("div", { class: `event ev-${ev.type}` }, [
        h("span", { class: "event-type", text: ev.type }),
        h("span", { class: "event-worker", text: ev.worker === undefined ? "—" : `w${ev.worker}` }),
        h("span", { class: "event-detail", text: `${detail}${ev.attempt ? ` (attempt ${ev.attempt})` : ""}` }),
      ]),
    );
    while (log.childElementCount > 80) log.lastElementChild?.remove();
  }

  // Seed with recent history, then stream. `EventSource` is the browser half of
  // the server-sent-events endpoint in server.ts.
  api.get("/api/demo/queue/stats").then(({ stats, events }) => {
    applyStats(stats);
    for (const ev of events) appendEvent(ev);
  });

  const source = new EventSource("/api/demo/queue/events");
  source.onmessage = (msg) => {
    appendEvent(JSON.parse(msg.data));
    api.get("/api/demo/queue/stats").then(({ stats }) => applyStats(stats));
  };
  onLeave(() => source.close());

  // Stats also refresh on a timer, so `active` is right even between events.
  const poll = setInterval(() => {
    api.get("/api/demo/queue/stats").then(({ stats }) => applyStats(stats));
  }, 1000);
  onLeave(() => clearInterval(poll));

  concurrency.addEventListener("input", () => {
    concurrencyLabel.textContent = concurrency.value;
  });
  concurrency.addEventListener("change", async () => {
    const { concurrency: applied } = await api
      .post("/api/demo/queue/concurrency", { concurrency: Number(concurrency.value) })
      .then((r) => r.data);
    concurrencyLabel.textContent = String(applied);
  });

  const enqueue = (overrides = {}) =>
    api.post("/api/demo/queue/jobs", {
      name: overrides.name ?? "job",
      count: overrides.count ?? Number(countInput.value),
      durationMs: overrides.durationMs ?? Number(durationInput.value),
      failTimes: overrides.failTimes ?? Number(failInput.value),
    });

  return h("div", {}, [
    statRow,
    h("div", { class: "controls" }, [
      h("span", { class: "control-group" }, ["count", countInput]),
      h("span", { class: "control-group" }, ["duration ms", durationInput]),
      h("span", { class: "control-group" }, ["fail first N", failInput]),
      h("button", { class: "btn btn-primary btn-sm", onclick: () => enqueue() }, ["Enqueue"]),
    ]),
    h("div", { class: "controls" }, [
      h("span", { class: "control-group" }, ["concurrency", concurrency, concurrencyLabel]),
      h("button", {
        class: "btn btn-sm",
        title: "3 attempts, all failing — lands in the dead letter",
        onclick: () => enqueue({ name: "poison", count: 1, failTimes: 5, durationMs: 200 }),
      }, ["Enqueue a poison job"]),
      h("button", {
        class: "btn btn-sm",
        title: "30 jobs against a capacity of 25 — the surplus is rejected",
        onclick: async () => {
          for (let i = 0; i < 2; i++) await enqueue({ name: "flood", count: 20, durationMs: 900, failTimes: 0 });
        },
      }, ["Flood past capacity"]),
      h("button", {
        class: "btn btn-sm btn-danger",
        onclick: async () => {
          await api.post("/api/demo/queue/reset", {});
          log.replaceChildren();
        },
      }, ["Reset"]),
    ]),
    log,
    h("div", {
      class: "hint",
      html: inlineMarkdown(
        "Events stream over **server-sent events** from the same queue instance the lesson code describes. Raise concurrency and watch `w0`…`w7` pick up work in parallel; set *fail first N* above zero to watch exponential backoff, then a dead letter on the last attempt.",
      ),
    }),
  ]);
}

// ---------------------------------------------------------------------------
// Demo 5 — the SQL playground
// ---------------------------------------------------------------------------

function sqliteDemo() {
  const editor = h("textarea", { rows: 7, spellcheck: "false" });
  const results = h("div", { class: "output output-empty", text: "No query run yet." });
  const meta = h("div", { class: "hint" });
  const samples = h("div", { class: "controls" });

  api.get("/api/demo/sql/samples").then((list) => {
    editor.value = list[0].sql;
    samples.replaceChildren(
      ...list.map((s) =>
        h("button", {
          class: "btn btn-sm",
          onclick: () => {
            editor.value = s.sql;
          },
        }, [s.label]),
      ),
    );
  });

  const run = h("button", {
    class: "btn btn-primary",
    onclick: async () => {
      run.disabled = true;
      try {
        const { data } = await api.post("/api/demo/sql", { sql: editor.value });

        if (!data.ok) {
          results.className = "output";
          results.textContent = data.error ?? JSON.stringify(data, null, 2);
          meta.innerHTML = '<span class="status-pill bad">error</span>';
          return;
        }

        meta.innerHTML = `<span class="status-pill ok">${data.rowCount} row(s)</span> executed in ${fmtMs(data.elapsedMs)} — server-side, synchronously`;

        if (data.rowCount === 0) {
          results.className = "output output-empty";
          results.textContent = "No rows.";
          return;
        }

        results.className = "table-wrap";
        results.replaceChildren(
          h("table", {}, [
            h("thead", {}, [h("tr", {}, data.columns.map((c) => h("th", { text: c })))]),
            h(
              "tbody",
              {},
              data.rows.map((row) =>
                h("tr", {}, data.columns.map((c) => h("td", { text: row[c] === null ? "NULL" : String(row[c]) }))),
              ),
            ),
          ]),
        );
      } finally {
        run.disabled = false;
      }
    },
  }, ["Run query"]);

  return h("div", {}, [
    samples,
    editor,
    h("div", { class: "controls", style: "margin-top:12px" }, [run, meta]),
    results,
    h("div", {
      class: "hint",
      html: inlineMarkdown(
        "Read-only: only a single `SELECT` (or `WITH … SELECT`) is accepted, and results are capped at 200 rows. The `answers` table is your own quiz progress.",
      ),
    }),
  ]);
}

// ---------------------------------------------------------------------------
// Demo 6 — cancellation
// ---------------------------------------------------------------------------

function cancellationDemo() {
  const TOTAL = 10;
  let respects = true;
  /** @type {AbortController | null} */ let controller = null;
  let runId = "";
  /** @type {number | undefined} */ let pollTimer;

  const stepsEl = h("div", { class: "steps" });
  const verdict = h("div", { class: "output output-empty", text: "Not started." });

  const toggle = h("button", {
    class: "btn btn-sm active",
    onclick: () => {
      respects = !respects;
      toggle.classList.toggle("active", respects);
      toggle.textContent = respects
        ? "Handler checks signal.aborted ✓"
        : "Handler ignores the signal ✗";
      toggle.classList.toggle("btn-danger", !respects);
    },
  }, ["Handler checks signal.aborted ✓"]);

  function drawSteps(steps, stoppedEarly, finished) {
    stepsEl.replaceChildren(
      ...Array.from({ length: TOTAL }, (_, i) => {
        const done = i < steps.length;
        const wasted = done && stoppedEarly === false && finished && !respects && i >= cancelledAt;
        return h("div", { class: `step-box ${done ? (wasted ? "wasted" : "done") : ""}`, text: String(i + 1) });
      }),
    );
  }

  let cancelledAt = TOTAL;
  /** Bumped on every Start, so a stale poller from a previous run gives up. */
  let generation = 0;

  async function poll(forGeneration) {
    if (forGeneration !== generation) return;

    const res = await fetch(`/api/demo/cancellation/${runId}`);
    if (!res.ok) {
      // 404: our POST has not reached the handler yet. Keep waiting — bailing
      // out here would leave the widget stuck on "Working…" forever.
      pollTimer = window.setTimeout(() => poll(forGeneration), 200);
      return;
    }

    const run = await res.json();
    drawSteps(run.steps, run.stoppedEarly, run.finishedAt !== null);

    if (run.finishedAt === null) {
      pollTimer = window.setTimeout(() => poll(forGeneration), 250);
      return;
    }

    const wasted = run.steps.length - cancelledAt;
    verdict.className = "output";
    verdict.replaceChildren(
      h("div", {
        html: run.stoppedEarly
          ? `<span class="status-pill ok">stopped early</span> The handler saw <code>signal.aborted</code> and returned after step ${run.steps.length} of ${TOTAL}.`
          : cancelledAt < TOTAL
            ? `<span class="status-pill bad">ran to completion</span> The client disconnected at step ${cancelledAt}, but the handler never checked the signal — it did ${wasted > 0 ? wasted : 0} more step(s) of work nobody was waiting for.`
            : `<span class="status-pill ok">finished</span> All ${TOTAL} steps ran; nothing was cancelled.`,
      }),
      h("div", { class: "hint", text: `server-side elapsed: ${run.finishedAt}ms` }),
    );
  }

  const start = h("button", {
    class: "btn btn-primary btn-sm",
    onclick: async () => {
      clearTimeout(pollTimer);
      controller = new AbortController();
      runId = `run_${Math.random().toString(36).slice(2, 8)}`;
      cancelledAt = TOTAL;
      start.disabled = true;
      cancel.disabled = false;
      verdict.className = "output";
      verdict.textContent = "Working… (4 seconds of server-side steps). Hit Cancel partway through.";
      drawSteps([], false, false);
      poll(++generation);

      try {
        await api.post(
          "/api/demo/cancellation",
          { id: runId, respectsSignal: respects ? 1 : 0 },
          controller.signal,
        );
      } catch {
        // AbortError — expected when you press Cancel. The polling continues,
        // which is how we see what the server did *after* we hung up.
      } finally {
        start.disabled = false;
        cancel.disabled = true;
      }
    },
  }, ["Start work"]);

  const cancel = h("button", {
    class: "btn btn-danger btn-sm",
    disabled: true,
    onclick: () => {
      cancelledAt = Number(stepsEl.querySelectorAll(".step-box.done, .step-box.wasted").length);
      controller?.abort();
    },
  }, ["Cancel (disconnect)"]);

  onLeave(() => {
    generation++; // any in-flight poller stops on its next tick
    clearTimeout(pollTimer);
    controller?.abort();
  });

  drawSteps([], false, false);

  return h("div", {}, [
    h("div", { class: "controls" }, [toggle, start, cancel]),
    stepsEl,
    verdict,
    h("div", {
      class: "hint",
      html: inlineMarkdown(
        "Cancelling aborts the browser's `fetch`, which aborts `req.signal` on the server. With the toggle on, the handler passes that signal down and stops. With it off, the work runs to the end — the request is gone, the CPU bill is not.",
      ),
    }),
  ]);
}

/** @type {Record<string, () => Node>} */
const demos = {
  "event-loop": eventLoopDemo,
  validation: validationDemo,
  controller: controllerDemo,
  queue: queueDemo,
  sqlite: sqliteDemo,
  cancellation: cancellationDemo,
};

// ---------------------------------------------------------------------------
// Quiz
// ---------------------------------------------------------------------------

function quizSection(lesson) {
  if (!lesson.quiz.length) return null;

  const questions = lesson.quiz.map((q, index) => {
    const explain = h("div", { class: "explain", style: "display:none" });
    const optionEls = q.options.map((text, i) =>
      h("button", { class: "option", onclick: () => choose(i) }, [
        h("span", { class: "option-key", text: String.fromCharCode(65 + i) }),
        h("span", { html: inlineMarkdown(text) }),
      ]),
    );

    async function choose(choice) {
      for (const el of optionEls) el.disabled = true;

      const { data } = await api.post("/api/progress", {
        lessonId: lesson.id,
        questionId: q.id,
        choice,
      });

      optionEls[choice].classList.add(data.correct ? "chosen-correct" : "chosen-wrong");
      if (!data.correct) optionEls[data.answer].classList.add("reveal");

      explain.className = `explain ${data.correct ? "correct" : "wrong"}`;
      explain.style.display = "";
      explain.innerHTML = `<strong>${data.correct ? "Correct." : "Not quite."}</strong> ${inlineMarkdown(data.explain)}`;

      const prev = state.answers.get(q.id);
      state.answers.set(q.id, {
        correct: data.correct || prev?.correct === true,
        attempts: (prev?.attempts ?? 0) + 1,
      });
      renderNav();
      renderOverall();

      if (!data.correct) {
        // Let them try again — the answer is already revealed, but re-answering
        // records another attempt, which the SQL playground can show you.
        setTimeout(() => {
          for (const el of optionEls) el.disabled = false;
        }, 600);
      }
    }

    const answered = state.answers.get(q.id);
    if (answered?.correct) {
      explain.className = "explain correct";
      explain.style.display = "";
      explain.innerHTML = "<strong>Answered correctly.</strong> Pick an option to see the explanation again.";
    }

    return h("article", { class: "question" }, [
      h("p", { class: "question-prompt" }, [
        h("span", { class: "question-number", text: `${index + 1}.` }),
        h("span", { html: inlineMarkdown(q.prompt) }),
      ]),
      q.code ? codeBlock(q.code, q.lang ?? "ts") : null,
      h("div", { class: "options" }, optionEls),
      explain,
    ]);
  });

  return h("section", { class: "quiz" }, [
    h("h2", { text: "Check yourself" }),
    h("p", {
      class: "quiz-sub",
      text: "Answers are graded on the server and stored in SQLite — the same table the Data Access lesson queries.",
    }),
    ...questions,
  ]);
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

function lessonScore(lesson) {
  const correct = lesson.quiz.filter((q) => state.answers.get(q.id)?.correct).length;
  return { correct, total: lesson.quiz.length };
}

function renderNav() {
  const nav = $("#nav");
  nav.replaceChildren(
    ...state.lessons.map((lesson, i) => {
      const { correct, total } = lessonScore(lesson);
      return h("button", {
        class: `nav-item${i === state.current ? " active" : ""}`,
        onclick: () => go(i),
      }, [
        h("span", { class: "nav-icon", text: lesson.icon }),
        h("span", { class: "nav-title", text: lesson.title }),
        h("span", {
          class: `nav-score${total > 0 && correct === total ? " done" : ""}`,
          text: `${correct}/${total}`,
        }),
      ]);
    }),
  );
}

function renderOverall() {
  let correct = 0;
  for (const record of state.answers.values()) if (record.correct) correct++;
  const pct = state.totalQuestions ? (correct / state.totalQuestions) * 100 : 0;
  $("#overall-fill").style.width = `${pct}%`;
  $("#overall-label").textContent = `${correct} / ${state.totalQuestions}`;
}

function renderLesson() {
  runCleanups();

  const lesson = state.lessons[state.current];
  const main = $("#main");

  main.replaceChildren(
    h("header", { class: "lesson-head" }, [
      h("div", { class: "lesson-eyebrow" }, [
        h("span", { text: `Lesson ${String(state.current + 1).padStart(2, "0")} / ${String(state.lessons.length).padStart(2, "0")}` }),
        h("span", { text: `${lesson.minutes} min` }),
        h("span", { text: `${lesson.quiz.length} questions` }),
      ]),
      h("h1", {}, [`${lesson.icon} ${lesson.title}`]),
      h("p", { class: "lesson-tagline", text: lesson.tagline }),
    ]),
    ...lesson.blocks.map((block) => {
      const render = renderers[block.kind];
      return render
        ? render(block, lesson)
        : h("div", { class: "output", text: `Unknown block kind: ${block.kind}` });
    }),
    quizSection(lesson),
    h("nav", { class: "lesson-nav" }, [
      state.current > 0
        ? h("button", { class: "btn", onclick: () => go(state.current - 1) }, [
            `← ${state.lessons[state.current - 1].title}`,
          ])
        : h("span"),
      state.current < state.lessons.length - 1
        ? h("button", { class: "btn btn-primary", onclick: () => go(state.current + 1) }, [
            `${state.lessons[state.current + 1].title} →`,
          ])
        : h("span"),
    ]),
  );

  main.scrollTo?.({ top: 0 });
  window.scrollTo({ top: 0, behavior: "instant" });
  renderNav();
}

function go(index) {
  state.current = Math.max(0, Math.min(state.lessons.length - 1, index));
  location.hash = state.lessons[state.current].id;
  $("#sidebar").classList.remove("open");
  renderLesson();
}

function indexFromHash() {
  const id = location.hash.replace(/^#/, "");
  const found = state.lessons.findIndex((l) => l.id === id);
  return found === -1 ? 0 : found;
}

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------

async function boot() {
  const [outline, progress] = await Promise.all([
    api.get("/api/lessons"),
    api.get("/api/progress"),
  ]);

  state.lessons = outline.lessons;
  state.totalQuestions = outline.totalQuestions;
  for (const record of progress.answers) {
    state.answers.set(record.questionId, { correct: record.correct, attempts: record.attempts });
  }

  $("#brand-sub").textContent = `${outline.lessons.length} lessons · ~${outline.totalMinutes} min`;

  state.current = indexFromHash();
  renderOverall();
  renderLesson();

  window.addEventListener("hashchange", () => {
    const next = indexFromHash();
    if (next !== state.current) {
      state.current = next;
      renderLesson();
    }
  });

  $("#reset-progress").addEventListener("click", async () => {
    if (!confirm("Clear every answer you have given?")) return;
    await fetch("/api/progress", { method: "DELETE" });
    state.answers.clear();
    renderOverall();
    renderLesson();
  });

  $("#menu-toggle").addEventListener("click", () => $("#sidebar").classList.toggle("open"));
}

boot().catch((err) => {
  $("#main").replaceChildren(
    h("div", { class: "callout gotcha" }, [
      h("div", { class: "callout-title", text: "The course failed to load" }),
      h("div", { class: "callout-body", text: String(err) }),
    ]),
  );
});
