# SPEC: Friend-circle football prediction markets on Stellar

Name: Banter Markets (chosen 2026-12-17; bantermarkets.com, .app, .xyz all unregistered at check time)
Event: Stellar Hacks: Full Orbit (DoraHacks). Deadline 2026-12-29 21:00 UTC+1.
Spec drafted: 2026-12-16. Status: DRAFT for owner review.

## Context

Friends argue about football in group chats all the time: "Osimhen will score today." The argument ends in "I bet you" and then nothing happens, or someone sends money and the loser never pays. Nothing is recorded. Existing betting apps (SportyBet, Bayse) are solo: you bet against a platform or strangers, never inside your own friend group.

Banter Markets turns a claim in a group chat into a live prediction market. Friends back YES or NO with their own amount at live odds. Each bet's payout is locked when it confirms. The match result settles the market from football data and winners are paid automatically. Money and rules live on Stellar (testnet, USDC).

Why now: the hackathon closes 2026-12-29 21:00 UTC+1. The owner also wants a portfolio project in payments/fintech that holds up when someone opens the repo.

Who it is for:
- Friend groups who argue about football in chats (Nigeria first, not Nigeria only).
- Hackathon judges, who will test it alone, cold, in about 2 minutes.

## Current State (verified 2026-12-15 / 2026-12-16)

Greenfield. No repo exists yet. External facts this spec depends on:

| Fact | Evidence |
|---|---|
| Hackathon requires: public repo + README (what, who, how to run), runs on Stellar testnet or mainnet with contract IDs or tx hashes, "How to run" section or AGENTS.md, one command to start the demo. Unconfirmable claims count as not done. Only work done 2026-12-14 to 2026-12-29 is scored. | DoraHacks Details + Rules pages, read 2026-12-15 |
| Scoring: Working product 30, Innovation 25, Market fit 25, Code quality 20. Ties go to Working product. | Same |
| Network: Protocol 30 "Bell" on testnet and mainnet. Pinned: Stellar CLI 30.0.1, Soroban Rust SDK 30.0.0, JS SDK 17.4.0, Node >= 22.12. | DoraHacks Resources page |
| Smart Account Kit 0.11.1: passkeys, multi-signer, context rules, spending-limit policy, fee sponsoring via relayer proxy. Unaudited. Depends on `@stellar/stellar-sdk@^17.4.0`. | github.com/stellar/smart-account-kit README |
| Telya (testnet) shows a passkey smart account paying USDC with sponsored fees and an on-chain spending-limit rejection. | github.com/Prudentdev-xyz/telya README |
| Prior art on Stellar: toy prediction markets (Stellar Trade, iPredict), OracleDesk/CodeNomad (agents + binary FPMM math, MIT). No friend-circle chat market found. | GitHub searches 2026-12-16 |
| Prior art elsewhere: Fora (group-chat prediction markets, 3rd Consumer, Solana Cypherpunk), Bayse (Nigerian prediction market with football + player markets; settles from a named public source per market). | Colosseum, bayse.markets |
| Free football data is limited: football-data.org free = 12 competitions, 10 req/min, delayed scores; API-Football free = 100 req/day, current-season coverage disputed. | Vendor/third-party pages, unverified against live APIs |

## Decisions locked with the owner

