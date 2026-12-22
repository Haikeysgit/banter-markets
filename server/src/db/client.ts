// Database: PGlite in .data/pglite for local runs (no install), Postgres when DATABASE_URL is set.
// Migrations run on boot.
import { PGlite } from "@electric-sql/pglite";
import { drizzle as drizzlePglite } from "drizzle-orm/pglite";
import { migrate as migratePglite } from "drizzle-orm/pglite/migrator";
import { drizzle as drizzlePg } from "drizzle-orm/node-postgres";
import { migrate as migratePg } from "drizzle-orm/node-postgres/migrator";
import { randomBytes } from "node:crypto";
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
    // A dropped idle connection is replaced on the next query; unhandled, it would end the process.
    pool.on("error", (e) => console.error("database connection dropped; reconnecting", e.message));
    const db = drizzlePg(pool, { schema });
    await migratePg(db, { migrationsFolder: MIGRATIONS });
    // Same query API as the PGlite driver; the cast keeps one Db type for callers.
    return { db: db as unknown as Db, close: () => pool.end() };
  }
  // Tests run on PGlite; CI also runs them on the real Postgres that production uses.
  const testServer = opts.memory ? process.env.TEST_DATABASE_URL : undefined;
  if (testServer) {
    const name = `t_${randomBytes(8).toString("hex")}`;
    const admin = new pg.Client({ connectionString: testServer });
    await admin.connect();
    await admin.query(`create database ${name}`);
    const url = new URL(testServer);
    url.pathname = `/${name}`;
    const made = await createDb({ url: url.toString() });
    return {
      db: made.db,
      close: async () => {
        await made.close();
        await admin.query(`drop database if exists ${name} with (force)`);
        await admin.end();
      },
    };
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
