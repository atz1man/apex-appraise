import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { prisma, resetDatabase } from './harness.js';
import { hashPassword } from '../src/auth/password.js';
import { PUBLISHED_DEMO_PASSWORD, demoCredentialIssues, scanForDemoCredentials } from '../src/demo-credentials.js';

/**
 * `release:check` refused the demo FLAGS and never looked at the ACCOUNTS.
 *
 * Clearing `SEED_DEMO` is a statement about what the deployment will CREATE from
 * now on. `docs/SAAS-RELEASE.md` records what that leaves behind as an open
 * customer item — "Disabling seed flags does not remove existing demo accounts" —
 * so an operator could clear every flag, run the one tool this product gives them
 * for deciding whether they are ready, read "Configuration checks passed", and
 * still be serving six admin-capable logins whose password is published in a
 * PUBLIC repository. The check now reads the database as well.
 *
 * The rule keys on the PASSWORD rather than on the address; demo-credentials.ts
 * carries the three reasons, and the renamed-account case below is the one that
 * cannot be had any other way.
 */

let orgId = '';

beforeAll(async () => {
  resetDatabase();
  const org = await prisma.organisation.create({ data: { name: 'Customer Firm', plan: 'GROWTH' } });
  orgId = org.id;
}, 120_000);

const addUser = (email: string, password: string | null, role = 'ADMIN') =>
  prisma.user.create({
    data: { orgId, email, password: password ?? '', name: email, initials: 'XX', role, principalType: 'internal' },
  });

describe('a workspace with no published credential', () => {
  it('passes, and says how many accounts that claim covers', async () => {
    await addUser('owner@customerfirm.co.uk', hashPassword('a-long-real-password'));
    await addUser('analyst@customerfirm.co.uk', hashPassword('another-real-password'), 'ANALYST');
    const scan = await scanForDemoCredentials(prisma);
    expect(scan.accepting).toEqual([]);
    // anti-vacuity: a scan that examined nothing must not read as a clean workspace
    expect(scan.examined).toBe(2);
    expect(demoCredentialIssues(scan)).toEqual([]);
  });
});

describe('a workspace that still holds the demo logins', () => {
  it('names every account that accepts the published password', async () => {
    await addUser('arthur@apexappraise.co.uk', hashPassword(PUBLISHED_DEMO_PASSWORD));
    await addUser('buyer@demo.co.uk', hashPassword(PUBLISHED_DEMO_PASSWORD), 'VIEWER');
    const scan = await scanForDemoCredentials(prisma);
    expect(scan.accepting).toEqual(['arthur@apexappraise.co.uk', 'buyer@demo.co.uk']);
    expect(demoCredentialIssues(scan)).toHaveLength(1);
    expect(demoCredentialIssues(scan)[0]).toContain('arthur@apexappraise.co.uk');
    // the sentence an operator reads must not itself publish the password
    expect(demoCredentialIssues(scan)[0]).not.toContain(`"${PUBLISHED_DEMO_PASSWORD}"`);
  });

  /**
   * THE CASE AN ADDRESS LIST CANNOT HAVE. Somebody told to "deal with the demo
   * logins" who renames one has moved the problem rather than removed it: the
   * credential is what is published, not the name on it.
   */
  it('catches a demo account that has been renamed to look like a real one', async () => {
    await addUser('operations@theirfirm.co.uk', hashPassword(PUBLISHED_DEMO_PASSWORD));
    const scan = await scanForDemoCredentials(prisma);
    expect(scan.accepting).toContain('operations@theirfirm.co.uk');
  });

  /** early seeds wrote a bare sha256 digest, and an old row is the likeliest to be forgotten */
  it('catches the legacy sha256 form those early seeds wrote', async () => {
    const legacy = createHash('sha256').update(PUBLISHED_DEMO_PASSWORD).digest('hex');
    await addUser('legacy@apexappraise.co.uk', legacy);
    const scan = await scanForDemoCredentials(prisma);
    expect(scan.accepting).toContain('legacy@apexappraise.co.uk');
  });

  /**
   * NOT a guard this case proves. Removing `if (!user.password) continue` passes
   * all six tests, because `verifyPassword` then compares sha256('demo') with the
   * empty string and is false anyway. The mutant is recorded in the module; this
   * case pins the OUTCOME (an SSO account is never named) and makes no claim
   * about the line that produces it.
   */
  it('skips an account with no password rather than reporting or throwing on it', async () => {
    await addUser('sso-only@theirfirm.co.uk', null);
    const scan = await scanForDemoCredentials(prisma);
    expect(scan.accepting).not.toContain('sso-only@theirfirm.co.uk');
    expect(scan.examined).toBeGreaterThan(5);
  });
});

describe('the seed cannot introduce a second published password this check does not know', () => {
  /**
   * Not an address list — the addresses are free to change. What must not change
   * silently is the PASSWORD the seed publishes, because that is the one thing
   * the scan is keyed on. `demo-seed.ts` already grew from three logins to six
   * without anything noticing; a seventh is fine, a second password is not.
   */
  it('every password demo-seed.ts hashes is the one the scan looks for', () => {
    const src = readFileSync(new URL('../src/demo-seed.ts', import.meta.url), 'utf8');
    const literals = [...src.matchAll(/password:\s*hash\('([^']*)'\)/g)].map((m) => m[1]);
    expect(literals.length).toBeGreaterThan(0);
    expect([...new Set(literals)]).toEqual([PUBLISHED_DEMO_PASSWORD]);
  });
});
