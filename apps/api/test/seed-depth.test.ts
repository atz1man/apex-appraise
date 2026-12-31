import { computeAppraisal, distanceMiles } from '@apex/appraisal-engine';
import { beforeAll, describe, expect, it } from 'vitest';
import { seedDemo } from '../src/demo-seed.js';
import { allocation } from '@apex/types/investor-share';
import { appraisalRowToEngineInput } from '../src/mappers.js';
import { prisma, resetDatabase } from './harness.js';

/**
 * Every demo deal carries what its STAGE implies.
 *
 * Measured on 4 September, signed in and walking every deal and every tab
 * with a browser: the demo workspace rendered 197 empty states. Eight of its
 * eleven deals were shells — a name, a stage and a headline GDV, with no
 * appraisal behind the figure, no comparables, no scenarios, no terms, no
 * documents. A scheme marked COMPLETED had never had a cost plan. The
 * marketing page promises "appraisals, comparables, cost monitoring, sales"
 * and the only workspace anyone can try showed each of those on one deal.
 *
 * `demo-seed-depth.ts` fills the eleven in by stage. This says it stays
 * filled: it seeds the throwaway database exactly as `prisma/seed.ts` and the
 * demo reset do, then asks each deal for the rows its stage promises. A
 * twelfth deal added to `SPECS` as a shell fails here naming the deal and the
 * table. After the fill the same walk rendered 96, every one of them either
 * stage-appropriate (no cost plan on a scheme still being appraised), the
 * extraction screen's idle state before a run, or a live open-data panel the
 * test host cannot reach.
 *
 * The second rule is the one the seed's own comment used to get wrong: a
 * closed-out cost plan's budgets sum to the appraisal's construction cost TO
 * THE PENNY, checked by running the engine on the stored row rather than by
 * repeating the seed's arithmetic. The first version priced the packages over
 * net area where the engine prices over gross, and the cost monitor read a 12%
 * saving nobody had earned. The comment said "to the pound" throughout.
 */

const RANK = { SOURCING: 0, APPRAISAL: 1, OFFER: 2, ACQUISITION: 3, CONSTRUCTION: 4, SALES_LETTING: 5, COMPLETED: 6 } as const;
type Stage = keyof typeof RANK;
const atLeast = (s: string, floor: Stage) => (RANK[s as Stage] ?? -1) >= RANK[floor];

let orgId: string;

beforeAll(async () => {
  resetDatabase();
  orgId = await seedDemo(prisma);
});

async function dealsWithCounts() {
  return prisma.deal.findMany({
    where: { orgId },
    orderBy: { name: 'asc' },
    select: {
      id: true,
      name: true,
      stage: true,
      postcode: true,
      _count: { select: { appraisals: true, comparables: true, scenarios: true, documents: true, tasks: true, units: true, costPackages: true, sitePhotos: true, inspections: true } },
    },
  });
}

