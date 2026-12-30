import { beforeAll, describe, expect, it } from 'vitest';
import { anonymous, callerFor, makeTenant, prisma, resetDatabase, type Tenant } from './harness.js';

/**
 * Enforcing single sign-on is a one-way door, so it cannot be opened onto a
 * connection nobody has walked through.
 *
 * `enforced` makes `auth.login` refuse EVERY password in the workspace, and
 * `requestPasswordReset` deliberately issues no token to a firm that does not
 * use passwords. Turning it back off needs `org.saveSso` or `org.deleteSso`,
 * both `adminProcedure` — reachable only by an admin who can sign IN, which by
 * then means only through the identity provider. So a wrong issuer, a wrong
 * client id, or an IdP that is simply down locked a firm out of its own
 * workspace permanently, and nothing stopped an administrator from arriving
 * there in a single save on a configuration that had never been tested.
 *
 * `a9cbb50` found the lockout and answered it with the optimistic stamp, which
 * stops a SECOND admin restoring the switch. It does not stop a first admin
 * setting it.
 *
 * The precondition is `lastLoginAt`, stamped by the SSO callback the moment a
 * sign-in resolves to a user. It is exactly "has this ever worked", it already
 * existed, and the settings panel already displayed it.
 */

let T: Tenant;
const admin = () => callerFor({ ...T.principal, role: 'ADMIN' });

const CONFIG = {
  issuer: 'https://login.microsoftonline.com/contoso/v2.0',
  clientId: 'client-abc',
  clientSecret: 'secret-abc',
  domains: ['contoso.example'],
  defaultRole: 'ANALYST' as const,
};

const stored = () => prisma.ssoConnection.findUniqueOrThrow({ where: { orgId: T.orgId } });

beforeAll(async () => {
  resetDatabase();
  T = await makeTenant('SsoEnforce');
}, 120_000);

describe('a connection nobody has signed in through', () => {
  it('refuses to be enforced, and says what to do first', async () => {
    await expect(
      admin().org.saveSso({ ...CONFIG, enforced: true } as never),
    ).rejects.toThrow(/sign in with single sign-on once before enforcing/i);
  });

  it('did not half-save the configuration on the way to refusing', async () => {
    expect(await prisma.ssoConnection.count({ where: { orgId: T.orgId } })).toBe(0);
  });

  it('saves perfectly well unenforced', async () => {
    await admin().org.saveSso({ ...CONFIG, enforced: false } as never);
    const c = await stored();
    expect(c.enforced).toBe(false);
    expect(c.lastLoginAt).toBeNull();
  });

  it('still refuses enforcement on the second attempt, with the config now stored', async () => {
    const c = await stored();
    await expect(
      admin().org.saveSso({ ...CONFIG, enforced: true, expectedUpdatedAt: c.updatedAt } as never),
    ).rejects.toThrow(/sign in with single sign-on once before enforcing/i);
    expect((await stored()).enforced, 'enforcement was stored despite the refusal').toBe(false);
  });
});

describe('once a sign-in has proven the connection', () => {
  beforeAll(async () => {
    // what auth.ssoCallback stamps the moment a sign-in resolves to a user
    await prisma.ssoConnection.update({ where: { orgId: T.orgId }, data: { lastLoginAt: new Date() } });
  });

  it('lets it be enforced', async () => {
    const c = await stored();
    await admin().org.saveSso({ ...CONFIG, enforced: true, expectedUpdatedAt: c.updatedAt } as never);
    expect((await stored()).enforced).toBe(true);
  });

  /** And the control itself still works — this guards the door, it does not widen it. */
  it('refuses every password in the workspace once enforced', async () => {
    const user = await prisma.user.findUniqueOrThrow({ where: { id: T.userId } });
    await expect(
      anonymous().auth.login({ email: user.email, password: 'whatever' } as never),
    ).rejects.toThrow(/single sign-on/i);
  });

  /**
   * An unrelated edit on an ALREADY enforced connection keeps its setting.
   * Refusing a domain change because of a condition the firm is already living
   * in helps nobody — and the guard is on the transition, not the state.
   */
  it('lets an enforced connection be edited without turning enforcement off', async () => {
    // clear the proof FIRST, then read the stamp: `updatedAt` is @updatedAt, so
    // writing lastLoginAt after reading it makes the stamp stale and the save
    // fails on the concurrency guard rather than on what this test is about
    await prisma.ssoConnection.update({ where: { orgId: T.orgId }, data: { lastLoginAt: null } });
    const c = await stored();
    await admin().org.saveSso({
      ...CONFIG,
      domains: ['contoso.example', 'contoso-group.example'],
      enforced: true,
      expectedUpdatedAt: c.updatedAt,
    } as never);
    const after = await stored();
    expect(after.enforced).toBe(true);
    expect(after.domains).toContain('contoso-group.example');
  });
});

