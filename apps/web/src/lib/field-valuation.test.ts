import { describe, expect, it } from 'vitest';
import { openingValue } from './field-valuation';

/** Kingsway as measured: no comparables, and an appraisal with a real area. */
const NO_EVIDENCE = 0;

describe('openingValue — what the field app may put in the valuer’s box', () => {
  it('offers the figure the evidence produces, and says what it is', () => {
    const o = openingValue(310, 15_000);
    expect(o.value).toBe(4_650_000);
    expect(o.basis, 'a figure the valuer did not type must say where it came from').toMatch(
      /supported rate across the net internal area/i,
    );
  });

  it('leaves the box EMPTY when there is no comparable evidence', () => {
    // the measured defect: this returned the deal's GDV, £3,596,358 on a scheme
    // with nothing to support it, and the screen ticked "Reconciled value set"
    expect(openingValue(NO_EVIDENCE, 15_000)).toEqual({ value: null, basis: null });
  });

  it('leaves the box empty when no appraisal gives an area', () => {
    expect(openingValue(310, 0)).toEqual({ value: null, basis: null });
  });

  it('treats a negative rate or area as no evidence rather than a negative value', () => {
    expect(openingValue(-310, 15_000).value).toBeNull();
    expect(openingValue(310, -15_000).value).toBeNull();
  });

  it('answers nothing for a figure that is not a number', () => {
    expect(openingValue(Number.NaN, 15_000).value).toBeNull();
    expect(openingValue(310, Number.POSITIVE_INFINITY).value).toBeNull();
  });

  it('answers nothing when the evidence rounds to nothing', () => {
    expect(openingValue(0.0001, 1).value).toBeNull();
  });

  /**
   * The structural half. The defect was a fallback to a quantity that merely
   * happened to be in scope, so the function is not given the deal at all —
   * `openingValue.length` is the arity, and a third parameter is the shape the
   * old defect would need to come back.
   */
  it('takes only the evidence, so there is no second figure to fall back to', () => {
    expect(openingValue.length, 'openingValue should take the rate and the area, and nothing else').toBe(2);
  });
});
