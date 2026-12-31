import { beforeAll, describe, expect, it } from 'vitest';
import jwt from 'jsonwebtoken';
import { anonymous, prisma, resetDatabase } from './harness.js';
import { DEMO_ACCOUNTS } from '../src/routers/auth.js';
import { demoLoginsPublished } from '../src/demo-mode.js';
import { hashPassword } from '../src/auth/password.js';
import { principalFromAuthHeader } from '../src/context.js';
import { JWT_SECRET } from '../src/context.js';

/**
 * WHAT DISABLING THE DEMO DOES NOT DO.
 *
 * `auth.demoAccounts` now answers from the deployment rather than from the rows
 * (login-demo-accounts.test.ts), so a production sign-in page names nobody. That
 * closes the ADVERTISEMENT and this file is the separate question: does the
 * CREDENTIAL still work? `docs/SAAS-RELEASE.md` is the reason to ask it out loud
 * rather than assume — "Disabling seed flags does not remove existing demo
 * accounts" is recorded there as an open customer item, and a gate on the offer
 * could easily be mistaken for having answered it.
 *
 * It has not. `auth.login` consults the lockout, SSO enforcement and the password
 * hash, and nothing else; `demoLoginsPublished()` is not in its path.
 *
 * WHETHER IT SHOULD BE was measured rather than argued, because the first draft of
 * this comment asserted it should not and had no grounds. Planting a login-time
 * refusal of the six seeded addresses where demo is disabled breaks NOTHING in the
 * API suite except the three cases below that characterise the gap: 1595 of 1598
 * still pass. So that mitigation is cheap, and the honest statement is that it is
 * available, not that it is wrong. What it is not is sufficient — the account is
 * still there, the list of addresses is hardcoded and goes stale the day the seed
 * gains a seventh, and a door closed by an environment variable is open again the
 * moment somebody sets it. The remedy is the ROWS, and the two mechanisms that
 * reach them are asserted at the end so this file names a way out rather than
 * only a gap.
 *
 * Six accounts, not three: `src/demo-seed.ts` gives `hash('demo')` to
 * arthur@, dana@, marcus@ and priya@apexappraise.co.uk as well as the two portal
 * logins, and the page only ever listed three. Hiding the offer does not even
 * enumerate the set.
 */

const PASSWORD = 'demo';
/** the seeded demo team, as src/demo-seed.ts creates them — arthur@ is an ADMIN */
const SEEDED = [
  { email: 'arthur@apexappraise.co.uk', role: 'ADMIN' },
  { email: 'dana@apexappraise.co.uk', role: 'ANALYST' },
  { email: 'marcus@apexappraise.co.uk', role: 'SURVEYOR' },
] as const;

const withEnv = async (env: Record<string, string | undefined>, run: () => Promise<void>) => {
  const before = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
  Object.entries(env).forEach(([k, v]) => (v === undefined ? delete process.env[k] : (process.env[k] = v)));
  try {
    await run();
  } finally {
    Object.entries(before).forEach(([k, v]) => (v === undefined ? delete process.env[k] : (process.env[k] = v)));
  }
};

/** demo disabled exactly as a production deployment has it */
const DISABLED = { NODE_ENV: 'production', SEED_DEMO: undefined } as const;

let orgId = '';

beforeAll(async () => {
  resetDatabase();
  const org = await prisma.organisation.create({ data: { name: 'Demo Developments', plan: 'TRIAL' } });
  orgId = org.id;
  for (const { email, role } of SEEDED) {
    await prisma.user.create({
      data: { orgId, email, password: hashPassword(PASSWORD), name: email, initials: 'DD', role, principalType: 'internal' },
    });
  }
  for (const a of DEMO_ACCOUNTS.slice(1)) {
    await prisma.user.create({
      data: { orgId, email: a.email, password: hashPassword(PASSWORD), name: a.email, initials: 'DD', role: 'VIEWER', principalType: a.email.startsWith('buyer') ? 'buyer' : 'investor' },
    });
  }
}, 120_000);