| # | Decision |
|---|---|
| D1 | Mobile-first web app (no native app). |
| D2 | Agent personality: playful, light Nigerian banter. Roasts the result, never a person's identity. |
| D3 | Money shown in dollars (USDC) with a naira estimate at the street (parallel) rate, labeled as an estimate. |
| D4 | Betting closes at kickoff. No in-play betting. |
| D5 | Public Matchday space exists alongside private circles. |
| D6 | Circles: join by invite link only, max 50 members, creator can remove members. |
| D7 | Agent only creates markets that football data can settle: match result, scoreline, total goals, player goals, assists, cards, starting. Refuses opinion claims. Open to any team or player the data covers. |
| D8 | Odds move live with every bet. A bet's payout is locked when it confirms. No cash-out before the result. |
| D9 | Results settle only when two independent free sources agree. No challenge window, no bond. |
| D10 | No paid services. Football data, FX rate, hosting must be free. |
| D11 | Full product scope. Sequencing decides build order; nothing is cut for time. |
| D12 | Stack (eng review 2026-12-17): Rust/Soroban contract; one Node 22 server (Fastify, Drizzle, SSE) serving the web app (Vite + React), API, stream and share pages from one origin on Northflank's free always-on Sandbox with its free Postgres; PGlite for local runs. No sleeping hosts. |
| D13 | Testnet only, free test dollars. README states a real launch needs licensing and an audited wallet stack. |
| D14 | A shared market link lets a non-member sign up and bet on that market only. Circle chat and membership stay invite-only (D6). |
| D15 | Sharing is opt-in: a circle market is private until its creator taps Share. Shared links are unguessable; cards show @handles (never display names) and bet amounts. |
| D16 | Markets only one free source can settle are allowed, labeled "single source" on the card before anyone bets, settled no earlier than full time + 2 h. |
| D17 | Test dollars are the app's own testnet token ("test USD": a Stellar asset wrapped as a Stellar Asset Contract, 7 decimals) so supply never limits liquidity, faucets or demo bettors. Circle testnet USDC is supported by config (`TOKEN=circle-usdc`). |
| D18 | The agent uses free-tier LLM APIs: Groq first, then Gemini (eng review 2026-12-17). When quota runs out it falls back to the rule-based parser; argument spotting pauses, @mentions and the 6 patterns keep working. |

## Proposed Change

### What a user does

1. Opens the link. Signs up with a passkey (fingerprint/face) or taps "Try the demo".
2. Lands on Home: today's Matchday markets, their circles, an "Invite friends" card.
3. In a circle chat, someone types "Osimhen will score today" or "@agent Barca to beat Man City".
4. The agent posts a draft card: the exact market, the rule, the source, closing time, opening odds. Buttons: Create / Not now. First member to tap Create opens the market for everyone.
5. Anyone taps YES (green) or NO (red), types an amount, sees "you win $X if YES" for that amount, confirms with passkey. Payout is locked on confirm. Everyone's card updates live ("Ada took YES").
6. Betting closes at kickoff. After full time the market settles from two sources, winners are paid, the agent announces it with banter, and the circle's table updates. A circle's table counts only its own markets and is seen only by its members; the public table counts only public Matchday markets (2026-12-22).

### Architecture

```
 Browser (mobile-first web app)
   passkey via Smart Account Kit ── signs auth entries only
        │ HTTPS + live stream
        ▼
 App server (long-running)
   ├─ API + live stream (chat, cards, odds)
   ├─ Agent (LLM + rule-based fallback parser)
   ├─ Fee sponsor (testnet account, pays all network fees)
   ├─ Resolver worker (two data providers, agreement rule)
   ├─ FX worker (street NGN rate)
   └─ DB (circles, chat, market metadata, bet index)
        │ Soroban RPC / Horizon
        ▼
 Stellar testnet
   ├─ markets contract (Soroban, Rust): pools, odds, bets, resolution, payouts
   ├─ user smart accounts (OpenZeppelin, passkey signer, spending-limit policy)
   └─ USDC (Circle testnet, via its Stellar Asset Contract)
```

Trust boundaries (stated in README):
- The agent never holds or moves money. Only a user's passkey authorizes a bet.
- The server can create markets, post results and trigger payouts. It cannot take user funds: bets go into the contract and only leave as payouts or refunds by contract rules.
- The resolver is trusted to report what two data sources say. Its evidence hash is stored on-chain so anyone can audit it.

### Market maker (decided: binary fixed-product market maker)

Per market the contract tracks reserves `y` (YES shares) and `n` (NO shares). USDC has 7 decimals on Stellar; all math is integer `i128` in stroops with explicit rounding toward the pool.

