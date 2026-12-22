// The server API. Money travels as stroop strings; the app turns them into bigint at the edge.

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly extra: Record<string, unknown> = {},
    /** Our own server said this, rather than something on the way to it. */
    readonly answered = true,
  ) {
    super(message);
  }
}

export async function api<T>(path: string, opts: { method?: string; body?: unknown } = {}): Promise<T> {
  const res = await fetch(`/api${path}`, {
    method: opts.method ?? (opts.body === undefined ? "GET" : "POST"),
    headers: opts.body === undefined ? undefined : { "content-type": "application/json" },
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    credentials: "same-origin",
  });
  if (res.status === 204) return undefined as T;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const { error, ...extra } = data as { error?: string };
    throw new ApiError(res.status, error ?? "Something went wrong. Try again.", extra, !!error);
  }
  return data as T;
}

export type User = {
  id: string;
  handle: string;
  accountAddress: string;
  signerKind: "passkey" | "demo";
  isDemo: boolean;
  perBetLimit: string;
  dailyLimit: string;
  signerPublicKey: string | null;
  credentialId: string | null;
};
export type Me = { user: User; leftToday: string; faucetNextAt: string | null };
export type Config = { markets: string; token: string; network: string; explorer: string };
export type FxView = { ngnPerUsd: number; source: string; fetchedAt: string } | { hidden: true };

export type Message = {
  id: string;
  circleId: string;
  kind: "text" | "agent" | "market_card" | "system";
  body: string;
  marketId: string | null;
  createdAt: string;
  author: { id: string; handle: string } | null;
};

export type CircleSummary = {
  id: string;
  name: string;
  inviteCode: string;
  ownerId: string;
  isDemo: boolean;
  agentListens: boolean;
  members: number;
  liveMarkets: number;
  lastMessage: Message | null;
};

export type Member = { id: string; handle: string; displayName: string | null; role: "owner" | "member"; joinedAt: string };

export type MarketCard = {
  id: string;
  creatorId: string | null;
  shared: boolean;
  circleId: string | null;
  question: string;
  kind: string;
  ruleText: string;
  sourceMode: "dual" | "single";
  closeAt: string;
  status: "draft" | "open" | "closed" | "resolved_yes" | "resolved_no" | "void";
  liquidity: string;
  p0Bps: number;
  createdTx: string | null;
  match?: { home: string; away: string; league: string };
  /** Season-long markets: "Premier League", "2026-27". */
  season?: { league: string; label: string };
  /** Pictures: the player for player markets, else the clubs. No url: show the club's letters. */
  art?: { face?: { name: string; url: string }; badges: { name: string; url?: string }[] };
  yesBps: number;
  pot: string;
  whoIsIn: { handle: string; side: "yes" | "no"; amount: string }[];
  betCount: number;
  result?: { score?: string; paid?: { amount: string; link: string } };
  /** Demo replays of a finished match; `peek` is its real score. */
  replay?: { peek?: string };
  recentBets: { handle: string; side: "yes" | "no"; amount: string; at: string }[];
  mine: { yes: { paidIn: string; payout: string }; no: { paidIn: string; payout: string } };
};

export type LedgerRow = { kind: "bet" | "payout" | "refund" | "faucet" | "withdrawal"; at: string; amount: string; detail: string; marketId?: string; tx: string; link: string; payoutIfWin?: string; state?: "open" | "won" | "lost" | "refunded" };

export type Quote = { shares: string; payout: string; yesBps: number; noBps: number };
export type Prepared = { authEntries: string[]; invocation: string; quotedShares: string; minShares: string; expirationLedger: number; warning?: string };

/** Your own results over everything you bet on; only you can see it. */
export type MyRecord = { calls: number; correct: number; pnl: string; best: { question: string; pnl: string } | null };
export type CallerRow = { userId: string; handle: string; calls: number; correct: number; pnl: string };
