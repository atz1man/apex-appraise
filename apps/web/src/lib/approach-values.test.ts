import { describe, expect, it } from 'vitest';
import { openingValues } from './approach-values';

const derived = { sales: 4_316_912, cost: 2_964_813, income: null };

describe('openingValues', () => {
  it('opens on what the evidence derives when the record holds nothing', () => {
    expect(openingValues(null, derived)).toEqual({ sales: 4_316_912, cost: 2_964_813, income: 0 });
    // undefined is the same state: a deal with no inspection row at all
    expect(openingValues(undefined, derived)).toEqual({ sales: 4_316_912, cost: 2_964_813, income: 0 });
  });

  it('opens on the valuer’s own figures once any are stored', () => {
    const stored = { salesComparison: 3_999_000, cost: 2_964_813, income: 0 };
    // the measured defect: this returned 4,316,912, the derivation, over a saved override
    expect(openingValues(stored, derived).sales).toBe(3_999_000);
  });

  /**
   * The boundary. A stored zero is a valuer's decision that the approach was not
   * applied, so it must survive an open; per-approach fallback would re-derive
   * it and undo that decision every time the screen was opened.
   */
  it('keeps a stored zero instead of re-deriving that approach', () => {
    const stored = { salesComparison: 0, cost: 2_500_000, income: 2_588_358 };
    expect(openingValues(stored, derived)).toEqual({ sales: 0, cost: 2_500_000, income: 2_588_358 });
  });

  it('does not treat an all-zero record as nothing stored', () => {
    // three zeros is "no approach applied", which is not the same fact as
    // "no valuer has been here" — the record says which, and null is the latter
    expect(openingValues({ salesComparison: 0, cost: 0, income: 0 }, derived)).toEqual({ sales: 0, cost: 0, income: 0 });
  });

  it('never reads the derivation when the record answers', () => {
    const stored = { salesComparison: 1, cost: 2, income: 3 };
    // a derivation of all nulls must not leak a zero into a stored figure
    expect(openingValues(stored, { sales: null, cost: null, income: null })).toEqual({ sales: 1, cost: 2, income: 3 });
  });
});
