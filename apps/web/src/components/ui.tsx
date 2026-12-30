import { type CSSProperties, type ReactNode, useEffect, useRef, useState } from 'react';
import { Link, NavLink } from 'react-router-dom';
import { assetClass } from '@apex/types/asset-classes';
import { assetFamilyTag, avatarGradients, brand, brandInk, brandMarkGradient, onFill, personGradientNone, status as statusTokens, type StatusKey } from '@apex/ui-tokens';
import { focusableWithin, nextFocus } from '../lib/focus-trap';
import { getPrincipal, trpc } from '../lib/trpc';
import { READ_ONLY_MESSAGE, isViewOnly } from '../lib/read-only';
import { loadFailure, type TRPCErrorLike } from '../lib/load-failure';

// ---------- Brand ----------

export function BrandMark({ size = 28 }: { size?: number }) {
  return (
    <span
      className="inline-flex items-center justify-center rounded-[8px] shrink-0"
      style={{ width: size, height: size, background: brandMarkGradient }}
    >
      <svg width={size * 0.6} height={size * 0.6} viewBox="0 0 24 24" fill="none" stroke={onFill} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M6 20V4h7a5 5 0 0 1 0 10H6" />
      </svg>
    </span>
  );
}

export function BrandLockup() {
  return (
    <Link to="/" className="flex items-center gap-2.5">
      <BrandMark />
      <span className="text-[15.5px] font-bold tracking-[-0.3px]">
        Plot<span className="text-brand-ink">Merit</span>
      </span>
    </Link>
  );
}

/**
 * Portals are client-facing, so a buyer or investor sees the FIRM's mark and
 * name where an internal user sees PlotMerit's. Same rule as the documents: the
 * product is ours, what the client looks at is theirs.
 */
function PortalLockup() {
  const { data: firm } = trpc.org.firm.useQuery(undefined, { staleTime: 5 * 60_000 });
  return (
    <span className="flex items-center gap-2.5">
      <FirmMark logoUrl={firm?.logoUrl} size={28} alt={`${firm?.name ?? 'Firm'} logo`} />
      <span className="text-[15.5px] font-bold tracking-[-0.3px] truncate max-w-[260px]">{firm?.name ?? 'PlotMerit'}</span>
    </span>
  );
}

const GLOBAL_NAV: Array<[string, string]> = [
  ['/board', 'Pipeline'],
  ['/calendar', 'Calendar'],
  ['/benchmarking', 'Benchmarking'],
  ['/investors', 'Investors'],
  ['/integrations', 'Integrations'],
  ['/settings', 'Settings'],
];


/** Light/dark toggle — persists to localStorage, defaults to system preference. */
export function ThemeToggle() {
  const [dark, setDark] = useState(() => document.documentElement.classList.contains('dark'));
  return (
    <button
      className="w-8 h-8 rounded-[9px] grid place-items-center text-ink-3 hover:text-ink hover:bg-sunken-2 shrink-0"
      aria-label={dark ? 'Switch to light mode' : 'Switch to dark mode'}
      title={dark ? 'Light mode' : 'Dark mode'}
      onClick={() => {
        const next = !dark;
        document.documentElement.classList.toggle('dark', next);
        localStorage.setItem('apex_theme', next ? 'dark' : 'light');
        setDark(next);
      }}
    >
      {dark ? (
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41" /></svg>
      ) : (
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" /></svg>
      )}
    </button>
  );
}

