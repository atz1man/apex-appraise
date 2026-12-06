/**
 * May this form require single sign-on, and if not, what is the way round?
 *
 * Enforcement is a one-way door: it makes `auth.login` refuse every password in
 * the workspace, and turning it back off needs an admin who can sign IN, which
 * by then means only through the identity provider. `org.saveSso` refuses to
 * open that door onto credentials no sign-in has proven. This is the same rule
 * one step earlier, so the reason is on screen rather than arriving as a
 * rejected save.
 *
 * THE JUDGEMENT, and why it is here rather than in the panel: the proof is a
 * fact about a CONFIGURATION, not about a workspace. `lastLoginAt` says a
 * sign-in succeeded through the issuer, client id and secret that were stored
 * at the time — so the moment somebody edits one of those three in the form,
 * the saved proof stops describing what the Save button would write. The panel
 * used to read `!!sso.lastLoginAt || !!sso.enforced` off saved state alone,
 * which is the question "has this workspace ever signed in" rather than "has
 * what I am about to save ever signed in", and those differ on exactly the
 * screen where the answer decides whether anybody can get in tomorrow.
 *
 * Two boundaries that are easy to get the wrong way round:
 *
 *   - The switch may ALWAYS be turned off. Standing enforcement down is the
 *     first step of the migration the server's refusal names, so a panel that
 *     greys the switch whenever the credentials are edited would grey the one
 *     control the admin needs.
 *   - A typed secret counts as a change even if it happens to equal the stored
 *     one. The browser cannot compare it: the secret is sealed and never
 *     returned. The server compares the opened value and will accept a
 *     re-paste, so the panel is the more cautious of the two — the right
 *     direction, since being told to sign in once more costs a minute and the
 *     other way round costs the workspace.
 */
export type SavedSso = {
  issuer: string;
  clientId: string;
  enforced: boolean;
  lastLoginAt?: string | Date | null;
} | null;

export type SsoForm = {
  issuer: string;
  clientId: string;
  /** Empty means "leave the stored secret alone" — it is never prefilled. */
  clientSecret: string;
};

export type EnforceDecision = {
  /** Whether the form may set enforcement ON. */
  canEnforce: boolean;
  /** True when the form edits a credential the saved proof was earned by. */
  credentialsEdited: boolean;
  /**
   * The sentence after "Password sign-in is refused for everyone here…".
   * Always present: there is something worth saying in every state.
   */
  note: string;
};

const sameIssuer = (a: string, b: string) => a.trim().replace(/\/$/, '') === b.trim().replace(/\/$/, '');

export function enforceDecision(saved: SavedSso, form: SsoForm): EnforceDecision {
  const credentialsEdited =
    !!saved && (!sameIssuer(form.issuer, saved.issuer) || form.clientId.trim() !== saved.clientId || !!form.clientSecret);

  // `enforced` counts as proof of the saved credentials: the workspace is
  // living behind this provider right now, which is a stronger statement than
  // a dated stamp. It says nothing about credentials being edited beside it.
  const savedProven = !!saved && (!!saved.lastLoginAt || saved.enforced);

  if (credentialsEdited) {
    return {
      canEnforce: false,
      credentialsEdited: true,
      note: saved?.enforced
        ? ' These are new sign-on details, and no sign-in has proven them. Turn this off and save, sign in once' +
          ' with the new provider, then require it again — your recovery codes are kept.'
        : ' Save these details first and sign in with them once — until a sign-in has succeeded, requiring it' +
          ' would lock this workspace out with no way back in.',
    };
  }

  if (!savedProven) {
    return {
      canEnforce: false,
      credentialsEdited: false,
      note:
        ' Save this configuration and sign in with it once first — until a sign-in has succeeded, enforcing it' +
        ' would lock this workspace out with no way back in.',
    };
  }

  return {
    canEnforce: true,
    credentialsEdited: false,
    note: ' Turning it off again needs an admin who can sign in, so it will have to be through this provider.',
  };
}

/**
 * Whether the checkbox itself is operable.
 *
 * Off is always reachable, whatever the decision says — see the second boundary
 * above. Only turning it ON is gated.
 */
export const enforceToggleDisabled = (decision: EnforceDecision, currentlyTicked: boolean) =>
  currentlyTicked ? false : !decision.canEnforce;
