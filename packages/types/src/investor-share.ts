/**
 * The LP shares of one workspace are shares OF ONE BASE, so they add up.
 *
 * `holding-share.test.ts` made `sharePct` the one figure: it lives on the
 * investor, nowhere else, and `investorPosition` scales every pooled amount by
 * it before the LP reads it. What that left unanswered is whether the SET of
 * them is coherent, and nothing answered it — `create` and `update` validate each
 * share `0..100` on its own, so three investors could hold 173% of a base that
 * has one hundred per cent in it.
 *
 * MEASURED on the demo workspace, through the real seed: 100 + 55 + 18 = 173%.
 * Every pooled figure is multiplied by each LP's share independently, so on
 * Harbour Reach a pool of £4,700,000 was handed out as £4,700,000 + £2,585,000 +
 * £846,000 = £8,131,000 — £3,431,000 of commitments that do not exist, on the one
 * workspace a prospect can try, and `investor@demo.co.uk` signs into one of those
 * portals. The firm's own register scales the same way and had nothing that added
 * the column up, so neither side could see it.
 *
 * TWO SIDES, and collapsing them is how this gets fixed wrongly:
 *
 *   OVER 100% IS IMPOSSIBLE, not unwise. The field means "of the LP base", so a
 *   total above it is arithmetic that cannot be true of anything, whatever a firm
 *   intends. It is refused at the write.
 *
 *   UNDER 100% IS A REAL STATE and must not be refused. A fund mid-raise has
 *   capital nobody has subscribed for yet, and a firm recording its first LP at
 *   30% is describing that accurately. Refusing it would refuse the truth; what
 *   it needs is to be VISIBLE, because 20% unallocated means a fifth of every
 *   pooled figure belongs to nobody, and a firm should read that on the register
 *   rather than discover it from an LP.
 *
 * ONLY THE INCREASE IS GUARDED, for the reason the SSO entry gives about editing
 * an already-enforced connection: a workspace already over its base — the demo
 * is one — would otherwise be unable to edit anything at all until the total came
 * down, and the way down is one lowering at a time. So a write that reduces the
 * total is always allowed, even while it is still over, and a write that raises
 * it past 100 is refused. An over-allocated workspace can always be repaired and
 * can never be made worse.
 */

export interface Allocation {
  /** the shares that are claimed, to one decimal place */
  allocatedPct: number;
  /** what no investor holds; negative when the base is over-allocated */
  unallocatedPct: number;
  overAllocated: boolean;
}

/**
 * Rounded once here rather than at each reader, because this figure is both
 * PRINTED and compared against 100.
 *
 * The first version of this comment asserted that `55 + 18 + 27` sums to
 * 99.99999999999999, which is simply false — it is exact, and so is every
 * obvious triple. Searched instead of guessed, over 300,000 one-decimal splits:
 * [33.3, 49.2, 13.4, 3.7, 0.4] sums to 100.00000000000001 and
 * [73.6, 22.8, 3.6] to 99.99999999999999. The first is the one that matters, and
 * it is not cosmetic — unrounded, a base that is exactly full reads as
 * OVER-allocated, so the register shows a red chip and `shareDecision` refuses a
 * write a firm is entitled to make. The second prints "1.4e-14% unallocated".
 */
const round1 = (n: number) => Math.round(n * 10) / 10;

export function allocation(shares: number[]): Allocation {
  const allocatedPct = round1(shares.reduce((a, s) => a + s, 0));
  return { allocatedPct, unallocatedPct: round1(100 - allocatedPct), overAllocated: allocatedPct > 100 };
}

export interface ShareDecision {
  allowed: boolean;
  /** what this investor could hold without taking the base over 100 */
  roomPct: number;
  /** the total this write would leave behind */
  wouldTotalPct: number;
}

/**
 * May this investor hold `proposed`, given what every OTHER investor holds?
 *
 * `others` excludes the investor being written, so an update that leaves a share
 * alone — or lowers it — is judged against the same base as the create would be.
 */
export function shareDecision(others: number[], proposed: number, current = 0): ShareDecision {
  const base = others.reduce((a, s) => a + s, 0);
  const wouldTotalPct = round1(base + proposed);
  const roomPct = round1(Math.max(0, 100 - base));
  // a reduction is always allowed, which is what lets an over-allocated
  // workspace be repaired one investor at a time
  const allowed = wouldTotalPct <= 100 || proposed <= current;
  return { allowed, roomPct, wouldTotalPct };
}

/** What a new investor should arrive holding: the first takes the whole base,
 *  and every one after takes what is left rather than the 100 that made the
 *  second investor added to a workspace instantly over-allocate it. */
export const remainingShare = (others: number[]) => allocation(others).unallocatedPct > 0
  ? allocation(others).unallocatedPct
  : 0;