/** 56px sticky top bar: brand lockup → breadcrumb → global nav (internal) → status/actions. */
export function TopBar({ crumb, right }: { crumb?: ReactNode; right?: ReactNode }) {
  const principal = getPrincipal();
  const internal = principal?.principalType === 'internal';
  /**
   * A view-only member should learn that from the app, not from a refusal.
   *
   * The API now enforces what the team screen has always claimed — a VIEWER's
   * permission is "View" — so every write is refused with a message naming the
   * way out. Without this chip the first a member hears of it is an error toast
   * on work they have already done, which reads as a broken app rather than as
   * a permission.
   *
   * The chip says which. The write controls themselves are greyed out by
   * `Button writes` and `writeAttrs()`, and `lib/write-controls.test.ts` holds
   * that every control reaching a mutation carries one of the two.
   */
  const viewOnly = isViewOnly(principal);
  return (
    <header
      className="sticky top-0 z-40 h-14 flex items-center gap-3 px-5"
      style={{
        background: 'rgb(var(--surface, 255 255 255) / 0.82)',
        backdropFilter: 'blur(18px) saturate(1.6)',
        WebkitBackdropFilter: 'blur(18px) saturate(1.6)',
        borderBottom: '1px solid rgb(var(--ink, 22 32 27) / 0.07)',
      }}
    >
      {internal ? <BrandLockup /> : <PortalLockup />}
      {crumb && (
        <>
          <span className="text-ink-3b" aria-hidden="true">/</span>
          {/* the crumb is what gives way: it truncates before a screen's own controls are pushed off the header */}
          <span className="text-[13.5px] font-medium text-ink-2 truncate max-w-[420px] min-w-[60px]">{crumb}</span>
        </>
      )}
      {internal && (
        /* from 1400px, not lg: below that the seven labels left the deal screens' own
           controls — Save, Export, Versions — scrolled out of sight behind a hidden
           scrollbar (measured: the appraisal's Save button 18px past the header at
           1280). Below it the Hub, one click on the lockup, carries the same links. */
        <nav className="ml-5 hidden min-[1400px]:flex shrink-0 items-center gap-1" aria-label="Global">
          {GLOBAL_NAV.map(([to, label]) => (
            <NavLink
              key={to}
              to={to}
              className="px-2.5 py-1.5 rounded-[8px] text-[12.5px] font-medium transition-colors"
              style={({ isActive }) => ({
                color: isActive ? 'rgb(var(--brand-ink, 20 80 59))' : 'rgb(var(--ink-2b, 110 114 105))',
                background: isActive ? 'rgb(var(--tint-success, 236 243 239))' : 'transparent',
                fontWeight: isActive ? 600 : 500,
              })}
            >
              {label}
            </NavLink>
          ))}
        </nav>
      )}
      {/* on a phone the slot still scrolls (the header is 390px wide and a screen's controls
          are not); from lg it is its full width and the crumb gives way instead */}
      <div className="ml-auto flex items-center gap-2.5 min-w-0 overflow-x-auto [scrollbar-width:none] lg:flex-none lg:overflow-visible">
        {viewOnly && (
          <span className="flex-none" title="Your account has view-only access to this workspace. An administrator can change your role under Settings → Team.">
            <StatusChip status="neutral" label="View only" />
          </span>
        )}
        <ThemeToggle />
        {right}
      </div>
    </header>
  );
}

// ---------- Text blocks ----------

export function EyebrowTitle({ eyebrow, title, sub, actions }: { eyebrow: string; title: string; sub?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="flex items-end justify-between gap-4 flex-wrap">
      <div>
        <div className="eyebrow">{eyebrow}</div>
        <h1 className="mt-1.5 text-[32px] font-bold tracking-[-1.2px] leading-tight">{title}</h1>
        {sub && <div className="mt-1 text-[13.5px] text-ink-2">{sub}</div>}
      </div>
      {actions && <div className="flex items-center gap-2.5">{actions}</div>}
    </div>
  );
}

// ---------- Cards ----------

export function StatCard({ label, value, tone, sub }: { label: string; value: ReactNode; tone?: string; sub?: ReactNode }) {
  return (
    <div className="flex-1 min-w-[130px] bg-surface rounded-card shadow-rest px-4 py-3.5">
      <div className="label-mono text-ink-3">{label}</div>
      <div className="fig mt-1.5 text-[23px] font-semibold tracking-[-1px]" style={tone ? { color: tone } : undefined}>
        {value}
      </div>
      {sub && <div className="mt-0.5 text-[11.5px] text-ink-3">{sub}</div>}
    </div>
  );
}

/**
 * The mark on client-facing documents: the firm's own logo when they have
 * uploaded one, otherwise PlotMerit's. Documents belong to the firm; the app chrome
 * stays PlotMerit.
 */
export function FirmMark({ logoUrl, size = 32, alt }: { logoUrl?: string | null; size?: number; alt?: string }) {
  if (logoUrl) {
    return (
      <img
        src={logoUrl}
        alt={alt ?? 'Firm logo'}
        style={{ height: size, maxWidth: size * 4.5, objectFit: 'contain', display: 'block' }}
      />
    );
  }
  return <BrandMark size={size} />;
}

