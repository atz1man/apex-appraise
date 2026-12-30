import { describe, expect, it } from 'vitest';
import { enforceDecision, enforceToggleDisabled, type SavedSso, type SsoForm } from './sso-enforce';

/**
 * The proof belongs to the credentials, not to the workspace.
 *
 * `SsoPanel` read `!!sso.lastLoginAt || !!sso.enforced` off saved state alone,
 * so a form carrying a brand-new issuer still showed the switch as available
 * and the reassuring sentence beside it. `org.saveSso` refuses that save now;
 * these are the boundaries of the same rule one step earlier, where it can be
 * read rather than discovered.
 */
const SAVED: NonNullable<SavedSso> = {
  issuer: 'https://login.microsoftonline.com/contoso/v2.0',
  clientId: 'client-abc',
  enforced: false,
  lastLoginAt: '2026-11-04T00:00:00.000Z',
};

const FORM: SsoForm = { issuer: SAVED.issuer, clientId: SAVED.clientId, clientSecret: '' };

describe('a proven connection, untouched', () => {
  it('may be enforced', () => {
    const d = enforceDecision(SAVED, FORM);
    expect(d.canEnforce).toBe(true);
    expect(d.credentialsEdited).toBe(false);
    expect(d.note).toMatch(/needs an admin who can sign in/i);
  });

  it('ignores a trailing slash and surrounding space on the issuer, as the server does', () => {
    expect(enforceDecision(SAVED, { ...FORM, issuer: ` ${SAVED.issuer}/ ` }).canEnforce).toBe(true);
  });

  it('counts enforcement itself as proof, for a row with no stamp', () => {
    expect(enforceDecision({ ...SAVED, lastLoginAt: null, enforced: true }, FORM).canEnforce).toBe(true);
  });
});

describe('a connection nobody has signed in through', () => {
  it('may not be enforced, and says to sign in first', () => {
    const d = enforceDecision({ ...SAVED, lastLoginAt: null }, FORM);
    expect(d.canEnforce).toBe(false);
    expect(d.note).toMatch(/sign in with it once first/i);
  });

  it('is the state of a workspace with no configuration at all', () => {
    const d = enforceDecision(null, { issuer: 'https://idp.example/v2.0', clientId: 'c', clientSecret: 's' });
    expect(d.canEnforce).toBe(false);
    expect(d.credentialsEdited, 'a first configuration is not an edit of anything').toBe(false);
  });
});

describe('finds what it is meant to find: credentials edited beside a standing proof', () => {
  it('refuses a new issuer', () => {
    const d = enforceDecision(SAVED, { ...FORM, issuer: 'https://login.other-idp.example/tenant/v2.0' });
    expect(d.canEnforce, 'the old provider\'s sign-in counted as proof of the new one').toBe(false);
    expect(d.credentialsEdited).toBe(true);
  });

  it('refuses a new client id', () => {
    expect(enforceDecision(SAVED, { ...FORM, clientId: 'client-TYPO' }).canEnforce).toBe(false);
  });

  it('refuses a typed secret, which it cannot compare with the sealed stored one', () => {
    const d = enforceDecision(SAVED, { ...FORM, clientSecret: 'rotated' });
    expect(d.canEnforce).toBe(false);
    expect(d.credentialsEdited).toBe(true);
  });

  it('names the migration path when the workspace is already enforced', () => {
    const d = enforceDecision({ ...SAVED, enforced: true }, { ...FORM, clientId: 'client-new' });
    expect(d.note).toMatch(/turn this off and save/i);
    expect(d.note).toMatch(/recovery codes are kept/i);
  });

  it('tells a not-yet-enforced workspace to save and sign in, not to turn anything off', () => {
    const d = enforceDecision(SAVED, { ...FORM, clientId: 'client-new' });
    expect(d.note).toMatch(/save these details first/i);
    expect(d.note).not.toMatch(/turn this off/i);
  });
});

/**
 * The boundary that is easy to get the wrong way round: standing enforcement
 * DOWN is the first step of the migration, so the one control the admin needs
 * must not be the one the rule greys out.
 */
describe('the switch is always operable in the direction that unblocks the admin', () => {
  it('can be turned off while enforced on edited credentials', () => {
    const d = enforceDecision({ ...SAVED, enforced: true }, { ...FORM, issuer: 'https://new.example/v2.0' });
    expect(d.canEnforce).toBe(false);
    expect(enforceToggleDisabled(d, true), 'the admin was locked out of the way out').toBe(false);
  });

  it('cannot be turned on from unticked when the credentials are unproven', () => {
    const d = enforceDecision({ ...SAVED, lastLoginAt: null }, FORM);
    expect(enforceToggleDisabled(d, false)).toBe(true);
  });

  it('can be turned on from unticked when they are proven', () => {
    expect(enforceToggleDisabled(enforceDecision(SAVED, FORM), false)).toBe(false);
  });
});
