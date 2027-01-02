/**
 * Which figures the workbench opens on.
 *
 * An inspection's three approach values are what the Market Value opinion is
 * computed FROM; `approachWeights` beside them is only how they are combined.
 * Until this existed only the weights were stored, so a save kept the
 * combination and discarded the figures. Measured in the browser on 2 January:
 * a valuer overrode the derived comparable figure with 3,999,000, pressed Save
 * and got "Saved"; reopening the screen held 4,316,912 — the derivation again —
 * at the weight the save HAD kept, so the panel reconciled to £3,956,352 beside
 * a record of £3,723,217, with nothing on the screen to say which was the
 * opinion. `unsaved`'s own reasoning names the hazard from the other side: "a
 * figure nobody chose to enter can end up under a signature." Here it was not a
 * draft being restored but saved work being dropped.
 *
 * THE JUDGEMENT WITH BOUNDARIES, and why it is a module rather than a line in
 * the effect: the choice is per RECORD, not per approach. Falling back wherever
 * a single figure is zero would re-fill an approach the valuer deliberately left
 * out, undoing that decision on every open — and a stored zero is "not applied",
 * a professional judgement, exactly as `appliedWeights` treats an approach with
 * no evidence of its own. A derived figure is a legitimate OPENING because it is
 * what the evidence produces (`field-valuation.ts` holds that rule for the field
 * app's single value); it is never a correction to a figure somebody entered.
 */
export type ApproachValues = { salesComparison: number; cost: number; income: number };
export type DerivedValues = { sales: number | null; cost: number | null; income: number | null };
export type OpeningValues = { sales: number; cost: number; income: number };

export function openingValues(stored: ApproachValues | null | undefined, derived: DerivedValues): OpeningValues {
  if (stored) return { sales: stored.salesComparison, cost: stored.cost, income: stored.income };
  /**
   * `?? 0` only on this side. The engine's null means the evidence produced
   * nothing for that approach, and zero is how this screen already says "not
   * applied" — the panel prints an em dash and the approach's own reason, and
   * `contributing` filters on `> 0`, so nothing is weighted by a figure the
   * evidence did not support. On the stored side there is no such default,
   * because a zero there was typed by somebody.
   */
  return { sales: derived.sales ?? 0, cost: derived.cost ?? 0, income: derived.income ?? 0 };
}
