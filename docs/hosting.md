# Putting Banter Markets online

One container serves the web app and the API, next to one Postgres database. These steps use
Northflank's free Sandbox plan and the address `banter.obaseki.dev`. About 30 minutes.

**Get the address right first.** Passkeys belong to the exact address people signed up on. Do not
let anyone create an account on the temporary `code.run` address Northflank gives you: finish
step 5 before sharing anything.

## 1. Account

1. Sign up at northflank.com with GitHub and allow access to the `banter-markets` repository only.
2. Pick the free Sandbox plan. It asks for a card to verify you.
3. Create a project called `banter`, in a European region (closest to Lagos).

## 2. Database

1. In the project: Create new, Addon, PostgreSQL. Name it `banter-db`, smallest plan.
2. Leave external access off. Leave TLS off too: the database is only reachable inside the project.
3. When it is running, open Connection details and copy the `postgresql://...` address (the normal
   one, not the admin one). It is the `DATABASE_URL` below.

## 3. The app

1. Create new, Service, Combined service. Name it `banter`.
2. Repository `banter-markets`, branch `build/day-1-spikes`, build type Dockerfile, path `/Dockerfile`.
3. Port `8787`, HTTP, public.
4. Exactly one instance: live chat and betting limits are kept in memory.
5. Health check: HTTP, path `/api/health`, port `8787`.

## 4. Secrets

Add these as runtime variables on the service, never as build arguments:

| Name | Value |
| --- | --- |
| `DATABASE_URL` | the address from step 2 |
| `BANTER_KEYS` | everything inside `.data/keys.json` on the laptop, as it is |
| `GROQ_API_KEY` | from `server/.env` |
| `GEMINI_API_KEY` | from `server/.env` |
| `WEB_ORIGIN` | `https://banter.obaseki.dev` |

`NODE_ENV` and `PORT` are already set in the image. The server refuses to start if `WEB_ORIGIN`,
`DATABASE_URL` or `BANTER_KEYS` is missing.

## 5. The address

The domain's DNS is at Vercel.

1. Northflank: Domains, add `obaseki.dev`. It shows a TXT record.
2. Vercel: Domains, `obaseki.dev`, DNS Records. Add that TXT record exactly as shown.
3. Northflank: Verify. Then add the subdomain `banter`. It shows a CNAME target.
4. Vercel: add a CNAME with name `banter` and that target.
5. Northflank: Verify, then link `banter.obaseki.dev` to the service's port 8787. The certificate
   arrives by itself a few minutes later.

These records touch only `banter.obaseki.dev`; the rest of the domain stays as it is.

## 6. Check it

- `https://banter.obaseki.dev/api/health` says `ok`, and `you` is your own public address (the one
  a "what is my IP" site shows). If `you` is something else, everyone is being counted as one
  visitor: set `TRUST_PROXY_HOPS` to `2` and look again.
- Leave a chat open for two minutes and send a message from another phone: it should appear at once.
- Place one bet and open its Stellar link.

Stop the laptop's server while the hosted one runs. Both use the same Stellar accounts and would
trip over each other.