/**
 * A titled surface. `level` is the heading level its title renders at, and
 * it exists because a heading's LEVEL is decided by where the panel SITS,
 * which only the caller knows.
 *
 * Measured in the browser before it existed, signed in, on every screen:
 * the frame's hidden `h1` had given the working screens a root, and every
 * panel under it still rendered `h3`, so Settings read h1 → h3 fourteen
 * times over with no `h2` anywhere, and so did the appraisal, costs, sales,
 * engagement, site pack, workbench and investors. A screen reader's "next
 * heading" stepped from the page straight into a subsection.
 *
 * Default 3, so nothing changed until a caller opted in. A panel directly
 * under the page passes `level={2}`; one nested inside a section that has
 * its own `h2` (the cost monitor's "Actions" panel under "Contractors &
 * actions") stays at 3. The classes are the same at every level — the size
 * is explicit, so the tag changes and no pixel moves.
 *
 * `lib/headings.test.ts` cannot see any of this and says so: it counts the
 * literal `<hN` tags in each route file, and this `h2` is rendered here.
 * The rendered outline is proved by `e2e/headings.spec.ts`, which walks
 * every route and refuses a heading more than one level below the one
 * before it.
 *
 * `title` is the section's NAME and is TYPED `string`, so it always becomes a
 * heading and the compiler refuses anything else. It used to be a `ReactNode`
 * rendered bare, and that silently cost thirteen sections their place in the
 * outline: a title written as `<span className="text-[13px] font-semibold">`
 * reads exactly like every other panel title on the screen and sat in no
 * heading at all. Measured in the browser: five such names on the deal
 * overview, four on Comparables, and three more on cards built by hand rather
 * than from this primitive — every one of them a screen a valuer works in
 * daily. The type is the guard, and it is better than a sweep because it names
 * the prop at the call site before the code runs.
 *
 * `titleClassName` is why a string is enough. The nine names that were spans
 * were spans only to carry a size (13px, 14px, 17px against the house 16px),
 * and putting those same classes on the heading makes it render identically —
 * measured, to the pixel. Wrapping the span in a heading instead does NOT:
 * a class-less `h2` takes the inherited 14px/21px line box rather than the
 * span's 13px/19.5px, which grew the header row by a pixel and pushed
 * everything below it down. That is the whole reason the class goes on the
 * heading rather than around it.
 *
 * `header` is the way out, for a header row that is NOT a name: the appraisal's
 * phase panel, whose title is the editable phase-name field (a heading around a
 * text box names nothing — the input carries its own `aria-label`), and the
 * three rows that pair a name with something else, where wrapping everything
 * would fold a sentence or a figure into the heading's accessible name. Those
 * put the heading on the name line themselves. Anything with `header` owns its
 * own semantics; anything with `title` gets them here.
 */
export function Panel({ title, titleClassName, header, right, children, className = '', accent, level = 3 }: { title?: string; titleClassName?: string; header?: ReactNode; right?: ReactNode; children: ReactNode; className?: string; accent?: string; level?: 2 | 3 | 4 }) {
  const Heading = `h${level}` as const;
  const name = !title ? null : <Heading className={titleClassName ?? 'text-[16px] font-semibold tracking-[-0.3px]'}>{title}</Heading>;
  const head = header ?? name;
  return (
    <section
      className={`bg-surface rounded-panel shadow-rest p-5 sm:p-6 ${className}`}
      style={accent ? { borderTop: `3px solid ${accent}` } : undefined}
    >
      {(head || right) && (
        <div className="flex items-center justify-between mb-3.5">
          {head}
          {right}
        </div>
      )}
      {children}
    </section>
  );
}

// ---------- Status ----------

export function StatusChip({ status, label }: { status: StatusKey; label: string }) {
  const t = statusTokens[status];
  return (
    <span className="label-mono inline-flex items-center rounded-[7px] px-2 py-[3px]" style={{ color: t.text, background: t.bg }}>
      {label}
    </span>
  );
}

export function Dot({ color, size = 7 }: { color: string; size?: number }) {
  return <span className="inline-block rounded-full shrink-0" style={{ width: size, height: size, background: color }} />;
}

/**
 * The asset class chip.
 *
 * Both halves come from the taxonomy now. The text used to be
 * `type.replace('_', '-')` — the stored code with its FIRST underscore swapped
 * — which reads acceptably for the four codes it was written against and for
 * nothing else, and the colour used to fall back to INDUSTRIAL, so an
 * uncoloured class got a confident green chip. An unknown code now prints
 * itself in the neutral chip, which is what "we do not know this one" looks
 * like.
 */
export function AssetTag({ type }: { type: string }) {
  const cls = assetClass(type);
  const t = cls ? assetFamilyTag[cls.family] : { text: statusTokens.neutral.text, bg: statusTokens.neutral.bg };
  return (
    <span className="label-mono inline-flex rounded-[6px] px-1.5 py-[2px]" style={{ color: t.text, background: t.bg }}>
      {cls?.tag ?? type}
    </span>
  );
}

export function Avatar({ initials, size = 26 }: { initials: string; size?: number }) {
  return (
    <span
      className="inline-flex items-center justify-center rounded-full text-white font-semibold shrink-0"
      style={{ width: size, height: size, fontSize: size * 0.38, background: avatarGradients[initials] ?? personGradientNone }}
      title={initials}
    >
      {initials}
    </span>
  );
}

// ---------- Controls ----------

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger';
export type ButtonSize = 'sm' | 'md' | 'lg';

