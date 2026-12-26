export interface Config {
  port: number;
  dbPoolSize: number;
  requestTimeoutMs: number;
  ordersEnabled: boolean;
  db: { host: string; port: number; database: string; user: string; password: string };
}

// Optional settings use their default only when they are missing. A value that
// is present but wrong stops the app, so a typo is never silently ignored.
function optionalInt(name: string, fallback: number, max: number): number {
  const raw = process.env[name];
  if (raw === undefined) return fallback;
  const value = Number(raw);
  if (!/^\d+$/.test(raw) || value < 1 || value > max) {
    throw new Error(`${name} must be a whole number from 1 to ${max}, got "${raw}"`);
  }
  return value;
}

// A switch is off when it is missing. This makes CONTROL_ORDERS_ENABLED a setting
// that is known to matter, which ConfigJury uses to test itself.
function optionalSwitch(name: string): boolean {
  const raw = process.env[name];
  if (raw === undefined || raw === "false") return false;
  if (raw === "true") return true;
  throw new Error(`${name} must be "true" or "false", got "${raw}"`);
}

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required`);
  return value;
}

export function loadConfig(): Config {
  return {
    port: optionalInt("PORT", 8080, 65535),
    dbPoolSize: optionalInt("DB_POOL_SIZE", 10, 100),
    requestTimeoutMs: optionalInt("REQUEST_TIMEOUT_MS", 5000, 600_000),
    ordersEnabled: optionalSwitch("CONTROL_ORDERS_ENABLED"),
    db: {
      host: required("DB_HOST"),
      port: optionalInt("DB_PORT", 5432, 65535),
      database: required("DB_NAME"),
      user: required("DB_USER"),
      password: required("DB_PASSWORD"),
    },
  };
}
