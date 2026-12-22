// Bring a Postgres database up to date. Drizzle's own runner first creates a schema for its notes,
// which needs a right that hosts keep for their admin login. This keeps the notes in a table next
// to ours instead, so the app can run with an ordinary login.
import { readMigrationFiles } from "drizzle-orm/migrator";
import type pg from "pg";

/** Any fixed number: two copies of the server starting together take turns. */
const LOCK = 7_270_411;

export async function migrate(pool: pg.Pool, folder: string): Promise<void> {
  const c = await pool.connect();
  try {
    await c.query("begin");
    await c.query("select pg_advisory_xact_lock($1)", [LOCK]);
    const { rows: [{ there }] } = await c.query(`select to_regclass('public.schema_migrations') is not null as there`);
    if (!there) await c.query("create table public.schema_migrations (hash text primary key, applied_at timestamptz not null default now())");
    const done = new Set((await c.query<{ hash: string }>("select hash from public.schema_migrations")).rows.map((r) => r.hash));
    for (const m of readMigrationFiles({ migrationsFolder: folder })) {
      if (done.has(m.hash)) continue;
      for (const statement of m.sql) await c.query(statement);
      await c.query("insert into public.schema_migrations (hash) values ($1)", [m.hash]);
    }
    await c.query("commit"); // all of it, or none
  } catch (e) {
    await c.query("rollback").catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}
