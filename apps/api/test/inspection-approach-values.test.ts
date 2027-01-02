import { beforeAll, describe, expect, it } from 'vitest';
import { callerFor, ensureSchema, makeTenant, prisma, type Tenant } from './harness.js';

/**
 * The figures an opinion is computed from, kept.
 *
 * `inspection-concurrency.test.ts` beside this one settles WHOSE copy of an
 * inspection wins. This is about which of its fields were ever stored at all.
 *
 * `approachWeights` is how the three approaches are combined; the three VALUES
 * are what is being combined, and until this landed the string `approachValues`
 * appeared exactly once in the whole repository — in the JSON the conflict
 * screen hands a valuer to re-enter by hand. So the product's own recovery path
 * treated them as work worth preserving and the save path did not carry them.
 *
 * Measured in the browser on 2 January, on a demo deal: a valuer overrode the
 * derived comparable figure with 3,999,000, pressed Save and the button read
 * "Saved"; reopening the screen held 4,316,912 — the derivation again — at the
 * weight the save HAD kept, so the panel reconciled to £3,956,352 beside a
 * record of £3,723,217, with nothing to say which was the opinion. The
 * conclusion survived and its derivation did not, on the figure `FieldApp`
 * reads back as the surveyor's opinion of Market Value.
 *
 * NOT affected, and checked rather than assumed: the Red Book. It reads the
 * inspection for its DATES and photographs only, never `reconciledValue`, so
 * the certificate's own figure comes from the engine and was never part of this.
 *
 * NO `resetDatabase()` here on purpose — it deletes the shared SQLite file and
 * vitest runs files concurrently. Every read below is scoped to this tenant.
 * `ensureSchema()` gives the column without emptying anything, and the tenant
 * labels carry a run-unique suffix because `makeTenant` numbers its emails from
 * a per-PROCESS counter, so two runs of this file would otherwise collide on
 * `owner-1@…` — which is the other reason every file here used to reset.
 */
const RUN = Date.now().toString(36);

let T: Tenant;
const caller = () => callerFor(T.principal);

const rooms = [{ name: 'Kitchen', condition: 4, photos: [], notes: 'as found' }];
const weights = { salesComparison: 55, cost: 20, income: 20 };

const save = (over: Record<string, unknown>) =>
  caller().inspections.save({
    dealId: T.dealId, rooms, reconciledValue: 3_723_217, approachWeights: weights, status: 'draft', ...over,
  } as never) as Promise<{ id: string; updatedAt: Date }>;

const read = () => caller().inspections.get(T.dealId as never) as Promise<any>;
const column = (id: string) =>
  prisma.inspection.findUniqueOrThrow({ where: { id }, select: { approachValues: true } });

beforeAll(async () => {
  // the schema this file needs, without emptying a database other files are using
  ensureSchema();
  T = await makeTenant(`Approaches-${RUN}`);
}, 120_000);

describe('the three figures behind a reconciliation', () => {
  it('are null until a valuer has entered any, which is not three zeros', async () => {
    const made = await save({});
    // the workbench needs to tell "nothing stored" from "no approach applied":
    // the first may open on what the evidence derives, the second may not
    expect((await read()).approachValues).toBeNull();
    expect((await column(made.id)).approachValues).toBeNull();
  });

  it('are stored and returned, in pounds, as integer pence', async () => {
    const made = await save({});
    const after = await save({
      id: made.id,
      expectedUpdatedAt: made.updatedAt,
      approachValues: { salesComparison: 3_999_000, cost: 2_964_813, income: 0 },
    });

    expect((await read()).approachValues).toEqual({ salesComparison: 3_999_000, cost: 2_964_813, income: 0 });
    // money is integer pence in the column, per the non-negotiable
    const raw = JSON.parse((await column(after.id)).approachValues!);
    expect(raw).toEqual({ salesComparison: 399_900_000, cost: 296_481_300, income: 0 });
    for (const v of Object.values(raw)) expect(Number.isInteger(v)).toBe(true);
  });

  /**
   * THE MIRROR DEFECT, and the reason the field is optional rather than
   * required. The field app edits the same row and has no per-approach values
   * at all, so a save from it omits the key — which must mean "not my field",
   * never "clear them". Required-and-nullable would have made a surveyor's
   * phone erase the desk's figures, which is the defect this column was added
   * for, arriving from the other surface.
   */
  it('survive a save from a surface that cannot edit them', async () => {
    const made = await save({});
    const withValues = await save({
      id: made.id,
      expectedUpdatedAt: made.updatedAt,
      approachValues: { salesComparison: 3_999_000, cost: 2_964_813, income: 0 },
    });

    // a field-app-shaped save: rooms, a value, weights — and no approachValues
    await save({
      id: withValues.id,
      expectedUpdatedAt: withValues.updatedAt,
      rooms: [{ name: 'Kitchen', condition: 3, photos: [], notes: 'damp to the north wall' }],
      reconciledValue: 3_500_000,
    });

    const after = await read();
    expect(after.approachValues).toEqual({ salesComparison: 3_999_000, cost: 2_964_813, income: 0 });
    // and the field app's own edits did land, or this passes for the wrong reason
    expect(after.rooms[0].notes).toBe('damp to the north wall');
    expect(after.reconciledValue).toBe(3_500_000);
  });

  it('keep a zero a valuer entered rather than reading it back as absent', async () => {
    const made = await save({});
    await save({
      id: made.id,
      expectedUpdatedAt: made.updatedAt,
      approachValues: { salesComparison: 0, cost: 0, income: 0 },
    });

    // all three zero is still a record: the workbench must not re-derive over it
    expect((await read()).approachValues).toEqual({ salesComparison: 0, cost: 0, income: 0 });
  });

  it('refuses another firm’s deal, like every other procedure here', async () => {
    const other = await makeTenant(`Approaches-other-${RUN}`);
    await expect(
      callerFor(other.principal).inspections.save({
        dealId: T.dealId, rooms, reconciledValue: 1, approachWeights: weights, status: 'draft',
        approachValues: { salesComparison: 1, cost: 1, income: 1 },
      } as never),
    ).rejects.toThrow();
  });
});
