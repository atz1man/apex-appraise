import { describe, it, expect } from 'vitest';
import { approachShare, appliedWeights } from './reconciliation';

/** the three approaches as the workbench holds them, with the demo's own weights */
const SALES = 60, COST = 20, INCOME = 20;

describe('the share an approach carries', () => {
  it('is its weight over the contributing weights', () => {
    const sum = SALES + COST + INCOME;
    expect(approachShare(SALES, 500_000, sum).pct).toBe(60);
    expect(approachShare(COST, 480_000, sum).pct).toBe(20);
    expect(approachShare(INCOME, 510_000, sum).pct).toBe(20);
  });

  it('is 100% when one approach is the only one applied', () => {
    expect(approachShare(SALES, 500_000, SALES).pct).toBe(100);
    expect(approachShare(SALES, 500_000, SALES).fill).toBe(1);
  });

  /**
   * The defect, as measured. Sales carries weight 60; with only the cost
   * approach applied the denominator is 20, and the screen printed 300% beside
   * a bar drawn at `width: 300%` inside an `overflow-hidden` track.
   */
  it('is NOT a number for an approach that was never applied, whatever its weight', () => {
    expect(approachShare(SALES, 0, COST).pct).toBeNull();
    expect(approachShare(SALES, 0, COST).fill).toBe(0);
    expect(approachShare(SALES, 0, COST + INCOME).pct).toBeNull();
  });

  it('distinguishes a method set aside from one never applied', () => {
    // applied and weighted nil BY CHOICE — a professional decision, and 0% says so
    expect(approachShare(0, 500_000, SALES).pct).toBe(0);
    // never applied — no weighting was chosen, so no number is printed
    expect(approachShare(0, 0, SALES).pct).toBeNull();
  });

  it('never draws a bar wider than its track', () => {
    for (const [w, v, sum] of [[60, 1, 20], [100, 1, 1], [60, 1, 40]] as const) {
      expect(approachShare(w, v, sum).fill, `weight ${w} over ${sum}`).toBeLessThanOrEqual(1);
    }
  });

  it('answers 0% rather than dividing by zero when every applied weight is nil', () => {
    expect(approachShare(0, 500_000, 0).pct).toBe(0);
    expect(approachShare(0, 500_000, 0).fill).toBe(0);
  });

  it('treats a negative weight as nothing rather than drawing backwards', () => {
    expect(approachShare(-10, 500_000, 20).fill).toBe(0);
    expect(approachShare(-10, 500_000, 20).pct).toBe(0);
  });
});

/**
 * The invariant the defect broke. A share is only a share if the shares add up,
 * and no clamp on the bar's width would have restored that.
 */
describe('the shares shown', () => {
  const cases: Array<{ name: string; vals: [number, number, number] }> = [
    { name: 'all three applied', vals: [500_000, 480_000, 510_000] },
    { name: 'sales and cost', vals: [500_000, 480_000, 0] },
    { name: 'cost only', vals: [0, 480_000, 0] },
    { name: 'income only', vals: [0, 0, 510_000] },
    { name: 'sales and income', vals: [500_000, 0, 510_000] },
  ];

  for (const { name, vals } of cases) {
    it(`sum to 100% — ${name}`, () => {
      const ws = [SALES, COST, INCOME];
      const sum = ws.reduce((t, w, i) => t + (vals[i]! > 0 ? w : 0), 0);
      const shown = ws.map((w, i) => approachShare(w, vals[i]!, sum).pct).filter((p): p is number => p !== null);
      expect(shown.length, 'at least one approach is applied in every case here').toBeGreaterThan(0);
      expect(shown.reduce((t, p) => t + p, 0), `shares ${shown.join(' + ')}`).toBe(100);
    });
  }

  it('shows none at all when nothing was applied, rather than three zeroes', () => {
    const shown = [SALES, COST, INCOME].map((w) => approachShare(w, 0, 0).pct);
    expect(shown).toEqual([null, null, null]);
  });
});

/**
 * The Red Book's own derived weights, as `RedBookReport.tsx` computes them for a
 * scheme with no let element: investment 10, DRC 20, comparable the residual.
 */
const RB_COMPARABLE = 70, RB_DRC = 20, RB_INVESTMENT = 10;
const w = (xs: { weight: number; applied: boolean }[]) => appliedWeights(xs).map((a) => a.weight);

