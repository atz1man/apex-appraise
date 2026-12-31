import { beforeAll, describe, expect, it } from 'vitest';
import { anonymous, prisma, resetDatabase } from './harness.js';
import { DEMO_ACCOUNTS } from '../src/routers/auth.js';
import { demoLoginsPublished } from '../src/demo-mode.js';

/**
 * The login page offers a demo login only where that login exists.
 *
 * `prisma/seed.ts` refuses to create the demo accounts in production unless
 * asked out loud, because a live system once shipped with three known
 * passwords reachable from the internet. The login page undid half of that:
 * it listed the three accounts under "password 'demo'" and arrived with the
 * demo founder's email and that password already typed, on every deployment.
 * The offer followed the accounts after that fix — and the accounts are not a
 * deployment's decision. `docs/SAAS-RELEASE.md` records it as an open customer
 * item: "Disabling seed flags does not remove existing demo accounts." So a
 * production workspace restored from a demo, migrated out of one, or seeded
 * before it went live still holds the three rows, and the sign-in page went on
 * publishing `arthur@apexappraise.co.uk` with its password in plain text to
 * every visitor on the customer path — measured on 31 December against a
 * production environment holding the seeded rows: all three offered.
 *
 * The offer now follows the DEPLOYMENT, and the accounts still bound it.
 */
beforeAll(() => {
  resetDatabase();
});

/** the repo's own convention for driving a decision that reads process.env (demo-mode.test.ts) */
const withEnv = async (env: Record<string, string | undefined>, run: () => Promise<void>) => {
  const before = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
  Object.entries(env).forEach(([k, v]) => (v === undefined ? delete process.env[k] : (process.env[k] = v)));
  try {
    await run();
  } finally {
    Object.entries(before).forEach(([k, v]) => (v === undefined ? delete process.env[k] : (process.env[k] = v)));
  }
};

/**
 * Every demo row present. Idempotent rather than a wipe: `resetDatabase` removes
 * the SQLite file and re-pushes the schema, which the open client in this process
 * does not survive, so it belongs in `beforeAll` and nowhere else.
 */
const seedDemoRows = async () => {
  const org = await prisma.organisation.findFirstOrThrow();
  for (const a of DEMO_ACCOUNTS) {
    await prisma.user.upsert({
      where: { email: a.email },
      update: {},
      create: { orgId: org.id, email: a.email, password: 'x', name: a.email, initials: 'DD', role: 'ADMIN', principalType: 'internal' },
    });
  }
  return org;
};

describe('auth.demoAccounts', () => {
  it('offers nothing on a workspace the seed never touched', async () => {
    expect(await anonymous().auth.demoAccounts()).toEqual([]);
  });

  it('offers exactly the demo logins that exist, in the order the page lists them', async () => {
    const org = await prisma.organisation.create({ data: { name: 'Demo Developments', plan: 'TRIAL' } });
    const mk = (email: string, type: string) =>
      prisma.user.create({ data: { orgId: org.id, email, password: 'x', name: email, initials: 'DD', role: 'VIEWER', principalType: type } });
    await mk(DEMO_ACCOUNTS[2].email, 'buyer');
    let offered = await anonymous().auth.demoAccounts();
    expect(offered.map((a) => a.email)).toEqual([DEMO_ACCOUNTS[2].email]);

    await mk(DEMO_ACCOUNTS[0].email, 'internal');
    offered = await anonymous().auth.demoAccounts();
    expect(offered.map((a) => a.email)).toEqual([DEMO_ACCOUNTS[0].email, DEMO_ACCOUNTS[2].email]);
    // the page needs a label and a line for each, and never a password
    for (const a of offered) {
      expect(a.label).toBeTruthy();
      expect(a.blurb).toBeTruthy();
      expect(JSON.stringify(a)).not.toMatch(/password|demo"/i);
    }
  });

  it('is not a way to ask whether any other address has an account', async () => {
    await prisma.user.create({
      data: { orgId: (await prisma.organisation.findFirstOrThrow()).id, email: 'someone@real-firm.co.uk', password: 'x', name: 'S', initials: 'SS', role: 'ADMIN', principalType: 'internal' },
    });
    const offered = await anonymous().auth.demoAccounts();
    expect(offered.map((a) => a.email)).not.toContain('someone@real-firm.co.uk');
  });
});

describe('the production customer path', () => {
  /**
   * The condition is the seed's own, so the accounts and the offer of them
   * cannot drift apart. A gate on `DEMO_MODE` would have been a DIFFERENT
   * switch from the one that creates the rows: a demo instance brought up with
   * SEED_DEMO=1 and no DEMO_MODE has the accounts and would have been refused
   * its own sign-in, which is the half this kind of fix usually breaks.
   */
  it('is the same decision the seed takes, not a second one', () => {
    const cases: Array<[Record<string, string | undefined>, boolean]> = [
      [{ NODE_ENV: 'production', SEED_DEMO: undefined }, false],
      [{ NODE_ENV: 'production', SEED_DEMO: '1' }, true],
      [{ NODE_ENV: 'production', SEED_DEMO: '0' }, false],
      [{ NODE_ENV: 'test', SEED_DEMO: undefined }, true],
      [{ NODE_ENV: 'development', SEED_DEMO: undefined }, true],
    ];
    for (const [env, expected] of cases) {
      const before = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
      Object.entries(env).forEach(([k, v]) => (v === undefined ? delete process.env[k] : (process.env[k] = v)));
      try {
        expect({ env, published: demoLoginsPublished() }).toEqual({ env, published: expected });
      } finally {
        Object.entries(before).forEach(([k, v]) => (v === undefined ? delete process.env[k] : (process.env[k] = v)));
      }
    }
  });

  it('offers nothing in production though the workspace holds every demo row', async () => {
    await seedDemoRows();
    // the rows really are there, or this case passes for the wrong reason
    expect(await prisma.user.count({ where: { email: { in: DEMO_ACCOUNTS.map((a) => a.email) } } })).toBe(3);
    await withEnv({ NODE_ENV: 'production', SEED_DEMO: undefined }, async () => {
      expect(await anonymous().auth.demoAccounts()).toEqual([]);
    });
  });

  it('still offers them on a demo instance, which is what SEED_DEMO asked for', async () => {
    await withEnv({ NODE_ENV: 'production', SEED_DEMO: '1' }, async () => {
      const offered = await anonymous().auth.demoAccounts();
      expect(offered.map((a) => a.email)).toEqual(DEMO_ACCOUNTS.map((a) => a.email));
    });
  });

  it('still refuses a demo login the demo instance does not have', async () => {
    await prisma.user.delete({ where: { email: DEMO_ACCOUNTS[1].email } });
    await withEnv({ NODE_ENV: 'production', SEED_DEMO: '1' }, async () => {
      const offered = await anonymous().auth.demoAccounts();
      expect(offered.map((a) => a.email)).toEqual([DEMO_ACCOUNTS[0].email, DEMO_ACCOUNTS[2].email]);
    });
  });

  /**
   * The page has no second source for any of this: the panel that prints
   * "password demo", the three buttons that fill the fields, and the
   * blank-submit that signs in as `offered[0]` are all rendered off this one
   * answer (`routes/Login.tsx`). An empty answer closes all three, which is why
   * the fix is one procedure and the browser needs no change.
   */
  it('never names a password, whatever it offers', async () => {
    await withEnv({ NODE_ENV: 'production', SEED_DEMO: '1' }, async () => {
      expect(JSON.stringify(await anonymous().auth.demoAccounts())).not.toMatch(/password/i);
    });
  });
});
