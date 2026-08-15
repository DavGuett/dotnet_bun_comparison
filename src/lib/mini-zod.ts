/**
 * A ~150-line schema validator with the same shape as Zod.
 *
 * Why hand-roll it? So this course app has zero npm dependencies — and so you
 * can read the whole thing. The important idea is the one Zod is famous for and
 * that .NET's DataAnnotations cannot do: **the static type is derived from the
 * runtime schema**, so the validator and the type can never drift apart.
 *
 *   const S = z.object({ sku: z.string() });
 *   type S = z.infer<typeof S>;   // { sku: string }
 *
 * For real projects use `zod`, `valibot`, or `arktype`.
 */

export interface Issue {
  path: string;
  message: string;
}

export interface Schema<T> {
  /** Phantom property: carries the type, never exists at runtime. */
  readonly _output: T;
  check(value: unknown, path: string): Result<T>;
}

type Result<T> = { ok: true; value: T } | { ok: false; issues: Issue[] };

const fail = (path: string, message: string): Result<never> => ({
  ok: false,
  issues: [{ path, message }],
});

// ---------------------------------------------------------------------------
// string
// ---------------------------------------------------------------------------
class StringSchema implements Schema<string> {
  declare readonly _output: string;
  #min?: number;
  #max?: number;
  #pattern?: { re: RegExp; label: string };

  min(n: number): this {
    this.#min = n;
    return this;
  }
  max(n: number): this {
    this.#max = n;
    return this;
  }
  email(): this {
    this.#pattern = { re: /^[^@\s]+@[^@\s]+\.[^@\s]+$/, label: "a valid email" };
    return this;
  }

  check(value: unknown, path: string): Result<string> {
    if (typeof value !== "string") {
      return fail(path, `Expected string, received ${describe(value)}`);
    }
    if (this.#min !== undefined && value.length < this.#min) {
      return fail(path, `Must be at least ${this.#min} character(s)`);
    }
    if (this.#max !== undefined && value.length > this.#max) {
      return fail(path, `Must be at most ${this.#max} character(s)`);
    }
    if (this.#pattern && !this.#pattern.re.test(value)) {
      return fail(path, `Must be ${this.#pattern.label}`);
    }
    return { ok: true, value };
  }
}

// ---------------------------------------------------------------------------
// number
// ---------------------------------------------------------------------------
class NumberSchema implements Schema<number> {
  declare readonly _output: number;
  #min?: number;
  #max?: number;
  #int = false;
  #coerce: boolean;

  constructor(coerce = false) {
    this.#coerce = coerce;
  }

  int(): this {
    this.#int = true;
    return this;
  }
  min(n: number): this {
    this.#min = n;
    return this;
  }
  max(n: number): this {
    this.#max = n;
    return this;
  }

  check(value: unknown, path: string): Result<number> {
    let v = value;
    // `z.coerce.number()` — the `[FromQuery] int` conversion, made explicit.
    if (this.#coerce && typeof v === "string" && v.trim() !== "") v = Number(v);

    if (typeof v !== "number" || Number.isNaN(v)) {
      return fail(path, `Expected number, received ${describe(value)}`);
    }
    if (this.#int && !Number.isInteger(v)) {
      return fail(path, "Must be an integer");
    }
    if (this.#min !== undefined && v < this.#min) {
      return fail(path, `Must be >= ${this.#min}`);
    }
    if (this.#max !== undefined && v > this.#max) {
      return fail(path, `Must be <= ${this.#max}`);
    }
    return { ok: true, value: v };
  }
}

// ---------------------------------------------------------------------------
// modifiers
// ---------------------------------------------------------------------------
class OptionalSchema<T> implements Schema<T | undefined> {
  declare readonly _output: T | undefined;
  constructor(private inner: Schema<T>) {}
  check(value: unknown, path: string): Result<T | undefined> {
    if (value === undefined || value === null) return { ok: true, value: undefined };
    return this.inner.check(value, path);
  }
}

class DefaultSchema<T> implements Schema<T> {
  declare readonly _output: T;
  constructor(
    private inner: Schema<T>,
    private fallback: T,
  ) {}
  check(value: unknown, path: string): Result<T> {
    if (value === undefined || value === null) return { ok: true, value: this.fallback };
    return this.inner.check(value, path);
  }
}

class EnumSchema<T extends readonly string[]> implements Schema<T[number]> {
  declare readonly _output: T[number];
  constructor(private values: T) {}
  check(value: unknown, path: string): Result<T[number]> {
    if (typeof value === "string" && this.values.includes(value)) {
      return { ok: true, value: value as T[number] };
    }
    return fail(path, `Must be one of: ${this.values.join(", ")}`);
  }
}

// ---------------------------------------------------------------------------
// object
// ---------------------------------------------------------------------------
type Shape = Record<string, Schema<unknown>>;

/** The type-level half: map a shape of schemas to a plain object type. */
type InferShape<S extends Shape> = {
  [K in keyof S]: S[K]["_output"];
};

class ObjectSchema<S extends Shape> implements Schema<InferShape<S>> {
  declare readonly _output: InferShape<S>;
  constructor(readonly shape: S) {}

