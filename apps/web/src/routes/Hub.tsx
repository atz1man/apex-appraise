import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { clearSession, getPrincipal, trpc } from '../lib/trpc';
import { fM } from '../lib/format';
import { useUnits } from '../lib/region';
import { Avatar, Button, EmptyState, Icon, Listbox, Skeleton, StatusChip, TopBar, SPARKLE } from '../components/ui';
import { heroGradient } from '@apex/ui-tokens';
import { workingDeal } from '../lib/working-deal';

const ICONS = {
  board: 'M3 5h5v14H3zM10 5h5v9h-5zM17 5h4v6h-4z',
  auto: SPARKLE,
  appraisal: 'M4 4h16v16H4z|M8 12h8|M8 8h8|M8 16h5',
  comps: 'M12 21s-7-5.5-7-11a7 7 0 0 1 14 0c0 5.5-7 11-7 11z|M12 12a2 2 0 1 0 0-4 2 2 0 0 0 0 4z',
  scenarios: 'M8 6h13|M8 12h13|M8 18h13|M3 6h.01|M3 12h.01|M3 18h.01',
  costs: 'M12 2v20|M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6',
  sales: 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2|M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z|M22 21v-2a4 4 0 0 0-3-3.87',
  dataroom: 'M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z',
  bench: 'M18 20V10|M12 20V4|M6 20v-6',
  investor: 'M12 1v22|M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6',
  integrations: 'M9 3H5a2 2 0 0 0-2 2v4|M15 3h4a2 2 0 0 1 2 2v4|M15 21h4a2 2 0 0 0 2-2v-4|M9 21H5a2 2 0 0 1-2-2v-4',
  pack: 'M12 2 2 7l10 5 10-5z|M2 12l10 5 10-5|M2 17l10 5 10-5',
} as const;

/**
 * The table above carries NO `Record<string, string>` annotation, on purpose.
 * With one, `ICONS[anything]` is typed `string` and a key that does not exist
 * reads `undefined` at run time — which `Icon` then calls `.split()` on, so a
 * missing glyph throws inside render and the WHOLE screen becomes blank.
 * Measured: the funding-pack tile below was added with no `pack` entry, the Hub
 * threw, and 21 e2e specs died at the front door — every one of them at
 * `expect(getByText('Deal tools'))`, none of them anywhere near an icon.
 * Without the annotation the compiler knows the keys and `pnpm lint` (which is
 * `tsc --noEmit`) refuses the tile instead.
 */
type IconKey = keyof typeof ICONS;

