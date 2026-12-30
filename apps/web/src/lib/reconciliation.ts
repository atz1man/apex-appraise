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

/**
 * ===========================================================================
 * The same judgement one layer over: WHICH APPROACHES WERE APPLIED AT ALL.
 * ===========================================================================
 *
 * `approachShare` above answers the workbench's question, where the valuer
 * enters a value and a weight per approach. The Red Book certificate asks a
 * harder version of it: its three weights are DERIVED from the scheme rather
 * than entered, and the document PRINTS them as integers beside the figures, so
 * they have to total exactly 100 or a reader doing the sum finds they do not.
 *
 * Measured in the browser on 30 December, `/deal/:id/redbook` on Southbourne
 * Grove (a seeded scheme with no comparables and no income input):
 *
 *   Comparable   £3,150,000   "No comparables logged"   Weight 70%
 *   DRC          £2,395,000   "Land + depreciated build" Weight 20%
 *   Investment   £2,949,000   "Net rent × YP (4.2%)"    Weight 10%
 *   Market Value on the same certificate: £3,150,000
 *
 * The comparable figure IS the Market Value, to the penny, because the route
 * read `hasComps ? supportedPsf * nia : mv` — so on a scheme with no comparable
 * evidence the certificate reported that the comparable method, which the
 * methodology page two pages later calls "the most reliable evidence of value
 * for property of this class" and affords 70% of the weight, produced a figure
 * agreeing exactly with the conclusion. The agreement was manufactured by the
 * fallback. The investment figure was the same circle with a deduction on it:
 * with no rent roll the basis implies a rent from Market Value at the yield it
 * then capitalises at, so £3,150,000 ÷ 1.0681 purchaser's costs = £2,949,000,
 * reported under a note reading like an independent capitalisation.
 *
 * The certificate already contradicted itself about this. Page 2 prints, from
 * `valuationConfidence`, "a confidence grade under the RICS framework requires
 * market evidence, and the opinion above rests on the development appraisal
 * alone" — and page 4 then asserts primary reliance on the comparable method.
 * One document, both statements, under a signature. The convention was in this
 * file's own neighbour three lines above `compApproach`: nulls where there is
 * nothing to grade, "and every panel below prints its `note` instead of a figure
 * it cannot support". The reconciliation page was the panel that did not.
 *
 * THE JUDGEMENT WITH BOUNDARIES is `approachShare`'s, restated for weights that
 * are printed rather than entered: an approach with no evidence of its own was
 * not applied, which is not a weighting of nil. So it carries NO weight and no
 * bar, and the weights of the approaches that WERE applied are renormalised to
 * total 100 — because the alternative, leaving the gap in, prints three weights
 * summing to 30 under a heading that invites the reader to add them up.
 *
 * Rounding goes to the LARGEST REMAINDER rather than to the last entry, which is
 * where this departs from `tradeBudgets` on purpose: there the residual is
 * pennies against a build cost and the last package absorbing it is invisible,
 * whereas these are percentages a reader compares with each other, and handing
 * the last approach two whole points it did not earn is a visible distortion of
 * the weighting on a signed valuation.
 */

export interface AppliedWeight {
  /** the integer weight to print, 0–100, or null when the approach was not applied */
  weight: number | null;
  /** the bar's width as a fraction of its track, never above 1 */
  fill: number;
}

/**
 * @param approaches each approach's derived weight, and whether it was applied
 *   at all — an approach is applied only when it had evidence of its OWN
 *   (comparable sales for the comparable method, a rent roll for the investment
 *   method); a figure derived from the conclusion is not evidence for it.
 * @returns one entry per approach, in the same order. The entries of the
 *   applied approaches carry integer weights summing to EXACTLY 100; an
 *   approach that was not applied carries null, and nothing is printed for it.
 */
export function appliedWeights(approaches: { weight: number; applied: boolean }[]): AppliedWeight[] {
  const out: AppliedWeight[] = approaches.map(() => ({ weight: null, fill: 0 }));
  const live = approaches
    .map((a, i) => ({ i, weight: Math.max(0, a.weight), applied: a.applied }))
    .filter((a) => a.applied);
  // nothing applied: there is no whole to take a share of, so no weight is
  // printed anywhere rather than a row of zeroes that reads as a weighting
  if (live.length === 0) return out;

  const sum = live.reduce((t, a) => t + a.weight, 0);
  // every applied approach weighted zero: nothing distinguishes them, so they
  // share the whole equally rather than printing zeroes that would not total 100
  const exact = live.map((a) => (sum > 0 ? (a.weight / sum) * 100 : 100 / live.length));

  // largest remainder: floor every share, then hand the units that are left to
  // the largest fractional parts, earlier entry first on a tie
  const floors = exact.map((v) => Math.floor(v));
  let left = 100 - floors.reduce((t, v) => t + v, 0);
  const order = exact
    .map((v, k) => ({ k, frac: v - Math.floor(v) }))
    .sort((a, b) => b.frac - a.frac || a.k - b.k);
  for (const { k } of order) {
    if (left <= 0) break;
    floors[k] += 1;
    left -= 1;
  }

  live.forEach((a, k) => {
    out[a.i] = { weight: floors[k], fill: Math.min(1, floors[k] / 100) };
  });
  return out;
}