- Price of YES = `n / (y + n)`. Price of NO = `y / (y + n)`.
- Opening: the house funds `L` USDC, minting `L` YES and `L` NO. Opening probability `p0` (clamped 10%..90%) sets reserves `y = L`, `n = L * p0 / (1 - p0)` (or the mirror when `p0 > 0.5`). Leftover outcome shares stay with the house position.
- Buy YES with `a` USDC: mint `a` complete sets, `n' = n + a`, `y' = (y * n) / n'` (rounded up), shares out = `y + a - y'`. Mirror for NO.
- A bet records: user, side, USDC paid, shares received. Each winning share redeems 1 USDC. The locked payout is the share count.
- Solvency invariant: contract USDC held for a market >= max(total YES shares outstanding, total NO shares outstanding, total USDC paid in for refunds). Must hold after every operation (fuzzed).
- Slippage: the app sends `min_shares = quoted * 0.95`. Smaller moves are accepted silently. A larger move fails the call and the app shows one prompt: "Odds moved. Now $X. Still bet?" (D8 as agreed: no hard rejection for small moves.)
- Opening odds `p0`: agent estimate from the subject's recent stats, clamped 10%..90%, default 50% when no data. House loss per market is capped at `L`.
- Default `L` = 50,000 test USD for every market (raised 2026-12-22 from 1,000 and 5,000: a $300 bet moved a 10% market to 60%). The biggest bet, $500, now moves a 10% or 50% market by under 2 points. The house gets back what is left at settlement and is topped up in test USD when it runs low.

### Contract interface (`contracts/markets`, Soroban SDK 30.0.0)

```rust
pub enum Side { Yes, No }
pub enum Outcome { Yes, No, Void }
pub enum Status { Open, Closed, Resolved(Outcome) }

fn init(env, admin: Address, usdc: Address, resolver: Address, house: Address, max_bet: i128);
fn create_market(env, market_id: BytesN<32>, close_ts: u64, liquidity: i128,
                 p0_bps: u32, meta_hash: BytesN<32>);              // house.require_auth()
fn quote(env, market_id: BytesN<32>, side: Side, amount: i128) -> i128;   // read-only, shares out
fn price_bps(env, market_id: BytesN<32>) -> (u32, u32);                   // read-only, (yes, no)
fn buy(env, buyer: Address, market_id: BytesN<32>, side: Side,
       amount: i128, min_shares: i128) -> i128;                   // buyer.require_auth(); now < close_ts; amount <= max_bet
fn resolve(env, market_id: BytesN<32>, outcome: Outcome,
           evidence_hash: BytesN<32>);                             // resolver.require_auth(); now >= close_ts
fn set_close(env, market_id: BytesN<32>, close_ts: u64);          // house.require_auth(); only earlier than current; only while Open
fn void_expired(env, market_id: BytesN<32>);                      // anyone; now >= close_ts + 72h and unresolved
fn payout(env, market_id: BytesN<32>, users: Vec<Address>);       // anyone after resolution; idempotent per user
fn position(env, market_id: BytesN<32>, user: Address) -> (i128, i128, i128); // yes_shares, no_shares, paid_in
```

Events: `market_created`, `bet_placed(market_id, user, side, amount, shares, yes_bps_after)`, `resolved(market_id, outcome, evidence_hash)`, `paid(market_id, user, amount)`.
Void pays each user their `paid_in`. Persistent storage TTL is extended on every write.

### Accounts, fees, limits

- Each user gets an OpenZeppelin smart account (C address) created by Smart Account Kit with a passkey signer.
- Limits (owner, 2026-12-18): $500 per bet, $1,000 per day in test USD. The contract enforces `max_bet` ($500); the server enforces the daily total (bets plus withdrawals). Users can lower their own limits, never raise them. The account spending-limit policy is optional: S1 showed a signer in the Default rule can bypass it, so it is not the guard.
- Bets: server simulates `markets.buy`, returns the auth entry, the passkey signs it in the browser, the server wraps it in a transaction paid by the sponsor account and submits. The bet is shown as placed only after ledger inclusion.
- Faucet: new accounts get 1,000 test USD on sign-up, and can add 1,000 more once a day from "Add money". Demo accounts get 1,000 on each demo start.
- Wallet actions (owner, 2026-12-17), on the balance card:
  - **Add money:** the daily faucet, or deposit from any Stellar wallet.
  - **Withdraw:** a passkey-signed test USD transfer from the smart account to any `G…` or `C…` address. The sponsor pays the fee, so the token's `transfer` joins the sponsor allowlist. Withdrawals count against the $1,000 daily limit.
  - **Receive:** shows the account's `C…` address with a copy button.
  - "Bank transfer in naira" is shown disabled and labeled "Later": a real launch needs a licensed payment partner.
- Demo wallet fallback: if the browser has no passkey support, an in-browser Ed25519 demo signer is used, labeled "demo wallet".

