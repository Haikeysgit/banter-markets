// Opening odds (spec, Market maker): how often the claim came true in the subject's recent
// matches, clamped to 10%..90% so even a wild claim has a price. Fewer than 3 matches: 50%.
export const MIN_SAMPLE = 3;

export function openingOdds(recent: ("yes" | "no")[]): number {
  if (recent.length < MIN_SAMPLE) return 5000;
  const yes = recent.filter((r) => r === "yes").length;
  return Math.min(9000, Math.max(1000, Math.round((yes / recent.length) * 10_000)));
}
