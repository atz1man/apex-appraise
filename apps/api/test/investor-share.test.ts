import { beforeAll, describe, expect, it } from 'vitest';
import { allocation, remainingShare, shareDecision } from '@apex/types/investor-share';
import { callerFor, makeTenant, prisma, resetDatabase, type Tenant } from './harness.js';

/**
 * The LP shares of one workspace are shares OF ONE BASE, so they add up.
 *
 * `holding-share.test.ts` made `sharePct` the one figure — on the investor,
 * nowhere else, scaling every pooled amount before the LP reads it. Nothing then
 * asked whether the SET of them was coherent: `create` and `update` validated each
 * share 0..100 on its own, and the column default is 100, so the second investor
 * added to a workspace over-allocated the base the moment it was created.
 *
 * MEASURED through the real seed on 31 December: 100 + 55 + 18 = 173%, and because
 * every investor holds the same holdings on the 100% basis, Harbour Reach's pool of
 * £4,700,000 was handed out as £4,700,000 + £2,585,000 + £846,000 = £8,131,000.
 * Live on the one workspace a prospect can try, with `investor@demo.co.uk` reading
 * one of those portals. The firm's register scales the same way and added nothing
 * up, so neither side could see it.
 */
let T: Tenant;

beforeAll(async () => {
  resetDatabase();
  T = await makeTenant('LPBase');
}, 60_000);

describe('the arithmetic, at its boundaries', () => {
  it('states what is claimed and what nobody holds', () => {
    expect(allocation([27, 55, 18])).toEqual({ allocatedPct: 100, unallocatedPct: 0, overAllocated: false });
    expect(allocation([30])).toEqual({ allocatedPct: 30, unallocatedPct: 70, overAllocated: false });
    expect(allocation([])).toEqual({ allocatedPct: 0, unallocatedPct: 100, overAllocated: false });
    // the defect, as it stood
    expect(allocation([100, 55, 18])).toEqual({ allocatedPct: 173, unallocatedPct: -73, overAllocated: true });
  });

  /**
   * FOUND BY SEARCHING, not by picking a plausible triple: the first version of
   * this case used [55.1, 18.2, 26.7], which sums to exactly 100, so it asserted
   * nothing and the mutant making the rounding an identity survived it. Over
   * 300,000 one-decimal splits, these two are the shapes that carry error — and
   * the first is the one with teeth, because unrounded it makes a base that is
   * exactly full read as OVER-allocated, which shows the firm a red chip and
   * refuses a write they are entitled to make.
   */
  it('does not call an exactly-full base over- or under-allocated through float error', () => {
    expect([33.3, 49.2, 13.4, 3.7, 0.4].reduce((a, s) => a + s, 0)).not.toBe(100); // the premise
    expect(allocation([33.3, 49.2, 13.4, 3.7, 0.4])).toEqual({ allocatedPct: 100, unallocatedPct: 0, overAllocated: false });
    expect(shareDecision([33.3, 49.2, 13.4, 3.7], 0.4).allowed).toBe(true);

    expect([73.6, 22.8, 3.6].reduce((a, s) => a + s, 0)).not.toBe(100); // the premise
    expect(allocation([73.6, 22.8, 3.6])).toEqual({ allocatedPct: 100, unallocatedPct: 0, overAllocated: false });
  });

  it('a new investor arrives holding what is left, not 100', () => {
    expect(remainingShare([])).toBe(100);
    expect(remainingShare([55])).toBe(45);
    expect(remainingShare([55, 45])).toBe(0);
    // already over: there is nothing left to offer, and 100 would make it worse
    expect(remainingShare([100, 55])).toBe(0);
  });

  /**
   * ONLY THE INCREASE IS GUARDED. A workspace already over its base — the demo was
   * one — must be repairable, and the way down is one lowering at a time; refusing
   * those because the total is still over would trap it with nothing editable.
   */
  it('allows any reduction even while the base is still over-allocated', () => {
    expect(shareDecision([100, 18], 40, 55).allowed).toBe(true); // 158 -> 158, but lower than 55
    expect(shareDecision([100, 18], 55, 55).allowed).toBe(true); // unchanged
    expect(shareDecision([100, 18], 60, 55).allowed).toBe(false); // an increase, still over
  });

  it('refuses a write that would take the base past 100, and says what is left', () => {
    const d = shareDecision([55, 18], 40);
    expect(d).toEqual({ allowed: false, roomPct: 27, wouldTotalPct: 113 });
    expect(shareDecision([55, 18], 27).allowed).toBe(true);
  });
});

describe('the write path', () => {
  it('creates a first investor holding the whole base when none is given', async () => {
    const c = callerFor(T.principal);
    const first = (await c.investors.create({ name: 'Alpha Capital LP' })) as { id: string; sharePct: number };
    expect(first.sharePct).toBe(100);
  });

  it('gives the next investor what is left rather than 100 again', async () => {
    const c = callerFor(T.principal);
    await c.investors.update({ id: (await c.investors.list())[0].id, patch: { sharePct: 60 } });
    const second = (await c.investors.create({ name: 'Beta Partners LP' })) as { sharePct: number };
    expect(second.sharePct).toBe(40);
    expect(allocation((await c.investors.list()).map((r: { sharePct: number }) => r.sharePct)).allocatedPct).toBe(100);
  });

  it('refuses a create that would over-allocate the base', async () => {
    const c = callerFor(T.principal);
    await expect(c.investors.create({ name: 'Gamma Fund LP', sharePct: 10 })).rejects.toThrow(/cannot exceed 100%/);
    expect((await c.investors.list())).toHaveLength(2);
  });

  it('refuses an update that would over-allocate, naming the room left', async () => {
    const c = callerFor(T.principal);
    const [a] = await c.investors.list();
    await expect(c.investors.update({ id: a.id, patch: { sharePct: 75 } })).rejects.toThrow(/would total 115%|cannot exceed 100%/);
    const after = await c.investors.list();
    expect(after.find((r: { id: string }) => r.id === a.id)!.sharePct).toBe(60);
  });

  it('lets an over-allocated workspace be repaired one lowering at a time', async () => {
    // put the workspace into the state the demo was in, past the guard
    const [a, b] = await prisma.investor.findMany({ where: { orgId: T.orgId }, orderBy: { name: 'asc' } });
    await prisma.investor.update({ where: { id: a.id }, data: { sharePct: 100 } });
    const c = callerFor(T.principal);
    expect(allocation((await c.investors.list()).map((r: { sharePct: number }) => r.sharePct)).overAllocated).toBe(true);
    // the repair is allowed though the total is still over 100 throughout
    await c.investors.update({ id: a.id, patch: { sharePct: 70 } });
    await c.investors.update({ id: b.id, patch: { sharePct: 30 } });
    expect(allocation((await c.investors.list()).map((r: { sharePct: number }) => r.sharePct))).toEqual({
      allocatedPct: 100, unallocatedPct: 0, overAllocated: false,
    });
  });
});