### Agent

Jobs, all in the circle chat:

| Job | Trigger | Output |
|---|---|---|
| Build market | `@agent <claim>`, or a detected claim/argument | Draft card with rule, source, close time, opening odds, Create / Not now |
| Clarify | Claim is ambiguous (which match, penalties count?) | One question in chat before drafting |
| Refuse | Claim not settleable by data | Short playful refusal with a settleable alternative |
| Answer | "what's the pool?", "what do I win with $10?" | Reply from live contract state |
| Nudge | 10 min before kickoff; one side empty | One message per market per trigger |
| Announce | Market resolved | Result, payouts, banter |
| Recap | On request or weekly | Caller records ("Tunde 6/8") |
| Suggest | Circle members' teams play today | One offer per fixture per day |
| Warn | Bet > 50% of balance | Gentle warning before the confirm sheet |

Name and memory (owner, 2026-12-21):
- **Name.** The agent is **BanterAI** everywhere: the chat name, the avatar label and the tag. Members call it with `@BanterAI`. Typing `@` in the composer suggests BanterAI and the circle's members.
- **Memory.** BanterAI keeps conversation state per circle: the last 30 messages, the draft it is working on, and any open clarifying question with the fields still missing. A follow-up ("no, second half", "make it 2+", "Chelsea, not Arsenal") edits the open draft instead of starting over. State expires after the market is created, after "Not now", or after 30 minutes idle. It is stored server-side, so it survives reloads and works for every member.

Rules: never moves money; at most one unprompted offer per 5 messages (no gap in the demo circle); per-circle toggle "agent listens to arguments" (default on); persona playful, no slurs, no insults about identity, no pressure to bet more.

Fallback with no LLM key: a rule-based parser handles at least these patterns: `<player> will score`, `<player> scores <n>+`, `<team> (will) beat/win (against) <team>`, `<team> vs <team> over/under <n> goals`, `<player> gets booked/carded`, `<player> starts`. Demo chips always produce valid markets.

### Market types and settlement rules

| Type | Example | Settles YES when | Void when |
|---|---|---|---|
| Team win | Barca to beat Man City | Team wins in 90 min + stoppage | Match postponed or abandoned |
| Scoreline | 2-1 Arsenal | Exact 90-min score | Same |
| Total goals | Over 2.5 goals | Total 90-min goals > line | Same |
| Player scores | Osimhen scores | Player scores >= 1 (penalties count, own goals do not) | Player does not play, match void |
| Player scores n+ | Osimhen scores 2+ | Goals >= n | Same |
| Player assists | Saka assists | Assists >= 1 per source | Same |
| Player carded | Casemiro gets booked | Yellow or red card | Same |
| Player starts | Rashford starts | In starting XI | Match void |

Extra time and penalty shootouts never count. Rule text is shown on every card.

**Fine print (server/src/resolver/rules.ts, 2026-12-21).**
- "Goal before minute N" means a goal with a match clock before N. A goal in minute 9 is not before 9'. Stoppage time counts at the half's last minute (45 or 90), so a 90+3' goal is not before 90'.
- "First scorer" skips own goals. If the only goals are own goals, every first-scorer market is NO.
- "Booked" means at least one yellow or red card.
- Player names must match exactly one player on that team. Otherwise the source answers UNKNOWN, and after 72 hours the market voids. It never guesses.
- Event-based markets (first scorer, goal before minute N, half-time result) answer UNKNOWN when the source's goal events don't add up to the 90-minute score.
- In a match that went to extra time, goals and cards are counted from regulation-time events. Stats that can't be split by period (shots, corners, assists and so on) answer UNKNOWN, and those markets void after 72 hours.

**Any settleable football claim (owner, 2026-12-21).** Friends can make unrealistic claims ("Saka scores 4", "12+ corners"). That is the point, as long as the stat exists in the match data. The table above shows examples, not a closed list. A market is built from a subject (player or team), a stat, a comparison (at least, exactly, or none) and a number, over 90 minutes plus stoppage. Odd claims still open between 10% and 90% (the p0 clamp), and the house's loss stays capped at `L`.