function GettingStarted({ flagshipId }: { flagshipId?: string }) {
  const { data: ob } = trpc.org.onboarding.useQuery(undefined, { staleTime: 30_000, refetchOnMount: 'always' });
  const dismissalKey = `apex_onboarding_hidden_${getPrincipal()?.userId ?? 'anonymous'}`;
  const [dismissed, setDismissed] = useState(() => localStorage.getItem(dismissalKey) === '1');
  if (!ob || dismissed) return null;
  const dealPath = (tool: string) => (flagshipId ? `/deal/${flagshipId}/${tool}` : '/board');
  const steps: Array<[done: boolean, label: string, to: string]> = [
    [ob.hasDeal, 'Create your first deal', '/board?new=1'],
    [ob.hasAppraisal, 'Save an appraisal', dealPath('appraisal')],
    [ob.hasDocument, 'Add a document to the data room', dealPath('dataroom')],
    [ob.hasComparable, 'Support the values with comparables', dealPath('comparables')],
    [ob.hasTeammate, 'Invite your team', '/settings'],
  ];
  const done = steps.filter(([d]) => d).length;
  if (done === steps.length) return null;
  const next = steps.find(([complete]) => !complete)!;
  return (
    <section className="mt-6 bg-surface border border-border-strong rounded-panel shadow-rest p-5" data-testid="getting-started">
      <div className="flex items-center gap-3 flex-wrap">
        <div className="eyebrow !mb-0">Get set up</div>
        <div className="fig text-[11.5px] text-ink-3" data-testid="getting-started-progress">{done} of {steps.length} done</div>
        <div className="flex-1 min-w-[80px] max-w-[180px] h-[5px] rounded-[3px] bg-sunken-2 overflow-hidden">
          <div className="h-full bg-brand-500 rounded-[3px] transition-all" style={{ width: `${(done / steps.length) * 100}%` }} />
        </div>
        <button
          className="ml-auto text-[11.5px] font-medium text-ink-3 hover:text-ink"
          onClick={() => {
            localStorage.setItem(dismissalKey, '1');
            setDismissed(true);
          }}
        >
          Hide
        </button>
      </div>
      <div className="mt-4 flex items-center justify-between gap-3 flex-wrap">
        <div>
          <h2 className="text-[15px] font-semibold">Your next step</h2>
          <p className="mt-1 text-[12.5px] text-ink-2">{next[1]}</p>
        </div>
        <Button to={next[2]}>Continue setup →</Button>
      </div>
      <div className="mt-3 grid gap-1.5 sm:grid-cols-2 lg:grid-cols-3">
        {steps.map(([isDone, label, to]) => (
          <Link
            key={label}
            to={to}
            className={`flex items-center gap-2.5 rounded-[10px] px-3 py-2 text-[12.5px] transition-colors ${
              isDone ? 'text-ink-3' : 'text-ink hover:bg-sunken font-medium'
            }`}
          >
            <span
              className={`w-[18px] h-[18px] rounded-full grid place-items-center shrink-0 text-[10px] font-bold ${
                isDone ? 'bg-tint-success-2 text-brand-ink' : 'border border-border-strong text-transparent'
              }`}
              aria-hidden="true"
            >
              ✓
            </span>
            <span className={isDone ? 'line-through decoration-border-strong' : ''}>{label}</span>
          </Link>
        ))}
      </div>
    </section>
  );
}

