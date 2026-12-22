// Home-screen icons from the one logo file (web/public/brand/mark.svg). Run `pnpm icons` after the
// logo changes. Phones cut icons to their own shape, so these are full squares of the logo's
// background with the mark kept inside the part no shape cuts off.
import { Resvg } from "../server/node_modules/@resvg/resvg-js/index.js";
import { readFileSync, writeFileSync } from "node:fs";

const DIR = new URL("../web/public/brand/", import.meta.url);
const svg = readFileSync(new URL("mark.svg", DIR), "utf8");
const background = /<rect[^>]*fill="(#[0-9A-Fa-f]{6})"/.exec(svg)?.[1];
const inner = /<svg[^>]*>([\s\S]*)<\/svg>/.exec(svg)?.[1].replace(/<rect[^>]*\/>/, "");
if (!background || !inner) throw new Error("mark.svg needs a background <rect> with a hex fill");

const square = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48"><rect width="48" height="48" fill="${background}"/><g transform="translate(24 24) scale(1.02) translate(-24 -23.5)">${inner}</g></svg>`;
for (const [name, size] of [["icon-192.png", 192], ["icon-512.png", 512], ["apple-touch-icon.png", 180]] as const) {
  writeFileSync(new URL(name, DIR), new Resvg(square, { fitTo: { mode: "width", value: size } }).render().asPng());
  console.log(`web/public/brand/${name}`);
}