| Stat | Player | Team | Sources (EPL) | Sources (other leagues) |
|---|---|---|---|---|
| Goals, own goals, scoreline, total goals, both teams to score, clean sheet | yes | yes | ESPN + FPL (dual) | ESPN (single) |
| Yellow cards, red cards, booked at all, sent off | yes | yes | ESPN + FPL (dual) | ESPN (single) |
| Starts, plays at all | yes | n/a | ESPN + FPL (dual) | ESPN (single) |
| Saves | yes (keeper) | yes | ESPN + FPL (dual) | ESPN (single) |
| Assists | yes | n/a | ESPN (single; FPL counts assists differently) | ESPN (single) |
| Shots, shots on target, fouls committed, fouls won, offsides | yes | yes | ESPN (single) | ESPN (single) |
| Corners, possession %, tackles, passes | n/a | yes | ESPN (single) | ESPN (single) |
| Minutes played | yes | n/a | FPL (single) | not offered |
| First scorer, goal before minute N, half-time result | yes | yes | ESPN key events (single) | ESPN (single) |

**Covered leagues (2026-27 season)** (server/src/football/leagues.ts, the single source of truth, also stated in the README):

| League | Sources |
|---|---|
| Premier League | ESPN + Fantasy Premier League (two sources for goals, own goals, scoreline, cards, starts, saves) |
| La Liga | ESPN only |
| Serie A | ESPN only |
| Bundesliga | ESPN only |
| Ligue 1 | ESPN only |
| Champions League | ESPN only |

Any other league is refused with a clear message. The Nigerian league is not offered: ESPN has no current-season data for it. A later option is football-data.org's free tier as a second score source outside the Premier League; it needs a free API key from the owner.

A stat that no source carries for that league is refused with a settleable alternative. Single-source markets are labelled before anyone bets and settle at full time plus 2 hours (D16).

Settlement: after full time the resolver queries two independent free providers. Same answer from both: resolve and pay. Disagreement or missing data: retry every 15 min. No agreement by kickoff + 72 h: void and refund. When only one free source carries a stat, the market card states "single source" at creation and settlement waits 2 h after full time for stat corrections. Evidence (provider names, fetched JSON hashes, timestamps) is hashed into `evidence_hash`.

### Share cards and receipts

- Share: the market creator taps Share; the server assigns `share_id` (128-bit random, base62) and the public URL `/m/<share_id>`. Unshared markets have no public URL.
- Live card (before settlement): question, rule text, "single source" label if any, odds bar, pot in dollars with naira estimate, who's in by @handle and amount, closing time, YES/NO buttons.
- Non-member flow (D14): opening the link and tapping YES/NO starts passkey sign-up, then the bet sheet for that market only. The new user is not added to the circle and sees no circle chat.
- Receipt (after settlement): outcome, winners by @handle, each payout with its Stellar Expert transaction link, the resolve transaction link, and the creator's app-computed caller record for that player or team (labeled "computed by the app").
- Link previews: `/m/<share_id>` is server-rendered with Open Graph and Twitter card tags and a generated 1200x630 PNG card image, so WhatsApp and X show the card.
- Creator can unshare; the URL then returns 404.

### Local run without secrets

On first `pnpm demo`, the script generates fresh testnet keys (house, resolver, sponsor, token issuer), funds them from the testnet friendbot, issues test USD, and deploys a fresh `markets` contract from the committed wasm through the JavaScript SDK (no Stellar CLI). Keys are stored in git-ignored `.data/`. The hosted app uses the deployment listed in `deployments/testnet.json`.

### Naira estimate

Street (parallel) USD/NGN rate from a free source, refreshed every 30 min, shown as "≈ ₦X (street rate estimate, <source>, <time>)". If the source is unavailable for more than 6 h, the naira line is hidden, never stale.

### Judge demo kit

- "Try the demo" on the landing page: demo account, 1,000 test USD, joins a seeded demo circle.
- Demo circle: 5 sample friends labeled DEMO, chat history, 3 open markets.
- Message chips ("Osimhen will score today", "@agent Arsenal to beat Chelsea") send a message and the agent builds the market live.
- Sample friends place bets every 20-40 s while a judge is on the page, so odds move.
- "Replay a finished match": uses a real past fixture and real stored provider responses, closes betting, settles, pays out. Labeled "historical replay".
- Ledger page: every market, bet and payout with Stellar Expert testnet links.
- Hosted live link, plus one command locally.