const BTN_STYLES: Record<ButtonVariant, string> = {
  primary: 'text-white hover:[filter:brightness(1.07)]',
  secondary: 'bg-surface text-ink-2 hover:bg-sunken',
  ghost: 'text-ink-2 hover:bg-sunken-2',
  danger: 'bg-surface text-status-red hover:bg-status-red-bg',
};
const BTN_CHROME: Record<ButtonVariant, React.CSSProperties> = {
  // subtle top-light gradient + inner highlight — tactile, Apple-style primary
  primary: {
    background: `linear-gradient(180deg,${brand[600]} 0%,${brand[700]} 100%)`,
    boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.14), 0 1px 2px rgba(20,30,25,0.18), 0 6px 16px -8px rgba(20,80,59,0.45)',
  },
  secondary: { border: '1px solid rgb(var(--control-border))', boxShadow: '0 1px 2px rgba(20,30,25,0.05)' },
  ghost: {},
  danger: { border: '1px solid rgb(var(--status-red))', boxShadow: '0 1px 2px rgba(20,30,25,0.05)' },
};
const BTN_SIZES: Record<ButtonSize, string> = {
  sm: 'px-3 h-[31px] text-[12px] rounded-[10px] gap-1',
  md: 'px-4 h-[38px] text-[13px] rounded-[12px] gap-1.5',
  lg: 'px-6 h-[46px] text-[14.5px] rounded-[14px] gap-2',
};

export function SpinnerRing({ size = 14, className = '' }: { size?: number; className?: string }) {
  return (
    <svg
      className={`animate-spin ${className}`}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="9" stroke="currentColor" strokeOpacity="0.25" strokeWidth="3" />
      <path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
    </svg>
  );
}

export function Button({
  children,
  onClick,
  variant = 'primary',
  size = 'md',
  type = 'button',
  disabled,
  writes,
  loading,
  to,
  className = '',
  ariaLabel,
  title,
}: {
  children: ReactNode;
  onClick?: () => void;
  variant?: ButtonVariant;
  size?: ButtonSize;
  type?: 'button' | 'submit';
  disabled?: boolean;
  /**
   * This control changes something. A view-only member sees it greyed out with
   * the reason on hover, rather than filling in the form behind it and being
   * refused afterwards.
   *
   * Marking is per-site because nothing can infer it: `onClick` covers "Delete
   * unit" and "Close drawer" alike, and this app has no shared input primitive
   * to disable instead. What makes that safe is that marking is an AFFORDANCE,
   * not the rule — the rule is the read-only tRPC link in `lib/trpc.ts`, which
   * sees all ninety-eight mutations and refuses them whether or not anyone
   * remembered this prop. An unmarked write button is a rough edge, not a hole —
   * and since `lib/write-controls.test.ts` it is a build failure naming the
   * line, because "a rough edge" read from the member's side is a confirm
   * dialog for a deletion they agree to and are then refused. A raw element
   * that cannot take this prop spreads `writeAttrs()` instead.
   */
  writes?: boolean;
  /** Shows a spinner and disables the control — wire to mutation.isPending. */
  loading?: boolean;
  /** Renders a react-router Link with identical chrome (client-side nav CTA). */
  to?: string;
  className?: string;
  /** an accessible name when the visible text repeats across rows ("Edit", "Remove") */
  ariaLabel?: string;
  /** a hover explanation; the read-only reason wins when the control is blocked */
  title?: string;
}) {
  const blocked = !!writes && isViewOnly(getPrincipal());
  disabled = disabled || blocked;
  const cls = `inline-flex items-center justify-center font-semibold select-none transition-[transform,filter,background-color,box-shadow] duration-150 active:scale-[0.97] disabled:opacity-50 disabled:cursor-not-allowed disabled:active:scale-100 motion-reduce:transition-none motion-reduce:active:scale-100 ${BTN_SIZES[size]} ${BTN_STYLES[variant]} ${className}`;
  const inner = (
    <>
      {loading && <SpinnerRing size={size === 'lg' ? 16 : 13} />}
      {children}
    </>
  );
  if (to && !disabled && !loading) {
    return (
      <Link to={to} className={cls} style={BTN_CHROME[variant]} aria-label={ariaLabel} title={title}>
        {inner}
      </Link>
    );
  }
  return (
    <button
      type={type}
      disabled={disabled || loading}
      onClick={onClick}
      className={cls}
      style={BTN_CHROME[variant]}
      aria-label={ariaLabel}
      title={blocked ? READ_ONLY_MESSAGE : title}
    >
      {inner}
    </button>
  );
}

/**
 * `Button writes` for an element that is not a `Button`.
 *
 * The destructive controls are raw icon `<button>`s with their own chrome, and
 * the share checkboxes, role pickers and "type then press Enter" inputs are
 * raw elements too — none of them can take the prop, which is why every one of
 * them was live for a view-only member (measured: the pipeline's "Advance
 * stage →" on every card, every "Remove" on comparables and scenarios, every
 * "Complete task" and "Delete task" on the calendar). Spread this AFTER the
 * element's own `disabled`: when the member may write it contributes nothing
 * but the title, so `disabled={x.isPending}` keeps its meaning; when they may
 * not, it wins.
 */
