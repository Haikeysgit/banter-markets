# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Stack

Vite + React 19 + Tailwind web app, served with the API, live stream and share pages from one Node 22 server (Fastify) on one origin. Mobile-first (390 px), laptop second (1280 px). Locked in the engineering review, 2026-12-17.

## Users

- **Hackathon judges (primary when a design choice must favor one group).** They open the link cold, alone, with about 2 minutes, and need to see a chat argument become a live market, place a bet, watch odds move and see a settlement with on-chain proof.
- **Football friend groups (the real users).** Nigeria first, not Nigeria only. They argue about matches and players in group chats ("Osimhen will score today") and want the argument to become a real bet among friends, with a record of who called it.

## Product Purpose

Banter Markets turns a claim in a group chat into a live prediction market. Friends back YES or NO with their own amount at live odds. Each bet's payout is locked when it confirms. After full time the market settles from football data, and winners are paid automatically on Stellar testnet in test dollars. Success: a judge goes from landing to a settled market with a payout link in about 2 minutes, and a friend group would keep using it every matchday.

## Positioning

Existing betting apps are solo: you bet against a house or strangers. Banter Markets lives inside your own friend circle. The market is born from the argument itself, the odds move as your friends pile in, and the receipt shows who called it.

## Operating Context

- Used on phones, during or right before matches, inside a circle chat.
- Circles are invite-only (max 50). A public Matchday space sits alongside them.
- Shared market links open in WhatsApp and X with a preview card. Non-members can bet on that one market only.
- Sign-up is a passkey (fingerprint or face); browsers without passkeys get a labeled "demo wallet".
- Judges use "Try the demo": a seeded circle with 5 sample friends labeled DEMO, message chips that build markets live, and sample bets every 20 to 40 seconds.

## Capabilities and Constraints

- Market types: team win, scoreline, total goals, player scores, player scores n+, assists, carded, starts. Extra time and penalties never count. Rule text shows on every card.
- Betting closes at kickoff. No in-play betting, no cash-out.
- Odds move with every bet. The payout shown at confirm is locked. Small odds moves pass silently; a big move shows one "Odds moved. Now $X. Still bet?" prompt.
- Limits: $500 per bet, $1,000 per day.
- Settlement: two sources must agree (EPL: ESPN and Fantasy Premier League). Markets only one source can settle say "single source" on the card before anyone bets and settle at full time plus 2 hours. Postponed, abandoned, or a player who never plays means void and refund.
- Money shows in dollars (test USD) with a naira estimate at the street rate, labeled as an estimate. If the rate is over 6 hours old, the naira line is hidden.
- The agent never moves money. It builds market drafts, clarifies, refuses unsettleable claims with a settleable alternative, answers pool questions, nudges, announces results and warns on risky bets (over 50% of balance).
- Testnet only. A real launch would need licensing and an audited wallet stack.
- No paid services anywhere.

## Brand Commitments

- Name: Banter Markets. English names only.
- Agent voice: plain English with occasional Nigerian slang where it lands naturally. Roasts results, never a person's identity. No slurs, no pressure to bet more.
- No emojis anywhere in design or code; icons are SVG.
- YES is green, NO is red.
- Look (owner, 2026-12-17, "Volt"): premium, clean fintech in light mode with real depth (raised cards, pressable buttons, recessed panels), not flat. Crisp near-white ground, near-black ink for buttons and the balance card, one lime-volt accent used sparingly, small mono tag labels kept from the owner's portfolio. Bayse Markets sets the layout and craft bar for market cards. Not white-and-blue, not cream, not noisy; the playfulness lives in the agent's words.
- Passkey prompts never name one method: the device decides (Face ID, fingerprint, Windows Hello). Buttons say what they do ("Confirm bet", "Withdraw").
- No logo, wordmark or icon exists yet; design creates them.

## Evidence on Hand

- Real football data recorded in `fixtures/matches/` (EPL 2026-27, Arsenal 4-1 Bournemouth and others).
- Real street rate snapshots in `fixtures/rates/` (about 1,500 NGN per USD on 2026-12-17).
- Testnet transaction hashes in `docs/spikes/S1.md`.
- No real users, testimonials, press or usage numbers exist. Do not invent any.

## Product Principles

1. The argument is the interface: markets start from what friends already say in chat.
2. What you see is what you get: the payout shown when you confirm is the payout you receive.
3. Everything settles from data, and the proof is one tap away.
4. Banter about football, never about people.
5. A cold visitor understands it in two minutes.

## Accessibility & Inclusion

No specific standard set by the owner. Assume WCAG 2.2 AA contrast and tap targets, and never rely on green and red alone for YES and NO (always label them).
