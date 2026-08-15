/**
 * Unit tests for the validator, in the style the Testing lesson teaches:
 * colocated with the code, `bun:test`, no config file, no attributes.
 */
import { describe, expect, test } from "bun:test";
import { z, type Infer } from "./mini-zod.ts";

describe("z.string", () => {
  test("accepts a string and rejects everything else", () => {
    const s = z.string();
    expect(s.safeParse("ok").success).toBe(true);
    expect(s.safeParse(42).success).toBe(false);
    expect(s.safeParse(null).success).toBe(false);
  });

  test("reports the received type in the message", () => {
    const result = z.string().safeParse(42);
    expect(result.success).toBe(false);
    if (result.success) throw new Error("unreachable");
    expect(result.error.issues[0]!.message).toBe("Expected string, received number");
  });

  test("enforces min and max length", () => {
    const s = z.string().min(3).max(5);
    expect(s.safeParse("ab").success).toBe(false);
    expect(s.safeParse("abc").success).toBe(true);
    expect(s.safeParse("abcdef").success).toBe(false);
  });

  test("email()", () => {
    const s = z.string().email();
    expect(s.safeParse("dev@example.com").success).toBe(true);
    expect(s.safeParse("dev@example").success).toBe(false);
    expect(s.safeParse("not an email").success).toBe(false);
  });
});

describe("z.number", () => {
  test("rejects NaN, which is technically a number", () => {
    expect(z.number().safeParse(Number.NaN).success).toBe(false);
  });

  test("int() rejects fractions", () => {
    expect(z.number().int().safeParse(1.5).success).toBe(false);
    expect(z.number().int().safeParse(2).success).toBe(true);
  });

  test("bounds are inclusive", () => {
    const n = z.number().min(1).max(10);
    expect(n.safeParse(1).success).toBe(true);
    expect(n.safeParse(10).success).toBe(true);
    expect(n.safeParse(0).success).toBe(false);
    expect(n.safeParse(11).success).toBe(false);
  });

  test("z.coerce.number turns query strings into numbers", () => {
    const parsed = z.coerce.number().int().safeParse("7");
    expect(parsed.success).toBe(true);
    if (!parsed.success) throw new Error("unreachable");
    expect(parsed.data).toBe(7);
  });

  test("coercion does not accept gibberish", () => {
    expect(z.coerce.number().safeParse("seven").success).toBe(false);
    expect(z.coerce.number().safeParse("").success).toBe(false);
  });
});

describe("modifiers", () => {
  test("optional() lets the value be absent", () => {
    const s = z.string().optional();
    expect(s.safeParse(undefined).success).toBe(true);
    expect(s.safeParse("hi").success).toBe(true);
    expect(s.safeParse(3).success).toBe(false);
  });

  test("default() substitutes when missing", () => {
    const n = z.coerce.number().default(20);
    const parsed = n.safeParse(undefined);
    if (!parsed.success) throw new Error("unreachable");
    expect(parsed.data).toBe(20);
  });

  test("enum() constrains to the listed values", () => {
    const e = z.enum(["draft", "sent"] as const);
    expect(e.safeParse("draft").success).toBe(true);
    expect(e.safeParse("shipped").success).toBe(false);
  });
});

describe("z.object", () => {
  const Order = z.object({
    sku: z.string().min(3),
    quantity: z.number().int().min(1),
    note: z.string().optional(),
  });

  type Order = Infer<typeof Order>;

  test("collects every field error, not just the first", () => {
    const result = Order.safeParse({ sku: "A", quantity: 0 });
    expect(result.success).toBe(false);
    if (result.success) throw new Error("unreachable");

    // This shape is the whole point: it is ModelState, ready to serialise.
    expect(Object.keys(result.error.fieldErrors).sort()).toEqual(["quantity", "sku"]);
    expect(result.error.fieldErrors.sku).toEqual(["Must be at least 3 character(s)"]);
  });

  test("the parsed value is typed and stripped of unknown keys", () => {
    const parsed = Order.safeParse({
      sku: "KEYBOARD-87",
      quantity: 2,
      injected: "should not survive",
    });
    if (!parsed.success) throw new Error("unreachable");

    const order: Order = parsed.data; // compiles ⇒ the inference works
    expect(order.sku).toBe("KEYBOARD-87");
    expect(Object.hasOwn(parsed.data, "injected")).toBe(false);
  });

  test("rejects arrays and null, which are `object` to typeof", () => {
    expect(Order.safeParse([]).success).toBe(false);
    expect(Order.safeParse(null).success).toBe(false);
  });

  test("parse() throws with every issue in the message", () => {
    expect(() => Order.parse({ sku: "A", quantity: 0 })).toThrow(/sku.*quantity/s);
  });
});
