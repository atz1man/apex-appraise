import { useEffect, useState } from 'react';
import { openingValues } from '../lib/approach-values';
import { Link, useParams } from 'react-router-dom';
import { trpc } from '../lib/trpc';
import { useUnsavedWarning } from '../lib/unsaved';
import { formatMoneyFull, n0 } from '../lib/format';
import { useUnits } from '../lib/region';
import { loadFailure } from '../lib/load-failure';
import { approachShare } from '../lib/reconciliation';
import { Button, Dot, EmptyState, Panel, Skeleton, SkeletonRows, StatCard, Td, Th, TopBar } from '../components/ui';
import { InspectionConflict } from '../components/InspectionConflict';
import { DealNav } from '../components/DealNav';
import { accent, brand, brandInk, onFill } from '@apex/ui-tokens';

type Weights = { salesComparison: number; cost: number; income: number };
type ApproachKey = 'sales' | 'cost' | 'income';

const APPROACHES: Array<{ key: ApproachKey; wKey: keyof Weights; label: string; dot: string; sub: string }> = [
  { key: 'sales', wKey: 'salesComparison', label: 'Sales comparison', dot: 'rgb(var(--brand-ink, 20 80 59))', sub: 'Supported rate × subject area' },
  { key: 'cost', wKey: 'cost', label: 'Cost approach', dot: brand[400], sub: 'Land + build, fees and contingency' },
  { key: 'income', wKey: 'income', label: 'Income approach', dot: 'rgb(var(--ink-3, 154 160 154))', sub: 'Net rent capitalised at market yield' },
];

const adjFmt = (pts: number) => (pts === 0 ? '—' : `${pts > 0 ? '+' : '−'}${Math.abs(pts).toFixed(1)}%`);
const adjColor = (pts: number) => (pts > 0 ? 'rgb(var(--status-green, 30 122 85))' : pts < 0 ? 'rgb(var(--status-red, 178 58 46))' : 'rgb(var(--ink-3, 154 160 154))');