## Acceptance Criteria

1. From the landing page, a first-time judge reaches a paid-out replay market in <= 120 s (timed on a phone and a laptop).
2. `README.md` lists the deployed `markets` contract ID, the test-USD token contract ID, and at least 5 testnet tx hashes covering create, buy, resolve, payout, void.
3. Local run: on a clean machine with Node 22.12+ and pnpm, `pnpm install && pnpm demo` starts the full app with no other installs and no secrets required for the demo path.
4. A bet's displayed locked payout equals the `shares` value in its `bet_placed` event for 100% of bets in the integration suite.
5. The solvency invariant holds across 10,000 fuzzed operation sequences (create, buy both sides, resolve each outcome, void, payout).
6. A market closes at `close_ts`: `buy` after `close_ts` fails on-chain (integration test).
7. A buy above the per-bet cap ($500) fails on-chain by `max_bet`, and a bet that would take a user past $1,000 that day is refused by the server.
8. `payout` called twice pays each user once (test).
9. Void returns each user's exact `paid_in` (test).
10. In the fixture suite of at least 20 recorded matches, dual-source markets resolve only when both providers agree (at least 3 disagreement cases end in retry, 1 ends in void after 72 h, simulated clock), and single-source markets resolve from their one provider no earlier than full time + 2 h (at least 1 case).
11. The agent parser maps at least 50 recorded chat phrasings to the correct market type and subject with >= 90% accuracy with the LLM, and the rule-based fallback handles all 6 listed patterns.
12. The agent never issues a transaction: no code path gives the agent module a signing key (static check in CI).
13. Two members tapping Create on the same draft produce exactly one market (concurrency test).
14. Card odds update for all connected members within 3 s of a bet's ledger inclusion (e2e).
15. Every money amount shows dollars; the naira line shows the source and timestamp or is hidden.
16. No secret (sponsor key, provider keys, LLM key) exists in the repo or in client bundles (CI secret scan + bundle grep).
17. Each test in the Testing Plan states its card: `protects=<observable it protects>; fails_when=<wrong result it rejects>; no_claim=<what green does not prove; which fixtures or mocks stand in for what>`.
18. README states plainly: testnet only, test dollars, server is trusted to report results, smart-account kit unaudited, real launch needs licensing.
19. An unshared market has no public URL; after Share, `/m/<share_id>` returns 200 with Open Graph tags and a card image; after unshare it returns 404 (tests).
20. A non-member who bets through a shared link is not a circle member and cannot read circle messages (test).
21. The receipt lists every payout with a transaction link whose on-chain amount matches the displayed amount (test against the indexer's records).

## Testing Plan

| Layer | What | Count |
|---|---|---|
| Contract unit | create, buy YES/NO, quote matches buy, price after buy, close_ts guard, max_bet, resolve auth, payout idempotency, void refunds, void_expired timing, TTL extension | +25 |
| Contract fuzz/property | solvency invariant; price moves toward bought side; shares out monotonic in amount; rounding never favors user | +4 |
| Server unit | agent parser (50 phrasings), rule-based fallback (6 patterns x 3), resolver agreement logic, FX staleness, slippage prompt logic | +40 |
| Integration (testnet script) | passkey account creates, funds, bets, market resolves, payout lands; policy cap rejection; sponsored fee path | +6 |
| E2E (browser) | demo path under 120 s; two-user live odds update; Create race; circle invite join; replay settle | +5 |

## Rules for the implementing agent

1. Acceptance criteria are the `protects / fails_when / no_claim` profile of each test: the observable it protects, the wrong result it rejects, and what green does not prove. Never "make the tests pass".
2. Real code and real tests land in the same change; a placeholder, a stub assertion or a test deferred to a follow-up is not done.
3. Any change to a test, validator, CI step, timeout, tolerance, threshold, snapshot or suppression pragma is reported on its own line in your summary with its justification, before any other result.
4. A reported command names the command and its observed result (exit status, counts, the failing line); a command you did not run is not reported, and stderr is never silenced in a command you cite.
5. Your report is a claim until the parent re-executes it: say what you verified, what you reused, and what you could not check.

## Child Issues

| # | Title | Priority | Depends on |
|---|---|---|---|
| S1 | Spike: passkey smart account signs `markets.buy` with sponsored fee and spending-limit policy on testnet | Critical | none |
| S2 | Spike: find two independent free football data sources with fixtures, results and player stats for current season | Critical | none |
| S3 | Spike: free street USD/NGN rate source | Medium | none |
| C1 | `markets` contract + unit + fuzz tests + testnet deploy | Critical | S1 |
| A1 | Accounts: passkey signup, demo wallet, faucet, sponsor service | Critical | S1 |
| B1 | Server, DB schema, live stream, circles, chat | High | stack chosen (eng review) |
| R1 | Resolver worker with two providers + replay provider | High | S2, C1 |
| G1 | Agent: parser, LLM, fallback, all jobs in the table | High | B1, S2 |
| F1 | Web app UI: home, circle chat, market card, bet sheet, Matchday, circle and public tables, ledger, profile | High | B1, A1 |
| M1 | Matchday: auto-created public markets from fixtures | Medium | R1, G1 |
| D1 | Judge demo kit: seeded circle, sample bettors, chips, replay | High | F1, R1, G1 |
| X1 | FX estimate | Medium | S3, F1 |
| O1 | Hosting, README, AGENTS.md, demo video | High | all |

## Dependency Graph

```
S1 ─┬─> C1 ──────────────┬─> R1 ─┬─> M1
    └─> A1 ──┐           │       └─> D1
S2 ─────────────────────>┘       ┌─> D1
B1 (needs stack) ─┬─> G1 ────────┘
                  └─> F1 ──> D1, X1
S3 ─> X1
everything ─> O1
```

Sequencing rationale: S1 and S2 can each invalidate the design (passkey contract calls, data availability), so they run first, on day 1. The contract follows S1 because its auth shape depends on how the smart account signs. The demo kit comes last because it exercises every other part.

## Effort Estimate (owner + Claude pace)

| Component | Days |
|---|---|
| S1, S2, S3 spikes | 1 |
| C1 contract + tests + deploy | 2 |
| A1 accounts + sponsor + faucet | 1 |
| B1 server, DB, chat, stream | 1.5 |
| G1 agent | 2 |
| R1 resolver | 1 |
| F1 UI (design + build) | 2.5 |
| M1 Matchday | 0.5 |
| D1 demo kit | 1 |
| X1 FX | 0.25 |
| O1 hosting, docs, video | 1 |
| SH share cards and receipts | 0.75 |
| Total | ~14.5 days against 13 available (2026-12-16 to 2026-12-29) |

The total is over by about a day and a half. Mitigation is parallel work (spikes and UI design overlap), not cutting scope (D11). If it still slips, the last layer ships thinner, in this order: agent weekly recaps and fixture suggestions, Matchday breadth (fewer competitions), belief-chart polish. Each still ships in a working form.

## Rollback Plan

- Testnet only. A contract bug is fixed by deploying a new contract; the app points at the new ID and the README lists both.
- Agent offers can be turned off per circle and globally by config.
- DB migrations are reversible (down migrations required).

## Files Reference (planned repo layout, final paths set in eng review)

| Path | Contents |
|---|---|
| `contracts/markets/src/lib.rs` | Market contract |
| `contracts/markets/src/test.rs`, `fuzz/` | Unit and fuzz tests |
| `app/` | Web app |
| `server/agent/` | Parser, LLM client, fallback, persona |
| `server/resolver/` | Providers, agreement rule, replay provider |
| `server/sponsor/` | Fee sponsor |
| `server/fx/` | Street rate worker |
| `db/migrations/` | Schema |
| `fixtures/matches/` | Recorded provider responses for tests and replay |
| `README.md`, `AGENTS.md` | Judges' run guide, contract IDs, tx hashes, honesty notes |

## Out of Scope

- Mainnet, real money, real naira deposits or withdrawals.
- Native mobile apps.
- WhatsApp or Telegram bots.
- In-play betting and cash-out before the result.
- Paid data, paid hosting, paid FX feeds.
- Non-football markets and opinion-based markets.

## Open items for plan-eng-review

1. Stack and hosting within D12.
2. Liquidity sizes `L` and opening-odds method.
3. Exact free data providers (from S2) and FX source (from S3).
4. LLM model and prompt design for the agent.
