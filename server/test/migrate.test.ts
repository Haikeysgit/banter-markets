// Starting on a hosted database, where our login may use the database but not add schemas to it.
// Needs a real Postgres, so it runs in CI (TEST_DATABASE_URL).
import { randomBytes } from "node:crypto";
import pg from "pg";
import { expect, it } from "vitest";

import { createDb } from "../src/db/client.js";
import { users } from "../src/db/schema.js";

const server = process.env.TEST_DATABASE_URL;

it.skipIf(!server)("sets_up_and_restarts_with_an_ordinary_login", async () => {
  const id = randomBytes(6).toString("hex");
  const admin = new pg.Client({ connectionString: server });
  await admin.connect();
  await admin.query(`create role app_${id} login password 'app'`);
  await admin.query(`create database d_${id}`);
  const own = new URL(server!);
  own.pathname = `/d_${id}`;
  const inside = new pg.Client({ connectionString: own.toString() });
  await inside.connect();
  await inside.query(`grant usage, create on schema public to app_${id}`);
  await inside.end();
  own.username = `app_${id}`;
  own.password = "app";
  try {
    // Two copies starting at the same moment, as in a rolling update, then a restart.
    const both = await Promise.all([createDb({ url: own.toString() }), createDb({ url: own.toString() })]);
    await both[0].db.insert(users).values({ handle: "tunde", accountAddress: "C1", signerKind: "demo" });
    await Promise.all(both.map((b) => b.close()));
    const again = await createDb({ url: own.toString() });
    expect(await again.db.select().from(users)).toHaveLength(1);
    await again.close();
  } finally {
    await admin.query(`drop database if exists d_${id} with (force)`);
    await admin.query(`drop role if exists app_${id}`);
    await admin.end();
  }
});
