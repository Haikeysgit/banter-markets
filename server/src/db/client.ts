// Database: PGlite in .data/pglite for local runs (no install), Postgres when DATABASE_URL is set.
// Migrations run on boot.
import { PGlite } from "@electric-sql/pglite";
import { drizzle as drizzlePglite } from "drizzle-orm/pglite";
import { migrate as migratePglite } from "drizzle-orm/pglite/migrator";
import { drizzle as drizzlePg } from "drizzle-orm/node-postgres";
import { migrate as migratePg } from "drizzle-orm/node-postgres/migrator";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

import * as schema from "./schema.js";

const MIGRATIONS = join(dirname(fileURLToPath(import.meta.url)), "migrations");

export type Db = ReturnType<typeof drizzlePglite<typeof schema>>;

export async function createDb(opts: { url?: string; dir?: string; memory?: boolean }): Promise<{
  db: Db;
  close: () => Promise<void>;
}> {
  if (opts.url) {
    const pool = new pg.Pool({ connectionString: opts.url });
    const db = drizzlePg(pool, { schema });
    await migratePg(db, { migrationsFolder: MIGRATIONS });
    // Same query API as the PGlite driver; the cast keeps one Db type for callers.
    return { db: db as unknown as Db, close: () => pool.end() };
  }
  let client: PGlite;
  if (opts.memory) {
    client = new PGlite();
  } else {
    const dir = opts.dir ?? ".data/pglite";
    mkdirSync(dirname(dir), { recursive: true });
    client = new PGlite(dir);
  }
  const db = drizzlePglite(client, { schema });
  await migratePglite(db, { migrationsFolder: MIGRATIONS });
  return { db, close: () => client.close() };
}
