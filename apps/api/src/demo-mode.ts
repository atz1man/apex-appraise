/**
 * May this deployment fabricate a result when the real integration is absent?
 *
 * Several features degrade to something plausible rather than failing: the
 * buyer portal settles a payment with no card processor behind it, and
 * Auto-Appraisal returns a built-in worked example when there is no
 * ANTHROPIC_API_KEY. Both are right for a demo instance and wrong anywhere
 * else, and in both cases the trigger is the ABSENCE of configuration — which
 * is not consent. A firm that has deployed but not yet set up Stripe, or an AI
 * key, is in exactly that state on day one.
 *
 * What makes it dangerous is that the fabrication does not stay where it was
 * shown. A demo settlement writes Payment.status = PAID, which the sales ledger
 * and exposure figures are built from. A sample extraction can be saved into a
 * real appraisal, carrying unit values and citations — "Drawing A-102" — for
 * documents this deal has never had.
 *
 * So in production it takes a decision, the same shape the seed uses for demo
 * accounts (prisma/seed.ts). Outside production it stays on, because a feature
 * that cannot be exercised locally is a feature nobody tests.
 */
export const demoFallbacksAllowed = () =>
  process.env.NODE_ENV !== 'production' || process.env.DEMO_MODE === '1';

/**
 * Does this deployment PUBLISH the demo logins?
 *
 * A separate question from the one above, and it must not be answered by the
 * same flag. `DEMO_MODE` licenses a fabricated FIGURE; this licenses three
 * known passwords reachable from the internet, and the two are set
 * independently — a demo instance brought up with `SEED_DEMO=1` and no
 * `DEMO_MODE` has the accounts and would be refused its own sign-in.
 *
 * So the condition is the seed's own, verbatim: demo logins are published
 * exactly where `prisma/seed.ts` is willing to create them, and that file calls
 * this rather than restating it. A rule written in two places is one edit away
 * from meaning different things in each (`trpc.ts` says it about permissions),
 * and the two halves here are "who may have the accounts" and "who may be told
 * about them" — the second being wider than the first is the whole defect this
 * exists to close.
 *
 * NOT keyed on whether the rows EXIST. That was the previous rule, and the
 * presence of a row is not a deployment's decision any more than the absence of
 * a credential is consent: `docs/SAAS-RELEASE.md` records that "disabling seed
 * flags does not remove existing demo accounts", so a production workspace
 * restored from, migrated out of, or once seeded as a demo still holds them —
 * and the sign-in page then advertised `arthur@apexappraise.co.uk` with its
 * password in plain text, to every visitor, on the customer path.
 */
export const demoLoginsPublished = () =>
  process.env.NODE_ENV !== 'production' || process.env.SEED_DEMO === '1';
