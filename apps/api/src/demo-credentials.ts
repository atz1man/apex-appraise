import type { PrismaClient } from '@prisma/client';
import { verifyPassword } from './auth/password.js';

/**
 * Does any account on THIS deployment accept the password printed in this repository?
 *
 * `release:check` refuses the demo FLAGS — `SEED_DEMO`, `DEMO_MODE`, `RESET_TOKEN` —
 * and that is a statement about what the deployment will CREATE from now on.
 * `docs/SAAS-RELEASE.md` records the gap it leaves as an open customer item, in its
 * own words: "Disabling seed flags does not remove existing demo accounts." So an
 * operator could clear every flag, run the one tool this product gives them for
 * deciding whether they are ready, read "Configuration checks passed", and still be
 * serving six admin-capable logins whose password is in the README of a PUBLIC
 * repository. A check that asserts a protection it does not verify is worse than no
 * check, because the person reading it stops looking — the same argument
 * `security-headers` records about two files claiming headers nothing enforced.
 *
 * KEYED ON THE PASSWORD, NOT THE ADDRESS, and that is the whole design:
 *
 *   - An address list goes stale the day the seed gains a seventh login, and a
 *     detector that silently stops matching is worse than none. `demo-seed.ts`
 *     already grew from three to six without anything noticing.
 *   - It catches a RENAMED demo account. Somebody told to "deal with the demo
 *     logins" who changes arthur@apexappraise.co.uk to ops@theirfirm.co.uk has
 *     moved the problem, not removed it; the credential is what is published.
 *   - It catches an account a person set to `demo` BY HAND, which no seed-derived
 *     list could, and in a firm about to trial the product that is a likely shape.
 *
 * Every account is examined, never a sample: a sampled pass reports success for a
 * question it never asked. scrypt costs ~32ms per account (measured), so this is
 * seconds for a pre-launch workspace and minutes for a large one — the caller says
 * so rather than trading the claim for speed. The legacy sha256 form early seeds
 * wrote is covered, because `verifyPassword` accepts both and an old row is exactly
 * the row most likely to have been forgotten.
 *
 * NOT what this asks: whether any other password is weak. It asks one question —
 * the one credential this repository publishes — and a clean answer is not a
 * statement about password strength in general.
 */
export const PUBLISHED_DEMO_PASSWORD = 'demo';

export interface DemoCredentialScan {
  /** how many accounts were examined, so a clean result is a claim about a known number */
  examined: number;
  /** the addresses that accept the published password, in a stable order */
  accepting: string[];
}

export async function scanForDemoCredentials(
  db: Pick<PrismaClient, 'user'>,
  password = PUBLISHED_DEMO_PASSWORD,
): Promise<DemoCredentialScan> {
  const users = await db.user.findMany({
    select: { email: true, password: true },
    orderBy: [{ email: 'asc' }],
  });
  const accepting: string[] = [];
  for (const user of users) {
    /**
     * An SSO-created account carries no password. This guard is DEFENSIVE, not
     * load-bearing, and the mutant that proves it is recorded rather than
     * contrived against: removing it passes all six tests, because
     * `verifyPassword` falls to its legacy branch and compares sha256('demo')
     * with the empty string, which is false. It stays for the next hash format,
     * where an empty stored value might not be so safely wrong — but nothing
     * here asserts it, and a test written to make it look covered would read as
     * coverage.
     */
    if (!user.password) continue;
    if (verifyPassword(password, user.password)) accepting.push(user.email);
  }
  return { examined: users.length, accepting };
}

/** The release-check sentence, or none. Names the addresses, never the password. */
export function demoCredentialIssues(scan: DemoCredentialScan): string[] {
  if (!scan.accepting.length) return [];
  return [
    `${scan.accepting.length} account(s) accept the demo password published in this repository and must be removed ` +
      `or have their passwords changed before a customer uses this deployment: ${scan.accepting.join(', ')}`,
  ];
}

/**
 * Open the customer database, scan it, and report. This lives HERE rather than in
 * `infra/check-release.ts` because `@prisma/client` is a dependency of apps/api and
 * not of the repository root: a dynamic import from `infra/` resolves against a
 * directory with no node_modules and fails with ERR_MODULE_NOT_FOUND. Measured by
 * running `pnpm release:check`, not by reading — the same shape `agent-docs` found
 * in the MCP README, where the documented root command failed because `tsx` was the
 * package's own dev dependency.
 *
 * A connection failure is an ISSUE, never a pass. A check exists to be believed, and
 * reporting "could not look" as silence is this repository's own recorded defect
 * (`lib/load-failure.ts`) turned on its own tooling. The transport error is never
 * printed: it carries the connection string.
 */
export async function scanDatabaseForDemoCredentials(databaseUrl: string | undefined): Promise<string[]> {
  if (!databaseUrl?.trim()) return [];
  const { PrismaClient } = await import('@prisma/client');
  const db = new PrismaClient({ datasources: { db: { url: databaseUrl } } });
  try {
    const scan = await scanForDemoCredentials(db);
    const issues = demoCredentialIssues(scan);
    if (!issues.length) console.log(`Examined ${scan.examined} account(s); none accept the published demo password.`);
    return issues;
  } catch {
    return ['The customer database could not be read, so the demo-account check did not run'];
  } finally {
    await db.$disconnect().catch(() => {});
  }
}
