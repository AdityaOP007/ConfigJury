import type { Database } from "./db.js";

export interface Product {
  id: number;
  name: string;
  priceCents: number;
}

export interface Order {
  id: number;
  customerName: string;
  productId: number;
  productName: string;
  quantity: number;
  createdAt: Date;
}

export interface NewOrder {
  customerName: string;
  productId: number;
  quantity: number;
}

export class ValidationError extends Error {}
export class OrdersDisabledError extends Error {}

const MAX_INT = 2_147_483_647;

// HTML forms send numbers as text, JSON sends real numbers. Both are accepted.
export function parsePositiveInt(value: unknown, max = MAX_INT): number | undefined {
  const number = typeof value === "string" && /^\d{1,10}$/.test(value) ? Number(value) : value;
  return typeof number === "number" && Number.isInteger(number) && number >= 1 && number <= max
    ? number
    : undefined;
}

export function parseNewOrder(body: unknown): NewOrder {
  const input = (typeof body === "object" && body !== null ? body : {}) as Record<string, unknown>;
  const customerName = typeof input.customerName === "string" ? input.customerName.trim() : "";
  if (customerName.length < 1 || customerName.length > 100 || /\p{Cc}/u.test(customerName)) {
    throw new ValidationError("customerName must be 1 to 100 normal characters");
  }
  const productId = parsePositiveInt(input.productId);
  if (productId === undefined) throw new ValidationError("productId must be a positive whole number");
  const quantity = parsePositiveInt(input.quantity, 100);
  if (quantity === undefined) throw new ValidationError("quantity must be a whole number from 1 to 100");
  return { customerName, productId, quantity };
}

export function listProducts(db: Database): Promise<Product[]> {
  return db.query<Product>(`SELECT id, name, price_cents AS "priceCents" FROM products ORDER BY id`);
}

export async function createOrder(db: Database, order: NewOrder): Promise<number> {
  // One statement both checks the product and saves the order. An unknown product saves nothing.
  const rows = await db.query<{ id: number }>(
    `INSERT INTO orders (customer_name, product_id, quantity)
     SELECT $1::text, id, $3::integer FROM products WHERE id = $2::integer
     RETURNING id`,
    [order.customerName, order.productId, order.quantity],
  );
  if (!rows[0]) throw new ValidationError("productId does not exist");
  return rows[0].id;
}

export async function getOrder(db: Database, id: number): Promise<Order | undefined> {
  const rows = await db.query<Order>(
    `SELECT o.id, o.customer_name AS "customerName", o.product_id AS "productId",
            p.name AS "productName", o.quantity, o.created_at AS "createdAt"
     FROM orders o JOIN products p ON p.id = o.product_id
     WHERE o.id = $1`,
    [id],
  );
  return rows[0];
}