describe('demo seed depth', () => {
  it('gives every deal the rows its stage implies', async () => {
    const deals = await dealsWithCounts();
    const terms = new Set((await prisma.engagementTerms.findMany({ where: { orgId }, select: { dealId: true } })).map((t) => t.dealId));
    const activity = new Set((await prisma.activityEvent.findMany({ where: { orgId }, select: { dealId: true } })).map((a) => a.dealId));
    const missing: string[] = [];
    for (const d of deals) {
      const c = d._count;
      const want: Array<[string, boolean]> = [
        ['documents', c.documents > 0],
        ['tasks', c.tasks > 0],
        ['activity', activity.has(d.id)],
        ['a geocode the map can render offline', !!d.postcode],
      ];
      if (atLeast(d.stage, 'APPRAISAL')) {
        want.push(['an appraisal', c.appraisals > 0], ['comparables (three or more)', c.comparables >= 3], ['scenarios', c.scenarios > 0], ['terms of engagement', terms.has(d.id)]);
      }
      if (atLeast(d.stage, 'CONSTRUCTION')) {
        want.push(['a cost plan', c.costPackages > 0], ['site photos', c.sitePhotos > 0], ['a field inspection', c.inspections > 0], ['units', c.units > 0]);
      }
      for (const [what, ok] of want) if (!ok) missing.push(`${d.name} (${d.stage}) lacks ${what}`);
    }
    expect(missing, `a deal that is a shell on the demo:\n  ${missing.join('\n  ')}`).toEqual([]);
  });

  it('caches a geocode for every deal so the map renders with no route to postcodes.io', async () => {
    const deals = await dealsWithCounts();
    const keys = new Set((await prisma.openDataCache.findMany({ where: { key: { startsWith: 'geocode:' } }, select: { key: true } })).map((r) => r.key));
    const missing = deals.filter((d) => !keys.has(`geocode:${(d.postcode ?? '').replace(/\s+/g, '').toUpperCase()}`)).map((d) => d.name);
    expect(missing).toEqual([]);
  });

  it('sums a closed-out cost plan to the appraisal’s construction cost, to the penny', async () => {
    const deals = await dealsWithCounts();
    const closed = deals.filter((d) => atLeast(d.stage, 'SALES_LETTING'));
    expect(closed.length, 'the demo has a scheme past construction').toBeGreaterThan(0);
    for (const d of closed) {
      const row = await prisma.appraisal.findFirst({ where: { dealId: d.id, isCurrent: true } });
      expect(row, `${d.name} has a current appraisal`).toBeTruthy();
      const engine = computeAppraisal(appraisalRowToEngineInput(row!));
      const budgets = await prisma.costPackage.findMany({ where: { dealId: d.id }, select: { budget: true, progressPct: true } });
      const sum = budgets.reduce((a, b) => a + b.budget, 0n);
      expect(sum, `${d.name}: package budgets vs engine build`).toBe(BigInt(Math.round(engine.build * 100)));
      expect(budgets.every((b) => b.progressPct === 100), `${d.name}: every package certified`).toBe(true);
    }
  });

  /**
   * A DEAL CARD STATES ITS OWN APPRAISAL'S FIGURES.
   *
   * `Deal.gdv`, `forecastProfit`, `roc`, `equityRequired` and `viability` are
   * columns, not derivations: the pipeline board, the Hub, the deal card and
   * `/api/v1/deals` all read them rather than running the engine, which is why
   * `syncDealHeadline` exists and why `appraisal.save` and `appraisal.restore`
   * both call it. Neither seed did. Measured on 30 December, before they did:
   * FIVE of the eleven demo deals carried a headline their own appraisal does
   * not produce, because `demo-seed.ts` types those figures by hand and
   * `demo-seed-depth.ts` then derives whole units to approximate the typed GDV,
   * which rounds — 5.8% out on Kingsway Retail Units, where a commercial scheme
   * has few enough units that one rounding step is a large fraction of the
   * total. Return on cost read 18.0% against the engine's 22.0% there, 20.0%
   * against 25.0% on Elm Grove and 21.0% against 25.0% on Clovelly Road.
   *
   * The sharp one is the CHIP: Kingsway's viability read CAUTION where the
   * engine's figures make it PROCEED. That is a different commercial
   * recommendation on the first filter anybody applies to a pipeline, on the
   * one workspace a prospect can try — and `/api/v1/deals` served the same
   * stale GDV to a customer's own system under the identical field name that
   * `/api/v1/deals/:id` computes from the engine, so an integrator summing the
   * list got a portfolio total that disagreed with every deal in it.
   *
   * Checked by running the engine over the stored row, the way the cost-plan
   * rule above is, rather than by restating what the seed intended. The
   * tolerance is two pence against a figure held in pence, for the float that
   * produced it; `roc` is a ratio and is exact.
   */
  it('gives every deal the headline figures its own appraisal produces', async () => {
    const deals = await dealsWithCounts();
    let checked = 0;
    for (const d of deals) {
      const row = await prisma.appraisal.findFirst({ where: { dealId: d.id, isCurrent: true } });
      if (!row) continue;
      checked++;
      const engine = computeAppraisal(appraisalRowToEngineInput(row));
      const deal = await prisma.deal.findUnique({
        where: { id: d.id },
        select: { gdv: true, forecastProfit: true, roc: true, equityRequired: true, viability: true },
      });
      const pence = (x: number) => Math.round(x * 100);
      expect(Number(deal!.gdv), `${d.name}: deal card GDV vs the engine`).toBeCloseTo(pence(engine.gdv), -0.5);
      expect(Number(deal!.forecastProfit), `${d.name}: forecast profit vs the engine`).toBeCloseTo(pence(engine.profit), -0.5);
      expect(deal!.roc, `${d.name}: return on cost vs the engine`).toBeCloseTo(engine.poc, 9);
      expect(Number(deal!.equityRequired), `${d.name}: equity required vs the engine`).toBeCloseTo(pence(engine.equity), -0.5);
      // the chip is a conclusion drawn from the ratio, so it follows it
      const expected = engine.poc >= 0.17 ? 'PROCEED' : engine.poc >= 0.1 ? 'CAUTION' : 'DECLINE';
      expect(deal!.viability, `${d.name}: viability chip vs the engine's return on cost`).toBe(expected);
    }
    expect(checked, 'no demo deal has a current appraisal, so this checked nothing').toBeGreaterThan(5);
  });

  /**
   * A comparable SITS where its own text says it does.
   *
   * Each seeded row's meta reads "Sold Apr 2026 · 0.6 mi · 730 ft²", and until
   * this landed the row carried no coordinates at all — so the distance was a
   * sentence with no geometry under it, the same defect the Comparables
   * screen's "Comps within 0.8 mi" row had one layer up. Now that
   * `compProximity` MEASURES that row, a demo whose comps are unplaced would
   * report "none of the 4 comparables are geolocated" beside a meta claiming a
   * distance, on the one workspace anyone can try. Checked with the engine's
   * own `distanceMiles` against the deal's geocode, not by repeating the
   * seed's trigonometry.
   */
  it('places every demo comparable at the distance its own text claims', async () => {
    const deals = await dealsWithCounts();
    const withComps = deals.filter((d) => d._count.comparables > 0);
    expect(withComps.length, 'the demo has comparables to check').toBeGreaterThan(0);

    for (const d of withComps) {
      const geo = await prisma.openDataCache.findFirst({
        where: { key: `geocode:${(d.postcode ?? '').replace(/\s+/g, '').toUpperCase()}` },
      });
      expect(geo, `${d.name} has a cached geocode`).toBeTruthy();
      const site = JSON.parse(geo!.payload) as { latitude: number; longitude: number };
      const comps = await prisma.comparable.findMany({ where: { dealId: d.id }, orderBy: { id: 'asc' } });

      for (const c of comps) {
        expect(c.lat, `${d.name} / ${c.address}: no latitude`).not.toBeNull();
        expect(c.lng, `${d.name} / ${c.address}: no longitude`).not.toBeNull();
        const claimed = Number(/·\s([\d.]+)\smi\s·/.exec(c.meta)?.[1]);
        expect(Number.isFinite(claimed), `${c.address}: meta states no distance — ${c.meta}`).toBe(true);
        const actual = distanceMiles(
          { lat: site.latitude, lng: site.longitude },
          { lat: c.lat!, lng: c.lng! },
        );
        /**
         * A tenth of a mile. The geocode is the POSTCODE centroid and the
         * offset is taken from the spec's own coordinate, so the two differ by
         * however far the spec sits from its postcode's centre — which is the
         * honest tolerance, not a slack one.
         */
        expect(actual, `${d.name} / ${c.address}: text says ${claimed} mi`).toBeCloseTo(claimed, 1);
      }
    }
  });

  /** A sweep over an empty list passes in silence. This says it seeded what it thinks it did. */
  it('finds the deals it is meant to be checking', async () => {
    const deals = await dealsWithCounts();
    expect(deals.length).toBeGreaterThanOrEqual(11);
    expect(new Set(deals.map((d) => d.stage)).size).toBeGreaterThanOrEqual(6);
    expect(deals.map((d) => d.name)).toContain('Northgate Trade & Industrial Park');
  });
});