export default function Workbench() {
  /** floor areas and rates in the firm's own unit — words and units only */
  const U = useUnits();
  const { dealId = '' } = useParams();
  const utils = trpc.useUtils();
  const { data: deal, error: dealError, refetch: refetchDeal } = trpc.deals.get.useQuery(dealId, { enabled: !!dealId });
  const { data: inspection, isLoading: inspLoading } = trpc.inspections.get.useQuery(dealId, { enabled: !!dealId });
  const { data: compsData, isLoading: compsLoading } = trpc.comparables.list.useQuery(dealId, { enabled: !!dealId });
  const { data: appraisal, isLoading: apprLoading } = trpc.appraisal.getCurrent.useQuery(dealId, { enabled: !!dealId });

  const [values, setValues] = useState<Record<ApproachKey, number>>({ sales: 0, cost: 0, income: 0 });
  const [weights, setWeights] = useState<Weights>({ salesComparison: 60, cost: 20, income: 20 });
  const [dismissed, setDismissed] = useState(false);
  const [hydrated, setHydrated] = useState(false);
  const [held, setHeld] = useState<Date | null>(null);
  const [dirty, setDirty] = useState(false);
  // the tab must not close on unsaved work without a word — see lib/unsaved.ts
  useUnsavedWarning(dirty, 'this valuation');

  const nia = appraisal?.result.nia ?? 0;
  const comps = compsData?.comps ?? [];
  const summary = compsData?.summary;

  /**
   * Each approach derived from its OWN evidence.
   *
   * The seed used to be `sales`, then `sales × 0.97` for cost and `sales × 0.99`
   * for income — three headline figures multiplied off one number, under labels
   * that told the valuer they were "Land + depreciated build cost" and "Net rent
   * capitalised at market yield". The entire point of reconciling three
   * approaches is that they are arrived at independently; agreement between
   * numbers derived from each other is not corroboration, and the weighted result
   * is saved as the inspection's reconciled value and carried into the Red Book.
   *
   * An approach that cannot be derived from what the file holds is left empty and
   * says why, rather than being filled with something that looks like a valuation.
   */
  const supportedPsf: number = compsData?.summary.supportedPsf ?? 0;
  const areaNia: number = appraisal?.result.nia ?? 0;
  const buildCost: number = appraisal?.result.build ?? 0;
  const feesCost: number = appraisal?.result.fees ?? 0;
  const contCost: number = appraisal?.result.cont ?? 0;
  const landResidual: number = appraisal?.result.residualNet ?? 0;
  const capitalised: number = appraisal?.result.income?.netCapitalValue ?? 0;

  type Derived = { value: number | null; why: string };
  const salesDerived: Derived =
    supportedPsf > 0 && areaNia > 0
      ? { value: Math.round(supportedPsf * areaNia), why: '' }
      : { value: null, why: `No supported £/${U.unit} yet — add comparable evidence.` };
  /**
   * Land plus what it costs to put the building there — construction, the
   * professional fees that go with it, and contingency. No depreciation, since
   * this product appraises schemes that have not been built. Finance and sale
   * costs are deliberately excluded: they are costs of funding and transacting,
   * not of replacing the asset.
   */
  const costDerived: Derived =
    buildCost > 0
      ? { value: Math.round(landResidual + buildCost + feesCost + contCost), why: '' }
      : { value: null, why: 'No build cost in the appraisal yet.' };
  const incomeDerived: Derived =
    capitalised > 0
      ? { value: Math.round(capitalised), why: '' }
      : { value: null, why: 'No rental income on the appraisal to capitalise.' };
  const derived: Record<ApproachKey, Derived> = { sales: salesDerived, cost: costDerived, income: incomeDerived };

  /**
   * Hydrate once: the valuer's own figures where the record holds any, the
   * derived approaches only where it holds none.
   *
   * This used to set the derived figures unconditionally, and the line below it
   * restored `inspection.approachWeights` — so a save kept how the approaches
   * were combined and discarded what was being combined. Measured: an override
   * of 3,999,000 saved as "Saved" and reopened at 4,316,912, the derivation
   * again, reconciling to £3,956,352 against a record of £3,723,217.
   *
   * The choice is per RECORD, not per approach, and that is the boundary worth
   * keeping: falling back wherever a single figure is zero would re-fill an
   * approach the valuer deliberately left out, undoing that decision on every
   * open. A stored zero is "not applied" — a professional judgement — exactly as
   * `appliedWeights` treats an approach with no evidence of its own. A derived
   * figure is a legitimate OPENING because it is what the evidence produces
   * (`lib/field-valuation.ts` holds that rule); it is not a correction.
   */
  useEffect(() => {
    if (hydrated || !deal || inspLoading || compsLoading || apprLoading) return;
    setValues(
      openingValues(inspection?.approachValues, {
        sales: derived.sales.value,
        cost: derived.cost.value,
        income: derived.income.value,
      }),
    );
    if (inspection) setWeights(inspection.approachWeights);
    // The save stamp belongs to these editable values, not later query refreshes.
    setHeld(inspection?.updatedAt ?? null);
    setHydrated(true);
  }, [hydrated, deal, inspLoading, compsLoading, apprLoading, compsData, appraisal, inspection]);

  /**
   * An approach with no value carries no weight. Leaving it in the denominator
   * at zero would drag the reconciliation toward nothing — a valuation pulled
   * down by a method that was never applied.
   */
  const contributing = APPROACHES.filter((a) => values[a.key] > 0);
  const wSum = contributing.reduce((t, a) => t + weights[a.wKey], 0);
  const reconciled = wSum > 0 ? contributing.reduce((t, a) => t + values[a.key] * weights[a.wKey], 0) / wSum : 0;

  const save = trpc.inspections.save.useMutation({
    onSuccess: (res) => {
      setHeld(res.updatedAt);
      utils.inspections.get.invalidate(dealId);
      setDirty(false);
    },
  });

  const onSave = () =>
    save.mutate({
      id: inspection?.id,
      dealId,
      rooms: inspection?.rooms ?? [],
      reconciledValue: Math.round(reconciled) || null,
      approachWeights: weights,
      approachValues: { salesComparison: values.sales, cost: values.cost, income: values.income },
      status: inspection?.status === 'submitted' ? 'submitted' : 'draft',
      expectedUpdatedAt: held ?? undefined,
    });

  const setValue = (k: ApproachKey, v: number) => {
    setValues((s) => ({ ...s, [k]: v }));
    setDirty(true);
  };
  const setWeight = (k: keyof Weights, v: number) => {
    setWeights((s) => ({ ...s, [k]: Math.max(0, Math.min(100, v)) }));
    setDirty(true);
  };

  const rooms = inspection?.rooms ?? [];
  const ratedRooms = rooms.filter((r) => r.condition > 0);
  // `photos` is a list of SitePhoto ids now, not a count: the field app's shutter
  // used to increment a number and the desk reported a total of photographs that
  // had never been taken
  const photoTotal = rooms.reduce((a, r) => a + r.photos.length, 0);
  const isSynced = inspection?.status === 'submitted';
  const inspectedOn = inspection
    ? new Date(inspection.inspectedAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })
    : null;

  const avgGross = summary?.avgGrossAdjustment ?? 0;
  const conf =
    comps.length === 0
      ? { label: 'No evidence', color: 'rgb(var(--ink-2b, 110 114 105))', bg: 'rgb(var(--sunken-2, 240 239 233))', dot: 'rgb(var(--ink-3, 154 160 154))' }
      : avgGross < 8
        ? { label: 'High', color: 'rgb(var(--status-green, 30 122 85))', bg: 'rgb(var(--tint-success-2, 228 241 234))', dot: 'rgb(var(--status-green, 30 122 85))' }
        : avgGross < 15
          ? { label: 'Medium', color: 'rgb(var(--status-amber, 154 98 18))', bg: 'rgb(var(--status-amber-bg, 248 240 222))', dot: 'rgb(var(--status-amber-dot, 199 169 91))' }
          : { label: 'Low', color: 'rgb(var(--status-red, 178 58 46))', bg: 'rgb(var(--status-red-bg, 249 234 231))', dot: 'rgb(var(--status-red, 178 58 46))' };

  const compWeightSum = summary?.comps.reduce((a, c) => a + c.weight, 0) || 1;
  const rangeLow = summary && nia > 0 ? Math.round(summary.range.lo * nia) : null;
  const rangeHigh = summary && nia > 0 ? Math.round(summary.range.hi * nia) : null;
  const marker = rangeLow != null && rangeHigh != null && rangeHigh > rangeLow
    ? Math.max(4, Math.min(96, ((reconciled - rangeLow) / (rangeHigh - rangeLow)) * 100))
    : 50;

  /*
   * A failure is not a load, and this screen could not tell them apart.
   *
   * The guard below is `!deal || …Loading || !hydrated`, which is true of an
   * ERROR as well as of a load — the exact conflation `lib/load-failure.ts` was
   * written to end, named in its own comment about the funding pack and found
   * again on Benchmarking by `e2e/load-failure.spec.ts`. This is the third
   * instance, and the worst placed: `deals.get` destructured no `error` at all,
   * so on a refused query `deal` stays undefined, the effect at the top returns
   * early and never sets `hydrated`, and the screen that produces the Market
   * Value opinion SPINS FOR EVER with nothing saying why.
   *
   * Measured on 30 December with every tRPC GET answered 500: no heading of any
   * level and no failure anywhere on the page, indefinitely.
   */
  if (dealError) {
    const failure = loadFailure(dealError, 'deal');
    return (
      <div className="min-h-screen">
        <TopBar crumb="Valuation workbench" />
        <DealNav dealId={dealId} active="workbench" />
        <main className="max-w-[720px] mx-auto px-4 sm:px-6 py-16">
          <EmptyState
            level={1}
            title={failure.title}
            cta={failure.retry ? <Button onClick={() => void refetchDeal()}>Try again</Button> : undefined}
          >
            <span data-testid="workbench-error" data-kind={failure.kind}>{failure.detail}</span>
          </EmptyState>
        </main>
      </div>
    );
  }

  if (!deal || inspLoading || compsLoading || apprLoading || !hydrated) {
    return (
      <div className="min-h-screen">
        <TopBar crumb="Valuation workbench" />
        <DealNav dealId={dealId} active="workbench" />
        <main className="max-w-[1500px] mx-auto px-4 sm:px-6 pb-14">
          <div className="mt-6">
            <Skeleton height={12} width={140} />
            <Skeleton height={26} width={300} className="mt-2.5" />
          </div>
          {/* KPI row skeleton */}
          <div className="mt-5 flex gap-3 flex-wrap">
            {Array.from({ length: 4 }, (_, i) => (
              <div key={i} className="flex-1 min-w-[160px] bg-surface border border-border-strong rounded-card shadow-rest px-4 py-3.5">
                <Skeleton height={10} width="60%" />
                <Skeleton height={21} width="75%" className="mt-2.5" />
              </div>
            ))}
          </div>
          <div className="mt-5 grid grid-cols-1 gap-4 lg:[grid-template-columns:minmax(0,1fr)_340px]">
            <div className="min-w-0 flex flex-col gap-4">
              {/* approach cards skeleton */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
                {Array.from({ length: 3 }, (_, i) => (
                  <div key={i} className="bg-surface border border-border-strong rounded-card shadow-rest p-4">
                    <Skeleton height={12} width="55%" />
                    <Skeleton height={21} width="70%" className="mt-3" />
                    <Skeleton height={30} className="mt-3.5" />
                    <Skeleton height={30} className="mt-2.5" />
                  </div>
                ))}
              </div>
              <Panel>
                <SkeletonRows rows={5} height={16} />
              </Panel>
            </div>
            <aside className="flex flex-col gap-4 min-w-0">
              <Panel>
                <SkeletonRows rows={4} />
              </Panel>
              <Panel>
                <SkeletonRows rows={5} />
              </Panel>
            </aside>
          </div>
        </main>
      </div>
    );
  }

  return (
    <div className="min-h-screen">
      <TopBar
        crumb={
          <span>
            <Link to="/board" className="hover:text-brand-ink">Pipeline</Link> / {deal.name} / Workbench
          </span>
        }
        right={
          <>
            {isSynced && (
              <span className="hidden sm:inline-flex items-center gap-1.5 rounded-pill bg-tint-success-2 px-3 py-1.5 text-[11.5px] font-semibold text-status-green">
                <Dot color="rgb(var(--status-green, 30 122 85))" /> Synced from field
              </span>
            )}
            <Button writes onClick={onSave} loading={save.isPending} disabled={!dirty}>
              {dirty ? 'Save valuation' : 'Saved'}
            </Button>
          </>
        }
      />

      {save.error?.data?.code === 'CONFLICT' && (
        <div className="px-4 sm:px-6">
          <InspectionConflict dealId={dealId} latestUrl={`/deal/${dealId}/workbench`}
            draft={{ source: 'workbench', baseUpdatedAt: held, approachValues: values, approachWeights: weights, reconciledValue: Math.round(reconciled) || null }} />
        </div>
      )}

      {/* field-sync banner */}
      {isSynced && !dismissed && (
        <div className="flex items-center gap-3 px-4 sm:px-6 py-2.5 bg-tint-success border-b border-[rgb(var(--border-green-soft,_214_230_221))]">
          <span className="flex-none w-[30px] h-[30px] rounded-[9px] bg-brand-700 flex items-center justify-center">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke={onFill} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="7" y="2" width="10" height="20" rx="2.5" /><path d="M11 18h2" /></svg>
          </span>
          <div className="flex-1 min-w-0">
            <div className="text-[12.5px] font-semibold text-brand-ink">Synced from field inspection · {inspectedOn}</div>
            <div className="mt-px text-[11.5px]" style={{ color: 'rgb(var(--ink-green-deep, 30 92 69))' }}>
              {ratedRooms.length} of {rooms.length} areas rated · {photoTotal} photos — valuation pre-filled below.
            </div>
          </div>
          <button
            onClick={() => setDismissed(true)}
            aria-label="Dismiss"
            className="flex-none w-[26px] h-[26px] rounded-[7px] flex items-center justify-center hover:bg-tint-success-2"
            style={{ color: accent.muted1 }}
          >
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12" /></svg>
          </button>
        </div>
      )}

      <DealNav dealId={dealId} active="workbench" />
      <main className="max-w-[1500px] mx-auto px-4 sm:px-6 pb-14">
        <div className="mt-8 flex items-end justify-between gap-4 flex-wrap">
          <div>
            <div className="eyebrow">Valuation modeling</div>
            <h1 className="mt-1.5 text-[32px] font-bold tracking-[-1.2px] leading-tight">Valuation reconciliation</h1>
            <div className="mt-1 text-[13.5px] text-ink-2">{deal.address}</div>
          </div>
          <Button to={`/deal/${dealId}/redbook`} variant="secondary">
            Generate Red Book report →
          </Button>
        </div>

        {/* KPI row */}
        <div className="mt-5 flex gap-3 flex-wrap">
          <div className="flex-[1.4] min-w-[210px] rounded-card px-4 py-3.5 text-white relative overflow-hidden" style={{ background: `linear-gradient(150deg,${brand[600]},${brand[700]})` }}>
            <div className="absolute rounded-full" style={{ top: -24, right: -24, width: 96, height: 96, background: 'rgba(255,255,255,0.07)' }} />
            <div className="label-mono text-white/65">Market value</div>
            {/**
              * With nothing to weigh, this said "£0 — Weighted across three
              * approaches" for a deal that had no appraisal and no comparables:
              * a Market Value opinion asserted where no approach had been
              * applied, on the screen whose figure is saved and carried into the
              * Red Book. An opinion nobody has formed is not zero.
              */}
            {contributing.length === 0 ? (
              <>
                <div className="fig mt-1.5 text-[26px] font-semibold tracking-[-1.4px]">—</div>
                <div className="mt-0.5 text-[11px] leading-[1.45] text-white/70">
                  No approach can be derived yet — save an appraisal or add comparable evidence.
                </div>
              </>
            ) : (
              <>
                <div className="fig mt-1.5 text-[26px] font-semibold tracking-[-1.4px]">{formatMoneyFull(Math.round(reconciled))}</div>
                <div className="mt-0.5 text-[11px] text-white/70">
                  {nia > 0
                    ? `£${U.rateNum(reconciled / nia)} / ${U.unit} · ${U.area(nia)} NIA`
                    : `Weighted across ${contributing.length === 1 ? 'one approach' : `${contributing.length} approaches`}`}
                </div>
              </>
            )}
          </div>
          <StatCard
            label={`Supported £/${U.unit}`}
            value={summary && comps.length ? `£${U.rateNum(summary.supportedPsf)}` : '—'}
            tone="rgb(var(--brand-ink, 20 80 59))"
            sub={`from ${comps.length} comparable${comps.length === 1 ? '' : 's'}`}
          />
          <StatCard
            label="Adjusted range"
            value={summary && comps.length ? `£${U.rateNum(summary.range.lo)}–£${U.rateNum(summary.range.hi)}` : '—'}
            sub={`per ${U.unit}, after adjustment`}
          />
          <StatCard
            label="Avg gross adj"
            value={comps.length ? `${avgGross.toFixed(1)}pts` : '—'}
            tone={conf.color}
            sub={`${conf.label} confidence`}
          />
        </div>

        <div className="mt-5 grid grid-cols-1 gap-4 lg:[grid-template-columns:minmax(0,1fr)_340px]">
          {/* LEFT — approaches + comps grid */}
          <div className="min-w-0 flex flex-col gap-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
              {APPROACHES.map((a) => (
                <div key={a.key} className="bg-surface border border-border-strong rounded-card shadow-rest p-4">
                  <div className="flex items-center gap-2">
                    <span className="w-2 h-2 rounded-[2px]" style={{ background: a.dot }} />
                    <span className="text-[13px] font-semibold">{a.label}</span>
                  </div>
                  <div className="fig mt-3 text-[21px] font-semibold tracking-[-1px]">
                    {values[a.key] > 0 ? formatMoneyFull(values[a.key]) : '—'}
                  </div>
                  <div className="mt-0.5 text-[11px] text-ink-3">{a.sub}</div>
                  {/* an approach this file cannot support says so, and carries no
                      weight in the reconciliation until somebody enters one */}
                  {values[a.key] === 0 && derived[a.key].why && (
                    <div className="mt-1.5 text-[11px] leading-[1.45] text-ink-3b">{derived[a.key].why}</div>
                  )}
                  <div className="mt-3.5 flex flex-col gap-2.5">
                    <label className="block">
                      <span className="label-mono text-ink-3 block mb-1">Value (£)</span>
                      <input
                        type="number"
                        className="w-full fig text-right"
                        value={values[a.key]}
                        onChange={(e) => setValue(a.key, Math.max(0, parseFloat(e.target.value) || 0))}
                      />
                    </label>
                    <label className="block">
                      <span className="label-mono text-ink-3 block mb-1">Weight (%)</span>
                      <div className="flex items-center gap-2.5">
                        <input
                          type="number"
                          min={0}
                          max={100}
                          className="w-[72px] fig text-right"
                          value={weights[a.wKey]}
                          onChange={(e) => setWeight(a.wKey, parseFloat(e.target.value) || 0)}
                        />
                        <div className="flex-1 h-1.5 rounded-[3px] bg-border-std overflow-hidden">
                          <div className="h-full rounded-[3px] transition-all" style={{ width: `${approachShare(weights[a.wKey], values[a.key], wSum).fill * 100}%`, background: a.dot }} />
                        </div>
                        <span className="fig text-[11px] font-semibold w-9 text-right">
                          {approachShare(weights[a.wKey], values[a.key], wSum).pct === null ? '—' : `${approachShare(weights[a.wKey], values[a.key], wSum).pct}%`}
                        </span>
                      </div>
                    </label>
                  </div>
                </div>
              ))}
            </div>

            <Panel level={2}
              title="Comparable evidence grid"
              right={
                <span className="inline-flex items-center gap-1.5 rounded-chip bg-tint-success px-2.5 py-1 text-[11px] font-semibold text-brand-ink">
                  <svg width="13" height="13" viewBox="0 0 24 24" fill={brandInk} aria-hidden="true"><path d="M12 2l1.6 4.4L18 8l-4.4 1.6L12 14l-1.6-4.4L6 8l4.4-1.6L12 2Z" /></svg>
                  Auto-adjusted
                </span>
              }
            >
              {comps.length === 0 ? (
                <EmptyState
                  cta={
                    <Button to={`/deal/${dealId}/comparables`} variant="secondary" size="sm">
                      Add comparables →
                    </Button>
                  }
                >
                  No comparable evidence on this deal yet.
                </EmptyState>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[640px]">
                    <thead>
                      <tr>
                        <Th>Comparable</Th>
                        <Th right>Base £/{U.unit}</Th>
                        <Th right>Size</Th>
                        <Th right>Cond.</Th>
                        <Th right>Date</Th>
                        <Th right>Location</Th>
                        <Th right>Net adj</Th>
                        <Th right>Adj £/{U.unit}</Th>
                        <Th right>Weight</Th>
                      </tr>
                    </thead>
                    <tbody>
                      {comps.map((c, i) => {
                        const r = summary!.comps[i];
                        return (
                          <tr key={c.id} className="hover:bg-sunken">
                            <Td>
                              <div className="font-semibold text-[12.5px]">{c.address}</div>
                              {c.meta && <div className="text-[11px] text-ink-3">{c.meta}</div>}
                            </Td>
                            <Td right fig>£{U.rateNum(c.basePsf)}</Td>
                            <Td right fig style={{ color: adjColor(c.adjSize) }}>{adjFmt(c.adjSize)}</Td>
                            <Td right fig style={{ color: adjColor(c.adjCondition) }}>{adjFmt(c.adjCondition)}</Td>
                            <Td right fig style={{ color: adjColor(c.adjDate) }}>{adjFmt(c.adjDate)}</Td>
                            <Td right fig style={{ color: adjColor(c.adjLocation) }}>{adjFmt(c.adjLocation)}</Td>
                            <Td right fig className="font-semibold" style={{ color: adjColor(r.netAdjustment) }}>{adjFmt(r.netAdjustment)}</Td>
                            <Td right fig className="font-semibold" style={{ color: 'rgb(var(--brand-ink, 20 80 59))' }}>£{U.rateNum(r.adjustedPsf)}</Td>
                            <Td right>
                              <span className="inline-flex items-center gap-2 justify-end">
                                <span className="w-14 h-1.5 rounded-[3px] bg-border-std overflow-hidden inline-block">
                                  <span className="block h-full rounded-[3px] bg-brand-500" style={{ width: `${(r.weight / compWeightSum) * 100}%` }} />
                                </span>
                                <span className="fig text-[11px] font-semibold">{Math.round((r.weight / compWeightSum) * 100)}%</span>
                              </span>
                            </Td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
              {summary && comps.length > 0 && (
                <div className="mt-3 pt-3 border-t border-border-std flex gap-6 flex-wrap text-[12px] text-ink-2">
                  <span>Supported <b className="fig text-brand-ink">{U.rate(summary.supportedPsf)}</b></span>
                  {nia > 0 && <span>× {U.area(nia)} NIA → <b className="fig text-brand-ink">{formatMoneyFull(Math.round(summary.supportedPsf * nia))}</b></span>}
                  <span>Avg gross adjustment <b className="fig" style={{ color: conf.color }}>{avgGross.toFixed(1)}pts</b></span>
                </div>
              )}
            </Panel>
          </div>

          {/* RIGHT — reconciliation + evidence + field inspection */}
          <aside className="flex flex-col gap-4 min-w-0">
            <Panel level={2}
              title="Reconciliation"
              right={
                <span className="inline-flex items-center gap-1.5 rounded-chip px-2.5 py-1 text-[10.5px] font-semibold" style={{ color: conf.color, background: conf.bg }}>
                  <Dot color={conf.dot} size={6} /> {conf.label}
                </span>
              }
            >
              <div className="fig text-[29px] font-semibold tracking-[-1.6px]">{formatMoneyFull(Math.round(reconciled))}</div>
              <div className="mt-1 text-[11px] text-ink-3">Basis: Market Value · RICS Red Book (VPS 4)</div>
              {rangeLow != null && rangeHigh != null && (
                <div className="mt-3.5">
                  <div className="relative h-[7px] rounded-[4px] bg-sunken-2">
                    <div className="absolute top-0 bottom-0 rounded-[4px]" style={{ left: '8%', right: '10%', background: `linear-gradient(90deg,${brand[400]},${brand[700]})` }} />
                    <div className="absolute -top-[3px] w-[13px] h-[13px] rounded-full bg-brand-700 border-2 border-surface -translate-x-1/2" style={{ left: `${marker}%`, boxShadow: '0 1px 3px rgba(0,0,0,0.25)' }} />
                  </div>
                  <div className="mt-1.5 flex justify-between fig text-[11px] font-medium text-ink-3">
                    <span>{formatMoneyFull(rangeLow)}</span>
                    <span>{formatMoneyFull(rangeHigh)}</span>
                  </div>
                </div>
              )}
              <div className="mt-4 flex flex-col gap-2.5">
                {APPROACHES.map((a) => {
                  /*
                   * The share each approach carries, which is `lib/reconciliation.ts`'s
                   * judgement rather than this file's: an approach with no value was
                   * never applied and carries NO share, which is not the same fact as a
                   * share of nil. Both were `weights[a.wKey] / wSum` before, and `wSum`
                   * is deliberately the sum of the CONTRIBUTING weights (see its comment
                   * above) — so an approach left out of the denominator was still
                   * divided by it, and this panel printed "Sales comparison 300%" on a
                   * deal where only the cost approach had a value, over a bar drawn at
                   * `width: 300%` inside an `overflow-hidden` track that clipped it
                   * silently. The reconciled figure was never wrong; what was wrong is
                   * the one display a valuer reads to check the weighting of an opinion
                   * they are about to sign.
                   */
                  const share = approachShare(weights[a.wKey], values[a.key], wSum);
                  return (
                  <div key={a.key}>
                    <div className="flex justify-between text-[12px]">
                      <span className="font-medium">{a.label}</span>
                      <span className={share.pct === null ? 'text-[11px] text-ink-3' : 'fig font-semibold text-brand-ink'}>
                        {share.pct === null ? 'Not applied' : `${share.pct}%`}
                      </span>
                    </div>
                    <div className="mt-1 h-1.5 rounded-[3px] bg-border-std overflow-hidden">
                      <div className="h-full rounded-[3px] transition-all" style={{ width: `${share.fill * 100}%`, background: a.dot }} />
                    </div>
                  </div>
                  );
                })}
              </div>
            </Panel>

            <Panel level={2} title="Evidence & confidence">
              {(
                [
                  ['Comparables', comps.length ? `${comps.length}` : '—'],
                  [`Supported £/${U.unit}`, summary && comps.length ? `£${U.rateNum(summary.supportedPsf)}` : '—'],
                  ['Adjusted range', summary && comps.length ? `£${U.rateNum(summary.range.lo)}–£${U.rateNum(summary.range.hi)}` : '—'],
                  ['Avg gross adjustment', comps.length ? `${avgGross.toFixed(1)}pts` : '—'],
                  ['Subject NIA', nia > 0 ? U.area(nia) : '—'],
                ] as Array<[string, string]>
              ).map(([k, v]) => (
                <div key={k} className="flex justify-between py-2 border-t border-border-faint first:border-t-0 text-[12.5px]">
                  <span className="text-ink-2">{k}</span>
                  <span className="fig font-semibold">{v}</span>
                </div>
              ))}
              {comps.length > 0 && (
                <div className="mt-2.5 pt-2.5 border-t border-border-std text-[11.5px] text-ink-2 leading-[1.5]">
                  {comps.length} comp{comps.length === 1 ? '' : 's'} with gross adjustments averaging {avgGross.toFixed(1)}pts —{' '}
                  supports a <b style={{ color: conf.color }}>{conf.label.toLowerCase()} confidence</b> rating.
                </div>
              )}
            </Panel>

            <Panel level={2}
              title="Field inspection"
              right={
                inspection ? (
                  <span
                    className="label-mono px-2 py-[3px] rounded-[7px]"
                    style={isSynced ? { color: 'rgb(var(--status-green, 30 122 85))', background: 'rgb(var(--tint-success-2, 228 241 234))' } : { color: 'rgb(var(--status-amber, 154 98 18))', background: 'rgb(var(--status-amber-bg, 248 240 222))' }}
                  >
                    {isSynced ? 'SUBMITTED' : 'DRAFT'}
                  </span>
                ) : undefined
              }
            >
              {inspection ? (
                <>
                  <div className="text-[11.5px] text-ink-3 mb-2">Inspected {inspectedOn} · {photoTotal} photos</div>
                  {rooms.map((r) => (
                    <div key={r.name} className="flex items-center gap-2.5 py-2 border-t border-border-faint first:border-t-0">
                      <span className="flex-1 text-[12.5px] font-medium">{r.name}</span>
                      <span className="flex gap-[3px]">
                        {[1, 2, 3, 4, 5].map((n) => (
                          <span key={n} className="w-[7px] h-[7px] rounded-full" style={{ background: r.condition >= n ? 'rgb(var(--brand-ink, 20 80 59))' : 'rgb(var(--border-std, 236 235 229))' }} />
                        ))}
                      </span>
                      <span className="fig w-14 text-right text-[11px] text-ink-2">
                        {r.condition > 0 ? `C${r.condition}` : '—'} · {r.photos}ph
                      </span>
                    </div>
                  ))}
                  {rooms.some((r) => r.notes) && (
                    <div className="mt-2.5 pt-2.5 border-t border-border-std flex flex-col gap-1.5">
                      {rooms.filter((r) => r.notes).map((r) => (
                        <div key={r.name} className="text-[11.5px] text-ink-2"><b>{r.name}:</b> {r.notes}</div>
                      ))}
                    </div>
                  )}
                </>
              ) : (
                <EmptyState
                  icon={
                    <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="7" y="2" width="10" height="20" rx="2.5" /><path d="M11 18h2" /></svg>
                  }
                  cta={
                    <Button to={`/field?dealId=${encodeURIComponent(dealId)}`} variant="secondary" size="sm">
                      Open the field app →
                    </Button>
                  }
                >
                  No field inspection yet — capture the subject on site and it will sync here.
                </EmptyState>
              )}
            </Panel>
          </aside>
        </div>
      </main>
    </div>
  );
}
