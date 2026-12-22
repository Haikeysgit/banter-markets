// Database schema. Money is bigint stroops (7 decimals); every timestamp is timestamptz.
import {
  bigint,
  bigserial,
  boolean,
  customType,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

const bytea = customType<{ data: Buffer }>({ dataType: () => "bytea" });
const ts = (name: string) => timestamp(name, { withTimezone: true });

/** $500 per bet and $1,000 per day (owner, 2026-12-18). Users may only lower these. */
export const DEFAULT_PER_BET = 5_000_000_000n;
export const DEFAULT_DAILY = 10_000_000_000n;

export const signerKind = pgEnum("signer_kind", ["passkey", "demo"]);
export const memberRole = pgEnum("member_role", ["owner", "member"]);
export const messageKind = pgEnum("message_kind", ["text", "agent", "market_card", "system"]);
export const sourceMode = pgEnum("source_mode", ["dual", "single"]);
export const marketStatus = pgEnum("market_status", ["draft", "open", "closed", "resolved_yes", "resolved_no", "void"]);
export const betSide = pgEnum("bet_side", ["yes", "no"]);

export const users = pgTable("users", {
  id: uuid("id").primaryKey().defaultRandom(),
  handle: text("handle").notNull().unique(),
  displayName: text("display_name"),
  accountAddress: text("account_address").notNull().unique(),
  signerKind: signerKind("signer_kind").notNull(),
  /** The wallet's signer, used to check sign-in: hex P-256 point (passkey) or Ed25519 key (demo). */
  signerPublicKey: text("signer_public_key").unique(),
  /** WebAuthn credential id (base64url) for passkey users. */
  credentialId: text("credential_id").unique(),
  isDemo: boolean("is_demo").notNull().default(false),
  /** Signed up, with the wallet still being set up on-chain (accounts/provision.ts). */
  walletPending: boolean("wallet_pending").notNull().default(false),
  perBetLimit: bigint("per_bet_limit", { mode: "bigint" }).notNull().default(sql`5000000000`),
  dailyLimit: bigint("daily_limit", { mode: "bigint" }).notNull().default(sql`10000000000`),
  createdAt: ts("created_at").notNull().defaultNow(),
});

export const sessions = pgTable("sessions", {
  tokenHash: text("token_hash").primaryKey(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  expiresAt: ts("expires_at").notNull(),
  createdAt: ts("created_at").notNull().defaultNow(),
});

export const circles = pgTable("circles", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  inviteCode: text("invite_code").notNull().unique(),
  ownerId: uuid("owner_id").notNull().references(() => users.id),
  agentListens: boolean("agent_listens").notNull().default(true),
  /** Message seq of BanterAI's last unprompted offer here (offers are spaced out). */
  agentLastOfferSeq: bigint("agent_last_offer_seq", { mode: "number" }),
  isDemo: boolean("is_demo").notNull().default(false),
  createdAt: ts("created_at").notNull().defaultNow(),
});

export const circleMembers = pgTable(
  "circle_members",
  {
    circleId: uuid("circle_id").notNull().references(() => circles.id, { onDelete: "cascade" }),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    role: memberRole("role").notNull().default("member"),
    joinedAt: ts("joined_at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.circleId, t.userId] })],
);

export const markets = pgTable("markets", {
  id: uuid("id").primaryKey().defaultRandom(),
  onchainId: bytea("onchain_id").notNull().unique(),
  circleId: uuid("circle_id").references(() => circles.id),
  creatorId: uuid("creator_id").references(() => users.id),
  question: text("question").notNull(),
  kind: text("kind").notNull(),
  subject: jsonb("subject").notNull(),
  ruleText: text("rule_text").notNull(),
  sourceMode: sourceMode("source_mode").notNull(),
  closeAt: ts("close_at").notNull(),
  status: marketStatus("status").notNull().default("draft"),
  liquidity: bigint("liquidity", { mode: "bigint" }).notNull(),
  p0Bps: integer("p0_bps").notNull(),
  metaHash: bytea("meta_hash").notNull(),
  evidence: jsonb("evidence"),
  /** When the resolver last asked the sources (it asks again 15 minutes later). */
  resolverCheckedAt: ts("resolver_checked_at"),
  /** When every bettor and the house had been sent their payout or refund. */
  paidOutAt: ts("paid_out_at"),
  /** Public link id (128-bit, base62) while the creator shares the market; null when not shared. */
  shareId: text("share_id").unique(),
  /** BanterAI's 10-minute nudge and result announcement, each sent once. */
  nudgedAt: ts("nudged_at"),
  announcedAt: ts("announced_at"),
  createdTx: text("created_tx"),
  resolvedTx: text("resolved_tx"),
  createdAt: ts("created_at").notNull().defaultNow(),
});

export const messages = pgTable("messages", {
  id: uuid("id").primaryKey().defaultRandom(),
  /** Insert order; timestamps can tie, this never does. */
  seq: bigserial("seq", { mode: "number" }).notNull().unique(),
  circleId: uuid("circle_id").notNull().references(() => circles.id, { onDelete: "cascade" }),
  authorId: uuid("author_id").references(() => users.id),
  kind: messageKind("kind").notNull(),
  body: text("body").notNull(),
  marketId: uuid("market_id").references(() => markets.id),
  /** Set in the shared demo circle, where strangers meet: only this person sees it. */
  audienceId: uuid("audience_id").references(() => users.id, { onDelete: "cascade" }),
  createdAt: ts("created_at").notNull().defaultNow(),
});

/** Written only by the chain indexer (eng review): one row per on-chain bet_placed event. */
export const bets = pgTable("bets", {
  id: uuid("id").primaryKey().defaultRandom(),
  marketId: uuid("market_id").notNull().references(() => markets.id),
  userId: uuid("user_id").notNull().references(() => users.id),
  side: betSide("side").notNull(),
  amount: bigint("amount", { mode: "bigint" }).notNull(),
  shares: bigint("shares", { mode: "bigint" }).notNull(),
  yesBpsAfter: integer("yes_bps_after").notNull(),
  txHash: text("tx_hash").notNull().unique(),
  createdAt: ts("created_at").notNull().defaultNow(),
});

export const submissionStatus = pgEnum("submission_status", ["prepared", "submitting", "done"]);

/**
 * A bet from prepare to inclusion. Counts toward the daily limit once it is submitting, so two
 * fast bets cannot slip past the limit before the indexer sees them. `authKey` (hash of the
 * signed entries) makes resubmitting the same signature return the first result.
 */
export const betSubmissions = pgTable("bet_submissions", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  marketId: uuid("market_id").notNull().references(() => markets.id),
  side: betSide("side").notNull(),
  amount: bigint("amount", { mode: "bigint" }).notNull(),
  quotedShares: bigint("quoted_shares", { mode: "bigint" }).notNull(),
  invocationHash: text("invocation_hash").notNull(),
  authKey: text("auth_key").unique(),
  status: submissionStatus("status").notNull().default("prepared"),
  txHash: text("tx_hash"),
  shares: bigint("shares", { mode: "bigint" }),
  createdAt: ts("created_at").notNull(),
});

/** A withdrawal from prepare to inclusion, the same way bets are tracked (idempotent by auth key). */
export const withdrawals = pgTable("withdrawals", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  toAddress: text("to_address").notNull(),
  amount: bigint("amount", { mode: "bigint" }).notNull(),
  invocationHash: text("invocation_hash").notNull(),
  authKey: text("auth_key").unique(),
  status: submissionStatus("status").notNull().default("prepared"),
  txHash: text("tx_hash"),
  createdAt: ts("created_at").notNull(),
});

/** Written only by the chain indexer: one row per on-chain `paid` event (house included). */
export const payouts = pgTable("payouts", {
  id: uuid("id").primaryKey().defaultRandom(),
  eventId: text("event_id").notNull().unique(),
  marketId: uuid("market_id").notNull().references(() => markets.id),
  userId: uuid("user_id").references(() => users.id),
  address: text("address").notNull(),
  amount: bigint("amount", { mode: "bigint" }).notNull(),
  txHash: text("tx_hash").notNull(),
  createdAt: ts("created_at").notNull().defaultNow(),
});

/** Where each chain reader stopped, so a restart resumes without gaps or repeats. */
export const chainCursors = pgTable("chain_cursors", {
  name: text("name").primaryKey(),
  cursor: text("cursor").notNull(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
});

/**
 * BanterAI's memory for one circle (spec, "Name and memory"): the claim it is working on, any
 * question it asked, and the draft card. Ends when the market is created, on "Not now", or after
 * 30 minutes idle.
 */
export const agentState = pgTable("agent_state", {
  circleId: uuid("circle_id").primaryKey().references(() => circles.id, { onDelete: "cascade" }),
  claim: jsonb("claim").notNull(),
  pending: jsonb("pending"),
  marketId: uuid("market_id").references(() => markets.id, { onDelete: "set null" }),
  updatedAt: ts("updated_at").notNull(),
});

export const fxRates = pgTable("fx_rates", {
  id: uuid("id").primaryKey().defaultRandom(),
  source: text("source").notNull(),
  ngnPerUsd: numeric("ngn_per_usd", { precision: 12, scale: 4 }).notNull(),
  fetchedAt: ts("fetched_at").notNull(),
});

export const faucetGrants = pgTable("faucet_grants", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  amount: bigint("amount", { mode: "bigint" }).notNull(),
  txHash: text("tx_hash"),
  grantedAt: ts("granted_at").notNull(),
});
