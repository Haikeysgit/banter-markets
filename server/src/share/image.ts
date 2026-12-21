// The 1200x630 card image for link previews (WhatsApp, X), drawn as SVG in the Volt style and
// rendered to PNG with resvg. Manrope (600, 700, 800) ships in assets/fonts (SIL Open Font License).
import { Resvg } from "@resvg/resvg-js";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { usd } from "../markets/service.js";
import { esc } from "./render.js";
import type { sharedMarket } from "./service.js";

type Shared = NonNullable<Awaited<ReturnType<typeof sharedMarket>>>;

/** Static weights: resvg picks a variable font's thinnest instance, so each weight is its own file. */
const FONTS = ["600", "700", "800"].map((w) => fileURLToPath(new URL(`../../assets/fonts/Manrope-${w}.ttf`, import.meta.url)));

/** The app's one logo file (web/public/brand/mark.svg), so share images change with it. */
const LOGO = readFileSync(fileURLToPath(new URL("../../../web/public/brand/mark.svg", import.meta.url))).toString("base64");

/** Break text into lines of at most `max` characters, on spaces, at most `lines` lines. */
function wrap(text: string, max: number, lines: number): string[] {
  const out: string[] = [];
  let cur = "";
  for (const w of text.split(/\s+/)) {
    if ((cur + " " + w).trim().length > max && cur) {
      out.push(cur);
      cur = w;
    } else cur = (cur + " " + w).trim();
  }
  if (cur) out.push(cur);
  if (out.length > lines) {
    out.length = lines;
    out[lines - 1] = out[lines - 1].replace(/\s*\S*$/, "") + "…";
  }
  return out;
}

export function cardSvg(s: Shared): string {
  const m = s.market;
  const q = wrap(m.question, 30, 3)
    .map((l, i) => `<text x="88" y="${232 + i * 66}" font-size="56" font-weight="800" fill="#141619" letter-spacing="-1.2">${esc(l)}</text>`)
    .join("");
  const sub = m.match ? `${m.match.home} v ${m.match.away} · ${m.match.league}` : "Football prediction market";
  const pct = Math.round(m.yesBps / 100);
  let bottom: string;
  if (s.receipt) {
    const r = s.receipt;
    const label = r.outcome === "void" ? "Voided · everyone refunded" : `Settled ${r.outcome.toUpperCase()}`;
    const who = r.outcome === "void" ? "" : r.winners.length ? `${r.winners.slice(0, 3).map((w) => `@${w.handle}`).join(", ")} called it` : "Nobody called this one";
    bottom = `<rect x="88" y="452" width="${label.length * 19 + 60}" height="64" rx="32" fill="#E5F0E3"/>
      <text x="118" y="495" font-size="30" font-weight="800" fill="#23703C">${esc(label)}</text>
      <text x="88" y="570" font-size="28" font-weight="700" fill="#5A5E65">${esc(who)}</text>`;
  } else {
    bottom = `<rect x="88" y="452" width="300" height="76" rx="18" fill="#E5F0E3" stroke="#BFDBC3"/>
      <text x="238" y="503" font-size="34" font-weight="800" fill="#23703C" text-anchor="middle">Yes ${pct}¢</text>
      <rect x="404" y="452" width="300" height="76" rx="18" fill="#F7E3DE" stroke="#EBC0B8"/>
      <text x="554" y="503" font-size="34" font-weight="800" fill="#A9322C" text-anchor="middle">No ${100 - pct}¢</text>
      <text x="88" y="580" font-size="26" font-weight="700" fill="#5A5E65">${esc(usd(BigInt(m.pot)))} in · ${new Set(m.whoIsIn.map((w) => w.handle)).size} friends</text>`;
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630" font-family="Manrope">
    <rect width="1200" height="630" fill="#F5F6F3"/>
    <rect x="40" y="40" width="1120" height="550" rx="36" fill="#FFFFFF"/>
    <image x="88" y="86" width="44" height="44" href="data:image/svg+xml;base64,${LOGO}"/>
    <text x="148" y="118" font-size="28" font-weight="800" fill="#141619">Banter Markets</text>
    <text x="88" y="172" font-size="26" font-weight="600" fill="#5A5E65">${esc(sub)}</text>
    ${q}
    ${s.receipt ? "" : `<text x="1112" y="250" font-size="96" font-weight="800" fill="#23703C" text-anchor="end">${pct}%</text>
    <text x="1112" y="292" font-size="24" font-weight="700" fill="#5A5E65" text-anchor="end">chance</text>`}
    ${bottom}
    <text x="1112" y="575" font-size="22" font-weight="600" fill="#62666D" text-anchor="end">Stellar testnet · test dollars</text>
  </svg>`;
}

export function cardPng(s: Shared): Buffer {
  const r = new Resvg(cardSvg(s), { font: { fontFiles: FONTS, loadSystemFonts: false, defaultFontFamily: "Manrope" } });
  return r.render().asPng();
}
