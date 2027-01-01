import { beforeAll, describe, expect, it } from 'vitest';
import { callerFor, makeTenant, prisma, type Tenant } from './harness.js';

/**
 * How a deposit becomes a receipt.
 *
 * `deposits.test.ts` beside this one is about the firm's "Deposit held" and the
 * buyer's receipts being the same money, computed by one rule. They agreed in
 * VALUE. This is about the other three things a receipt is: WHEN it happened,
 * whether anybody was told, and whether it may be claimed at all.
 *
 * Measured through the real procedures on a plot advanced to EXCHANGED_AT = 5,
 * the firm holding £41,200:
 *
 *   PAY Exchange deposit (10%)  PAID  £39,200  paidAt NULL
 *
 * A receipt with no date, on the schedule a buyer checks their own payments
 * against. `ensurePayments` read `milestones.find(m => m.index === progress)`,
 * and progress N means milestones 0..N-1 are complete — `advanceMilestone`
 * marks `index < progress` done and dates `index: unit.progress`, the one it is
 * LEAVING. So at progress 5, index 4 is dated and index 5 is
 * `done: false, date: NULL`: the milestone the plot is working towards. A
 * progress value was being read as a milestone index, and the `progress <= 1`
 * fallback to `reservedAt` papered over the same conflation one row down, since
 * index 0 is never dated either.
 *
 * And it was the FOURTH path to settle a payment, the only one not going through
 * `settlePayment` — whose docstring calls its compare-and-set "the whole
 * mechanism" because confirmPayment and the webhook are MEANT to overlap. This
 * was a plain update by id after a separate read, and the activity event those
 * three write for this exact transition was not written at all. The money moved
 * on a buyer's page load, in silence, on a ledger a developer reconciles
 * against a bank statement.
 *
 * NOT changed, and said rather than implied: the settlement still happens on a
 * READ. `advanceMilestone`'s own comment says advancing IS the event that takes
 * a deposit, and moving it there would be the better place for it — but it
 * would leave every plot that exchanged before the move showing its deposit
 * outstanding for ever, because that event has already passed. Routing this
 * path through `settlePayment` makes it the belt-and-braces the other three
 * already are, which is the file's own idiom, rather than a second mechanism.
 */

let T: Tenant;
let unitId: string;
let buyerUserId: string;

const caller = () => callerFor(T.principal);
const asBuyer = () =>
  callerFor({
    userId: buyerUserId,
    orgId: T.orgId,
    principalType: 'buyer',
    role: 'VIEWER',
    name: 'A. Buyer',
    initials: 'AB',
    investorId: null,
    buyerUnitId: unitId,
  } as never);

const plot = (over: Record<string, unknown> = {}) => ({
  dealId: T.dealId,
  name: 'Plot 9',
  spec: '2-bed apt',
  level: 0,
  appraisedValue: 385_000,
  agreedValue: 392_000,
  buyerName: 'A. Buyer',
  buyerSolicitor: null,
  leadSource: null,
  incentive: null,
  progress: 0,
  stalled: false,
  ...over,
});

const payments = () => prisma.payment.findMany({ where: { unitId }, orderBy: { createdAt: 'asc' } });
const exchangeRow = async () => (await payments()).find((p) => p.kind.startsWith('Exchange deposit'))!;
const settlementEvents = () =>
  prisma.activityEvent.findMany({ where: { dealId: T.dealId, actor: 'Milestone record' }, orderBy: { at: 'asc' } });

/** advance to EXCHANGED_AT, then clear the rows so the next read materialises them */
const advanceToExchange = async () => {
  for (let i = 0; i < 4; i++) await caller().sales.advanceMilestone(unitId as never);
  await prisma.payment.deleteMany({ where: { unitId } });
  await prisma.activityEvent.deleteMany({ where: { dealId: T.dealId, actor: 'Milestone record' } });
};

/**
 * NO `resetDatabase()` here, deliberately. It deletes the shared SQLite file,
 * and vitest runs these files concurrently — so a reset in one file's beforeAll
 * wipes rows another file is mid-assertion about. Measured: adding it made
 * `upload-erasure.test.ts` fail twice in a row on
 * `uploadErasure.findMany({ where: { attempts: 0 } })`, which is unscoped and
 * so reads every tenant's rows, with `expected [] to have a length of 1` — a
 * test whose own subject this file never touches. Every read below is scoped
 * to this tenant's deal or this plot's id, so the reset bought nothing and cost
 * an unrelated suite.
 */