export function writeAttrs(title?: string): { disabled?: true; title?: string } {
  if (isViewOnly(getPrincipal())) return { disabled: true, title: READ_ONLY_MESSAGE };
  return title === undefined ? {} : { title };
}

/** Segmented control — iOS-style: white pill glides on a recessed track. */
export function SegmentedToggle<T extends string>({ options, value, onChange }: { options: Array<[T, string]>; value: T; onChange: (v: T) => void }) {
  return (
    <div
      className="inline-flex rounded-[12px] p-[3px] gap-[2px]"
      // the rail was a hardcoded light grey: a light bar glaring at 15.69:1 against
      // the dark canvas. Tokenised so it recesses under the panel in both themes.
      style={{ background: 'rgb(var(--toggle-track, 237 236 230))', boxShadow: 'inset 0 1px 2px rgba(20,30,25,0.06)' }}
      role="tablist"
    >
      {options.map(([k, label]) => {
        const on = value === k;
        return (
          <button
            key={k}
            role="tab"
            aria-selected={on}
            onClick={() => onChange(k)}
            // unselected was --inactive on the rail: 2.76:1, failing AA in LIGHT
            // before dark mode was even involved. --ink-2 gives 4.99 / 8.14.
            className={`px-3.5 py-1.5 rounded-[10px] text-[12.5px] transition-colors ${on ? 'bg-surface text-brand-ink font-semibold' : 'text-ink-2 font-medium hover:text-ink'}`}
            style={
              on
                ? {
                    // elevation reads in light; the hairline ring is what separates
                    // the pill from the rail in dark, where a black shadow does nothing
                    boxShadow:
                      '0 1px 3px rgba(20,30,25,0.10), 0 1px 1px rgba(20,30,25,0.05), 0 0 0 1px rgb(var(--toggle-pill-ring, 255 255 255))',
                  }
                : undefined
            }
          >
            {label}
          </button>
        );
      })}
    </div>
  );
}

export function ProgressBar({ pct, color = brandInk, height = 6 }: { pct: number; color?: string; height?: number }) {
  return (
    <div className="rounded-[3px] bg-border-std overflow-hidden" style={{ height }}>
      <div className="h-full rounded-[3px] transition-all" style={{ width: `${Math.max(0, Math.min(100, pct))}%`, background: color }} />
    </div>
  );
}

/**
 * A surface this plan does not include.
 *
 * Deliberately a PANEL and not a hidden nav item. Hiding benchmarking from a
 * Starter workspace makes it undiscoverable, and a feature nobody can see is a
 * feature nobody upgrades for — the locked surface IS the upsell. It says what
 * the feature is, which plan carries it, and gives one route to change that.
 *
 * It is never the protection. Every gated procedure refuses on the server, so a
 * stale cache or a devtools edit changes what is drawn and nothing else.
 */
export function PlanLocked({
  feature,
  plan,
  children,
  cta = true,
}: {
  feature: string;
  plan: string;
  children: ReactNode;
  cta?: boolean;
}) {
  return (
    <EmptyState
      icon={<Icon d="M7 11V7a5 5 0 0 1 10 0v4|M5 11h14v10H5z" size={22} />}
      title={`${feature} is included from ${plan}`}
      cta={
        cta ? (
          <Link to="/settings">
            {/* Settings is one scrolling page, and Billing is its second panel —
                a hash deep-link would need scroll restoration this app does not
                have, and a CTA that lands you nowhere is worse than one scroll */}
            <Button variant="primary">See plans</Button>
          </Link>
        ) : undefined
      }
    >
      {children}
    </EmptyState>
  );
}

/**
 * Nothing is here — and WHY nothing is here.
 *
 * "No comparable evidence yet" is a claim about the firm's record, and a
 * screen whose query just failed does not know it. Measured by refusing every
 * query and walking the app signed in: sixteen empty states across eleven
 * screens asserted it anyway, among them "Nobody is on the register yet" and
 * "No cost plan on this deal yet" — a valuer reading either would go looking
 * for work that is in fact sitting there unreachable. The toast that appears
 * beside them is transient and gone by the time anyone reads the panel.
 *
 * The failure belongs HERE rather than in a component of its own, because the
 * empty state and the failure answer the same question in the same place, and
 * a site that must pass `error` to say "nothing yet" cannot say it without
 * having looked. `lib/load-failure.ts` decides what the failure means; this
 * only renders it, and offers a retry exactly when a second attempt could
 * plausibly work.
 */