describe('appliedWeights — the weights a signed certificate prints', () => {
  it('leaves a fully evidenced valuation exactly as the scheme derived it', () => {
    // the demo must not move: every approach applied and the weights already
    // total 100, so renormalising has to be the identity
    expect(
      w([
        { weight: RB_COMPARABLE, applied: true },
        { weight: RB_DRC, applied: true },
        { weight: RB_INVESTMENT, applied: true },
      ]),
    ).toEqual([70, 20, 10]);
  });

  it('prints no weight for an approach that was not applied', () => {
    // Southbourne Grove as measured: no comparables, no rent roll
    expect(
      w([
        { weight: RB_COMPARABLE, applied: false },
        { weight: RB_DRC, applied: true },
        { weight: RB_INVESTMENT, applied: false },
      ]),
    ).toEqual([null, 100, null]);
  });

  it('renormalises the approaches that were applied so they still total 100', () => {
    // the defect this replaces printed 20 and 10 beside a comparable card whose
    // figure was the conclusion restated — three weights summing to 30
    expect(
      w([
        { weight: RB_COMPARABLE, applied: false },
        { weight: RB_DRC, applied: true },
        { weight: RB_INVESTMENT, applied: true },
      ]),
    ).toEqual([null, 67, 33]);
  });

  it('prints nothing anywhere when no approach was applied', () => {
    expect(
      w([
        { weight: RB_COMPARABLE, applied: false },
        { weight: RB_DRC, applied: false },
        { weight: RB_INVESTMENT, applied: false },
      ]),
    ).toEqual([null, null, null]);
  });

  it('normalises base weights that do not themselves total 100', () => {
    expect(w([{ weight: 3, applied: true }, { weight: 1, applied: true }])).toEqual([75, 25]);
  });

  it('shares the whole equally when every applied approach is weighted zero', () => {
    // nothing distinguishes them, and three zeroes would not total 100
    expect(w([{ weight: 0, applied: true }, { weight: 0, applied: true }, { weight: 0, applied: false }]))
      .toEqual([50, 50, null]);
  });

  it('treats a negative weight as nothing rather than subtracting from the whole', () => {
    expect(w([{ weight: -40, applied: true }, { weight: 60, applied: true }])).toEqual([0, 100]);
  });

  it('gives a rounding unit to the largest remainder, not to the last approach', () => {
    // three equal thirds: 33.33 each, so one unit is left over. tradeBudgets
    // would hand it to the last entry; here the fractions are equal, so the tie
    // goes to the earliest — and the point is that exactly one entry moves
    const shown = w([
      { weight: 1, applied: true },
      { weight: 1, applied: true },
      { weight: 1, applied: true },
    ]);
    expect(shown).toEqual([34, 33, 33]);
    expect(shown.reduce<number>((t, v) => t + (v ?? 0), 0)).toBe(100);
  });

  it('moves the unit to the approach that earned it when the fractions differ', () => {
    // 49.5 / 49.5 / 1 floors to 49/49/1 with one unit left; it must not land on
    // the 1% entry just because it is last
    const shown = w([
      { weight: 49.5, applied: true },
      { weight: 49.5, applied: true },
      { weight: 1, applied: true },
    ]);
    expect(shown).toEqual([50, 49, 1]);
  });

  /**
   * THE INVARIANT the defect broke, over every combination of applied
   * approaches — the same assertion `approachShare` carries, for the printed
   * certificate rather than the screen.
   */
  it('always prints weights that sum to exactly 100 whenever anything was applied', () => {
    const bases = [RB_COMPARABLE, RB_DRC, RB_INVESTMENT];
    for (let mask = 1; mask < 8; mask++) {
      const shown = appliedWeights(bases.map((b, i) => ({ weight: b, applied: !!(mask & (1 << i)) })));
      const total = shown.reduce((t, a) => t + (a.weight ?? 0), 0);
      expect({ mask, total }).toEqual({ mask, total: 100 });
      // and nothing is printed for an approach that was not applied
      shown.forEach((a, i) => {
        if (!(mask & (1 << i))) expect(a).toEqual({ weight: null, fill: 0 });
      });
    }
  });

  it('draws every bar inside its track', () => {
    for (const fill of appliedWeights([
      { weight: 999, applied: true },
      { weight: 1, applied: true },
    ]).map((a) => a.fill)) {
      expect(fill).toBeLessThanOrEqual(1);
      expect(fill).toBeGreaterThanOrEqual(0);
    }
  });
});
