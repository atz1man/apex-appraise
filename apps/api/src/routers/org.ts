import { TRPCError } from '@trpc/server';
import jwt from 'jsonwebtoken';
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { computeAppraisal, depositsHeldAt, jvWaterfall, type AppraisalInput } from '@apex/appraisal-engine';
import { DEFAULT_REGION, REGIONS } from '@apex/types/regions';
import { JWT_SECRET } from '../context.js';
import { P, toPence } from '../mappers.js';
import { checkLockout, hashPassword, newResetToken, recordFailure } from '../auth/password.js';
import { demoFallbacksAllowed } from '../demo-mode.js';
import { signupAvailable } from '../signup-availability.js';
import { newRecoveryCodes } from '../auth/sso-recovery.js';
import { APP_URL, inviteEmail, mailboxEnabled, readMailbox, sendMail, verificationEmail, welcomeEmail } from '../email.js';
import { orgCascadeDeletes } from '../org-delete.js';
import { exportWorkspace } from '../org-export.js';
import { assertExclusiveStripeCustomer, stopWorkspaceBilling } from '../billing.js';
import { trialEndFrom } from '../trial.js';
import { captureError } from '../errors.js';
import { adminProcedure, authedProcedure, internalProcedure, publicProcedure, requiresFeature, router } from '../trpc.js';
import { assertCanAddMember, featuresFor, usageFor } from '../entitlements.js';
import { openFor, sealFor } from '../sealed-fields.js';
import { signDownloadToken } from '../download-token.js';
import { OutboundUrlError, assertPublicHttpsUrl } from '../outbound.js';
import { TILE_ATTRIBUTION } from '../tiles.js';
import { GOOGLE_ATTRIBUTION, staticMapsEnabled } from '../staticmap.js';
import { signFileUrl } from '../uploads.js';
import { mintApiKey } from '../api-keys.js';
import { AUDIT, recordAudit } from '../audit.js';
import { assertUnchanged } from '../optimistic.js';
import { assertOwned } from '../auth/owned.js';
import { WEBHOOK_EVENTS, isWebhookEvent, newWebhookSecret } from '../webhook-delivery.js';
import { initialsOf } from '../names.js';

/** Admin-only guard on top of internal. */

const DEFAULT_INTEGRATIONS = [
  'HM Land Registry',
  'EPC Register',
  'Companies House',
  'PriceHubble AVM',
  'Planning Portal',
  'Ordnance Survey',
  'Environment Agency',
  'BCIS',
  'Xero',
  'DocuSign',
];

/**
 * "Public API + webhooks" is an Enterprise line on the pricing page.
 *
 * Only the CREATION of a credential is gated. Listing, revoking and deleting stay
 * open on every plan: a workspace that downgrades still has live keys and live
 * endpoints out in the world, and the one thing it must always be able to do is
 * take them back. A paywall in front of revocation would turn a billing change
 * into a security incident.
 *
 * The credentials themselves are not deleted by a downgrade either. They simply
 * stop being honoured — see authenticate() in src/public-api.ts and emitWebhook()
 * in src/webhook-delivery.ts, which are the two places the plan is re-checked at
 * use. Re-subscribing lights the same keys back up.
 */
const publicApiProcedure = adminProcedure.use(requiresFeature('publicApi'));