export function EmptyState({
  icon,
  title,
  children,
  cta,
  error,
  what,
  onRetry,
  level,
}: {
  icon?: ReactNode;
  title?: ReactNode;
  /** the copy shown when there really is nothing; omitted when a site only has a failure to show */
  children?: ReactNode;
  cta?: ReactNode;
  /** the query's error — when set, the failure is shown INSTEAD of the copy above */
  error?: TRPCErrorLike | null;
  /** what could not be loaded, for the sentence: "the comparables may be fine…" */
  what?: string;
  /** re-run the query; the control appears only when the failure is retryable */
  onRetry?: () => void;
  /**
   * The heading level this state's title carries, when this state IS the screen.
   *
   * Default: none, a `<div>`, exactly as before — because the usual caller is a
   * panel INSIDE a populated page, where the page has its own `h1` and the
   * card's name is already a heading (`section-name`), so promoting this would
   * give the screen a second `h1` and split its outline in two, which
   * `e2e/headings.spec.ts` forbids in as many words.
   *
   * `level={1}` is for the callers that return this as the WHOLE page from a
   * failure branch. Measured on 30 December with every tRPC GET refused: three
   * screens then rendered no heading of ANY level — `/portfolio/pack`, the
   * valuation workbench, and `/deal/:dealId`, which is the screen a deal opens
   * on. That is cycle 3's portal defect one layer in, and nothing could see it:
   * `screen-heading` is a static presence check and each of those files does
   * contain an `<h1`, in its populated branch, while the browser walk beside it
   * only ever drove the populated state.
   *
   * The classes are the SAME on the heading as on the div, for the reason
   * `section-name` records about `titleClassName`: wrapping the span in a
   * class-less heading takes the inherited line box instead and moves the row.
   */
  level?: 1 | 2 | 3;
}) {
  const Heading = level ? (`h${level}` as 'h1' | 'h2' | 'h3') : 'div';
  if (error) {
    const f = loadFailure(error, what ?? 'data');
    return (
      <div
        data-testid="load-error"
        data-kind={f.kind}
        role="alert"
        className="border border-dashed border-[rgb(var(--dashed,218_217_210))] rounded-[18px] py-10 px-6 flex flex-col items-center gap-1.5 text-center"
      >
        <Heading className="text-[14px] font-semibold text-ink-2 tracking-[-0.2px]">{f.title}</Heading>
        <div className="text-[12.5px] text-ink-3b leading-relaxed max-w-[360px]">{f.detail}</div>
        {f.retry && onRetry && (
          <div className="mt-2.5">
            <Button variant="secondary" size="sm" onClick={onRetry}>Try again</Button>
          </div>
        )}
      </div>
    );
  }
  return (
    <div data-testid="empty-state" className="border border-dashed border-[rgb(var(--dashed,218_217_210))] rounded-[18px] py-10 px-6 flex flex-col items-center gap-1.5 text-center">
      {icon && (
        <div className="w-11 h-11 rounded-[14px] bg-sunken-2 flex items-center justify-center text-ink-3 mb-1.5">
          {icon}
        </div>
      )}
      {title && <Heading className="text-[14px] font-semibold text-ink-2 tracking-[-0.2px]">{title}</Heading>}
      <div className="text-[12.5px] text-ink-3b leading-relaxed max-w-[360px]">{children}</div>
      {cta && <div className="mt-2.5">{cta}</div>}
    </div>
  );
}

// ---------- Listbox ----------

