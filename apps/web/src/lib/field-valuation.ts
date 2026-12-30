/**
 * What figure, if any, the field app may put in the valuer's own value box.
 *
 * The inspection's `reconciledValue` is the surveyor's opinion of Market Value.
 * It is saved on the record, sent to the workbench, and the workbench's
 * reconciliation is what reaches the Red Book — so whatever sits in that box
 * when they press Send is a professional opinion with their name on it.
 *
 * Measured in the browser on 30 December, `/field?dealId=…` on Kingsway Retail
 * Units — a seeded scheme with NO comparables — the valuation screen opened
 * with £3,596,358 already in the box, beside its own two statements that there
 * was nothing to support it:
 *
 *   RECONCILED VALUE   £3,596,358        No evidence confidence
 *   Report readiness   Comparables · 0   Reconciled value set ✓
 *
 * £3,596,358 is the deal's GDV — the GROSS DEVELOPMENT VALUE OF THE COMPLETED
 * SCHEME — because the opening effect read
 * `indicated > 0 ? indicated : Math.round(deal?.gdv ?? 0)`. That is not a
 * Market Value of the property being inspected under any method; it is the
 * revenue the scheme is expected to produce when it is built and sold. The
 * screen then ticked "Reconciled value set" for a figure nobody set.
 *
 * This is the Red Book's `hasComps ? supportedPsf * nia : mv` one surface over,
 * and worse in one respect: that one printed a derived figure in a card a reader
 * could discount, while this one types into the valuer's input and reports that
 * they filled it. `unsaved`'s own reasoning names the hazard — "silently putting
 * a valuer's abandoned inputs back into an appraisal means a figure nobody chose
 * to enter can end up under a signature".
 *
 * THE JUDGEMENT WITH BOUNDARIES, and why it is a module: a prefill is legitimate
 * only when it is a figure the EVIDENCE produces, and the box must then say which
 * figure it is, because a number the valuer did not type is one they have to be
 * able to recognise before they accept it. The supported rate across the net
 * internal area is that figure — the comparable method, computed by the engine
 * from this deal's own evidence. Everything else is nothing: with no comparables
 * the box opens EMPTY and the readiness item stays unticked until somebody
 * states an opinion, which is the truth about what the record holds.
 *
 * Note what this function CANNOT do, by construction: it is not given the deal,
 * so it cannot reach for GDV or any other figure that is not evidence of value.
 * That is deliberate — the defect was a fallback to a quantity that happened to
 * be in scope.
 */

export interface OpeningValue {
  /** the figure to place in the box, or null to leave it empty */
  value: number | null;
  /** what that figure IS, for the valuer to recognise before accepting it */
  basis: string | null;
}

const NOTHING: OpeningValue = { value: null, basis: null };

/**
 * @param supportedPsf the rate this deal's comparable evidence supports, per
 *   square foot, as the engine derives it. Zero means there is no evidence.
 * @param nia net internal area in square feet; zero means no saved appraisal.
 */
export function openingValue(supportedPsf: number, nia: number): OpeningValue {
  if (!Number.isFinite(supportedPsf) || !Number.isFinite(nia)) return NOTHING;
  if (!(supportedPsf > 0) || !(nia > 0)) return NOTHING;
  const value = Math.round(supportedPsf * nia);
  // a rate and an area that round to nothing support no opinion either
  if (!(value > 0)) return NOTHING;
  return { value, basis: 'From the supported rate across the net internal area — adjust before sending.' };
}
