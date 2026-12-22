<img src="web/public/brand/mark.svg" alt="" width="64">

# Banter Markets

**A prediction market that lives inside your group chat.**

Someone says "Haaland is scoring on Saturday". BanterAI turns the claim into a market with a live price. Friends take YES or NO, their payout is locked on Stellar the moment they do, and the match result settles it automatically.

**Live app: [banter.obaseki.dev](https://banter.obaseki.dev)** (Stellar testnet, free test dollars, no real money) · [How to run it](#how-to-run) · [Proof on Stellar](#on-stellar-testnet)

![The home screen, a circle's chat with a live market, the order sheet and the confirmed position](docs/images/screens.png)

## For judges: see all of it in about two minutes

Open **[banter.obaseki.dev](https://banter.obaseki.dev)** and tap **Try the demo**. There is nothing to install, no form and no wallet to connect.

### Watch one market from start to payout

This is the fastest way to see everything work. It replays a real finished match, so you don't have to wait for a game.

| Step | What you do | What happens | How long |
| --- | --- | --- | --- |
| 1 | Tap **Try the demo** | You land in a group chat with five sample friends, live markets and $1,000 of test dollars | A few seconds |
| 2 | Tap **See a market settle in 1 min**, just above the message box | A market on a finished match opens on Stellar | About 6 seconds |
| 3 | On the new card, tap **Yes** or **No**, then **Confirm** | Your payout is locked. A link shows the transaction | About 5 seconds |
| 4 | Wait. Look around the app if you like | The market closes, both recorded sources are checked, and the contract settles it | Up to 50 seconds, counted down on the card |
| 5 | Nothing, the result finds you | You see what you made or lost, the final score and your new balance | About 10 seconds after closing |
| 6 | Tap **View on Stellar Expert** if you won | The payout transaction, on testnet | Lands about 5 seconds later |

**Want to be sure of a win?** Before you pick, tap **Peek at the real score** on the card and take the right side. To see the other ending, tap **Replay another match** and take the wrong one.

### Make your own market

| Step | What you do | How long |
| --- | --- | --- |
| 1 | Send `@BanterAI Saka scores 2+` in the chat, or tap one of the suggestions | BanterAI answers in 3 to 10 seconds |
| 2 | Tap **Create market** | Opens on Stellar in about 6 seconds |
| 3 | Take a side and confirm | Accepted in 1 to 2 seconds, locked about 4 seconds later |

These markets are about real upcoming matches, so they settle after full time: about 15 minutes after the match when two sources agree, or about two hours when only one can settle it.

**Also worth a look:** Matchday (public markets of different kinds), the trophy in a chat (who calls it right), and Profile, then Ledger (every movement with its Stellar link).

## Why a prediction market

A group chat is full of forecasts, and nobody keeps score. A prediction market does: it puts a price on a claim, and the price is what the group believes. If YES costs 60 cents, your friends think it's about 60% likely. When someone disagrees and takes NO, the price moves.

| | A betting app | Banter Markets |
| --- | --- | --- |
| Who makes the market | The company | Anyone, by making a claim in the chat |
| Who sets the price | The company, with its margin built in | A public formula, moved by what friends believe |
| Fees | Hidden in the odds | None, and network fees are paid for you |
| Who holds the money | The company | A Stellar contract that can only pay out or refund |
| What you're left with | A receipt | A record of who in the group calls it right |

It's for friends who already argue about football, starting with Nigeria, so amounts also show a naira estimate at the street rate.

## Where it fits in Full Orbit

- **From the ideas list, "a market Stellar doesn't have yet":** a prediction market, with an automated market maker in a Soroban contract. The oracle guards: two sources must agree where two exist, results wait for late corrections, evidence is hashed on-chain, and a market with no result is refunded after 72 hours.
- **An AI agent with hard limits:** BanterAI reads chat, asks when a claim is unclear, and drafts the market. It holds no keys, and a check on every push fails if its code can reach one. People open markets and sign every position themselves.
- **No seed phrase, no fees:** Passkey smart accounts from OpenZeppelin's Stellar contracts, with every network fee sponsored. New users never see XLM.
- **Payments that settle themselves:** Winners are paid by the contract, up to 20 people in one transaction, with a Stellar link on every money movement.

## What works

- **Circles:** private groups of up to 50, joined by link, with live chat.
- **BanterAI:** reads claims in plain English and light Pidgin, asks when something is unclear, and says so when a market can't match the claim exactly.
- **Markets:** match results, scorelines, goals, scorers, cards, starting line-ups, half time, corners and more, plus season-long markets such as the title race and relegation.
- **Real opening prices:** from published match lines, a goals model, player scoring rates and injury news, not a flat 50%.
- **Passkey wallets:** sign up with your phone's own lock. No seed phrase, and Banter pays every network fee.
- **Matchday:** public markets open to everyone.
- **Clear results:** every settled market tells you what you made or lost, and the ledger marks each one won, lost or open.
- **Share links:** a friend can join one market without seeing the chat.

## How it works

```mermaid
flowchart TB
  phone["Phone browser<br/>React app, passkey signs each position"]
  subgraph server["One Node server"]
    api["API and live stream"]
    agent["BanterAI<br/>reads claims, holds no keys"]
    pricing["Opening price"]
    sponsor["Fee sponsor"]
    resolver["Resolver"]
    indexer["Indexer"]
  end
  db[("Postgres")]
  football["Football data<br/>ESPN, Fantasy Premier League"]
  subgraph stellar["Stellar testnet"]
    wallet["Passkey smart accounts"]
    contract["Markets contract"]
    token["Test USD token"]
  end
  phone <--> api
  api --> agent --> pricing --> football
  api --> sponsor --> contract
  resolver --> football
  resolver --> contract
  wallet --> contract
  contract <--> token
  contract -- events --> indexer --> db
  api <--> db
```

**One position, start to finish**

1. The server simulates the call and returns exactly what needs signing.
2. The browser checks that it matches what is on screen, then the passkey signs it.
3. The sponsor pays the fee and submits it. The contract moves the money and records the shares.
4. The indexer reads the event back from the chain. Positions and payouts in our database come only from there.

**Prices and payouts.** Each market is a fixed-product automated market maker, the same idea that powers many on-chain exchanges. Banter seeds the pool with 50,000 test USD, so there is always someone to trade with and a $500 position barely moves the price. A winning share pays exactly $1, so the number of shares you buy is your payout. It can't change afterwards, whatever anyone does later.

**Settlement.** For Premier League markets that both sources cover, ESPN and Fantasy Premier League must agree. Markets that only one source can settle say "Single source" before anyone takes a side, and wait longer after full time. A hash of the evidence is stored on-chain. If there is no result 72 hours after closing, anyone can void the market and everyone is refunded.

## On Stellar testnet

| | |
| --- | --- |
| Markets contract | [`CCNCYR3H...SDFL56`](https://stellar.expert/explorer/testnet/contract/CCNCYR3HAXGBDKMGRXKHDKE3IJQS2XITRZWVK6LH3CADPWSZ42SDFL56) |
| Test USD token | [`CCA6GQSM...HFQRTPC`](https://stellar.expert/explorer/testnet/contract/CCA6GQSMZNUBBYQL2VQBKRV4NUG7XYDE3K4JZZFERPYO2W6AEHFQRTPC) |
| Contract deployed | [`cdce9f2c...`](https://stellar.expert/explorer/testnet/tx/cdce9f2c72002f56451abd7e427cb1baabe033eb261e6bb6a6a6d17f489446d4) |
| A market opened | [`12c2a370...`](https://stellar.expert/explorer/testnet/tx/12c2a370d88db1120d7039c178c935c11d77694513003a45c645d66425a54b59) |
| A position taken, fee paid by Banter | [`36a21a07...`](https://stellar.expert/explorer/testnet/tx/36a21a07f33a1fbacc960b69836f00feda5ee07a4897800fda77ec7af20aaa36) |
| A result recorded | [`6b1d98f1...`](https://stellar.expert/explorer/testnet/tx/6b1d98f17004e4448099fa6ee5db8b69d2a15164daf48dc4c07b3b2f20680197) |
| A market paid out | [`7f01ac22...`](https://stellar.expert/explorer/testnet/tx/7f01ac22e84d7cb12cb129b36d7cfc492e5ad0f8f0eea5a6bf15b877e34df78e) |

What we use: Soroban contracts in Rust, OpenZeppelin smart accounts with passkey (secp256r1) signers, sponsored fees, a Stellar asset wrapped as a contract token, and contract events. The full list of addresses is in [deployments/testnet.json](deployments/testnet.json).

## How to run

You need [Node](https://nodejs.org) 22.12 or newer and [pnpm](https://pnpm.io/installation).

The easiest way is the [live app](https://banter.obaseki.dev). To run your own copy:

```sh
pnpm install
pnpm demo
```

Then open http://localhost:8787. No keys, accounts or database are needed. The first run creates fresh testnet accounts, deploys its own copy of the contract and builds the app, so give it a few minutes. Later runs reuse all of that.

BanterAI works without an AI key by using its built-in rules, which cover the common claims. For the full version, copy `server/.env.example` to `server/.env` and add a free Groq or Gemini key.

## Tests

| Command | What it checks |
| --- | --- |
| `pnpm -F @banter/server test` | Over 380 server tests: money, limits, settlement, BanterAI, privacy |
| `pnpm -F @banter/web test` | Money formatting, signing checks, live updates |
| `pnpm -F @banter/web test:e2e` | 19 journeys in a real browser (needs Chrome) |
| `pnpm contract:test` | The contract, including random trading sequences (needs Rust) |
| `pnpm guard` | No secrets in files or history, BanterAI can't reach a signing key, and the committed contract is the deployed one |

Every push runs the server tests on both the local database and real Postgres. The contract's money rules are tested against 10,000 random trading sequences each: after every one the contract holds exactly what it could owe, and paying everyone empties it to zero. A nightly run repeats sign-up, positions, payouts and refunds on Stellar testnet.

## Who can do what with the money

- **You:** only your passkey can spend from your account.
- **BanterAI:** drafts markets and talks. It has no keys, and a check on every push fails if its code can reach one.
- **The server:** opens markets, records results and pays fees. It can't take money out of the contract, which only pays out or refunds.
- **The resolver:** trusted to report what the sources say. Its evidence is hashed on-chain so it can be checked.

If a connection drops in the middle of a trade, the app follows up the same signature instead of asking for a new one, so nobody is charged twice.

## Honest limits

- Testnet only, with our own test USD token. A real launch would need regulatory approval, which differs by country, plus an audited wallet and contract, and licensed football data and images.
- In the demo circle, the five sample friends are automated and labelled "Demo", and replays settle from recorded results of real matches. Everything still happens on Stellar testnet.
- ESPN and Fantasy Premier League are free, unofficial data sources, and could change or stop.
- The $500 per position limit is enforced by the contract. The $1,000 daily limit is enforced by our server.
- Results rely on our resolver account. More independent resolvers would be the next step.
- There is no recovery yet if you lose your passkey and it isn't synced to another device.
- Chat isn't end-to-end encrypted. BanterAI has to read messages to spot claims, and may send them to Groq or Gemini to understand them.

## Find your way around

| Folder | What is there |
| --- | --- |
| [`contracts/markets`](contracts/markets) | The Soroban contract, its tests and the deployed build |
| [`server`](server) | API, live chat, BanterAI, pricing, settlement, indexer |
| [`web`](web) | The React app, with its design system in [`web/DESIGN.md`](web/DESIGN.md) |
| [`scripts`](scripts) | The one-command demo, deployment and testnet checks |
| [`spec/SPEC.md`](spec/SPEC.md) | What we set out to build and every decision behind it |
| [`docs`](docs) | Research notes and [hosting steps](docs/hosting.md) |

**Built with** Rust and Soroban, TypeScript, Fastify, Postgres, React, Vite, and OpenZeppelin's Stellar smart accounts.

## Credits and licence

Code is under the [MIT licence](LICENSE). Club badges and player photos belong to their owners and are loaded from public sources, not stored here. The landing photo is by [Ibrahim Guetar](https://unsplash.com/photos/F1j5txbVebE) on Unsplash. More in [design/ASSETS.md](design/ASSETS.md).

Designed and built by [Imisioluwa Obaseki](https://obaseki.dev).
