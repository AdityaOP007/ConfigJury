import type { Order, Product } from "./orders.js";

const ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

export function escapeHtml(value: unknown): string {
  return String(value).replace(/[&<>"']/g, (character) => ESCAPES[character]!);
}

const price = (cents: number) => `$${(cents / 100).toFixed(2)}`;

function page(title: string, body: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>
  body { font: 16px/1.5 system-ui, sans-serif; max-width: 40rem; margin: 2rem auto; padding: 0 1rem; }
  nav a { margin-right: 1rem; }
  td, th { text-align: left; padding: .3rem 1.5rem .3rem 0; }
  label { display: block; margin: .8rem 0; }
  input, select { display: block; font: inherit; padding: .3rem; }
  button { font: inherit; padding: .4rem 1rem; }
  .error { color: #b00020; }
</style>
</head>
<body>
<nav><a href="/">Products</a><a href="/order">Place an order</a></nav>
<h1>${escapeHtml(title)}</h1>
${body}
</body>
</html>`;
}

export function productsPage(products: Product[]): string {
  const rows = products
    .map((p) => `<tr><td>${escapeHtml(p.name)}</td><td>${price(p.priceCents)}</td></tr>`)
    .join("\n");
  return page("Products", `<table><tr><th>Product</th><th>Price</th></tr>\n${rows}</table>`);
}

export function orderFormPage(products: Product[], error?: string): string {
  const options = products
    .map((p) => `<option value="${p.id}">${escapeHtml(p.name)} (${price(p.priceCents)})</option>`)
    .join("\n");
  return page(
    "Place an order",
    `${error ? `<p class="error" role="alert">${escapeHtml(error)}</p>` : ""}
<form method="post" action="/order">
<label>Your name <input name="customerName" required maxlength="100"></label>
<label>Product <select name="productId">${options}</select></label>
<label>Quantity <input name="quantity" type="number" min="1" max="100" value="1" required></label>
<button>Place order</button>
</form>`,
  );
}

export function orderPlacedPage(order: Order): string {
  return page(
    "Order placed",
    `<p>Your order ID is <strong id="order-id">${order.id}</strong>.</p>
<p>${order.quantity} × ${escapeHtml(order.productName)} for ${escapeHtml(order.customerName)}</p>
<p><a href="/order">Place another order</a></p>`,
  );
}

export function messagePage(title: string, message: string): string {
  return page(title, `<p>${escapeHtml(message)}</p>`);
}
