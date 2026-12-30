import type { PrismaClient } from '@prisma/client';

import { toPence } from './mappers';

/**
 * The deal card's headline figures, which are the CURRENT appraisal's.
 *
 * The pipeline board, the Hub and the deal card all read these columns rather
 * than running the engine, so anything that changes which version is current
 * has to write them. `save` did. `restore` did not — so restoring a prudent
 * appraisal to undo an optimistic one left the whole firm's pipeline showing
 * the version that had just been replaced, until somebody happened to save
 * again. Measured: current appraisal GDV £3,150,000, deal card £4,500,000, and
 * `deals.exposure` — which recomputes from the appraisal row — disagreeing with
 * the board about the same deal.
 *
 * One function, because a rule written in two places is one place away from
 * being written in one — and it is in a module of its own because the SEEDS are
 * the third site and must not import a tRPC router to reach it. Measured on 30
 * December, before they did: five of the eleven demo deals carried a headline
 * their own appraisal does not produce, because `demo-seed.ts` types the GDV,
 * profit, return on cost and equity by hand and `demo-seed-depth.ts` then
 * derives the accommodation to approximate the typed GDV, which rounds. Return
 * on cost read 18.0% against the engine's 22.0% on Kingsway Retail Units, 20.0%
 * against 25.0% on Elm Grove and 21.0% against 25.0% on Clovelly Road — and
 * Kingsway's VIABILITY CHIP read CAUTION where the engine's figures make it
 * PROCEED, which is a different commercial recommendation on the first filter
 * anybody applies to a pipeline, on the one workspace a prospect can try.
 */
export async function syncDealHeadline(prisma: Pick<PrismaClient, 'deal'> | any, dealId: string, result: { gdv: number; profit: number; poc: number; equity: number }) {
  await prisma.deal.update({
    where: { id: dealId },
    data: {
      gdv: toPence(result.gdv),
      forecastProfit: toPence(result.profit),
      roc: result.poc,
      equityRequired: toPence(result.equity),
      viability: result.poc >= 0.17 ? 'PROCEED' : result.poc >= 0.1 ? 'CAUTION' : 'DECLINE',
    },
  });
}
