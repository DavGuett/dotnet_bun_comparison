/**
 * The orders "service" behind the Controllers lesson demo.
 *
 * This is deliberately the shape the lesson draws on the C# side: a service with
 * data-access methods, kept separate from the HTTP handlers that call it. The
 * handlers live in `server.ts`; nothing in here knows what a `Request` is.
 */
import { db } from "./lib/db.ts";
import { z, type Infer } from "./lib/mini-zod.ts";

export const CreateOrderBody = z.object({
  sku: z.string().min(3).max(64),
  quantity: z.number().int().min(1).max(1000),
  customer: z.string().min(1).max(64),
});

export type CreateOrderBody = Infer<typeof CreateOrderBody>;

/** Query strings are always strings — this is the `[FromQuery] int` conversion. */
export const ListQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  size: z.coerce.number().int().min(1).max(100).default(10),
});

export interface OrderRow {
  id: string;
  sku: string;
  quantity: number;
  customer: string;
  total: number;
  created_at: string;
}

/** Catalogue prices. A real app would join a products table. */
const PRICES: Record<string, number> = {
  "KEYBOARD-87": 129.0,
  "MOUSE-PRO": 79.5,
  "MONITOR-27": 349.0,
  "DOCK-TB4": 219.9,
  "CABLE-USB-C": 14.25,
};

const DEFAULT_PRICE = 49.0;

export const catalogue = Object.entries(PRICES).map(([sku, price]) => ({ sku, price }));

// Prepared once, reused for every request — see the Data Access lesson.
const selectPage = db.query<OrderRow, [number, number]>(
  `SELECT id, sku, quantity, customer, total, created_at
     FROM orders
    ORDER BY created_at DESC, id DESC
    LIMIT ? OFFSET ?`,
);

const countAll = db.query<{ n: number }, []>("SELECT count(*) AS n FROM orders");

const selectOne = db.query<OrderRow, [string]>(
  `SELECT id, sku, quantity, customer, total, created_at
     FROM orders WHERE id = ?`,
);

const insertOrder = db.prepare(
  `INSERT INTO orders (id, sku, quantity, customer, total)
   VALUES ($id, $sku, $qty, $cust, $total)`,
);

const deleteOne = db.prepare("DELETE FROM orders WHERE id = ?");

export interface OrderPage {
  page: number;
  size: number;
  total: number;
  totalPages: number;
  items: OrderRow[];
}

export function listOrders(page: number, size: number): OrderPage {
  const total = countAll.get()!.n;
  return {
    page,
    size,
    total,
    totalPages: Math.max(1, Math.ceil(total / size)),
    items: selectPage.all(size, (page - 1) * size),
  };
}

export function findOrder(id: string): OrderRow | null {
  return selectOne.get(id) ?? null;
}

export function createOrder(body: CreateOrderBody): OrderRow {
  const unit = PRICES[body.sku.toUpperCase()] ?? DEFAULT_PRICE;
  const id = `ord_${crypto.randomUUID().slice(0, 8)}`;

  insertOrder.run({
    $id: id,
    $sku: body.sku.toUpperCase(),
    $qty: body.quantity,
    $cust: body.customer,
    $total: Number((unit * body.quantity).toFixed(2)),
  });

  // Read it back so the response carries the DB-generated `created_at`.
  return findOrder(id)!;
}

export function deleteOrder(id: string): boolean {
  return deleteOne.run(id).changes > 0;
}
