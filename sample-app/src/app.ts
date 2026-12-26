import express, { type ErrorRequestHandler, type Express } from "express";
import { DatabaseUnavailableError, RequestTimeoutError, type Database } from "./db.js";
import { messagePage, orderFormPage, orderPlacedPage, productsPage } from "./html.js";
import { OrdersDisabledError, ValidationError, createOrder, getOrder, listProducts, parseNewOrder, parsePositiveInt } from "./orders.js";

export function createApp(db: Database, ordersEnabled: boolean, isShuttingDown: () => boolean): Express {
  const app = express();
  const requireOrders = () => {
    if (!ordersEnabled) throw new OrdersDisabledError();
  };
  app.disable("x-powered-by");
  app.use(express.json({ limit: "10kb" }));
  app.use(express.urlencoded({ extended: false, limit: "10kb" }));

  // "Is the process alive?" Does not use the database: restarting the app
  // cannot repair a broken database.
  app.get("/healthz", (_req, res) => {
    res.json({ status: "ok" });
  });

  // "Can this copy serve users now?" If not, Kubernetes stops sending it traffic.
  app.get("/readyz", async (_req, res) => {
    if (isShuttingDown()) {
      res.status(503).json({ status: "shutting down" });
      return;
    }
    try {
      await db.ping();
      res.json({ status: "ready" });
    } catch (error) {
      console.error("Not ready:", (error as Error).message);
      res.status(503).json({ status: "database unavailable" });
    }
  });

  app.get("/api/products", async (_req, res) => {
    res.json(await listProducts(db));
  });

  app.post("/api/orders", async (req, res) => {
    requireOrders();
    const order = parseNewOrder(req.body);
    const id = await createOrder(db, order);
    res.status(201).location(`/api/orders/${id}`).json({ id, ...order });
  });

  app.get("/api/orders/:id", async (req, res) => {
    const id = parsePositiveInt(req.params.id);
    if (id === undefined) throw new ValidationError("order id must be a positive whole number");
    const order = await getOrder(db, id);
    if (order) res.json(order);
    else res.status(404).json({ error: "order not found" });
  });

  app.get("/", async (_req, res) => {
    res.send(productsPage(await listProducts(db)));
  });

  app.get("/order", async (req, res) => {
    if (req.query.placed === undefined) {
      res.send(orderFormPage(await listProducts(db)));
      return;
    }
    const id = parsePositiveInt(req.query.placed);
    const order = id === undefined ? undefined : await getOrder(db, id);
    if (order) res.send(orderPlacedPage(order));
    else res.status(404).send(messagePage("Order not found", "There is no order with that ID."));
  });

  app.post("/order", async (req, res) => {
    requireOrders();
    try {
      const id = await createOrder(db, parseNewOrder(req.body));
      // Redirect, so refreshing the result page does not place the order again.
      res.redirect(303, `/order?placed=${id}`);
    } catch (error) {
      if (!(error instanceof ValidationError)) throw error;
      res.status(400).send(orderFormPage(await listProducts(db), error.message));
    }
  });

  app.use((req, res) => {
    if (req.path.startsWith("/api/")) res.status(404).json({ error: "not found" });
    else res.status(404).send(messagePage("Not found", "This page does not exist."));
  });

  const handleError: ErrorRequestHandler = (error, req, res, next) => {
    if (res.headersSent) {
      next(error);
      return;
    }
    let status = 500;
    let message = "Something went wrong.";
    if (error instanceof ValidationError) {
      status = 400;
      message = error.message;
    } else if (error instanceof RequestTimeoutError) {
      status = 503;
      message = "The request took too long and was stopped.";
    } else if (error instanceof DatabaseUnavailableError) {
      status = 503;
      message = "The database is not available.";
    } else if (error instanceof OrdersDisabledError) {
      status = 503;
      message = "New orders are switched off.";
    } else if (error?.status >= 400 && error?.status < 500) {
      status = error.status; // Bad JSON, or a body that is too large.
      message = "The request could not be read.";
    }
    if (status >= 500 && !(error instanceof OrdersDisabledError)) console.error(`${req.method} ${req.path} -> ${status}:`, error);
    if (req.path.startsWith("/api/")) res.status(status).json({ error: message });
    else res.status(status).send(messagePage("Error", message));
  };
  app.use(handleError);

  return app;
}