beforeAll(async () => {
  T = await makeTenant('Receipts');
  const created = (await caller().sales.upsertUnit(
    plot({ progress: 1, reservedAt: new Date('2026-03-04T10:00:00.000Z') }) as never,
  )) as { id: string };
  unitId = created.id;
  const user = await prisma.user.create({
    data: {
      orgId: T.orgId,
      email: 'buyer@receipts.test',
      password: 'x',
      name: 'A. Buyer',
      role: 'VIEWER',
      initials: 'AB',
      buyerUnitId: unitId,
    } as never,
  });
  buyerUserId = user.id;
});

describe('a deposit the plot has already taken', () => {
  it('is dated by the milestone that took it, not left blank', async () => {
    await advanceToExchange();
    await asBuyer().buyer.myUnit();

    const exchange = await exchangeRow();
    expect(exchange.status).toBe('PAID');
    // the defect: reading index 5 instead of index 4 found the milestone the
    // plot is working towards, which carries no date
    expect(exchange.paidAt).not.toBeNull();
  });

  it('takes the milestone record’s own date, never the moment the page was read', async () => {
    // a milestone recorded in the past is the only thing that tells the two
    // apart: while both are "today" a receipt stamped `new Date()` looks right
    const taken = new Date('2026-09-17T09:30:00.000Z');
    await prisma.salesMilestone.updateMany({ where: { unitId, index: 4 }, data: { date: taken } });
    await prisma.payment.deleteMany({ where: { unitId } });

    await asBuyer().buyer.myUnit();

    expect((await exchangeRow()).paidAt?.toISOString()).toBe(taken.toISOString());
  });

  it('writes the settlement to the deal’s activity trail', async () => {
    await prisma.payment.deleteMany({ where: { unitId } });
    await prisma.activityEvent.deleteMany({ where: { dealId: T.dealId, actor: 'Milestone record' } });

    await asBuyer().buyer.myUnit();

    const events = await settlementEvents();
    // one per row settled: the reservation fee and the exchange deposit
    expect(events).toHaveLength(2);
    expect(events.map((e) => e.target)).toContain(`${(await exchangeRow()).kind} · Plot 9`);
  });

  it('writes one receipt however many times the page is opened', async () => {
    await prisma.payment.deleteMany({ where: { unitId } });
    await prisma.activityEvent.deleteMany({ where: { dealId: T.dealId, actor: 'Milestone record' } });

    await asBuyer().buyer.myUnit();
    const first = (await exchangeRow()).paidAt;
    await asBuyer().buyer.myUnit();
    await asBuyer().buyer.myUnit();

    // settlePayment's compare-and-set: only the winner writes, and the date it
    // wrote is never moved forward by a later read
    expect(await settlementEvents()).toHaveLength(2);
    expect((await exchangeRow()).paidAt?.toISOString()).toBe(first?.toISOString());
  });

  it('agrees with the firm’s own client-money figure to the penny', async () => {
    await asBuyer().buyer.myUnit();
    const unit = await prisma.unit.findUniqueOrThrow({ where: { id: unitId } });
    const paid = (await payments()).filter((p) => p.status === 'PAID').reduce((a, p) => a + p.amount, 0n);

    expect(paid).toBe(unit.depositHeld);
  });
});

describe('a deposit nobody can date', () => {
  /**
   * The plot is past the milestone, so the money is due — but no milestone
   * recorded it and the plot carries no reservation date, so there is no day to
   * put on the receipt. It stays outstanding. Unknown is not a date, the same
   * rule the comparables panel follows about distance; the alternative is the
   * original defect, a receipt with a blank where its date goes.
   */
  it('stays outstanding rather than becoming a receipt with no date', async () => {
    const created = (await caller().sales.upsertUnit(plot({ name: 'Plot 10', progress: 1 }) as never)) as { id: string };
    for (let i = 0; i < 4; i++) await caller().sales.advanceMilestone(created.id as never);
    // strip every date the plot could be settled from
    await prisma.salesMilestone.updateMany({ where: { unitId: created.id }, data: { date: null } });
    await prisma.unit.update({ where: { id: created.id }, data: { reservedAt: null } });
    await prisma.payment.deleteMany({ where: { unitId: created.id } });

    const buyer = await prisma.user.create({
      data: {
        orgId: T.orgId, email: 'buyer10@receipts.test', password: 'x', name: 'B. Buyer',
        role: 'VIEWER', initials: 'BB', buyerUnitId: created.id,
      } as never,
    });
    await callerFor({
      userId: buyer.id, orgId: T.orgId, principalType: 'buyer', role: 'VIEWER',
      name: 'B. Buyer', initials: 'BB', investorId: null, buyerUnitId: created.id,
    } as never).buyer.myUnit();

    const rows = await prisma.payment.findMany({ where: { unitId: created.id } });
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((p) => p.status === 'PENDING')).toBe(true);
    expect(rows.every((p) => p.paidAt === null)).toBe(true);
  });
});
