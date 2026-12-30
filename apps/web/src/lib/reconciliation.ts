/**
 * What share of the reconciled opinion each valuation approach carries.
 *
 * The workbench reconciles up to three approaches — sales comparison, cost and
 * income — each with a value and a weight, into the Market Value opinion that
 * goes on to the Red Book. `Workbench.tsx` had reasoned carefully about the
 * DENOMINATOR and said so in a comment that is still there and still right: an
 * approach with no value carries no weight, because leaving it in at zero would
 * drag the reconciliation toward nothing — a valuation pulled down by a method
 * that was never applied. So the weighted mean divides by the sum of the
 * CONTRIBUTING weights.
 *
 * Then every approach's displayed share was divided by that same sum, including
 * the approaches deliberately left out of it. Measured in the browser on 30
 * December, on the demo workspace: the Reconciliation panel printed
 * "Sales comparison 150%" on one deal and "Sales comparison 300%" on another,
 * beside a bar drawn at `width: 300%` inside a track that is `overflow-hidden`
 * — so the bar was pegged at full and silently clipped, 584px of it on a 1440px
 * page. Sales carries weight 60; with only the cost approach contributing the
 * denominator is 20, and 60/20 is 300%.
 *
 * The reconciled FIGURE was never wrong — this is the share display alone — but
 * it is the display a valuer reads to check the weighting of an opinion they are
 * about to sign, and a bar pegged at full for a method that contributed nothing
 * says the opposite of the truth.
 *
 * THE JUDGEMENT WITH BOUNDARIES, and why it is a module rather than two lines in
 * the route: an approach that was not applied has no share, and that is NOT the
 * same fact as a share of nil. A valuer who enters a value and weights it zero
 * has applied the method and set it aside, which is a professional decision and
 * prints as 0%; an approach with no value at all was never applied, and printing
 * any number for it — 0% as much as 300% — claims a weighting nobody chose. So
 * those are different answers here, and the screen says "not applied" for the
 * second rather than drawing an empty bar that reads as a nil weighting.
 *
 * The invariant the defect broke, asserted in the test: the shares shown SUM TO
 * 100%. That is what makes it a share rather than a ratio of two unrelated
 * numbers, and no amount of clamping the bar's width would have restored it.
 */

export interface ApproachShare {
  /** the share of the reconciled opinion, 0–100, or null when the approach was not applied */
  pct: number | null;
  /** the bar's width as a fraction of its track, never above 1 */
  fill: number;
}

/**
 * @param weight this approach's weight as the valuer entered it
 * @param value  this approach's value; zero or less means the method was not applied
 * @param weightSum the sum of the weights of the approaches that DO carry a value
 */
export function approachShare(weight: number, value: number, weightSum: number): ApproachShare {
  // not applied: no value, so no share — see the module comment on why this is
  // not the same as a share of nil
  if (!(value > 0)) return { pct: null, fill: 0 };
  // every weight is non-negative and this one is inside the sum, so the ratio
  // cannot exceed 1; a zero sum means every contributing weight is zero, which
  // is a valuer's choice to weight nothing rather than a division to guess at
  if (!(weightSum > 0)) return { pct: 0, fill: 0 };
  const share = Math.max(0, weight) / weightSum;
  return { pct: Math.round(share * 100), fill: Math.min(1, share) };
}