export default function Hub() {
  /** floor areas and rates in the firm's own unit — words and units only */
  const U = useUnits();
  const navigate = useNavigate();
  const principal = getPrincipal();
  const utils = trpc.useUtils();
  const { data, isLoading, error: dealsError, refetch: refetchDeals } = trpc.deals.list.useQuery({});
  const { data: org } = trpc.org.get.useQuery(undefined, { staleTime: 300_000 });
  const { data: queue } = trpc.appraisal.reviewQueue.useQuery(undefined, { staleTime: 15_000 });
  const loadSample = trpc.org.loadSampleDeal.useMutation({
    onSuccess: (res) => {
      utils.deals.list.invalidate();
      navigate(`/deal/${res.dealId}`);
    },
  });
  // the deal the firm is on — `lib/working-deal.ts` says how that is decided
  const selectionKey = `apex_working_deal_${principal?.userId ?? 'anonymous'}`;
  const [selectedDealId, setSelectedDealId] = useState(() => sessionStorage.getItem(selectionKey) ?? '');
  // Only a deal returned for this signed-in workspace can become the tool target.
  const flagship = data?.deals.find((d) => d.id === selectedDealId) ?? workingDeal(data?.deals);
  // icon tile tints by tool category — appraise green, site amber, sell blue, records purple
  const TOOL_TINTS: Record<string, string> = {
    appraise: 'bg-tint-success text-brand-ink',
    site: 'bg-status-amber-bg text-status-amber',
    sell: 'bg-status-blue-bg text-status-blue',
    records: 'bg-status-purple-bg text-status-purple',
  };
  const dealTools: Array<[IconKey, string, string, string, string]> = flagship
    ? [
        ['auto', 'Auto-Appraisal', 'Documents in → appraisal out, AI or manual', `/deal/${flagship.id}/auto`, 'appraise'],
        ['appraisal', 'Development appraisal', 'Residual, cashflow, finance & returns', `/deal/${flagship.id}/appraisal`, 'appraise'],
        ['comps', 'Comparables', `Adjustment grid → supported £/${U.unit}`, `/deal/${flagship.id}/comparables`, 'appraise'],
        ['comps', 'Site evidence', 'Maps, recorded sales, planning & EPCs', `/deal/${flagship.id}/sitepack`, 'site'],
        ['scenarios', 'Scenarios', 'Compare scheme options side-by-side', `/deal/${flagship.id}/scenarios`, 'appraise'],
        ['costs', 'Cost monitoring', 'Budget vs actual, contractors, photo log', `/deal/${flagship.id}/costs`, 'site'],
        ['sales', 'Sales & lettings', 'Unit tracker, progression, rent roll', `/deal/${flagship.id}/sales`, 'sell'],
        ['dataroom', 'Data room', 'Deal documents with live extraction', `/deal/${flagship.id}/dataroom`, 'records'],
        ['appraisal', 'Appraisal report', 'Print-ready investment pack + Red Book', `/deal/${flagship.id}/report`, 'records'],
        ['comps', 'Field inspection', 'Mobile capture → valuation workbench', '/field', 'site'],
        ['bench', 'Benchmarking', 'Consented scheme benchmarks and coverage', '/benchmarking', 'appraise'],
        // the register, not the LP's own page: an internal user is not an LP, and
        // `investors.myPosition` answered them FORBIDDEN
        ['investor', 'Investors', 'The register — holdings, distributions, capital calls, portal logins', '/investors', 'sell'],
        ['board', 'Pipeline board', 'Every deal across the lifecycle', '/board', 'appraise'],
        // The lender-facing book — exposure, covenants, exceptions, paginated to
        // A4. It was complete, tested and reachable only by typing the URL: every
        // one of its e2e specs opens it with `page.goto`, which is the tell.
        ['pack', 'Portfolio funding pack', 'The book as a lender receives it — exposure, covenants, exceptions', '/portfolio/pack', 'records'],
        ['integrations', 'Integrations', 'Supported feeds, coverage & credentials', '/integrations', 'records'],
      ]
    : [];

  const R = data?.rollup;
  return (
    <div className="min-h-screen">
      <TopBar
        crumb="Home"
        right={
          <>
            {principal && <Avatar initials={principal.initials} />}
            <button
              className="text-[12px] text-ink-3 hover:text-ink"
              onClick={() => {
                clearSession();
                navigate('/login');
              }}
            >
              Sign out
            </button>
          </>
        }
      />
      <main className="max-w-[1480px] mx-auto px-4 sm:px-6 pb-14">
        {/* dark evergreen hero with live portfolio summary */}
        <section
          className="relative overflow-hidden mt-6 rounded-[22px] p-6 sm:p-8 text-white shadow-dark-card"
          style={{ background: heroGradient }}
        >
          {/* soft accent bloom + hairline top edge give the flat gradient physical depth */}
          <div
            aria-hidden
            className="absolute inset-0 pointer-events-none rounded-[22px]"
            style={{
              background: 'radial-gradient(640px 320px at 88% -30%, rgba(63,216,148,0.16), transparent 70%)',
              boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.07), inset 0 0 0 1px rgba(255,255,255,0.03)',
            }}
          />
          <div className="relative font-mono uppercase text-[11px] tracking-[2px] text-accent-muted-3 font-semibold">
            {org?.name ?? ' '} · {new Date().toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' })}
          </div>
          <h1 className="relative mt-2 text-[26px] sm:text-[34px] font-bold tracking-[-1.4px] leading-tight">
            One connected workfile,
            <br />
            sourcing to completion.
          </h1>
          {/*
            * `isLoading || !R` is true of a FAILURE too, so a refused
            * `deals.list` left this row of portfolio figures shimmering for
            * ever on the screen the app opens on. `dealsError` was already
            * destructured above and consulted further down the page — the
            * failure was shown THERE and this row went on loading beside it,
            * which tells a reader something broke and then leaves them
            * watching the headline numbers that will never arrive. Measured on
            * 30 December: ten skeletons still shimmering fourteen seconds
            * after the GETs were answered 500.
            */}
          {dealsError ? (
            <div className="relative mt-7 max-w-[520px]">
              <EmptyState error={dealsError} what="portfolio" onRetry={() => void refetchDeals()} />
            </div>
          ) : isLoading || !R ? (
            <div className="relative mt-7 flex flex-wrap gap-6 sm:gap-8" role="status" aria-label="Loading">
              {Array.from({ length: 5 }, (_, i) => (
                <div key={i} className="opacity-25">
                  <Skeleton height={10} width={90} />
                  <Skeleton height={24} width={72} className="mt-2" />
                </div>
              ))}
            </div>
          ) : (
            <div className="relative mt-7 flex flex-wrap gap-6 sm:gap-8">
              {(
                [
                  ['Pipeline GDV', fM(R.pipelineGdv)],
                  ['Weighted GDV', fM(R.weightedGdv)],
                  ['Forecast profit', fM(R.forecastProfit)],
                  ['Equity required', fM(R.equityRequired)],
                  ['Active deals', String(R.activeCount)],
                ] as Array<[string, string]>
              ).map(([label, value]) => (
                <div key={label}>
                  <div className="font-mono uppercase text-[10px] tracking-[1.5px] text-accent-muted-2">{label}</div>
                  <div className="fig mt-1 text-[24px] font-semibold tracking-[-1px] text-accent-300">{value}</div>
                </div>
              ))}
            </div>
          )}
        </section>

        {dealsError && <div role="alert" className="mt-6 rounded-panel border border-border-strong bg-surface p-5">
          <p className="text-[13px] text-ink-2">Your deals could not be loaded. Retry to open your workfiles.</p>
          <Button className="mt-3" onClick={() => void refetchDeals()}>Retry deals</Button>
        </div>}
        <GettingStarted flagshipId={flagship?.id} />

        {/* empty-workspace onboarding for freshly registered orgs */}
        {data && data.deals.length === 0 && (
          <section className="mt-9 border border-dashed border-[rgb(var(--dashed,218_217_210))] rounded-panel bg-surface p-6 sm:p-10 text-center">
            <div className="eyebrow">Get started</div>
            <h2 className="mt-1.5 text-[22px] font-bold tracking-[-0.6px]">Add your first deal</h2>
            <p className="mt-2 text-[13.5px] text-ink-2 max-w-[460px] mx-auto leading-relaxed">
              Create a deal, then enter your scheme manually or extract assumptions from documents.
              Review the inputs, save your appraisal and prepare the report.
            </p>
            <div className="mt-5 flex items-center justify-center gap-2.5 flex-wrap">
              {/* straight into the form. Landing on the board — where the same
                  words appear again as a button — made the user click "New deal
                  from documents" twice to reach one form. */}
              <Button to="/board?new=1">New deal from documents →</Button>
              <Button writes variant="secondary" loading={loadSample.isPending} onClick={() => loadSample.mutate()}>
                {loadSample.isPending ? 'Setting up your sample…' : 'Explore with a sample deal'}
              </Button>
            </div>
          </section>
        )}

        {/* What is waiting — the workflow is worthless if you have to open a deal
            to find out something needs you. Rendered only when there IS something:
            an empty "nothing to review" panel is furniture. */}
        {(queue?.awaitingReview.length || queue?.returnedToMe.length) ? (
          <section className="mt-9" data-review-queue>
            <div className="eyebrow">Review</div>
            <h2 className="mt-1 text-[21px] font-bold tracking-[-0.5px]">
              {queue.awaitingReview.length > 0 ? 'Waiting on you' : 'Back with you'}
            </h2>
            <div className="mt-4 grid gap-3" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(320px, 1fr))' }}>
              {[
                ...queue.awaitingReview.map((v) => ({ ...v, mine: false })),
                ...queue.returnedToMe.map((v) => ({ ...v, mine: true })),
              ].map((v) => (
                <Link
                  key={v.id}
                  to={`/deal/${v.dealId}/appraisal`}
                  className="bg-surface border border-border-strong rounded-panel shadow-rest p-4 hover:shadow-lift transition-shadow"
                >
                  <div className="flex items-center gap-2">
                    <StatusChip status={v.mine ? 'red' : 'amber'} label={v.mine ? 'CHANGES REQUESTED' : 'IN REVIEW'} />
                    <span className="fig ml-auto text-[10.5px] text-ink-3">
                      {v.submittedAt
                        ? new Date(v.submittedAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })
                        : ''}
                    </span>
                  </div>
                  <div className="mt-2 text-[13.5px] font-semibold">{v.dealName}</div>
                  <div className="text-[11.5px] text-ink-3">
                    {v.label}
                    {v.submittedBy && !v.mine ? ` · ${v.submittedBy}` : ''}
                  </div>
                  {v.mine && v.reviewNote && <div className="mt-1.5 text-[11.5px] text-ink-2">“{v.reviewNote}”</div>}
                  {v.headline && (
                    <div className="mt-2 flex gap-4 text-[11.5px]">
                      <span className="text-ink-3">GDV</span>
                      <span className="fig font-semibold">{fM(v.headline.gdv)}</span>
                      <span className="text-ink-3">Profit</span>
                      <span className="fig font-semibold">{fM(v.headline.profit)}</span>
                    </div>
                  )}
                </Link>
              ))}
            </div>
          </section>
        ) : null}

        {/* deal tools grid */}
        <section className="mt-9">
          <div className="eyebrow">Deal tools</div>
          <div className="flex items-end justify-between gap-4 flex-wrap">
            <div>
              <h2 className="mt-1 text-[21px] font-bold tracking-[-0.5px]">Everything on {flagship?.name ?? 'your pipeline'}</h2>
              {flagship && <p className="mt-1 text-[12px] text-ink-3">Choose the deal you are working on. Every deal tool below opens that workfile.</p>}
            </div>
            {flagship && data && <div className="w-full sm:w-[300px]">
              <Listbox ariaLabel="Working deal" value={flagship.id} options={data.deals.map((d) => ({ value: d.id, label: d.name }))}
                onChange={(id) => { setSelectedDealId(id); sessionStorage.setItem(selectionKey, id); }} />
            </div>}
          </div>
          <div className="mt-4 grid gap-3.5" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(255px, 1fr))' }}>
            {isLoading &&
              Array.from({ length: 8 }, (_, i) => (
                <div key={i} className="bg-surface border border-border-strong rounded-panel shadow-rest p-5" role="status" aria-label="Loading">
                  <Skeleton height={36} width={36} />
                  <Skeleton height={14} width="60%" className="mt-3" />
                  <Skeleton height={11} width="85%" className="mt-2" />
                </div>
              ))}
            {dealTools.map(([icon, title, desc, to, cat]) => (
              <Link
                key={title}
                to={to}
                className="group bg-surface border border-border-strong rounded-panel shadow-rest p-5 transition-all hover:-translate-y-1 hover:shadow-float"
              >
                <span className={`inline-flex items-center justify-center w-9 h-9 rounded-[10px] ${TOOL_TINTS[cat] ?? TOOL_TINTS.appraise}`} aria-hidden="true">
                  <Icon d={ICONS[icon]} size={18} strokeWidth={1.9} />
                </span>
                <div className="mt-3 text-[14.5px] font-semibold tracking-[-0.2px] truncate">{title}</div>
                <div className="mt-1 text-[12px] text-ink-2 leading-snug">{desc}</div>
              </Link>
            ))}
          </div>
        </section>

        <Link to="/integrations" className="mt-7 inline-flex items-center gap-2 text-[13px] font-semibold text-brand-ink hover:text-brand-600 transition-colors">
          <span aria-hidden="true" className="inline-flex"><Icon d={ICONS.integrations} size={15} /></span>
          Data sources — capabilities and coverage →
        </Link>
      </main>
    </div>
  );
}