/**
 * The proof belongs to the CREDENTIALS, not to the workspace.
 *
 * `lastLoginAt` is read off the stored row, and the stored row's proof was
 * earned by the issuer, client id and secret that were stored at the time. The
 * guard above asks "has this workspace ever signed in", which is the same
 * question only until somebody edits those three fields.
 *
 * Measured on the code before this: an enforced connection whose issuer was
 * swapped to a different provider and whose client id was replaced with a typo
 * kept `enforced: true` and kept its `lastLoginAt` of the month before. The
 * settings panel — the one screen a locked-out firm looks at — therefore read
 * "last sign-in 4 November" beside credentials nobody had ever signed in
 * through, while every password in the workspace was refused. The firm's only
 * remaining way in was the printed break-glass sheet, and nothing on screen
 * said so.
 */
describe('credentials are edited on an enforced connection', () => {
  beforeAll(async () => {
    // a proven, enforced connection: the state a firm migrating providers is in
    await prisma.ssoConnection.update({
      where: { orgId: T.orgId },
      data: { lastLoginAt: new Date('2026-11-04T00:00:00Z'), enforced: true },
    });
  });

  it('refuses the issuer change, and names the way round', async () => {
    const c = await stored();
    await expect(
      admin().org.saveSso({
        ...CONFIG,
        issuer: 'https://login.example-new-idp.com/tenant/v2.0',
        enforced: true,
        expectedUpdatedAt: c.updatedAt,
      } as never),
    ).rejects.toThrow(/turn off "require single sign-on" before changing/i);
  });

  it('refuses a client id change the same way', async () => {
    const c = await stored();
    await expect(
      admin().org.saveSso({ ...CONFIG, clientId: 'client-TYPO', enforced: true, expectedUpdatedAt: c.updatedAt } as never),
    ).rejects.toThrow(/turn off "require single sign-on" before changing/i);
  });

  it('refuses a secret change the same way', async () => {
    const c = await stored();
    await expect(
      admin().org.saveSso({ ...CONFIG, clientSecret: 'rotated-secret', enforced: true, expectedUpdatedAt: c.updatedAt } as never),
    ).rejects.toThrow(/turn off "require single sign-on" before changing/i);
  });

  it('stored none of it — the live connection is untouched', async () => {
    const c = await stored();
    expect(c.issuer).toBe(CONFIG.issuer);
    expect(c.clientId).toBe(CONFIG.clientId);
    expect(c.enforced).toBe(true);
    expect(c.lastLoginAt).not.toBeNull();
  });

  /**
   * Re-pasting the SAME secret is not a change.
   *
   * The secret is optional on input precisely so an admin editing domains does
   * not have to paste it again — but a panel that does send it back must not be
   * told it is migrating providers. Compared OPENED, because `seal` is nonced
   * and two seals of one value differ.
   */
  it('lets an unrelated edit through even when the same secret is re-sent', async () => {
    const c = await stored();
    await admin().org.saveSso({
      ...CONFIG,
      clientSecret: CONFIG.clientSecret,
      domains: ['contoso.example', 'contoso-eu.example'],
      enforced: true,
      expectedUpdatedAt: c.updatedAt,
    } as never);
    const after = await stored();
    expect(after.enforced).toBe(true);
    expect(after.domains).toContain('contoso-eu.example');
    expect(after.lastLoginAt, 'an unrelated edit threw the proof away').not.toBeNull();
  });
});

