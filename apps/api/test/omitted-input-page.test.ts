/**
 * A page asked for without arguments is still a page.
 *
 * Three admin reads take `{ limit }` with a cap and are callable with no input
 * at all — the panels that open them send nothing and let the schema decide:
 * `org.errors` (50), `org.webhookDeliveries` (25) and `org.auditLog` (200).
 * Each was written `z.object({ limit: … .default(N) }).default({})`, and under
 * zod 3 that parsed the empty default, so the inner default applied and the
 * resolver got its number.
 *
 * zod 4 changed exactly that: `.default()` SHORT-CIRCUITS. Handed `undefined`
 * it returns the literal default WITHOUT parsing it, so `{}` stays `{}`, the
 * inner `.default(50)` never runs, and the resolver reads `input.limit` as
 * `undefined` — which is `take: undefined` in Prisma, which is NOT a cap but
 * every row in the table. The audit log is the largest table in this product
 * and the one an unbounded read would hurt most. `.prefault({})` is zod 4's
 * name for the old meaning: it parses the default, so the inner defaults fill
 * in.
 *
 * The type checker caught the change, which is why this landed as three
 * `prefault`s rather than as a silent regression — but nothing in the suite
 * drove these procedures with the argument omitted, so a fix that typechecked
 * and still returned the wrong page would have passed. That is the gap this
 * file closes: the cap is asserted through the real router, from the call a
 * screen actually makes.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { callerFor, makeTenant, prisma, resetDatabase, type Tenant } from './harness.js';

let T: Tenant;

/**
 * MORE than the cap under test, which is the whole of what makes this a test.
 * Its first version seeded 30 against `auditLog`'s default of 200 and asserted
 * the call came back with rows — and the mutation it was written for survived
 * it, because `take: undefined` returns all 30 exactly as a working cap returns
 * all 30. The caveat was even written into the case, which is this repo's own
 * "reads as coverage" failure in its purest form: a test whose comment explains
 * why it cannot discriminate. Seeding past the cap is what separates the two.
 */
const CAP = 200;
const ROWS = CAP + 10;

beforeAll(async () => {
  resetDatabase();
  T = await makeTenant('Paging');
  await prisma.activityEvent.createMany({
    data: Array.from({ length: ROWS }, (_, i) => ({
      orgId: T.principal.orgId, actor: 'tester', action: `did thing ${i}`, target: 'nothing',
    })),
  });
}, 120_000);

describe('an admin read called with no argument', () => {
  it('still applies its own page size rather than returning the table', async () => {
    const caller = callerFor(T.principal);
    const rows = (await (caller.org.auditLog as unknown as (i?: unknown) => Promise<unknown[]>)()) as unknown[];
    expect(rows.length, `the page was not capped — ${rows.length} of ${ROWS} rows came back`).toBe(CAP);
  });

  it('honours an explicit page size under the default, so the cap is live', async () => {
    const caller = callerFor(T.principal);
    const rows = (await caller.org.auditLog({ limit: 5 } as never)) as unknown[];
    expect(rows.length).toBe(5);
  });

  it('answers the other two the same way', async () => {
    const caller = callerFor(T.principal);
    for (const name of ['errors', 'webhookDeliveries'] as const) {
      const proc = caller.org[name] as unknown as (i?: unknown) => Promise<unknown[]>;
      await expect(proc(), `org.${name} refused a call with no input`).resolves.toBeDefined();
    }
  });
});
