import { describe, it, expect } from 'vitest';
import { approachShare } from './reconciliation';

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