/** Styled replacement for native <select> — trigger + token-surfaced menu, full keyboard/ARIA. */
export function Listbox({
  value,
  options,
  onChange,
  ariaLabel,
  className = '',
  alignRight = false,
}: {
  value: string;
  options: Array<{ value: string; label: string }>;
  onChange: (v: string) => void;
  ariaLabel: string;
  className?: string;
  alignRight?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [activeIdx, setActiveIdx] = useState(() => Math.max(0, options.findIndex((o) => o.value === value)));
  const wrapRef = useRef<HTMLDivElement>(null);
  const current = options.find((o) => o.value === value);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]);

  const openMenu = () => {
    setActiveIdx(Math.max(0, options.findIndex((o) => o.value === value)));
    setOpen(true);
  };
  const pick = (v: string) => {
    setOpen(false);
    if (v !== value) onChange(v);
  };
  const onKey = (e: React.KeyboardEvent) => {
    if (!open && (e.key === 'Enter' || e.key === ' ' || e.key === 'ArrowDown')) {
      e.preventDefault();
      openMenu();
      return;
    }
    if (!open) return;
    if (e.key === 'Escape') setOpen(false);
    else if (e.key === 'ArrowDown') { e.preventDefault(); setActiveIdx((i) => Math.min(options.length - 1, i + 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActiveIdx((i) => Math.max(0, i - 1)); }
    else if (e.key === 'Enter') { e.preventDefault(); pick(options[activeIdx]?.value ?? value); }
  };

  return (
    <div ref={wrapRef} className={`relative ${className}`} onKeyDown={onKey}>
      <button
        type="button"
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        title={current?.label}
        onClick={() => (open ? setOpen(false) : openMenu())}
        className="h-8 max-w-full inline-flex items-center gap-1.5 rounded-[10px] px-2.5 text-[11.5px] font-medium bg-surface text-ink hover:bg-sunken transition-colors"
        style={{ border: '1px solid rgb(var(--control-border))' }}
      >
        <span className="truncate">{current?.label ?? '—'}</span>
        <svg aria-hidden="true" width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" className="shrink-0 text-ink-3">
          <path d="m6 9 6 6 6-6" />
        </svg>
      </button>
      {open && (
        <div
          role="listbox"
          aria-label={ariaLabel}
          className={`absolute z-40 mt-1.5 min-w-full w-max max-w-[300px] max-h-64 overflow-y-auto bg-surface border border-border-std rounded-[12px] shadow-float py-1 ${alignRight ? 'right-0' : 'left-0'}`}
        >
          {options.map((o, i) => (
            <button
              key={o.value}
              type="button"
              role="option"
              aria-selected={o.value === value}
              onClick={() => pick(o.value)}
              onMouseEnter={() => setActiveIdx(i)}
              className={`w-full text-left px-3 py-1.5 text-[12px] flex items-center gap-2 transition-colors ${i === activeIdx ? 'bg-sunken' : ''} ${o.value === value ? 'font-medium text-ink' : 'text-ink-2'}`}
            >
              <span className="w-3 shrink-0">
                {o.value === value && (
                  <svg aria-hidden="true" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke={brandInk} strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round"><path d="m5 12 5 5 9-10" /></svg>
                )}
              </span>
              <span className="truncate">{o.label}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

// ---------- Drawer ----------

/**
 * The dialog behaviours a browser gives a `<dialog>` for free and a div does
 * not: focus goes in when it opens, stays in while it is open, and comes back
 * to whatever opened it when it closes. `useDialog` is here rather than beside
 * each overlay because there are four of them and they had four different
 * amounts of this — which is to say, three of them had none.
 *
 * Returns the ref to put on the dialog panel. See `lib/focus-trap.ts` for what
 * it can and cannot hold on to.
 */
export function useDialog(open: boolean, onClose: () => void) {
  const panel = useRef<HTMLDivElement>(null);
  const opener = useRef<HTMLElement | null>(null);

  /**
   * `onClose` is an inline arrow at every one of the six call sites, so its
   * identity changes on every render of the screen holding the drawer. With it
   * in the dependency list this effect tears down and sets up on every
   * keystroke — and its teardown gives focus back to the opener. Typing a deal
   * name into the New deal drawer would have thrown the caret out of the field
   * on the first character. The ref is what makes the effect depend on `open`
   * and nothing else while still calling the current handler.
   */
  const close = useRef(onClose);
  close.current = onClose;

  useEffect(() => {
    if (!open) return;
    // whatever had focus when this opened, so it can be given back
    opener.current = document.activeElement as HTMLElement | null;
    const node = panel.current;
    if (node) {
      const ring = focusableWithin(node);
      // the panel itself when there is nothing in it to focus — announcing the
      // dialog is still better than leaving focus behind the backdrop
      (ring[0] ?? node).focus({ preventScroll: true });
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        close.current();
        return;
      }
      if (e.key !== 'Tab' || !panel.current) return;
      const ring = focusableWithin(panel.current);
      const to = nextFocus(ring, document.activeElement as HTMLElement | null, e.shiftKey);
      if (!to) return;
      e.preventDefault();
      to.focus();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      // back where they were. Without this Escape leaves focus on <body> and
      // the next Tab restarts at the top of the document, several screens away
      // from the row the person was working on.
      opener.current?.focus?.({ preventScroll: true });
    };
  }, [open]);

  return panel;
}

export function Drawer({ open, onClose, title, children, width = 480 }: { open: boolean; onClose: () => void; title?: ReactNode; children: ReactNode; width?: number }) {
  const panel = useDialog(open, onClose);
  if (!open) return null;
  const label = typeof title === 'string' ? title : undefined;
  return (
    <div className="fixed inset-0 z-50 flex justify-end" style={{ background: 'rgba(12,18,14,0.35)', backdropFilter: 'blur(6px) saturate(1.2)' }} onClick={onClose}>
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-label={label ?? 'Panel'}
        tabIndex={-1}
        className="h-full shadow-drawer animate-slideIn overflow-y-auto rounded-l-[24px] outline-none"
        style={{
          width,
          maxWidth: '94vw',
          background: 'rgb(var(--surface, 255 255 255) / 0.94)',
          backdropFilter: 'blur(24px) saturate(1.4)',
          WebkitBackdropFilter: 'blur(24px) saturate(1.4)',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {title && (
          <div className="sticky top-0 z-10 border-b border-border-std px-5 py-4 flex items-center justify-between" style={{ background: 'rgb(var(--surface, 255 255 255) / 0.85)', backdropFilter: 'blur(12px)' }}>
            {typeof title === 'string' ? <h3 className="text-[16.5px] font-semibold tracking-[-0.3px]">{title}</h3> : title}
            {/* "×" is text, so a name check sees a name — and a screen reader
                reads "multiplication sign". The label is what makes it a control */}
            <button onClick={onClose} aria-label={label ? `Close ${label}` : 'Close'} className="text-ink-3 hover:text-ink text-[18px] leading-none px-1">
              ×
            </button>
          </div>
        )}
        <div className="p-5">{children}</div>
      </div>
    </div>
  );
}

/**
 * A message that appears because something went wrong, and is announced.
 *
 * Measured across the whole browser tree before this existed: `role="alert"`,
 * `aria-invalid` and `aria-describedby` appeared in ZERO files, against
 * seventeen places rendering a refusal in red next to the control that caused
 * it. For anyone not looking at that corner of the screen the app simply did
 * nothing — and the sharper half is that nineteen mutations declare
 * `meta: { inlineError: true }`, which SUPPRESSES the toast on the grounds that
 * the screen shows the error where it happened. It showed it in a colour.
 *
 * `role="alert"` is its own assertive live region and, unlike `role="status"`,
 * IS announced when the element carrying it is inserted with its text — which
 * is exactly how these appear. That is why this works as a component and the
 * toasts needed a persistent region instead.
 *
 * `className` is passed through rather than normalised. Four different sizes
 * are in use for this one thing across fourteen screens, which is worth
 * tidying and is not what this change is; making every refusal audible should
 * not also move type around on fourteen screens.
 */
export function FormError({ id, children, className = '' }: { id?: string; children: ReactNode; className?: string }) {
  return (
    <div id={id} role="alert" className={`text-status-red ${className}`}>
      {children}
    </div>
  );
}

// ---------- Table ----------

export function Th({ children, right, className = '' }: { children?: ReactNode; right?: boolean; className?: string }) {
  return <th className={`label-mono text-ink-3 font-semibold pb-2 px-2 ${right ? 'text-right' : 'text-left'} ${className}`}>{children}</th>;
}

export function Td({ children, right, fig, className = '', style }: { children?: ReactNode; right?: boolean; fig?: boolean; className?: string; style?: CSSProperties }) {
  return (
    <td className={`py-2.5 px-2 text-[12.5px] border-t border-border-faint ${right ? 'text-right' : ''} ${fig ? 'fig' : ''} ${className}`} style={style}>
      {children}
    </td>
  );
}

// ---------- Misc ----------

/** Content-shaped loading placeholder — prefer over a bare Spinner for panels/tables. */
export function Skeleton({ height = 14, width = '100%', className = '' }: { height?: number; width?: number | string; className?: string }) {
  return <div className={`skeleton ${className}`} style={{ height, width }} aria-hidden="true" />;
}

/** A stack of skeleton rows approximating a table/list while it loads. */
export function SkeletonRows({ rows = 5, height = 14 }: { rows?: number; height?: number }) {
  return (
    <div className="flex flex-col gap-2.5" role="status" aria-label="Loading">
      {Array.from({ length: rows }, (_, i) => (
        <Skeleton key={i} height={height} width={`${100 - (i % 3) * 9}%`} />
      ))}
    </div>
  );
}

export function Spinner() {
  return (
    <span className="inline-flex gap-1 items-center">
      {[0, 1, 2].map((i) => (
        <span key={i} className="w-1.5 h-1.5 rounded-full bg-brand-500 animate-pulseDot" style={{ animationDelay: `${i * 0.2}s` }} />
      ))}
    </span>
  );
}

/**
 * `d` is a `|`-separated list of SVG path data, one `<path>` each.
 *
 * The `?? ''` is not defensive typing — the type already says `string`. It is
 * there because of what happens when something hands this a key its glyph table
 * does not have: `undefined.split` throws INSIDE render, React unmounts the tree
 * above it, and the user gets a blank page. Measured: a Hub tile named an icon
 * with no entry and the entire home screen went white — 21 e2e specs failed at
 * the sign-in assertion, none of them anywhere near an icon. The typed tables
 * (see `Hub.tsx`) are what stop that reaching a build; this is what stops a
 * missing 18px glyph ever again costing a whole screen.
 */
export function Icon({ d, size = 16, color = 'currentColor', strokeWidth = 2 }: { d: string; size?: number; color?: string; strokeWidth?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round">
      {(d ?? '').split('|').map((p, i) => (
        <path key={i} d={p} />
      ))}
    </svg>
  );
}

/** AI sparkle glyph */
export const SPARKLE = 'M12 2l1.6 4.4L18 8l-4.4 1.6L12 14l-1.6-4.4L6 8l4.4-1.6L12 2z|M19 14l.9 2.4L22 17l-2.1.9L19 20l-.9-2.1L16 17l2.1-.6L19 14z';