export const orgRouter = router({
  /**
   * What a map needs to draw itself: where to fetch tiles, and who to credit.
   *
   * Both come from the server because both are deployment facts, not compile-time
   * ones — an owner who points TILE_URL at a provider they pay must not have to
   * rebuild the front end, and the attribution line has to follow whatever they
   * pointed it at. The token is what lets an <img> load a tile at all; see
   * download-token.ts for why the credential travels in the URL.
   */
  mapConfig: internalProcedure.query(({ ctx }) => {
    // one token, both surfaces: a static map and a tile are the same claim —
    // "someone signed in is looking at a map" — and minting two would say more
    const t = encodeURIComponent(signDownloadToken({ sub: ctx.principal.userId, kind: 'tiles' }));
    return {
      tileUrl: `/tiles/{z}/{x}/{y}.png?t=${t}`,
      attribution: TILE_ATTRIBUTION,
      maxZoom: 19,
      /**
       * Null when no Google key is configured, and the browser reads that as
       * "use the tile map". It is what keeps the public demo, a workspace with
       * no Google account, and CI on a working map rather than an empty box —
       * so the fallback is the DEFAULT path, not the unhappy one.
       */
      staticMapUrl: staticMapsEnabled() ? `/staticmap?t=${t}` : null,
      staticMapAttribution: staticMapsEnabled() ? GOOGLE_ATTRIBUTION : null,
    };
  }),

  /**
   * The demo mailbox: what would have been emailed, when no SMTP is configured.
   *
   * It exists because on a demo instance an invite or a reset link otherwise
   * goes to a console nobody reads, which makes those flows impossible to try —
   * and impossible to test.
   *
   * Admin, and scoped to the caller's own workspace. Both are new: this was open
   * to any internal user and returned a process-wide array, which on a
   * multi-tenant instance with SMTP unset let any analyst read the reset link
   * for anyone in any other workspace. See the note in email.ts.
   */
  demoMailbox: adminProcedure.query(({ ctx }) => ({
    enabled: mailboxEnabled(),
    messages: readMailbox(ctx.principal.orgId),
  })),

  registrationAvailability: publicProcedure.query(() => ({ available: signupAvailable() })),

  /** Self-serve tenant onboarding: new organisation + its first (admin) user. */
  register: publicProcedure
    .input(
      z.object({
        orgName: z.string().trim().min(2).max(80),
        name: z.string().trim().min(2).max(80),
        email: z.string().trim().email().max(254),
        password: z.string().min(8, 'Password must be at least 8 characters').max(1024),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const email = input.email.toLowerCase();
      // reuse the login throttle so registration can't be hammered either
      const lock = await checkLockout(ctx.prisma, `register:${email}`);
      if (lock.locked) throw new TRPCError({ code: 'TOO_MANY_REQUESTS', message: 'Too many attempts — try again later' });
      const existing = await ctx.prisma.user.findUnique({ where: { email } });
      if (existing) {
        await recordFailure(ctx.prisma, `register:${email}`);
        throw new TRPCError({ code: 'CONFLICT', message: 'An account with this email already exists' });
      }
      // A signup creates a complete workspace (pending verification in customer mode) or nothing. In
      // particular, concurrent requests for one email must not strand an org
      // after the unique User.email constraint rejects the losing request.
      const verificationRequired = !demoFallbacksAllowed();
      // Do not reserve an address/create an unusable workspace when this
      // deployment cannot even attempt activation delivery. A configured SMTP
      // service can still fail; that remains the existing pending/retry flow.
      if (!signupAvailable()) {
        throw new TRPCError({ code: 'PRECONDITION_FAILED', message: 'New workspace signup is temporarily unavailable because verification email is unavailable. No account was created. Please try again later. Existing customers can still sign in.' });
      }
      const verification = verificationRequired ? newResetToken() : null;
      let registered;
      try {
        registered = await ctx.prisma.$transaction(async tx => {
          const org = await tx.organisation.create({
            data: { name: input.orgName, trialEndsAt: trialEndFrom(new Date()) },
          });
          const user = await tx.user.create({
            data: {
              orgId: org.id, email, password: hashPassword(input.password),
              name: input.name, role: 'ADMIN', principalType: 'internal',
              initials: initialsOf(input.name),
              emailVerificationRequired: verificationRequired,
              emailVerificationHash: verification?.hash,
              emailVerificationExpiresAt: verification?.expiresAt,
            },
          });
          await tx.integrationConnection.createMany({
            data: DEFAULT_INTEGRATIONS.map(provider => ({ orgId: org.id, provider, status: 'NOT_CONNECTED' })),
          });
          return { org, user };
        });
      } catch (error) {
        if (error && typeof error === 'object' && 'code' in error && error.code === 'P2002') {
          throw new TRPCError({ code: 'CONFLICT', message: 'An account with this email already exists' });
        }
        throw error;
      }
      const { org, user } = registered;
      const token = verificationRequired ? '' : jwt.sign({ sub: user.id }, JWT_SECRET, { expiresIn: '12h' });
      let emailSent = false;
      if (verification) {
        const mail = verificationEmail(verification.token);
        emailSent = (await sendMail(org.id, email, mail.subject, mail.text)).emailed;
      }
      const welcome = welcomeEmail(user.name, org.name, APP_URL());
      if (!verificationRequired) void sendMail(org.id, email, welcome.subject, welcome.text);
      return {
        verificationRequired, emailSent,
        token,
        principal: {
          userId: user.id,
          name: user.name,
          initials: user.initials,
          role: user.role,
          principalType: user.principalType,
        },
      };
    }),

  get: internalProcedure.query(async ({ ctx }) => {
    const org = await ctx.prisma.organisation.findUnique({ where: { id: ctx.principal.orgId } });
    if (!org) throw new TRPCError({ code: 'NOT_FOUND' });
    const [deals, users, investors] = await Promise.all([
      ctx.prisma.deal.count({ where: { orgId: org.id } }),
      ctx.prisma.user.count({ where: { orgId: org.id, principalType: 'internal' } }),
      ctx.prisma.investor.count({ where: { orgId: org.id } }),
    ]);
    return {
      id: org.id,
      name: org.name,
      logoUrl: signFileUrl(org.logoUrl, ctx.principal.userId),
      ricsFirmNumber: org.ricsFirmNumber,
      createdAt: org.createdAt,
      counts: { deals, users, investors },
      /**
       * The plan and what it switches on, so the app can show a locked surface
       * with an upgrade route instead of a live button that answers FORBIDDEN.
       * The server refusal is still the thing that protects the feature — this
       * only decides what the screen looks like before it is asked.
       */
      plan: org.plan,
      features: featuresFor(org.plan),
    };
  }),

  /** Activation checklist — real completion state for the Hub's getting-started card. */
  onboarding: internalProcedure.query(async ({ ctx }) => {
    const orgId = ctx.principal.orgId;
    const [deals, appraisals, documents, comparables, members] = await Promise.all([
      ctx.prisma.deal.count({ where: { orgId } }),
      ctx.prisma.appraisal.count({ where: { orgId } }),
      ctx.prisma.document.count({ where: { orgId } }),
      ctx.prisma.comparable.count({ where: { orgId } }),
      ctx.prisma.user.count({ where: { orgId, principalType: 'internal' } }),
    ]);
    return {
      hasDeal: deals > 0,
      hasAppraisal: appraisals > 0,
      hasDocument: documents > 0,
      hasComparable: comparables > 0,
      hasTeammate: members > 1,
    };
  }),

  /**
   * Firm identity for anything a client sees — portals included, so this is
   * open to buyer and investor principals, unlike the rest of org.*.
   */
  firm: authedProcedure.query(async ({ ctx }) => {
    const org = await ctx.prisma.organisation.findUnique({
      where: { id: ctx.principal.orgId },
      select: { name: true, logoUrl: true, ricsFirmNumber: true },
    });
    return {
      name: org?.name ?? 'PlotMerit',
      logoUrl: signFileUrl(org?.logoUrl, ctx.principal.userId),
      ricsFirmNumber: org?.ricsFirmNumber ?? '',
    };
  }),

  /** Remove the firm mark and fall back to the Apex mark on documents. */
  clearLogo: adminProcedure.mutation(async ({ ctx }) => {
    await ctx.prisma.organisation.update({ where: { id: ctx.principal.orgId }, data: { logoUrl: '' } });
    return { ok: true };
  }),

  update: adminProcedure
    .input(
      z.object({
        name: z.string().min(2).max(80).optional(),
        /**
         * The firm's RICS Regulated Firm number, or '' where it holds none.
         *
         * Patch semantics — only the keys supplied are written — for the reason
         * `7dd1415` gives: the Settings panel holds several fields and posts
         * them back, and a field nobody edited should not be able to travel.
         */
        ricsFirmNumber: z.string().max(20).optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const before = await ctx.prisma.organisation.findUnique({ where: { id: ctx.principal.orgId } });
      const data = Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined));
      const org = await ctx.prisma.organisation.update({ where: { id: ctx.principal.orgId }, data });
      // this name is printed on every signed valuation and every terms of
      // engagement, so a report produced last month names a firm that may no
      // longer be called that. The trail is how the two are reconciled.
      if (input.name !== undefined && input.name !== before?.name) {
        await recordAudit(ctx.prisma, {
          orgId: ctx.principal.orgId,
          userId: ctx.principal.userId,
          actor: ctx.principal.name,
          action: 'renamed the workspace',
          target: `${before?.name ?? '—'} → ${input.name}`,
          ip: ctx.ip,
        });
      }
      /**
       * Recorded separately, and always — this one decides whether a signed
       * valuation carries a regulatory mark, so "who asserted that, and when"
       * is a question a reviewer will ask about the claim itself rather than
       * about the workspace.
       */
      if (input.ricsFirmNumber !== undefined && input.ricsFirmNumber !== before?.ricsFirmNumber) {
        await recordAudit(ctx.prisma, {
          orgId: ctx.principal.orgId,
          userId: ctx.principal.userId,
          actor: ctx.principal.name,
          action: input.ricsFirmNumber ? 'declared the firm RICS regulated' : 'withdrew the firm’s RICS regulation',
          target: input.ricsFirmNumber
            ? `RICS Regulated Firm no. ${input.ricsFirmNumber}`
            : `was ${before?.ricsFirmNumber || '—'}`,
          ip: ctx.ip,
        });
      }
      return org;
    }),

  /**
   * Firm-level standing wording. Everyone can read it (the report and the terms
   * draft need it); only an admin can change it.
   */
  policy: internalProcedure.query(async ({ ctx }) => {
    const row = await ctx.prisma.orgPolicy.findUnique({ where: { orgId: ctx.principal.orgId } });
    return {
      aiPolicy: row?.aiPolicy ?? '',
      // words and units only — see @apex/types/regions
      region: row?.region ?? DEFAULT_REGION,
      toePurpose: row?.toePurpose ?? '',
      toeOtherUsers: row?.toeOtherUsers ?? '',
      toeInterest: row?.toeInterest ?? '',
      toeExtentOfInvestigation: row?.toeExtentOfInvestigation ?? '',
      toeSourcesOfInformation: row?.toeSourcesOfInformation ?? '',
      toeAssumptions: row?.toeAssumptions ?? '',
      toeSpecialAssumptions: row?.toeSpecialAssumptions ?? '',
      toeReportFormat: row?.toeReportFormat ?? '',
      toeRestrictionsOnUse: row?.toeRestrictionsOnUse ?? '',
      toeFeeBasis: row?.toeFeeBasis ?? '',
      toeComplaintsProcedure: row?.toeComplaintsProcedure ?? '',
      toeValuerReg: row?.toeValuerReg ?? '',
      toeLiabilityCap: row?.toeLiabilityCap == null ? null : P(row.toeLiabilityCap),
      // null means "no covenant", never zero: an unset limit is not tested
      covLtgdvMaxPct: row?.covLtgdvMaxPct ?? null,
      covLtcMaxPct: row?.covLtcMaxPct ?? null,
      covMinProfitOnCostPct: row?.covMinProfitOnCostPct ?? null,
      updatedAt: row?.updatedAt ?? null,
    };
  }),

  savePolicy: adminProcedure
    .input(
      z.object({
        aiPolicy: z.string().max(1200),
        /**
         * The jurisdiction whose vocabulary and floor-area unit this firm reads.
         * An enum, not a free string: it selects a profile, and an unknown code
         * would silently fall back to the UK on every screen while the settings
         * panel showed whatever was typed.
         */
        region: z.enum(REGIONS),
        toePurpose: z.string().max(1000),
        toeOtherUsers: z.string().max(1000),
        toeInterest: z.string().max(600),
        toeExtentOfInvestigation: z.string().max(2000),
        toeSourcesOfInformation: z.string().max(2000),
        toeAssumptions: z.string().max(2000),
        toeSpecialAssumptions: z.string().max(2000),
        toeReportFormat: z.string().max(1000),
        toeRestrictionsOnUse: z.string().max(1000),
        toeFeeBasis: z.string().max(1000),
        toeComplaintsProcedure: z.string().max(1000),
        toeValuerReg: z.string().max(120),
        toeLiabilityCap: z.number().min(0).nullish(),
        // nullish, not defaulted: clearing a covenant must be possible, and a
        // silent default would test a limit the firm never agreed
        covLtgdvMaxPct: z.number().min(0).max(200).nullish(),
        covLtcMaxPct: z.number().min(0).max(200).nullish(),
        covMinProfitOnCostPct: z.number().min(0).max(200).nullish(),
        /**
         * The stamp of the policy this panel loaded.
         *
         * Seventeen fields, read once and posted back in full — the fourth
         * instance of the shape `b39f174` first found, and the one above all the
         * others: a lost update here does not change one instruction, it changes
         * the wording every future instruction drafts from. `238d265` established
         * that `toeSpecialAssumptions` is the field deciding what a valuation
         * MEANS, and the settings panel destructured `updatedAt` out and threw it
         * away.
         *
         * Demanded for an edit, absent for the first save: there is no policy yet
         * to have changed underneath.
         */
        expectedUpdatedAt: z.coerce.date().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const { expectedUpdatedAt, ...fields } = input;
      const existing = await ctx.prisma.orgPolicy.findUnique({ where: { orgId: ctx.principal.orgId } });
      if (existing) {
        await assertUnchanged({
          what: 'firm policy',
          current: existing.updatedAt,
          expected: expectedUpdatedAt,
          advice: 'Reload to see the current wording before saving yours — nothing you can see here has been lost.',
        });
      }
      const data = {
        ...fields,
        toeLiabilityCap: input.toeLiabilityCap == null ? null : toPence(input.toeLiabilityCap),
        covLtgdvMaxPct: input.covLtgdvMaxPct ?? null,
        covLtcMaxPct: input.covLtcMaxPct ?? null,
        covMinProfitOnCostPct: input.covMinProfitOnCostPct ?? null,
      };
      const saved = await ctx.prisma.orgPolicy.upsert({
        where: { orgId: ctx.principal.orgId },
        create: { ...data, orgId: ctx.principal.orgId },
        update: data,
      });
      // ActivityEvent requires a dealId; org-level events hang off the first deal,
      // the same convention exportData already uses
      const anyDeal = await ctx.prisma.deal.findFirst({ where: { orgId: ctx.principal.orgId }, select: { id: true } });
      if (anyDeal) {
        await ctx.prisma.activityEvent.create({
          data: {
            orgId: ctx.principal.orgId,
            dealId: anyDeal.id,
            actor: ctx.principal.name,
            action: 'updated the firm valuation policy',
            target: 'Settings — AI policy & terms defaults',
          },
        });
      }
      // the stamp comes from THIS save, never a refetch — see a48b7b3
      return { ok: true, updatedAt: saved.updatedAt };
    }),

  members: internalProcedure.query(async ({ ctx }) => {
    const members = await ctx.prisma.user.findMany({
      where: { orgId: ctx.principal.orgId, principalType: 'internal' },
      select: { id: true, name: true, email: true, initials: true, role: true, createdAt: true },
      orderBy: { createdAt: 'asc' },
    });
    // Identity comes from userId, never matching names or an IP address.
    // Failed sign-ins are not evidence that the account holder used the app.
    const signIns = ctx.principal.role === 'ADMIN' ? await ctx.prisma.activityEvent.groupBy({
      by: ['userId'],
      where: { orgId: ctx.principal.orgId, userId: { in: members.map(m => m.id) }, action: AUDIT.signIn },
      _max: { at: true }, _count: { _all: true },
    }) : [];
    const byUser = new Map(signIns.map(event => [event.userId, event]));
    return members.map(member => ({ ...member,
      signInHistory: ctx.principal.role === 'ADMIN' ? {
        lastRecordedAt: byUser.get(member.id)?._max.at ?? null,
        recordedCount: byUser.get(member.id)?._count._all ?? 0,
      } : null,
    }));
  }),

  /**
   * Invite a teammate: creates the account with a one-time temporary password,
   * returned exactly once for the admin to hand over. (Email delivery slots in here
   * in production.)
   */
  invite: adminProcedure
    .input(
      z.object({
        name: z.string().min(2).max(80),
        email: z.string().email(),
        role: z.enum(['ADMIN', 'ANALYST', 'SURVEYOR', 'VIEWER']).default('ANALYST'),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const email = input.email.toLowerCase();
      const existing = await ctx.prisma.user.findUnique({ where: { email } });
      if (existing) throw new TRPCError({ code: 'CONFLICT', message: 'An account with this email already exists' });
      const inviteOrg = await ctx.prisma.organisation.findUnique({ where: { id: ctx.principal.orgId } });
      await assertCanAddMember(ctx.prisma, ctx.principal.orgId, inviteOrg?.plan ?? 'TRIAL');
      const tempPassword = randomBytes(6).toString('base64url');
      await ctx.prisma.user.create({
        data: {
          orgId: ctx.principal.orgId,
          email,
          password: hashPassword(tempPassword),
          name: input.name,
          role: input.role,
          principalType: 'internal',
          initials: initialsOf(input.name),
        },
      });
      const org = await ctx.prisma.organisation.findUnique({ where: { id: ctx.principal.orgId } });
      const mail = inviteEmail(input.name, org?.name ?? 'your team', email, tempPassword, APP_URL());
      const { emailed } = await sendMail(ctx.principal.orgId, email, mail.subject, mail.text);
      await recordAudit(ctx.prisma, {
        orgId: ctx.principal.orgId,
        userId: ctx.principal.userId,
        actor: ctx.principal.name,
        action: 'invited a team member',
        target: `${input.name} (${email}) as ${input.role}`,
        ip: ctx.ip,
      });
      return { tempPassword, emailed };
    }),

  /**
   * One-click onboarding: drops a fully-worked sample deal into the caller's
   * workspace — appraisal (engine-computed), comparables, scenarios, cost
   * packages, sales units, documents and tasks — so every screen demonstrates
   * itself before the user has typed a thing. Clearly named "Sample —".
   */
  loadSampleDeal: internalProcedure.mutation(async ({ ctx }) => {
    const orgId = ctx.principal.orgId;
    const p = (pounds: number) => BigInt(Math.round(pounds * 100));

    const input: AppraisalInput = {
      units: [
        { label: 'One-bed apartments', count: 8, area: 560, cap: 585, conf: 'high', source: 'Sample scheme' },
        { label: 'Two-bed apartments', count: 6, area: 810, cap: 545, conf: 'high', source: 'Sample scheme' },
        { label: 'Ground-floor commercial', count: 1, area: 2100, cap: 265, conf: 'med', source: 'Sample scheme' },
      ],
      efficiency: 88,
      trades: [
        { label: 'Substructure & frame', rate: 62 },
        { label: 'Envelope', rate: 38 },
        { label: 'M&E', rate: 34 },
        { label: 'Fit-out & finishes', rate: 41 },
        { label: 'Externals & prelims', rate: 15 },
      ],
      profFeePct: 10,
      contingencyPct: 5,
      otherCosts: [
        { label: 'Planning & S106', amount: 120000 },
        { label: 'Surveys & site investigation', amount: 28000 },
      ],
      finance: { ltcPct: 62, ratePct: 7.9, periodMonths: 16, salesMonths: 5, arrangementFeePct: 1.25, spendProfile: 'scurve' },
      site: { mode: 'residual', landFixed: 0, acqPct: 6.8 },
      disposal: { agentPct: 1.5, legalPct: 0.5 },
      targetProfitOnGdvPct: 18,
      jv: { gpCoinvestPct: 10, prefPct: 8, promotePct: 20 },
      startYear: new Date().getFullYear(),
      startMonth: new Date().getMonth(),
    };
    const result = computeAppraisal(input, { withCash: true });
    const jv = jvWaterfall(result.equity, result.profit, result.holdYears, input.jv!);

    const deal = await ctx.prisma.deal.create({
      data: {
        orgId,
        name: 'Sample — Kingfisher Wharf',
        address: 'Quayside, Bristol',
        postcode: 'BS1 6XN',
        assetType: 'MIXED_USE',
        stage: 'APPRAISAL',
        figureStatus: 'ESTIMATE',
        probability: 60,
        gdv: p(result.gdv),
        forecastProfit: p(result.profit),
        roc: result.poc,
        equityRequired: p(result.equity),
        viability: result.poc >= 0.17 ? 'PROCEED' : result.poc >= 0.1 ? 'CAUTION' : 'DECLINE',
        nextMilestone: 'Explore the workfile',
        ownerId: ctx.principal.userId,
      },
    });

    await ctx.prisma.appraisal.create({
      data: {
        orgId,
        dealId: deal.id,
        isCurrent: true,
        label: 'Base',
        source: 'manual',
        efficiency: input.efficiency,
        units: JSON.stringify(input.units),
        trades: JSON.stringify(input.trades),
        otherCosts: JSON.stringify(input.otherCosts.map((o) => ({ label: o.label, amount: Math.round(o.amount * 100) }))),
        profFeePct: input.profFeePct,
        contingencyPct: input.contingencyPct,
        ltcPct: input.finance.ltcPct,
        ratePct: input.finance.ratePct,
        periodMonths: input.finance.periodMonths,
        salesMonths: input.finance.salesMonths,
        arrangementFeePct: input.finance.arrangementFeePct,
        spendProfile: 'SCURVE',
        siteMode: 'RESIDUAL',
        landFixed: 0n,
        acqPct: input.site.acqPct,
        agentPct: input.disposal.agentPct,
        legalPct: input.disposal.legalPct,
        targetProfitOnGdvPct: input.targetProfitOnGdvPct,
        planningStatus: 'Full consent granted — sample data',
        startYear: input.startYear ?? null,
        startMonth: input.startMonth ?? null,
        resultCache: JSON.stringify({ result, jv }),
      },
    });

    const comps: Array<[string, string, number, number, number, number, number]> = [
      ['The Malthouse, Wapping Road', 'Sold 3 months ago · 0.2 mi · new-build resi', 566, 2, 1, 2, 0],
      ['Harbourside Point', 'Sold 5 months ago · 0.4 mi', 592, -3, 0, 3, -4],
      ['Anchor Yard', 'Sold 8 months ago · 0.3 mi', 548, 3, 2, 5, -1],
      ['Merchant Quay commercial', 'Sold 4 months ago · 0.5 mi · Use Class E', 271, -2, -1, 3, 2],
    ];
    for (const [address, meta, basePsf, adjSize, adjCondition, adjDate, adjLocation] of comps) {
      await ctx.prisma.comparable.create({ data: { orgId, dealId: deal.id, address, meta, basePsf, adjSize, adjCondition, adjDate, adjLocation } });
    }

    const scenarios: Array<[string, string, number, number, number, number]> = [
      ['Option A — consented scheme', '14 apartments + commercial as consented', 545, 190, 12800, 18],
      ['Option B — add penthouse floor', 'Two additional penthouses, taller core', 560, 204, 14400, 18],
    ];
    for (const [name, descriptor, blendedPsf, buildPsf, gia, targetProfitPct] of scenarios) {
      await ctx.prisma.scenario.create({ data: { orgId, dealId: deal.id, name, descriptor, blendedPsf, buildPsf, gia, targetProfitPct } });
    }

    const contractor = await ctx.prisma.contractor.create({
      data: { orgId, name: 'Sample Construction Ltd', trade: 'Main contractor', status: 'On site', rating: '4.5', nextCert: 'Cert 03', timesheetRate: p(340), operatives: 6, weeks: JSON.stringify([36, 42, 40]) },
    });
    const packages: Array<[string, number, number, number, number, number]> = [
      ['Groundworks & substructure', 640000, 640000, 610000, 640000, 96],
      ['Frame & envelope', 1480000, 1510000, 820000, 1525000, 55],
      ['Fit-out & M&E', 1210000, 380000, 90000, 1210000, 8],
    ];
    for (const [name, budget, committed, spent, forecast, progressPct] of packages) {
      await ctx.prisma.costPackage.create({
        data: { orgId, dealId: deal.id, name, contractorId: contractor.id, budget: p(budget), committed: p(committed), spent: p(spent), forecast: p(forecast), progressPct, certificates: Math.round(progressPct / 20) },
      });
    }

    const milestoneNames = ['Reserved', 'Memorandum of sale', 'Searches ordered', 'Enquiries raised', 'Mortgage offer', 'Exchanged', 'Completed', 'Handover & snagging'];
    const units: Array<[string, string, number, number, number, string]> = [
      ['Plot 1', '1-bed · 560 ft²', 328000, 331000, 6, 'E. Harmon'],
      ['Plot 2', '1-bed · 560 ft²', 328000, 328000, 3, 'T. Osei'],
      ['Plot 3', '2-bed · 810 ft²', 441000, 445000, 5, 'The Novaks'],
      ['Plot 4', '2-bed · 810 ft²', 441000, 0, 0, ''],
      ['Plot 5', '1-bed · 560 ft²', 328000, 0, 0, ''],
      ['Plot 6', '2-bed · 810 ft²', 441000, 0, 0, ''],
    ];
    for (let i = 0; i < units.length; i++) {
      const [name, spec, appr, agreed, prog, buyer] = units[i];
      await ctx.prisma.unit.create({
        data: {
          orgId,
          dealId: deal.id,
          name,
          spec,
          level: Math.floor(i / 3),
          appraisedValue: p(appr),
          agreedValue: agreed ? p(agreed) : null,
          status: prog >= 6 ? 'COMPLETED' : prog >= 5 ? 'EXCHANGED' : prog >= 1 ? 'RESERVED' : 'AVAILABLE',
          buyerName: buyer || null,
          progress: prog,
          depositHeld: prog > 0 ? p(depositsHeldAt(prog, { agreedValue: agreed || null, appraisedValue: appr })) : null,
          reservedAt: prog > 0 ? new Date() : null,
          milestones: { create: milestoneNames.map((m, idx) => ({ name: m, index: idx, done: idx < prog })) },
        },
      });
    }

    const docs: Array<[string, string, string, number]> = [
      ['Planning decision notice.pdf', 'Planning', 'pdf', 940_000],
      ['Cost plan v2.xlsx', 'Cost plans', 'xlsx', 310_000],
      ['Title register.pdf', 'Legal', 'pdf', 280_000],
    ];
    for (const [name, category, ext, sizeBytes] of docs) {
      await ctx.prisma.document.create({ data: { orgId, dealId: deal.id, name, category, ext, sizeBytes: BigInt(sizeBytes), extraction: 'STORED', addedById: ctx.principal.userId } });
    }

    await ctx.prisma.task.create({ data: { orgId, dealId: deal.id, title: 'Review the sample appraisal assumptions', aspect: 'Finance', assignee: ctx.principal.initials, due: new Date(Date.now() + 3 * 86400e3) } });
    await ctx.prisma.task.create({ data: { orgId, dealId: deal.id, title: 'Pull the live site pack for your own postcode', aspect: 'Site visit', assignee: ctx.principal.initials, due: new Date(Date.now() + 5 * 86400e3) } });
    await ctx.prisma.activityEvent.create({ data: { orgId, dealId: deal.id, actor: ctx.principal.name, action: 'loaded', target: 'sample deal (Kingfisher Wharf)' } });

    return { dealId: deal.id };
  }),

  /**
   * Take someone's access away.
   *
   * This workspace could revoke an API key, a webhook, an SSO connection and
   * itself entirely — everything except a person. So a firm could invite a
   * colleague and never un-invite them: someone who left in March still held
   * every deal, every valuation and every client document their old employer
   * had uploaded, for as long as the workspace existed.
   *
   * It is also why a seat count could only ever go up. `assertCanAddMember`
   * enforces the plan's limit on invite, so a firm that lost two people went on
   * paying for them or stopped being able to hire.
   *
   * A DELETE rather than the soft `revokedAt` used for API keys, and the audit
   * trail is why that is safe: ActivityEvent stores `actor` as the display name
   * as it stood and `userId` with no foreign key, precisely so history outlives
   * the person — the model says so in its own comment. Signed valuations keep
   * their provenance too, because EngagementTerms records valuerName and
   * valuerReg as text, not as a pointer to a row. Deleting also means access
   * ends on the very next request, since the principal is re-read from the
   * database every time: a flag would have needed a new check in context.ts,
   * and a control that depends on somebody remembering to check it is the kind
   * that quietly stops controlling anything.
   *
   * Their deals are left behind, unassigned — losing the owner of a scheme must
   * not lose the scheme. Nothing here does that: Deal.owner is optional and its
   * foreign key is ON DELETE SET NULL, so the database is what guarantees it.
   * There was an explicit updateMany here until deleting it changed no test.
   *
   * Portal logins are out of scope on purpose. An investor's or a buyer's
   * account occupies no seat, never appears in the members list, and belongs to
   * a relationship that outlives whoever signs into it; ending one is a
   * different act and must not happen because a user id was mis-typed here.
   *
   * What it does NOT do is revoke the API keys they created. Those are
   * workspace credentials — an integration built on one keeps running for
   * everybody, and silently killing a firm's Xero sync because the person who
   * set it up has left would be a worse surprise than the one it prevents. But
   * a leaver may well hold a copy, so the count comes back with the removal and
   * the admin is told to go and look. Informing beats both guessing options.
   *
   * No last-admin guard, deliberately: adminProcedure means the caller is an
   * admin, and the self-check below stops them removing themselves, so at least
   * one admin always survives. A guard that cannot fire is theatre.
   */
  removeMember: adminProcedure
    .input(z.object({ userId: z.string() }))
    .mutation(async ({ ctx, input }) => {
      const user = await ctx.prisma.user.findFirst({
        where: { id: input.userId, orgId: ctx.principal.orgId, principalType: 'internal' },
      });
      if (!user) throw new TRPCError({ code: 'NOT_FOUND' });
      if (user.id === ctx.principal.userId) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: 'You cannot remove yourself — ask another admin, or delete the whole workspace in Data & privacy.',
        });
      }

      const apiKeysCreated = await ctx.prisma.apiKey.count({
        where: { orgId: ctx.principal.orgId, createdById: user.id, revokedAt: null },
      });

      /**
       * The links this person sent out, which are about to stop working.
       *
       * Different from the API keys above, and worse. A key goes on working
       * after its creator leaves — the admin is warned because a leaver may hold
       * a copy. A report share BREAKS: reports.ts looks the creator up on every
       * request and answers 404 with "ask the sender for a new one", to a lender
       * whose sender no longer exists, while the firm hears nothing.
       *
       * Only live ones. Padding the number with links that were already revoked
       * or expired trains an admin to ignore it.
       *
       * Re-pointing the share at the removing admin would keep it working and is
       * the wrong fix: the document is RENDERED as its creator, and a Red Book
       * report carries the valuer's name. That would reissue somebody's signed
       * valuation under a colleague who did not sign it.
       */
      const sharesCreated = await ctx.prisma.reportShare.count({
        where: {
          orgId: ctx.principal.orgId,
          createdById: user.id,
          revokedAt: null,
          expiresAt: { gt: new Date() },
        },
      });

      await ctx.prisma.user.delete({ where: { id: user.id } });
      await recordAudit(ctx.prisma, {
        orgId: ctx.principal.orgId,
        userId: ctx.principal.userId,
        actor: ctx.principal.name,
        action: 'removed a team member',
        target: `${user.name} (${user.email})`,
        ip: ctx.ip,
      });
      return { ok: true, apiKeysCreated, sharesCreated };
    }),

  setRole: adminProcedure
    .input(z.object({ userId: z.string(), role: z.enum(['ADMIN', 'ANALYST', 'SURVEYOR', 'VIEWER']) }))
    .mutation(async ({ ctx, input }) => {
      const user = await ctx.prisma.user.findFirst({
        where: { id: input.userId, orgId: ctx.principal.orgId, principalType: 'internal' },
      });
      if (!user) throw new TRPCError({ code: 'NOT_FOUND' });
      if (user.id === ctx.principal.userId) throw new TRPCError({ code: 'BAD_REQUEST', message: 'You cannot change your own role' });
      const updated = await ctx.prisma.user.update({
        where: { id: user.id },
        data: { role: input.role },
        select: { id: true, role: true },
      });
      // the FROM as well as the to: "made an admin" and "made a viewer" are
      // different events, and only one of them is a question an insurer asks
      await recordAudit(ctx.prisma, {
        orgId: ctx.principal.orgId,
        userId: ctx.principal.userId,
        actor: ctx.principal.name,
        action: 'changed a team member’s role',
        target: `${user.name} (${user.email}): ${user.role} → ${input.role}`,
        ip: ctx.ip,
      });
      return updated;
    }),

  /**
   * A screen that broke in someone's browser.
   *
   * Client faults were invisible: a render crash blanked the page and the only
   * person who knew was the customer looking at it. This lands them in the same
   * error log as server faults, folded per workspace on (path, message) like
   * everything else — and `captureError` strips the ids out of the path, because
   * this is the one caller whose path is a customer's URL rather than a
   * procedure name.
   *
   * Deliberately `authedProcedure`, not admin: the person whose screen just broke
   * is whoever happened to be using it, and a viewer's crash is as worth knowing
   * about as an administrator's. Not public either — an anonymous write into a
   * 500-row capped table is a way to evict every real fault from it.
   */
  reportClientError: authedProcedure
    .input(
      z.object({
        message: z.string().min(1).max(500),
        stack: z.string().max(2000).optional(),
        componentStack: z.string().max(2000).optional(),
        path: z.string().max(300),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      await captureError(ctx.prisma, {
        orgId: ctx.principal.orgId,
        userId: ctx.principal.userId,
        method: 'CLIENT',
        path: input.path,
        // not an HTTP failure: 0 marks it as a fault in the browser
        statusCode: 0,
        code: 'CLIENT_RENDER',
        message: input.message,
        stack: [input.stack, input.componentStack].filter(Boolean).join('\n\n') || null,
      });
      return { recorded: true };
    }),

  /**
   * Recent faults, server and browser. Admin-only and org-wide: an error is
   * either this workspace's or it happened before a principal was known, and an
   * analyst has no way to act on either.
   */
  errors: adminProcedure
    .input(z.object({ limit: z.number().int().min(1).max(200).default(50) }).prefault({}))
    .query(async ({ ctx, input }) => {
      const rows = await ctx.prisma.errorEvent.findMany({
        where: { OR: [{ orgId: ctx.principal.orgId }, { orgId: null }] },
        orderBy: { lastAt: 'desc' },
        take: input.limit,
        select: { id: true, method: true, path: true, statusCode: true, code: true, message: true, count: true, firstAt: true, lastAt: true },
      });
      // the stack is deliberately NOT returned: it is the part most likely to
      // carry something that should not travel, and it is of no use in a list
      return rows;
    }),

  /**
   * API keys. Admin-only: a key is a standing credential for the whole
   * workspace, which is not a thing an analyst should be able to mint.
   */
  apiKeys: adminProcedure.query(async ({ ctx }) => {
    const rows = await ctx.prisma.apiKey.findMany({
      where: { orgId: ctx.principal.orgId },
      orderBy: { createdAt: 'desc' },
      // never the hash: it is not the key, but hashes get treated as secrets
      select: { id: true, name: true, prefix: true, scopes: true, createdAt: true, lastUsedAt: true, revokedAt: true },
    });
    return rows.map((r) => ({ ...r, scopes: r.scopes.split(','), live: !r.revokedAt }));
  }),

  createApiKey: publicApiProcedure
    .input(z.object({ name: z.string().min(1).max(60), write: z.boolean().default(false) }))
    .mutation(async ({ ctx, input }) => {
      const { key, prefix, keyHash } = mintApiKey();
      const row = await ctx.prisma.apiKey.create({
        data: {
          orgId: ctx.principal.orgId,
          name: input.name,
          prefix,
          keyHash,
          // write is opt-in: most integrations read, and a key that can only read
          // is a smaller thing to lose
          scopes: input.write ? 'read,write' : 'read',
          createdById: ctx.principal.userId,
        },
      });
      await recordAudit(ctx.prisma, {
        orgId: ctx.principal.orgId, userId: ctx.principal.userId, actor: ctx.principal.name,
        action: 'created an API key', target: `${input.name} (${prefix}…)`, ip: ctx.ip,
      });
      // the ONLY time the raw key exists in a response
      return { id: row.id, name: row.name, key, scopes: row.scopes.split(',') };
    }),

  revokeApiKey: adminProcedure.input(z.object({ id: z.string() })).mutation(async ({ ctx, input }) => {
    const row = await assertOwned(ctx.prisma.apiKey, input.id, ctx.principal.orgId);
    if (!row.revokedAt) {
      await ctx.prisma.apiKey.update({ where: { id: row.id }, data: { revokedAt: new Date() } });
      await recordAudit(ctx.prisma, {
        orgId: ctx.principal.orgId, userId: ctx.principal.userId, actor: ctx.principal.name,
        action: 'revoked an API key', target: `${row.name} (${row.prefix}…)`, ip: ctx.ip,
      });
    }
    return { ok: true };
  }),

  /** Where this workspace wants to be told when something happens. */
  webhooks: adminProcedure.query(async ({ ctx }) => {
    const rows = await ctx.prisma.webhookEndpoint.findMany({
      where: { orgId: ctx.principal.orgId },
      orderBy: { createdAt: 'desc' },
      // never the secret: shown once at creation, like a key
      select: { id: true, url: true, events: true, active: true, createdAt: true, lastAttemptAt: true, failureCount: true },
    });
    return { endpoints: rows.map((r) => ({ ...r, events: r.events.split(',').filter(Boolean) })), available: WEBHOOK_EVENTS };
  }),

  createWebhook: publicApiProcedure
    .input(
      z.object({
        url: z.string().url().max(500),
        events: z.array(z.string()).min(1),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const events = input.events.filter(isWebhookEvent);
      // an endpoint subscribed to nothing we emit would sit there looking healthy
      // and never fire, which is worse than being told now
      if (!events.length) {
        throw new TRPCError({ code: 'BAD_REQUEST', message: `Unknown events. Available: ${WEBHOOK_EVENTS.join(', ')}` });
      }
      /**
       * https was the only thing ever asked about this URL, and it says nothing
       * about WHERE the request lands. See `outbound.ts`: an endpoint pointing
       * inside this server's own network turns the delivery log into a port
       * scanner with a results page, because webhookDeliveries hands the same
       * admin back the response code and the connection error.
       *
       * Checked again at delivery, because DNS moves and this answer is only
       * true at the moment it is given.
       */
      try {
        await assertPublicHttpsUrl(input.url);
      } catch (e) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: e instanceof OutboundUrlError ? e.message : 'That webhook URL cannot be used.',
        });
      }
      const secret = newWebhookSecret();
      const row = await ctx.prisma.webhookEndpoint.create({
        data: {
          orgId: ctx.principal.orgId,
          url: input.url,
          // shown once below and sealed here; the receiver keeps the only other copy
          secret: sealFor('webhookEndpoint', 'secret', ctx.principal.orgId, secret),
          events: events.join(','),
          createdById: ctx.principal.userId,
        },
      });
      await recordAudit(ctx.prisma, {
        orgId: ctx.principal.orgId, userId: ctx.principal.userId, actor: ctx.principal.name,
        action: 'added a webhook endpoint', target: input.url, ip: ctx.ip,
      });
      // the only time the secret is returned
      return { id: row.id, url: row.url, events, secret };
    }),

  /**
   * Put a parked endpoint back into service.
   *
   * `drainWebhooks` sets `active: false` after FAILURE_LIMIT consecutive
   * failures, and that is right — an endpoint that does not answer should stop
   * being posted to. NOTHING set it back. Not a procedure, not an admin tool,
   * not a timer: `active: true` appeared exactly once in this server, as the
   * column default. So the one way out was Remove and Add again, which mints a
   * NEW signing secret — a receiver that had been down for an afternoon had to
   * be re-keyed by hand, in their deployment, before it could verify a
   * signature again. A customer whose server came back up had no way to tell
   * us so.
   *
   * The URL is re-checked here rather than trusted from when it was added.
   * `outbound.ts` holds that rule — DNS moves, so the answer is only true at
   * the moment it is given — and a resume IS one of those moments: it is the
   * act of pointing this server at that address again.
   */
  resumeWebhook: adminProcedure.input(z.object({ id: z.string() })).mutation(async ({ ctx, input }) => {
    const row = await assertOwned(ctx.prisma.webhookEndpoint, input.id, ctx.principal.orgId);
    try {
      await assertPublicHttpsUrl(row.url);
    } catch (e) {
      throw new TRPCError({
        code: 'BAD_REQUEST',
        message: e instanceof OutboundUrlError ? e.message : 'That webhook URL cannot be used.',
      });
    }
    await ctx.prisma.webhookEndpoint.update({
      where: { id: row.id },
      /**
       * The count goes with it. Resuming on twenty failures would park the
       * endpoint again on its first delivery, which is a button that appears
       * to work and does nothing — the shape of defect this whole procedure
       * exists to end.
       */
      data: { active: true, failureCount: 0 },
    });
    await recordAudit(ctx.prisma, {
      orgId: ctx.principal.orgId, userId: ctx.principal.userId, actor: ctx.principal.name,
      action: 'resumed a webhook endpoint', target: row.url, ip: ctx.ip,
    });
    return { ok: true };
  }),

  deleteWebhook: adminProcedure.input(z.object({ id: z.string() })).mutation(async ({ ctx, input }) => {
    const row = await assertOwned(ctx.prisma.webhookEndpoint, input.id, ctx.principal.orgId);
    await ctx.prisma.webhookDelivery.deleteMany({ where: { endpointId: row.id } });
    await ctx.prisma.webhookEndpoint.delete({ where: { id: row.id } });
    await recordAudit(ctx.prisma, {
      orgId: ctx.principal.orgId, userId: ctx.principal.userId, actor: ctx.principal.name,
      action: 'removed a webhook endpoint', target: row.url, ip: ctx.ip,
    });
    return { ok: true };
  }),

  /** Recent deliveries, so a failing integration can be diagnosed without us. */
  webhookDeliveries: adminProcedure
    .input(z.object({ limit: z.number().int().min(1).max(100).default(25) }).prefault({}))
    .query(({ ctx, input }) =>
      ctx.prisma.webhookDelivery.findMany({
        where: { orgId: ctx.principal.orgId },
        orderBy: { createdAt: 'desc' },
        take: input.limit,
        select: { id: true, event: true, status: true, attempts: true, responseCode: true, error: true, createdAt: true, deliveredAt: true },
      }),
    ),

  /** How this workspace federates, if it does. The secret is never returned. */
  ssoConfig: adminProcedure.query(async ({ ctx }) => {
    const c = await ctx.prisma.ssoConnection.findUnique({ where: { orgId: ctx.principal.orgId } });
    if (!c) return null;
    return {
      issuer: c.issuer,
      clientId: c.clientId,
      // presence, not the value — a screen needs to know whether one is set
      hasSecret: !!c.clientSecret,
      domains: c.domains.split(',').map((d) => d.trim()).filter(Boolean),
      enforced: c.enforced,
      defaultRole: c.defaultRole,
      lastLoginAt: c.lastLoginAt,
      /**
       * How many break-glass codes are left, so the panel can say.
       *
       * A count, never the codes: nothing in this server can recover one from
       * its digest, which is the property that makes the row safe to hold. Zero
       * on an ENFORCED connection is the state this whole feature exists to
       * prevent — the firm's only way in is the identity provider, and if that
       * stops working there is no second door — so the panel warns on it rather
       * than leaving a number for somebody to notice.
       */
      recoveryCodesRemaining: await ctx.prisma.ssoRecoveryCode.count({
        where: { orgId: ctx.principal.orgId, usedAt: null },
      }),
      // the stamp the panel hands back when it saves — see saveSso
      updatedAt: c.updatedAt,
    };
  }),

  saveSso: adminProcedure
    .input(
      z.object({
        issuer: z.string().url().max(300),
        clientId: z.string().min(1).max(300),
        // absent means "leave the stored one alone", so an admin editing domains
        // does not have to paste the secret again
        clientSecret: z.string().min(1).max(500).optional(),
        domains: z.array(z.string().min(3).max(200)).min(1),
        enforced: z.boolean().default(false),
        defaultRole: z.enum(['ADMIN', 'ANALYST', 'SURVEYOR', 'VIEWER']).default('ANALYST'),
        /**
         * The stamp of the configuration this panel loaded.
         *
         * `SsoPanel` reads five fields once (`if (!sso || loaded) return`) and
         * posts every one of them back, so a second administrator's save
         * silently restored whatever the first changed — `enforced` included,
         * which is the switch `a9cbb50` found could lock a firm out of its own
         * workspace. Absent on the first configuration: there is nothing yet to
         * have changed underneath.
         */
        expectedUpdatedAt: z.coerce.date().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      /**
       * `z.string().url()` accepted `http://10.0.0.5` — a URL, and nothing else
       * asked. The transport in sso.ts checks every fetch, so this is not the
       * only line standing between the issuer and the network; it is here so an
       * administrator is told at the moment they paste it, rather than by a
       * sign-in failing later for a reason the screen cannot explain.
       */
      try {
        await assertPublicHttpsUrl(input.issuer);
      } catch (e) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: e instanceof OutboundUrlError ? e.message.replace('Webhook URLs', 'Issuer URLs') : 'That issuer cannot be used.',
        });
      }
      const domains = input.domains.map((d) => d.trim().toLowerCase().replace(/^@/, '')).filter(Boolean);
      /**
       * A domain may be claimed by one workspace only. Two firms claiming the
       * same one would make home-realm discovery a coin toss, and the loser's
       * people would be sent to a stranger's identity provider.
       */
      const others = await ctx.prisma.ssoConnection.findMany({ where: { orgId: { not: ctx.principal.orgId } } });
      const clash = domains.find((d) =>
        others.some((o) => o.domains.split(',').map((x) => x.trim().toLowerCase()).includes(d)),
      );
      if (clash) {
        throw new TRPCError({ code: 'CONFLICT', message: `${clash} is already claimed by another workspace.` });
      }

      const existing = await ctx.prisma.ssoConnection.findUnique({ where: { orgId: ctx.principal.orgId } });
      if (!existing && !input.clientSecret) {
        throw new TRPCError({ code: 'BAD_REQUEST', message: 'A client secret is needed to set this up.' });
      }
      if (existing) {
        await assertUnchanged({
          what: 'single sign-on configuration',
          current: existing.updatedAt,
          expected: input.expectedUpdatedAt,
          advice: 'Reload to see the current settings before saving yours — nothing you can see here has been lost.',
        });
      }
      /**
       * Does this save change the three things a sign-in actually depends on?
       *
       * `lastLoginAt` is the whole proof this procedure rests on, and it is a
       * fact about a CONFIGURATION, not about a workspace: a sign-in succeeded
       * through that issuer, with that client id, using that secret. Change any
       * of the three and the stamp describes credentials that are no longer
       * stored. Measured on the committed code: an enforced connection whose
       * issuer was swapped to a different provider and whose client id was
       * replaced with a typo kept `enforced: true` AND kept a `lastLoginAt` of
       * the month before — so the settings panel read "last sign-in 4 November"
       * beside credentials nobody had ever signed in through, on the one screen
       * a locked-out firm would look at. That is the same defect as a panel
       * reporting an analysis it never performed, in the one place where the
       * consequence is that nobody can get in.
       *
       * Domains and the default role are deliberately NOT in this list. Neither
       * can stop a handshake — they decide who is sent to the provider and what
       * they become once they arrive — so an edit to either leaves the proof
       * standing, which is what keeps the "unrelated edit" case below working.
       *
       * The secret is compared OPENED rather than sealed: `seal` is nonced, so
       * two seals of one value differ and comparing ciphertext would call every
       * re-paste a change. A stored secret this server cannot open counts as
       * changed — the conservative direction, since a credential we cannot read
       * is a credential we cannot claim is proven.
       */
      const sameStoredSecret = (candidate: string) => {
        try {
          return openFor('ssoConnection', 'clientSecret', ctx.principal.orgId, existing!.clientSecret) === candidate;
        } catch {
          return false;
        }
      };
      const credentialsChanged =
        !!existing &&
        (existing.issuer.replace(/\/$/, '') !== input.issuer.replace(/\/$/, '') ||
          existing.clientId !== input.clientId ||
          (!!input.clientSecret && !sameStoredSecret(input.clientSecret)));
      /**
       * Enforcement cannot be switched on until the connection has been PROVEN
       * to work, which means somebody has signed in through it at least once.
       *
       * `enforced` is the switch that makes `auth.login` refuse every password
       * in the workspace, and `requestPasswordReset` deliberately issues no
       * token to a firm that does not use passwords. Turning it back off needs
       * `org.saveSso` or `org.deleteSso` — both `adminProcedure`, reachable only
       * by an admin who can sign IN, which by then means only through the
       * identity provider. So a wrong issuer, a wrong client id or an IdP that
       * is simply down locked the whole firm out of its own workspace
       * permanently, and nothing stopped an administrator from arriving there in
       * one save on a configuration nobody had ever tested. `a9cbb50` found the
       * lockout and answered it with the optimistic stamp above, which stops a
       * SECOND admin restoring the switch — not a first admin setting it.
       *
       * `lastLoginAt` is stamped by `auth.ssoCallback` the moment a sign-in
       * resolves to a user, so it is exactly "has this ever worked", and the
       * panel already shows it. No new state, and no weakening of the control:
       * the door still refuses every password once locked. You just cannot lock
       * it until it has been opened once with the new key.
       *
       * A connection already enforced keeps its setting through an UNRELATED
       * edit — refusing a domain change because of a condition the firm is
       * already living in helps nobody.
       *
       * But a CREDENTIAL edit is not unrelated, and treating it as one is how
       * the guard was escaped: the proof is read off the stored row, and the
       * stored row's proof was earned by credentials this save is replacing. So
       * the question both guards below ask is not "has this workspace ever
       * signed in" but "has the configuration THIS SAVE LEAVES BEHIND ever
       * signed in", which is what `lastLoginAt`'s own comment has always
       * claimed it meant.
       *
       * Two shapes, because they need two different sentences:
       *
       *   - Enforcing NOW on credentials this save is changing: there is no
       *     proof of them yet and the old one does not transfer. Save them
       *     unenforced, sign in, then enforce. Same door as before, one step
       *     further along.
       *   - Changing credentials on a connection already enforced: this is the
       *     case `a9cbb50` could not reach and the case the recovery codes were
       *     written for. Enforcement must come down first, which is an audited
       *     act an admin takes deliberately, rather than a typo that silently
       *     leaves the firm locked to a provider that has never answered.
       *
       * The migration path is therefore: stand enforcement down, save the new
       * provider, sign in through it once, enforce again. Every step already
       * existed and is already audited, and the unused break-glass codes are
       * kept across it by the mint below, so the printed sheet in the drawer
       * stays good. The cost is a window in which passwords work again — which
       * is the firm's own decision, taken knowingly, and strictly less than the
       * cost of discovering by a failed sign-in that the only way in is gone.
       *
       * STILL NOT PREVENTED, and no precondition can be: the signing
       * certificate expiring, and the provider simply being down. An IdP that
       * worked this morning passes every check there is. That is what the
       * RECOVERY path below is for — enforcing mints single-use break-glass
       * codes, and `auth.recoveryLogin` spends one to sign an admin in without
       * the identity provider. `auth/sso-recovery.ts` says why that shape and
       * not another.
       */
      if (input.enforced && existing?.enforced && credentialsChanged) {
        throw new TRPCError({
          code: 'PRECONDITION_FAILED',
          message:
            'Turn off "require single sign-on" before changing the issuer, client id or client secret. ' +
            'No sign-in has proven the new details, so saving them while enforcement is on would lock ' +
            'this workspace to a provider that may never answer. Save them unenforced, sign in once, ' +
            'then require it again — your break-glass codes are kept.',
        });
      }
      if (input.enforced && !existing?.enforced && !(existing?.lastLoginAt && !credentialsChanged)) {
        throw new TRPCError({
          code: 'PRECONDITION_FAILED',
          message: credentialsChanged
            ? 'These sign-on details have not been proven yet. Save them without requiring single sign-on, ' +
              'sign in once to check they work, then require it. Enforcing now would refuse every password ' +
              'in this workspace with no way back in.'
            : 'Sign in with single sign-on once before enforcing it. Until a sign-in has succeeded, ' +
              'enforcing would refuse every password in this workspace with no way back in.',
        });
      }
      const data = {
        issuer: input.issuer.replace(/\/$/, ''),
        clientId: input.clientId,
        domains: domains.join(','),
        enforced: input.enforced,
        defaultRole: input.defaultRole,
        ...(input.clientSecret
          ? { clientSecret: sealFor('ssoConnection', 'clientSecret', ctx.principal.orgId, input.clientSecret) }
          : {}),
        /**
         * The proof goes with the credentials it was earned by.
         *
         * Keeping it is what let the panel print "last sign-in 4 November"
         * beside an issuer saved in December, and what would let a later save
         * enforce on the strength of a sign-in through a provider this
         * workspace no longer points at. Clearing it is not losing
         * information — the information was already false — and the panel
         * reads the absence correctly, because it is the same absence a
         * never-tested connection has.
         *
         * Only reachable with enforcement off: the guard above refuses this
         * combination while the door is locked.
         */
        ...(credentialsChanged ? { lastLoginAt: null } : {}),
      };
      const saved = await ctx.prisma.ssoConnection.upsert({
        where: { orgId: ctx.principal.orgId },
        create: {
          orgId: ctx.principal.orgId,
          createdById: ctx.principal.userId,
          /**
           * Only ever the placeholder that satisfies the required column: the
           * guard above refuses a first-time save with no secret, so `...data`
           * always carries the sealed one over the top on this path. It used to
           * seal here as well — a second, unreachable copy of the same call,
           * which meant the seal could be removed from it without any test
           * noticing, because the value never survived the spread.
           */
          clientSecret: '',
          ...data,
        },
        update: data,
      });
      /**
       * Turning enforcement ON mints the break-glass codes, in the same save.
       *
       * This is the only moment there is to hand them over. Once `enforced` is
       * live the firm's only way in is the identity provider, and if that stops
       * working — a changed issuer, an expired certificate, an outage — there is
       * nobody left who can ask for codes. So they are minted here or the
       * workspace has no second door, and `auth/sso-recovery.ts` says why that
       * matters more than the precondition above.
       *
       * Returned ONCE and never again: only digests are stored, and nothing in
       * this server can recover a code from one. The panel says so beside them.
       *
       * Unused codes already on the row are KEPT rather than replaced. A firm
       * that stood enforcement down for an afternoon and turned it back on has
       * the printed sheet in a drawer, and silently invalidating it would make
       * the drawer the one place the codes are not.
       */
      let recoveryCodes: string[] | null = null;
      if (input.enforced) {
        const unused = await ctx.prisma.ssoRecoveryCode.count({
          where: { orgId: ctx.principal.orgId, usedAt: null },
        });
        if (unused === 0) {
          const { codes, hashes } = newRecoveryCodes();
          await ctx.prisma.ssoRecoveryCode.createMany({
            data: hashes.map((codeHash) => ({ orgId: ctx.principal.orgId, codeHash })),
          });
          recoveryCodes = codes;
        }
      }
      await recordAudit(ctx.prisma, {
        orgId: ctx.principal.orgId, userId: ctx.principal.userId, actor: ctx.principal.name,
        action: input.enforced ? 'required single sign-on' : 'configured single sign-on',
        target: domains.join(', '), ip: ctx.ip,
      });
      // from THIS save, never a refetch — see a48b7b3
      return { ok: true, updatedAt: saved.updatedAt, recoveryCodes };
    }),

  /**
   * A fresh set of break-glass codes, invalidating whatever is left.
   *
   * Needed because codes are spent one at a time over years and a firm that has
   * used nine of ten is one incident from the state this feature exists to
   * prevent. Also the way in for a connection enforced BEFORE codes existed:
   * those rows have none, the panel says so, and this is the button.
   *
   * It destroys the old sheet, which is why the panel asks first — `destructive`
   * (the web sweep) now reads `regenerate` as a destroying verb for exactly this
   * control, since what it ends is a credential rather than a row somebody can
   * see. Refused when there is no connection at all: codes for a workspace that
   * does not federate unlock a door that is not locked, and would be a second
   * password path nobody asked for.
   */
  regenerateSsoRecoveryCodes: adminProcedure.mutation(async ({ ctx }) => {
    const conn = await ctx.prisma.ssoConnection.findUnique({ where: { orgId: ctx.principal.orgId } });
    if (!conn) {
      throw new TRPCError({
        code: 'PRECONDITION_FAILED',
        message: 'Set up single sign-on first — recovery codes are the way back in when it stops working.',
      });
    }
    // the spent ones stay: "an admin signed in with a break-glass code on the
    // 4th" is what a security review asks about, and a deleted row answers
    // nothing. Only what is still live is withdrawn.
    await ctx.prisma.ssoRecoveryCode.deleteMany({ where: { orgId: ctx.principal.orgId, usedAt: null } });
    const { codes, hashes } = newRecoveryCodes();
    await ctx.prisma.ssoRecoveryCode.createMany({
      data: hashes.map((codeHash) => ({ orgId: ctx.principal.orgId, codeHash })),
    });
    await recordAudit(ctx.prisma, {
      orgId: ctx.principal.orgId, userId: ctx.principal.userId, actor: ctx.principal.name,
      action: 'regenerated single sign-on recovery codes',
      target: `${codes.length} codes`, ip: ctx.ip,
    });
    return { codes };
  }),

  deleteSso: adminProcedure.mutation(async ({ ctx }) => {
    await ctx.prisma.ssoConnection.deleteMany({ where: { orgId: ctx.principal.orgId } });
    // the break-glass goes with the door. A code left behind unlocks nothing —
    // `recoveryLogin` refuses a workspace that does not enforce SSO — but it is
    // still a live credential on a row, and the next time the firm federates
    // they would be handed a sheet that is already somewhere else.
    await ctx.prisma.ssoRecoveryCode.deleteMany({ where: { orgId: ctx.principal.orgId } });
    await recordAudit(ctx.prisma, {
      orgId: ctx.principal.orgId, userId: ctx.principal.userId, actor: ctx.principal.name,
      action: 'removed single sign-on', target: 'identity provider', ip: ctx.ip,
    });
    return { ok: true };
  }),

  /**
   * Workspace audit trail — every recorded action across the org's deals,
   * newest first. Admin-only; feeds the Settings audit-log panel.
   */
  auditLog: adminProcedure
    .input(z.object({ limit: z.number().int().min(1).max(500).default(200) }).prefault({}))
    .query(async ({ ctx, input }) => {
      const events = await ctx.prisma.activityEvent.findMany({
        where: { orgId: ctx.principal.orgId },
        orderBy: { at: 'desc' },
        take: input.limit,
      });
      // org-level events — sign-ins, invites, plan changes — carry no deal
      const dealIds = [...new Set(events.map((e) => e.dealId).filter((id): id is string => !!id))];
      const deals = await ctx.prisma.deal.findMany({ where: { id: { in: dealIds } }, select: { id: true, name: true } });
      const nameOf = new Map(deals.map((d) => [d.id, d.name]));
      return events.map((e) => ({ ...e, dealName: e.dealId ? (nameOf.get(e.dealId) ?? null) : null }));
    }),

  /**
   * GDPR data portability: one JSON file with everything the workspace owns.
   *
   * The table list comes from the schema, not from a list kept here — see
   * org-export.ts for what the hand-kept version had quietly lost. Credentials
   * are removed by field name on the way out, and pence stay pence.
   */
  exportData: adminProcedure.query(async ({ ctx }) => {
    const orgId = ctx.principal.orgId;
    const file = await exportWorkspace(ctx.prisma, orgId);
    const anyDeal = await ctx.prisma.deal.findFirst({ where: { orgId }, select: { id: true } });
    await ctx.prisma.activityEvent.create({
      data: {
        orgId,
        dealId: anyDeal?.id ?? null,
        actor: ctx.principal.name,
        action: 'exported workspace data',
        target: `${Object.keys(file.data).length} tables`,
      },
    });
    return { ...file, exportedBy: ctx.principal.name } as Record<string, unknown>;
  }),

  /**
   * GDPR right to erasure: permanently delete the workspace and everything in
   * it. Admin-only, and the caller must type the organisation's exact name.
   */
  deleteWorkspace: adminProcedure
    .input(z.object({ confirmName: z.string() }))
    .mutation(async ({ ctx, input }) => {
      const orgId = ctx.principal.orgId;
      const org = await ctx.prisma.organisation.findUnique({ where: { id: orgId } });
      if (!org) throw new TRPCError({ code: 'NOT_FOUND' });
      if (input.confirmName.trim() !== org.name) {
        throw new TRPCError({ code: 'BAD_REQUEST', message: 'Type the workspace name exactly to confirm deletion' });
      }
      // Do not erase the customer mapping while a subscription can still bill.
      // A failed Stripe call leaves the workspace intact so deletion is retryable.
      if (org.stripeCustomerId) await assertExclusiveStripeCustomer(ctx.prisma, org.stripeCustomerId, org.id);
      await stopWorkspaceBilling(org.stripeCustomerId);
      // Children first (no orgId of their own), then org-scoped rows, then the org
      await ctx.prisma.$transaction(await orgCascadeDeletes(ctx.prisma, orgId));
      return { deleted: true };
    }),
});
