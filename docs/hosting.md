# Putting Banter Markets online

One container serves the web app and the API, next to one Postgres database. These steps use
Northflank's free Sandbox plan (always on, no sleeping) and the address `banter.obaseki.dev`. About
30 minutes.

**Get the address right first.** Passkeys belong to the exact address people signed up on. Do not
let anyone create an account on the temporary address Northflank gives you: finish step 4 before
sharing anything.

## 1. Account and project

1. Sign up at northflank.com with GitHub, and give it access to the `banter-markets` repository only.
2. Pick the free Sandbox plan. It asks for a card to prevent abuse.
3. Create a project called `banter` in a European region.

## 2. Database

1. Create new, Addon, PostgreSQL. Name it `banter-db`, smallest plan.
2. Leave "Deploy with TLS" and public access off: only the app inside the project talks to it.
3. When it is running, open its connection details and copy `POSTGRES_URI` (not the one ending in
   `_ADMIN`). That is the `DATABASE_URL` below.

## 3. The app

1. Create new, Service, **Combined service**. Name it `banter`.
2. Repository `banter-markets`, branch `build/day-1-spikes`. Build with the Dockerfile in the root.
3. Environment, **runtime variables** (never build arguments, which end up inside the image):

   | Name | Value |
   | --- | --- |
   | `DATABASE_URL` | `POSTGRES_URI` from step 2 |
   | `BANTER_KEYS` | everything inside `.data/keys.json` on the laptop, as it is |
   | `GROQ_API_KEY` | from `server/.env` |
   | `GEMINI_API_KEY` | from `server/.env` |
   | `WEB_ORIGIN` | `https://banter.obaseki.dev` |

   The server refuses to start if the database, keys or address is missing.
4. Networking: port `8787`, protocol HTTP, accessibility Public.
5. Resources: exactly one instance. Live chat and limits are kept in memory.
6. Advanced, Health checks: a readiness probe, HTTP, path `/api/health`, port `8787`.
7. Create the service. The first build takes a few minutes.

## 4. The address

The domain's DNS is at Vercel. These records touch only `banter.obaseki.dev`.

1. Northflank account settings, Domains, Add domain: `obaseki.dev`. It shows a TXT record.
2. Vercel, Domains, `obaseki.dev`, DNS Records: add that TXT record exactly as shown.
3. Back in Northflank, Verify. Then add the subdomain `banter`. It shows a CNAME record.
4. Vercel: add that CNAME record. Then Verify in Northflank.
5. The `banter` service, Configure, Networking, port 8787, "Custom domains & security rules": choose
   `banter.obaseki.dev` and save. The certificate arrives by itself.

Skip any record Northflank suggests for `obaseki.dev` itself: that would move the main site.

## 5. Check it

- `https://banter.obaseki.dev/api/health` says `ok`, and `you` is your own public address (what a
  "what is my IP" site shows). If it is something else, everyone is being counted as one visitor:
  set `TRUST_PROXY_HOPS` to `2` and look again.
- Leave a chat open for two minutes, then send a message from another phone: it appears at once.
- Place one bet and open its Stellar link.

Stop the laptop's server while the hosted one runs. Both use the same Stellar accounts and would
trip over each other.