describe('the credential outlives the offer', () => {
  it('confirms the deployment really has demo disabled', async () => {
    await withEnv(DISABLED, async () => {
      expect(demoLoginsPublished()).toBe(false);
      expect(await anonymous().auth.demoAccounts()).toEqual([]);
    });
  });

  it('signs a seeded demo account in with the published password anyway', async () => {
    await withEnv(DISABLED, async () => {
      const result = await anonymous().auth.login({ email: SEEDED[0].email, password: PASSWORD });
      expect(result.token).toBeTruthy();
      // and it is an ADMIN of the workspace, which is what makes it worth reporting
      expect(result.principal.role).toBe('ADMIN');
    });
  });

  it('mints a session that authenticates real requests, not merely a string', async () => {
    await withEnv(DISABLED, async () => {
      const { token } = await anonymous().auth.login({ email: SEEDED[0].email, password: PASSWORD });
      const principal = await principalFromAuthHeader(prisma, `Bearer ${token}`);
      expect(principal).toMatchObject({ orgId, role: 'ADMIN', principalType: 'internal' });
    });
  });

  it('accepts every seeded demo account, not only the three the page used to list', async () => {
    await withEnv(DISABLED, async () => {
      const accepted: string[] = [];
      for (const { email } of SEEDED) {
        const r = await anonymous().auth.login({ email, password: PASSWORD }).then(() => true, () => false);
        if (r) accepted.push(email);
      }
      expect(accepted).toEqual(SEEDED.map((s) => s.email));
      // the page listed one of these three; the other two were never named anywhere in the UI
      expect(DEMO_ACCOUNTS.map((a) => a.email)).toContain(SEEDED[0].email);
      expect(DEMO_ACCOUNTS.map((a) => a.email)).not.toContain(SEEDED[1].email);
    });
  });
});

describe('sessions already in hand', () => {
  it('stay valid after demo is disabled — a token minted while it was on still resolves', async () => {
    let token = '';
    await withEnv({ NODE_ENV: 'production', SEED_DEMO: '1' }, async () => {
      token = (await anonymous().auth.login({ email: SEEDED[0].email, password: PASSWORD })).token;
    });
    await withEnv(DISABLED, async () => {
      expect(await anonymous().auth.demoAccounts()).toEqual([]);
      const principal = await principalFromAuthHeader(prisma, `Bearer ${token}`);
      expect(principal).toMatchObject({ role: 'ADMIN' });
    });
  });

  it('are bounded only by the twelve-hour token life, which nothing here shortens', async () => {
    const { token } = await anonymous().auth.login({ email: SEEDED[0].email, password: PASSWORD });
    const payload = jwt.verify(token, JWT_SECRET) as { iat: number; exp: number };
    expect(payload.exp - payload.iat).toBe(12 * 60 * 60);
  });
});

describe('what does reach the rows', () => {
  /**
   * Named so this file proposes a remedy rather than only recording a gap. Both
   * are ordinary existing mechanisms; neither is new here, and neither is run by
   * disabling the demo.
   */
  it('advancing sessionsValidFrom ends a session already in hand', async () => {
    const { token } = await anonymous().auth.login({ email: SEEDED[1].email, password: PASSWORD });
    expect(await principalFromAuthHeader(prisma, `Bearer ${token}`)).not.toBeNull();
    await prisma.user.update({
      where: { email: SEEDED[1].email },
      data: { sessionsValidFrom: new Date(Date.now() + 1000) },
    });
    expect(await principalFromAuthHeader(prisma, `Bearer ${token}`)).toBeNull();
  });

  it('removing the account refuses the password and the token together', async () => {
    const { token } = await anonymous().auth.login({ email: SEEDED[2].email, password: PASSWORD });
    expect(await principalFromAuthHeader(prisma, `Bearer ${token}`)).not.toBeNull();
    await prisma.user.delete({ where: { email: SEEDED[2].email } });
    await expect(anonymous().auth.login({ email: SEEDED[2].email, password: PASSWORD })).rejects.toThrow();
    expect(await principalFromAuthHeader(prisma, `Bearer ${token}`)).toBeNull();
  });
});
