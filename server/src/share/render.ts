// The shared market page as link previews see it: Open Graph and Twitter card tags, a short text
// summary, and the web app on top when it is built (production serves both from one origin).
import { usd } from "../markets/service.js";
import type { sharedMarket } from "./service.js";

type Shared = NonNullable<Awaited<ReturnType<typeof sharedMarket>>>;

export const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export function summary(s: Shared): { title: string; description: string } {
  const m = s.market;
  if (s.receipt) {
    const r = s.receipt;
    if (r.outcome === "void") return { title: `Voided: ${m.question}`, description: "This market was voided. Everyone who bet got their money back." };
    const who = r.winners.length ? `${r.winners.map((w) => `@${w.handle}`).slice(0, 3).join(", ")} called it.` : "Nobody called this one.";
    return { title: `Settled ${r.outcome.toUpperCase()}: ${m.question}`, description: `${who} Paid on Stellar testnet.` };
  }
  const pct = Math.round(m.yesBps / 100);
  return { title: m.question, description: `YES ${pct}% · ${usd(BigInt(m.pot))} in · Bet with friends on Banter Markets (Stellar testnet).` };
}

export function sharePage(s: Shared, o: { origin: string; path: string; indexHtml?: string }): string {
  const { title, description } = summary(s);
  const img = `${o.origin}${o.path}/card.png`;
  const meta = [
    `<title>${esc(title)} · Banter Markets</title>`,
    `<meta name="description" content="${esc(description)}">`,
    `<meta property="og:type" content="website">`,
    `<meta property="og:site_name" content="Banter Markets">`,
    `<meta property="og:title" content="${esc(title)}">`,
    `<meta property="og:description" content="${esc(description)}">`,
    `<meta property="og:url" content="${o.origin}${o.path}">`,
    `<meta property="og:image" content="${img}">`,
    `<meta property="og:image:width" content="1200">`,
    `<meta property="og:image:height" content="630">`,
    `<meta name="twitter:card" content="summary_large_image">`,
    `<meta name="twitter:title" content="${esc(title)}">`,
    `<meta name="twitter:description" content="${esc(description)}">`,
    `<meta name="twitter:image" content="${img}">`,
  ].join("\n    ");
  if (o.indexHtml) return o.indexHtml.replace(/<title>[^<]*<\/title>/, meta);
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    ${meta}
  </head>
  <body>
    <main>
      <h1>${esc(title)}</h1>
      <p>${esc(description)}</p>
      <p><a href="${o.origin}/">Open Banter Markets</a></p>
    </main>
  </body>
</html>`;
}
