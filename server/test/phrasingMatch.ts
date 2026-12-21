// Whether a parser's answer matches a phrasing's expected market (fixtures/phrasings.json).
/** Same kind and fields; names match on any shared word ("Saka" vs "Bukayo Saka"). */
export function matchesExpectation(got: unknown, want: Record<string, unknown>): boolean {
  if ("none" in want) return got === null; // plain chat: no market
  if (!got || typeof got !== "object") return false;
  if ("refuse" in want) return "refuse" in got;
  if ("clarify" in want) return "clarify" in got;
  if (!("claim" in got)) return false;
  const c = (got as { claim: Record<string, unknown> }).claim;
  const words = (v: unknown) => String(v).toLowerCase().normalize("NFD").replace(/[^a-z0-9 ]/g, "").split(" ");
  return Object.entries(want).every(([k, v]) => {
    if (["player", "team", "opponent"].includes(k)) return words(v).some((w) => words(c[k]).includes(w));
    return c[k] === v;
  });
}
