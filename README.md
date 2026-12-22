<img src="web/public/brand/mark.svg" alt="" width="64">

# Banter Markets

**Your group chat's hottest football take, turned into a live market.**

Someone in the chat says "Haaland is scoring on Saturday". BanterAI turns it into a market. Friends back YES or NO, the payout locks the moment they bet, and the match result pays the winners automatically on Stellar.

**Live app: [banter.obaseki.dev](https://banter.obaseki.dev)** (Stellar testnet, free test dollars, no real money)

![The home screen, a circle's chat with a live market, the bet sheet and the confirmed bet](docs/images/screens.png)

## Try it in two minutes

1. Open [banter.obaseki.dev](https://banter.obaseki.dev) and tap **Try the demo**. You get a demo wallet, $1,000 of test dollars and a circle of sample friends. There is nothing to install and no form to fill in.
2. Type `@BanterAI Saka scores 2+` in the chat, then tap **Create market**.
3. Back a side. The payout you see is locked when the bet confirms, and the receipt links to the transaction on Stellar Expert.
4. Tap **See a bet settle in 1 min** to replay a finished match. Betting stays open for 45 seconds, then it settles from recorded results and pays out on testnet.

## Who it is for

Friends who argue about football. Today those arguments end in "I bet you", and then nothing is recorded or the loser never pays. Betting apps don't help, because there you play alone against a company.

Banter Markets lives inside the group. The market comes out of the argument, the odds move as friends pile in, and the circle's own table shows who actually calls it right. It starts with Nigeria, so amounts show a naira estimate at the street rate.

## What works

- **Circles:** private groups of up to 50, joined by link, with live chat.
- **BanterAI:** reads claims in plain English and light Pidgin, asks when something is unclear, and says so when a market can't match the claim exactly.
- **Markets:** match results, scorelines, goals, scorers, cards, starting line-ups, half time, corners and more, plus season-long markets such as the title race and relegation.
- **Real opening odds:** from bookmaker lines, a goals model, player scoring rates and injury news, not a flat 50%.
- **Passkey wallets:** sign up with your phone's own lock. No seed phrase, and Banter pays every network fee.
- **Matchday:** public markets anyone can bet on.
- **Share links:** a friend can bet on one market without seeing the chat.

## How it works

```mermaid
flowchart TB
  phone["Phone browser<br/>React app, passkey signs each bet"]
  subgraph server["One Node server"]
    api["API and live stream"]
    agent["BanterAI<br/>reads claims, holds no keys"]
    pricing["Opening odds"]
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

**A bet, start to finish**

1. The server simulates the bet and returns exactly what needs signing.
2. The browser checks that it matches what is on screen, then the passkey signs it.
3. The sponsor pays the fee and submits it. The contract moves the money and records the shares.
4. The indexer reads the event back from the chain. Bets and payouts in our database come only from there.

**Odds and payouts.** Each market is an automated market maker (a fixed-product pool, like a small exchange) funded by the house with 50,000 test USD. Each winning share pays $1, so the number of shares you buy is your payout. It can't change afterwards, whatever friends do later.

**Settlement.** For Premier League markets that both sources cover, ESPN and Fantasy Premier League must agree. Markets that only one source can settle say "Single source" before anyone bets, and wait longer after full time. A hash of the evidence is stored on-chain. If there is no result 72 hours after closing, anyone can void the market and everyone is refunded.

## On Stellar testnet

| | |
| --- | --- |
| Markets contract | [`CCNCYR3H...SDFL56`](https://stellar.expert/explorer/testnet/contract/CCNCYR3HAXGBDKMGRXKHDKE3IJQS2XITRZWVK6LH3CADPWSZ42SDFL56) |
| Test USD token | [`CCA6GQSM...HFQRTPC`](https://stellar.expert/explorer/testnet/contract/CCA6GQSMZNUBBYQL2VQBKRV4NUG7XYDE3K4JZZFERPYO2W6AEHFQRTPC) |
| Contract deployed | [`cdce9f2c...`](https://stellar.expert/explorer/testnet/tx/cdce9f2c72002f56451abd7e427cb1baabe033eb261e6bb6a6a6d17f489446d4) |
| A market opened | [`12c2a370...`](https://stellar.expert/explorer/testnet/tx/12c2a370d88db1120d7039c178c935c11d77694513003a45c645d66425a54b59) |
| A bet, fee paid by Banter | [`36a21a07...`](https://stellar.expert/explorer/testnet/tx/36a21a07f33a1fbacc960b69836f00feda5ee07a4897800fda77ec7af20aaa36) |
| A result recorded | [`6b1d98f1...`](https://stellar.expert/explorer/testnet/tx/6b1d98f17004e4448099fa6ee5db8b69d2a15164daf48dc4c07b3b2f20680197) |
| Winners paid | [`7f01ac22...`](https://stellar.expert/explorer/testnet/tx/7f01ac22e84d7cb12cb129b36d7cfc492e5ad0f8f0eea5a6bf15b877e34df78e) |

What we use: Soroban contracts in Rust, OpenZeppelin smart accounts with passkey (secp256r1) signers, sponsored fees, a Stellar asset wrapped as a contract token, and contract events. The full list of addresses is in [deployments/testnet.json](deployments/testnet.json).

## Run it yourself

You need [Node](https://nodejs.org) 22.12 or newer and [pnpm](https://pnpm.io/installation).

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
| `pnpm contract:test` | The contract, including random betting sequences (needs Rust) |
| `pnpm guard` | No secrets in files or history, BanterAI can't reach a signing key, and the committed contract is the deployed one |

Every push runs the server tests on both the local database and real Postgres. The contract's money rules are tested against 10,000 random betting sequences each: after every bet the contract holds exactly what it could owe, and paying everyone empties it to zero. A nightly run repeats sign-up, bets, payouts and refunds on Stellar testnet.

## Who can do what with the money

- **You:** only your passkey can spend from your account.
- **BanterAI:** drafts markets and talks. It has no keys, and a check on every push fails if its code can reach one.
- **The server:** opens markets, records results and pays fees. It can't take a bet out of the contract: money leaves only as a payout or a refund.
- **The resolver:** trusted to report what the sources say. Its evidence is hashed on-chain so it can be checked.

If a connection drops in the middle of a bet, the app follows up the same signature instead of asking for a new one, so nobody is charged twice.

## Honest limits

- Testnet only. A real launch would need gambling licences, an audited wallet and contract, and licensed football data and images.
- ESPN and Fantasy Premier League are free, unofficial data sources, and could change or stop.
- The $500 per bet limit is enforced by the contract. The $1,000 daily limit is enforced by our server.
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