/** The migration path the refusal names, walked end to end. */
describe('standing enforcement down to change providers', () => {
  const NEW = {
    ...CONFIG,
    issuer: 'https://login.example-new-idp.com/tenant/v2.0',
    clientId: 'client-new',
    clientSecret: 'secret-new',
  };

  it('accepts the new credentials once enforcement is off, and drops the stale proof', async () => {
    let c = await stored();
    await admin().org.saveSso({ ...CONFIG, enforced: false, expectedUpdatedAt: c.updatedAt } as never);
    c = await stored();
    await admin().org.saveSso({ ...NEW, enforced: false, expectedUpdatedAt: c.updatedAt } as never);
    const after = await stored();
    expect(after.issuer).toBe(NEW.issuer);
    expect(after.clientId).toBe(NEW.clientId);
    expect(after.lastLoginAt, "the old provider's sign-in still stood as proof").toBeNull();
  });

  it('refuses to be enforced on the new details before anybody has signed in', async () => {
    const c = await stored();
    await expect(
      admin().org.saveSso({ ...NEW, enforced: true, expectedUpdatedAt: c.updatedAt } as never),
    ).rejects.toThrow(/sign in with single sign-on once before enforcing/i);
    expect((await stored()).enforced).toBe(false);
  });

  it('enforces once a sign-in through the new provider has stamped it', async () => {
    await prisma.ssoConnection.update({ where: { orgId: T.orgId }, data: { lastLoginAt: new Date() } });
    const c = await stored();
    await admin().org.saveSso({ ...NEW, clientSecret: undefined, enforced: true, expectedUpdatedAt: c.updatedAt } as never);
    expect((await stored()).enforced).toBe(true);
  });

  /**
   * And the printed sheet in the drawer survives the migration: unused codes
   * are kept rather than reminted, so the admin who stood enforcement down is
   * not left with a sheet that stopped working while they were doing it.
   */
  it('keeps the break-glass codes across the whole migration', async () => {
    expect(await prisma.ssoRecoveryCode.count({ where: { orgId: T.orgId, usedAt: null } })).toBeGreaterThan(0);
  });
});

/**
 * The case the old guard passed VACUOUSLY, and the reason the proof had to
 * become per-configuration rather than per-workspace.
 *
 * Unenforced, a proof on the row from the provider the firm used to use, and
 * one save that swaps the credentials AND sets enforcement. The old condition
 * was `input.enforced && !existing.enforced && !existing.lastLoginAt`: the row
 * had a `lastLoginAt`, so it did not fire, and the door opened onto credentials
 * nobody had ever tested — in a single click, which is exactly what the guard
 * was written to make impossible.
 */
describe('enforcing in the same save that changes the credentials', () => {
  beforeAll(async () => {
    await prisma.ssoConnection.update({
      where: { orgId: T.orgId },
      // unenforced, but carrying the proof earned by the provider now stored
      data: { enforced: false, lastLoginAt: new Date('2026-11-04T00:00:00Z') },
    });
  });

  it('is refused, because the proof does not transfer to the new details', async () => {
    const c = await stored();
    await expect(
      admin().org.saveSso({
        ...CONFIG,
        issuer: 'https://login.third-idp.example/tenant/v2.0',
        clientId: 'client-third',
        clientSecret: 'secret-third',
        enforced: true,
        expectedUpdatedAt: c.updatedAt,
      } as never),
    ).rejects.toThrow(/have not been proven yet/i);
  });

  it('stored none of it, proof included', async () => {
    const c = await stored();
    expect(c.enforced).toBe(false);
    expect(c.issuer).not.toContain('third-idp');
    expect(c.lastLoginAt).not.toBeNull();
  });

  /** Enforcing WITHOUT touching the credentials is still fine on that same row. */
  it('still lets the proven credentials be enforced on their own', async () => {
    const c = await stored();
    await admin().org.saveSso({
      issuer: c.issuer,
      clientId: c.clientId,
      domains: c.domains.split(','),
      defaultRole: 'ANALYST',
      enforced: true,
      expectedUpdatedAt: c.updatedAt,
    } as never);
    expect((await stored()).enforced).toBe(true);
  });
});