/**
 * THE LP BASE ADDS UP. The shares are shares of ONE base and the guard on
 * `investors.create`/`update` does not touch rows a seed writes directly, so the
 * one workspace anyone can try needs its own case — the argument this file already
 * makes about a demo full of shells, applied to a demo that does not add up.
 *
 * Measured before the fix: 100 + 55 + 18 = 173%, and since every investor holds the
 * same holdings on the 100% basis, Harbour Reach's pool of £4,700,000 was handed out
 * as £8,131,000. `investor@demo.co.uk` reads one of those portals.
 */
describe('the demo LP base', () => {
  it('hands out exactly the pooled commitment, and no more', async () => {
    const invs = await prisma.investor.findMany({ where: { orgId } });
    expect(invs.length).toBeGreaterThan(1);
    expect(allocation(invs.map((i) => i.sharePct))).toEqual({ allocatedPct: 100, unallocatedPct: 0, overAllocated: false });

    // and the money, measured the way the defect was found: per deal, the sum of
    // what every LP is told against the pooled figure they are shares of
    const deals = await prisma.deal.findMany({
      where: { orgId, holdings: { some: {} } },
      include: { holdings: { include: { investor: true } } },
      orderBy: { id: 'asc' },
    });
    expect(deals.length).toBeGreaterThan(0);
    for (const d of deals) {
      for (const field of ['committed', 'called', 'distributed'] as const) {
        const pool = Number(d.holdings[0][field]);
        const told = d.holdings.reduce((a, h) => a + Number(h[field]) * (h.investor.sharePct / 100), 0);
        expect({ deal: d.name, field, told: Math.round(told) }).toEqual({ deal: d.name, field, told: pool });
      }
    }
  });
});