  check(value: unknown, path: string): Result<InferShape<S>> {
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      return fail(path || "$", `Expected object, received ${describe(value)}`);
    }

    const source = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    const issues: Issue[] = [];

    for (const key of Object.keys(this.shape)) {
      const result = this.shape[key]!.check(source[key], path ? `${path}.${key}` : key);
      if (result.ok) out[key] = result.value;
      else issues.push(...result.issues);
    }

    return issues.length > 0
      ? { ok: false, issues }
      : { ok: true, value: out as InferShape<S> };
  }
}

// ---------------------------------------------------------------------------
// public surface
// ---------------------------------------------------------------------------
export interface ValidationError {
  issues: Issue[];
  /** `{ sku: ["Must be at least 3 character(s)"] }` — ModelState, basically. */
  fieldErrors: Record<string, string[]>;
}

export type SafeParse<T> =
  | { success: true; data: T }
  | { success: false; error: ValidationError };

/**
 * The schema plus the parsing methods. Intersecting with `S` keeps the builder
 * methods (`.min()`, `.int()`, …) visible on the result.
 */
export type Validator<S extends Schema<unknown>> = S & {
  safeParse(value: unknown): SafeParse<S["_output"]>;
  parse(value: unknown): S["_output"];
  optional(): Validator<OptionalSchema<S["_output"]>>;
  default(value: S["_output"]): Validator<DefaultSchema<S["_output"]>>;
};

function wrap<S extends Schema<unknown>>(schema: S): Validator<S> {
  type T = S["_output"];
  const v = schema as Validator<S>;

  v.safeParse = (value: unknown): SafeParse<T> => {
    const result = schema.check(value, "");
    if (result.ok) return { success: true, data: result.value as T };

    const fieldErrors: Record<string, string[]> = {};
    for (const issue of result.issues) {
      const key = issue.path || "$";
      (fieldErrors[key] ??= []).push(issue.message);
    }
    return { success: false, error: { issues: result.issues, fieldErrors } };
  };

  v.parse = (value: unknown): T => {
    const r = v.safeParse(value);
    if (r.success) return r.data;
    throw new Error(
      `Validation failed: ${r.error.issues
        .map((i) => `${i.path || "$"}: ${i.message}`)
        .join("; ")}`,
    );
  };

  v.optional = () => wrap(new OptionalSchema<T>(schema as Schema<T>));
  v.default = (fallback: T) => wrap(new DefaultSchema<T>(schema as Schema<T>, fallback));

  return v;
}

function describe(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  if (value === undefined) return "undefined";
  return typeof value;
}

export const z = {
  string: () => wrap(new StringSchema()),
  number: () => wrap(new NumberSchema()),
  object: <S extends Shape>(shape: S) => wrap(new ObjectSchema(shape)),
  enum: <const T extends readonly string[]>(values: T) => wrap(new EnumSchema(values)),
  coerce: {
    number: () => wrap(new NumberSchema(true)),
  },
};

/**
 * The type-derivation helper. Real Zod spells this `z.infer<typeof Schema>`;
 * here it is a standalone type because merging a namespace into a `const` is
 * more trouble than it is worth.
 *
 *   const Order = z.object({ sku: z.string() });
 *   type Order = Infer<typeof Order>;   // { sku: string }
 */
export type Infer<S extends Schema<unknown>> = S["_output"];
