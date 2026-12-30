import { unitComparisonLines } from '../lib/source-evidence';
import { FieldCostReview } from '../components/FieldCostReview';
import { fieldCostReviewLines } from '../lib/field-cost-review-export';
import { WorkbookDownloadButton } from '../components/WorkbookDownloadButton';
import { AppraisalFieldEvidence } from '../components/AppraisalFieldEvidence';
import { TaskStatusRecovery } from '../components/TaskStatusRecovery';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  computeAppraisal,
  dcfSensitivity,
  discountedCashflow,
  jvWaterfall,
  monteCarlo,
  sensitivityGrid,
  sensitivityStructure,
  rollUpCashflow,
  formatPct,
  formatSigned,
  type AppraisalInput,
  type CostTiming,
  type DcfInput,
  type IncomeInput,
  type Periodicity,
  type Phase,
  capitalStack,
} from '@apex/appraisal-engine';
import { getPrincipal, trpc } from '../lib/trpc';
import { useUnsavedWarning } from '../lib/unsaved';
import { fM, n0 } from '../lib/format';
import { startingIncome, startingIncomeLine } from '../lib/starting-income';
import { useUnits } from '../lib/region';
import { useToast } from '../components/Toast';
import { Avatar, Button, Dot, Drawer, EmptyState, Panel, SegmentedToggle, Skeleton, SkeletonRows, StatCard, StatusChip, TopBar , writeAttrs} from '../components/ui';
import { CashflowChart, ProfitBridge, ProfitDistribution } from '../components/charts';
import { DealNav } from '../components/DealNav';
import { assetLabel, isIncomeLed } from '@apex/types/asset-classes';
import { accent, brand, brandInk, onFill, status as statusTokens } from '@apex/ui-tokens';

const TABS: Array<[string, string]> = [
  ['general', 'General'],
  ['revenue', 'Revenue'],
  ['phases', 'Phases'],
  ['income', 'Investment'],
  ['build', 'Build'],
  ['other', 'Other Costs'],
  ['finance', 'Finance'],
  ['site', 'Site Purchase'],
  ['cashflow', 'Cashflow'],
  ['returns', 'Returns'],
];

const ASPECT: Record<string, string> = {
  general: 'Site visit', revenue: 'Comparables', phases: 'Programme', income: 'Letting', build: 'Cost plan', other: 'Planning',
  finance: 'Finance', site: 'Site purchase', cashflow: 'Cashflow', returns: 'Returns',
};

const RENT_COL_ARIA: Record<'count' | 'area' | 'rentPsf' | 'voidPct' | 'ervPsf' | 'yearsToReview' | 'yieldPct', (unit: string) => string> = {
  count: () => 'number of tenancies',
  area: (unit) => `area ${unit}`,
  rentPsf: (unit) => `passing rent per ${unit} per year`,
  voidPct: () => 'void allowance percent',
  ervPsf: (unit) => `estimated rental value per ${unit} per year`,
  yearsToReview: () => 'years to review',
  yieldPct: () => 'tenancy yield percent',
};

const PRESETS: Record<string, number[]> = {
  industrial: [14, 24, 16, 10, 3, 5],
  trade: [18, 32, 22, 19, 9, 5],
  office: [20, 38, 30, 34, 18, 8],
};

const MO = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/**
 * Column labels for a screen reader, which take the firm's unit like every
 * other label on the page. A field showing square metres that announces itself
 * as "area sq ft" is a worse defect than the visible one, because nobody sighted
 * ever sees it.
 */
const UNIT_COL_ARIA: Record<'count' | 'area' | 'cap', (unit: string) => string> = {
  count: () => 'number of units',
  area: (unit) => `area ${unit}`,
  cap: (unit) => `price per ${unit}`,
};
const MONTHS_FULL = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

const DEFAULT_INPUT: AppraisalInput = {
  units: [{ label: 'New unit type', count: 1, area: 1000, cap: 200 }],
  efficiency: 90,
  trades: [
    { label: 'Groundworks & substructure', rate: 18 },
    { label: 'Frame & superstructure', rate: 32 },
    { label: 'Envelope — roof & cladding', rate: 22 },
    { label: 'M&E services', rate: 19 },
    { label: 'Internal fit-out', rate: 9 },
    { label: 'Externals & landscaping', rate: 5 },
  ],
  profFeePct: 11,
  contingencyPct: 5,
  otherCosts: [{ label: 'Other costs', amount: 0 }],
  finance: { ltcPct: 60, ratePct: 7.5, periodMonths: 18, salesMonths: 3, arrangementFeePct: 1.5, spendProfile: 'scurve' },
  site: { mode: 'residual', landFixed: 350000, acqPct: 6.8 },
  disposal: { agentPct: 1.5, legalPct: 0.5 },
  targetProfitOnGdvPct: 20,
  jv: { gpCoinvestPct: 10, prefPct: 8, promotePct: 20 },
  startYear: 2026,
  startMonth: 4,
};

/**
 * When a cost line falls. Blank = follow the scheme profile across the whole
 * build, which is what every line did before timing existed.
 */
function TimingFields({ timing, buildMonths, onChange }: { timing?: CostTiming; buildMonths: number; onChange: (t: CostTiming | undefined) => void }) {
  const start = timing?.start ?? 1;
  const months = timing?.months ?? buildMonths;
  const custom = !!timing;
  return (
    <div className="flex items-center gap-1.5">
      <input
        type="number"
        min={1}
        className="w-14 text-right fig text-[12px]"
        aria-label="Start month"
        title="Start month"
        value={start}
        onChange={(e) => onChange({ ...timing, start: Math.max(1, parseInt(e.target.value) || 1), months })}
      />
      <span className="text-[11px] text-ink-3">for</span>
      <input
        type="number"
        min={1}
        className="w-14 text-right fig text-[12px]"
        aria-label="Months"
        title="Months spread over (1 = a single lump)"
        value={months}
        onChange={(e) => onChange({ ...timing, start, months: Math.max(1, parseInt(e.target.value) || 1) })}
      />
      <button
        type="button"
        className="text-[11px] text-ink-3 hover:text-brand-ink px-1 disabled:opacity-40"
        title="Follow the scheme profile across the build"
        disabled={!custom}
        onClick={() => onChange(undefined)}
      >
        reset
      </button>
    </div>
  );
}

function NumField({ label, value, onChange, suffix, step }: { label: string; value: number; onChange: (v: number) => void; suffix?: string; step?: number }) {
  return (
    <label className="block">
      <span className="label-mono text-ink-3 block mb-1">{label}{suffix ? ` (${suffix})` : ''}</span>
      <input
        type="number"
        step={step ?? 'any'}
        className="w-full fig"
        value={Number.isFinite(value) ? value : 0}
        onChange={(e) => onChange(parseFloat(e.target.value) || 0)}
      />
    </label>
  );
}

export default function DevelopmentAppraisal() {
  const { dealId = '' } = useParams();
  const utils = trpc.useUtils();
  const { data: deal } = trpc.deals.get.useQuery(dealId, { enabled: !!dealId });
  const { data: firm } = trpc.org.firm.useQuery();
  /**
   * Floor areas, rates and the words for them, in the firm's own jurisdiction.
   * Words and units only — every figure below is in pounds either way, and the
   * engine computes the same thing wherever the firm is.
   */
  const U = useUnits();
  const { data: saved, isLoading, isError, isFetching, refetch } = trpc.appraisal.getCurrent.useQuery(dealId, { enabled: !!dealId });
  /**
   * The version this page is holding.
   *
   * Sent back on every in-place save so the server can refuse one built on a
   * copy somebody else has already changed. Taken from the save's own response
   * as well as from the query, so two saves in a row do not depend on a refetch
   * landing in between.
   */
  const [heldAppraisalId, setHeldAppraisalId] = useState<string | null>(null);
  const [heldVersion, setHeldVersion] = useState<Date | null>(null);
  const save = trpc.appraisal.save.useMutation({
    onSuccess: (res, vars) => {
      setHeldAppraisalId(res.id);
      setHeldVersion(res.updatedAt);
      utils.appraisal.getCurrent.invalidate(dealId);
      utils.deals.list.invalidate();
      setDirty(currentInput.current !== vars.input);
    },
  });

  const toast = useToast();
  const [tab, setTab] = useState('revenue');
  /**
   * The sensitivity metric opens on whichever one THIS MODE can move.
   *
   * It used to open on RoC in every mode. In a residual appraisal — the mode
   * every appraisal starts in — RoC is pinned to target ÷ (1 − target) by
   * construction, so the panel showed one number in all twenty-five cells and a
   * valuer read "insensitive to ±10% on values and costs". `sensitivityStructure`
   * (the engine) holds which metric answers, and why the others cannot.
   */
  const [sensTab, setSensTab] = useState<'roc' | 'profit' | 'residual'>(
    () => sensitivityStructure(DEFAULT_INPUT.site.mode).preferred,
  );
  const [sensTouched, setSensTouched] = useState(false);
  const [period, setPeriod] = useState<Periodicity>('month');
  const [versionsOpen, setVersionsOpen] = useState(false);
  const [versionNote, setVersionNote] = useState('');
  const [compareId, setCompareId] = useState<string | null>(null);
  const [versionLabel, setVersionLabel] = useState('');
  const [includeFieldSnapshot, setIncludeFieldSnapshot] = useState(false);
  const fieldTasksForVersion = trpc.tasks.list.useQuery({ dealId, aspect: 'Field inspection' }, { enabled: versionsOpen });
  const fieldSnapshotBlocked = includeFieldSnapshot && (fieldTasksForVersion.isError || fieldTasksForVersion.isFetching || !fieldTasksForVersion.data?.length || fieldTasksForVersion.data.length > 100 || fieldTasksForVersion.data.some(task => task.inspectionEvidenceState === 'unreadable'));
  const fieldTasksToCapture = includeFieldSnapshot ? fieldTasksForVersion.data?.map(task => ({ id: task.id, version: task.evidenceVersion })) : undefined;
  const { data: versions } = trpc.appraisal.versions.useQuery(dealId, { enabled: !!dealId });
  const restore = trpc.appraisal.restore.useMutation({
    onMutate: () => ({ submittedInput: currentInput.current }),
    onSuccess: (res, _vars, context) => {
      setHeldAppraisalId(res.id);
      setHeldVersion(res.updatedAt);
      setLoaded(true);
      if (currentInput.current === context?.submittedInput) {
        setInput({ ...res.input, jv: res.input.jv ?? DEFAULT_INPUT.jv });
        setDirty(false);
        toast.success('Version restored as the new current appraisal');
      } else {
        setDirty(true);
        toast.success('Version restored. Your newer edits remain unsaved in this editor.');
      }
      utils.appraisal.getCurrent.invalidate(dealId);
      utils.appraisal.versions.invalidate(dealId);
      utils.deals.list.invalidate();
    },
  });
  const saveVersion = trpc.appraisal.save.useMutation({
    onSuccess: (res, vars) => {
      setHeldAppraisalId(res.id);
      setHeldVersion(res.updatedAt);
      toast.success(`Saved version “${vars.label || 'new version'}”`);
      setVersionLabel('');
      setIncludeFieldSnapshot(false);
      setDirty(currentInput.current !== vars.input);
      utils.appraisal.getCurrent.invalidate(dealId);
      utils.appraisal.versions.invalidate(dealId);
      utils.deals.list.invalidate();
    },
  });
  const [fieldReviewDirty, setFieldReviewDirty] = useState(false);
  const saveFieldCost = trpc.appraisal.save.useMutation({
    onMutate: () => ({ submittedInput: currentInput.current }),
    onSuccess: (res, vars, context) => {
      setHeldAppraisalId(res.id);
      setHeldVersion(res.updatedAt);
      if (currentInput.current === context?.submittedInput) {
        setInput({ ...currentInput.current, otherCosts: vars.input.otherCosts });
        setDirty(false);
      } else setDirty(true);
      toast.success('Reviewed allowance saved as a new version. Any newer editor changes remain unsaved.');
      void utils.appraisal.getCurrent.invalidate(dealId);
      void utils.appraisal.versions.invalidate(dealId);
      void utils.deals.list.invalidate();
    },
  });
  const [input, setInput] = useState<AppraisalInput>(DEFAULT_INPUT);
  // Inputs are replaced immutably. A successful request only saved its own
  // submitted object; edits made while it was pending still need saving.
  const currentInput = useRef(input);
  currentInput.current = input;
  const [loaded, setLoaded] = useState(false);
  const [dirty, setDirty] = useState(false);
  // the tab must not close on unsaved work without a word — see lib/unsaved.ts
  useUnsavedWarning(dirty, 'this appraisal');

  useEffect(() => {
    if (saved && !loaded) {
      // The concurrency stamp belongs to the inputs actually loaded into this
      // editor. A background refetch must not authorize our older local draft.
      setHeldAppraisalId(saved.id);
      setHeldVersion(saved.updatedAt);
      setInput({ ...saved.input, jv: saved.input.jv ?? DEFAULT_INPUT.jv });
      setLoaded(true);
    }
    if (saved === null && !loaded) setLoaded(true);
  }, [saved, loaded]);

  const set = (patch: Partial<AppraisalInput>) => {
    setInput((s) => ({ ...s, ...patch }));
    setDirty(true);
  };

  // ---- ALL figures from the shared engine ----
  const R = useMemo(() => computeAppraisal(input, { withCash: true }), [input]);
  const jv = useMemo(
    () => jvWaterfall(R.equity, R.profit, R.holdYears, input.jv ?? DEFAULT_INPUT.jv!),
    [R, input.jv],
  );
  const sensStructure = useMemo(() => sensitivityStructure(input.site.mode), [input.site.mode]);
  const sens = useMemo(() => sensitivityGrid(input, sensTab), [input, sensTab]);
  /**
   * Switching the site mode re-points the panel, until the valuer chooses for
   * themselves — after which it is their choice and this stops moving it. The
   * alternative, re-pointing on every mode change for ever, takes a deliberate
   * selection away each time somebody toggles the mode to compare.
   */
  useEffect(() => {
    if (!sensTouched) setSensTab(sensStructure.preferred);
  }, [sensStructure, sensTouched]);
  const sensResponse = sensStructure.responseOf[sensTab];
  const sensNote = sensStructure.noteOf[sensTab];
  // Monte Carlo risk — land held at the base residual, sales/build shocked (seeded → stable UI)
  const risk = useMemo(() => monteCarlo(input, { iterations: 400, seed: 42 }), [input]);

  const isResidual = input.site.mode === 'residual';
  const viab = R.poc >= 0.17 ? { v: 'Viable', dot: accent[300], tone: 'rgb(var(--status-green, 30 122 85))' } : R.poc >= 0.1 ? { v: 'Marginal', dot: 'rgb(var(--dot-warn, 245 196 81))', tone: 'rgb(var(--status-amber, 154 98 18))' } : { v: 'Unviable', dot: 'rgb(var(--dot-crit, 240 138 124))', tone: 'rgb(var(--status-red, 178 58 46))' };

  const startY = input.startYear ?? 2026;
  const startM = input.startMonth ?? 0;
  const monthLabel = (idx: number) => {
    const tot = startM + (idx - 1);
    const y = startY + Math.floor(tot / 12);
    return `${MO[((tot % 12) + 12) % 12]} '${String(y % 100).padStart(2, '0')}`;
  };

  /**
   * The capital stack, from the engine — see packages/appraisal-engine/stack.ts.
   *
   * This was a `useMemo` here, and its inputs were component state, so changing
   * the mezzanine rate did not mark the appraisal dirty: the Save button stayed
   * disabled and the value was gone on reload. The terms are part of the
   * appraisal input now, so they save with everything else.
   */
  const mezz = input.finance.mezz;
  const setMezz = (patch: Partial<NonNullable<typeof mezz>>) =>
    set({
      finance: {
        ...input.finance,
        mezz: { toPct: input.finance.ltcPct, ratePct: 0, drawFactorPct: 55, ...mezz, ...patch },
      },
    });
  const stack = useMemo(
    () =>
      capitalStack({
        ltcPct: input.finance.ltcPct,
        seniorRatePct: input.finance.ratePct,
        facility: R.facility,
        constructionCost: R.build + R.fees + R.cont + R.otherTotal,
        landGross: R.landGross,
        months: input.finance.periodMonths + input.finance.salesMonths,
        mezz,
      }),
    [R, input.finance, mezz],
  );

  // ---- Tasks card (per-aspect, persisted) ----
  const aspect = ASPECT[tab];
  const { data: tasks } = trpc.tasks.list.useQuery({ dealId, aspect }, { enabled: !!dealId });
  const createTask = trpc.tasks.create.useMutation({ onSuccess: () => utils.tasks.list.invalidate() });
  const toggleTask = trpc.tasks.toggle.useMutation({ onSuccess: () => utils.tasks.list.invalidate() });
  const [newTask, setNewTask] = useState('');
  /**
   * Who a task can be given to: the workspace's real members, defaulting to
   * whoever is raising it. This was `['AO', 'DW', 'MV', 'PA']` — the demo
   * firm's people, offered to every firm on the platform, with the first of
   * them as the default assignee of every task raised anywhere.
   */
  const { data: members } = trpc.org.members.useQuery();
  const assignees = useMemo(() => members ?? [], [members]);
  const myUserId = getPrincipal()?.userId ?? '';
  const [newWho, setNewWho] = useState(myUserId);

  /** A DCF is a cross-check, so it starts from conventional UK settings. */
  const DEFAULT_DCF: DcfInput = {
    holdYears: 10,
    rentalGrowthPct: 2.5,
    discountRatePct: 8,
    exitYieldPct: (input.income?.yieldPct ?? 7) + 0.25,
    exitCostsPct: 1.75,
    reviewCycleYears: 5,
  };

  // rent-roll editing helpers — the income block is optional, so every patch guards it
  const inc = input.income;
  const setIncome = (patch: Partial<IncomeInput>) => set({ income: { ...(inc ?? startingIncome(deal?.assetType)), ...patch } });
  const setLine = (i: number, patch: Partial<IncomeInput['lines'][number]>) =>
    setIncome({ lines: (inc?.lines ?? []).map((l, j) => (j === i ? { ...l, ...patch } : l)) });

  const schemeBuildRate = input.trades.reduce((a, t) => a + t.rate, 0);

  // ---- phases: the programme owns the accommodation once it exists ----
  const phases = input.phases;
  const setPhases = (next: Phase[] | undefined) => set({ phases: next?.length ? next : undefined });
  const setPhase = (i: number, patch: Partial<Phase>) =>
    setPhases((phases ?? []).map((p, j) => (j === i ? { ...p, ...patch } : p)));
  const addPhase = () =>
    setPhases([
      ...(phases ?? []),
      {
        name: `Phase ${(phases?.length ?? 0) + 1}`,
        start: (R.phases?.[R.phases.length - 1]?.practicalCompletion ?? 0) + 1 || 1,
        buildMonths: 12,
        salesMonths: 3,
        units: [{ label: 'New unit type', count: 10, area: 900, cap: 350 }],
      },
    ]);

  const dcfIn = input.dcf;
  const setDcf = (patch: Partial<DcfInput>) => set({ dcf: { ...(dcfIn ?? DEFAULT_DCF), ...patch } });
  // the DCF never feeds GDV — the capitalisation is what the report states
  const dcf = useMemo(() => (inc && dcfIn ? discountedCashflow(inc, dcfIn) : null), [inc, dcfIn]);
  const dcfGrid = useMemo(() => (inc && dcfIn ? dcfSensitivity(inc, dcfIn) : null), [inc, dcfIn]);
  const dcfSubCap = dcfGrid?.flat().filter((c) => c.vsCapitalisation < 1).length ?? 0;

  const breakdown: Array<[string, number, boolean?]> = [
    ['Gross development value', R.gdv],
    ...(R.investmentValue > 0
      ? ([['— units sold', R.salesGdv], ['— capitalised investment value', R.investmentValue]] as Array<[string, number, boolean?]>)
      : []),
    ['Disposal costs', -R.saleCosts],
    ['Construction', -R.build],
    ['Professional fees', -R.fees],
    ['Contingency', -R.cont],
    ['Other costs', -R.otherTotal],
    ['Finance', -R.finance],
    ...(isResidual
      ? ([
          ['Developer profit', -R.profit],
          // the acquisition step as a line, so the column adds up — see AppraisalReport
          ['Land budget before acquisition', R.landGross],
          [`Less: acquisition costs (${input.site.acqPct}%)`, -R.acqCost],
          ['Residual land value', R.residualNet, true],
        ] as Array<[string, number, boolean?]>)
      : ([['Land (incl. acquisition)', -R.landGross], ['Developer profit', R.profit, true]] as Array<[string, number, boolean?]>)),
  ];

  const steps = [-0.1, -0.05, 0, 0.05, 0.1];
  const colLabel = (d: number) => (d > 0 ? '+' : d < 0 ? '−' : '') + Math.abs(d * 100) + '%';
  const cellStyle = (v: number, ratio: number) => {
    if (v <= 0) return { color: 'rgb(var(--status-red, 178 58 46))', background: 'rgb(var(--status-red-bg, 249 234 231))' };
    if (ratio >= 1.12) return { color: 'rgb(var(--brand-ink, 20 80 59))', background: 'rgb(var(--tint-green-deep, 223 239 231))' };
    if (ratio >= 1.02) return { color: 'rgb(var(--status-green, 30 122 85))', background: 'rgb(var(--tint-success, 236 243 239))' };
    if (ratio > 0.98) return { color: 'rgb(var(--ink-2, 95 102 95))', background: 'rgb(var(--sunken-2, 240 239 233))' };
    if (ratio > 0.85) return { color: 'rgb(var(--status-amber, 154 98 18))', background: 'rgb(var(--status-amber-bg, 248 240 222))' };
    return { color: 'rgb(var(--status-red, 178 58 46))', background: 'rgb(var(--status-red-bg, 249 234 231))' };
  };
  const fmtMetric = (v: number) => (sensTab === 'roc' ? `${Math.round(v * 100)}%` : fM(v));

  const cash = R.cash!;
  const maxBar = Math.max(...cash.rows.map((r) => Math.max(r.cost, r.rev)), 1);
  // the ledger can be read monthly, quarterly or annually — same engine rows,
  // bucketed; the chart stays monthly because that is where the shape lives
  const periodRows = useMemo(
    () => rollUpCashflow(cash.rows, period, { startYear: startY, startMonth: startM }),
    [cash.rows, period, startY, startM],
  );

  const sourceReviewUnverified = isError || (heldAppraisalId !== null && (!saved ||
    saved.id !== heldAppraisalId || saved.updatedAt.getTime() !== heldVersion?.getTime()
  ));

  if (isError && !loaded) {
    return (
      <div className="min-h-screen">
        <TopBar crumb="Development appraisal" />
        <DealNav dealId={dealId} active="appraisal" />
        <main className="max-w-[1640px] mx-auto px-4 sm:px-6 py-8">
          <section role="alert" className="rounded-card border border-border-std bg-surface p-5">
            <h2 className="text-lg font-semibold">Appraisal could not be loaded</h2>
            <p className="mt-2 text-sm text-ink-2">We could not check this project's saved appraisal. Retry to load your figures and continue editing.</p>
            <Button className="mt-4" variant="secondary" loading={isFetching} onClick={() => { void refetch(); }}>Retry loading appraisal</Button>
          </section>
        </main>
      </div>
    );
  }

  if (isLoading || !loaded) {
    return (
      <div className="min-h-screen">
        <TopBar crumb="Development appraisal" />
        <DealNav dealId={dealId} active="appraisal" />
        <main className="max-w-[1640px] mx-auto px-4 sm:px-6 pb-14">
        <div className="mt-4 flex justify-end">
            <WorkbookDownloadButton key={dealId} options={{
              fieldCostReviews: sourceReviewUnverified ? undefined : saved?.fieldCostReviews,
              fieldCostReviewsState: sourceReviewUnverified ? 'unverified' : saved?.fieldCostReviewsState,
              fieldSnapshot: sourceReviewUnverified ? undefined : saved?.fieldSnapshot,
              fieldSnapshotState: sourceReviewUnverified ? 'unverified' : saved?.fieldSnapshotState,
              appraisalVersion: !sourceReviewUnverified && saved ? { id: saved.id, label: saved.label } : undefined,
              evidence: sourceReviewUnverified ? undefined : saved?.sourceReview,
              evidenceState: sourceReviewUnverified ? 'unverified' : saved?.sourceReviewState,
              unsavedInputs: dirty, dealName: deal?.name ?? 'Appraisal', address: deal?.address ?? '',
              firm, input, R, jv, monthLabel, units: U,
            }} />
        </div>
          {/* metrics-rail skeleton */}
          <div className="mt-5 flex gap-3 flex-wrap">
            {Array.from({ length: 7 }, (_, i) => (
              <div key={i} className="flex-1 min-w-[130px] bg-surface border border-border-strong rounded-card shadow-rest px-4 py-3.5">
                <Skeleton height={10} width="60%" />
                <Skeleton height={20} width="80%" className="mt-2" />
              </div>
            ))}
          </div>
          {/* tab panel + right rail skeleton */}
          <div className="mt-5 grid grid-cols-1 gap-4 lg:[grid-template-columns:minmax(0,1fr)_330px]">
            <div>
              <div className="flex gap-4 border-b border-border-strong pb-2.5 overflow-hidden">
                {Array.from({ length: 6 }, (_, i) => (
                  <Skeleton key={i} height={13} width={64} />
                ))}
              </div>
              <Panel className="mt-4">
                <SkeletonRows rows={8} height={16} />
              </Panel>
            </div>
            <aside className="flex flex-col gap-4">
              <Panel>
                <SkeletonRows rows={6} height={14} />
              </Panel>
              <Panel>
                <SkeletonRows rows={4} height={14} />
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
            <Link to="/board" className="hover:text-brand-ink">Pipeline</Link> / {deal?.name ?? 'Development appraisal'}
          </span>
        }
        right={
          <>
            <span className="hidden sm:inline-flex items-center gap-1.5 rounded-pill bg-tint-success px-3 py-1.5 text-[11.5px] font-semibold" style={{ color: viab.tone }}>
              <Dot color={viab.dot} /> {viab.v} · RoC {formatPct(R.poc)}
            </span>
            <Button variant="secondary" onClick={() => setVersionsOpen(true)}>
              Versions{versions && versions.length > 1 ? ` · ${versions.length}` : ''}
            </Button>

            <Button
              writes
              onClick={() => save.mutate({ dealId, input, expectedUpdatedAt: heldVersion ?? undefined })}
              loading={save.isPending}
              disabled={!dirty || fieldReviewDirty || restore.isPending || saveVersion.isPending || saveFieldCost.isPending}
            >
              {dirty ? 'Save appraisal' : 'Saved'}
            </Button>
          </>
        }
      />

      <DealNav dealId={dealId} active="appraisal" />
      <main className="max-w-[1640px] mx-auto px-4 sm:px-6 pb-14">
        <div className="mt-4 flex justify-end">
            <WorkbookDownloadButton key={dealId} options={{
              fieldCostReviews: sourceReviewUnverified ? undefined : saved?.fieldCostReviews,
              fieldCostReviewsState: sourceReviewUnverified ? 'unverified' : saved?.fieldCostReviewsState,
              fieldSnapshot: sourceReviewUnverified ? undefined : saved?.fieldSnapshot,
              fieldSnapshotState: sourceReviewUnverified ? 'unverified' : saved?.fieldSnapshotState,
              appraisalVersion: !sourceReviewUnverified && saved ? { id: saved.id, label: saved.label } : undefined,
              evidence: sourceReviewUnverified ? undefined : saved?.sourceReview,
              evidenceState: sourceReviewUnverified ? 'unverified' : saved?.sourceReviewState,
              unsavedInputs: dirty, dealName: deal?.name ?? 'Appraisal', address: deal?.address ?? '',
              firm, input, R, jv, monthLabel, units: U,
            }} />
        </div>
        {/* metrics rail */}
        <div className="mt-5 flex gap-3 flex-wrap">
          <StatCard label="Project IRR" value={cash.projIrr == null ? 'N/A' : formatPct(cash.projIrr)} tone="rgb(var(--brand-ink, 20 80 59))" />
          <StatCard label="Equity IRR" value={cash.eqIrr == null ? 'N/A' : formatPct(cash.eqIrr)} tone="rgb(var(--brand-ink, 20 80 59))" />
          <StatCard label="Return on cost" value={formatPct(R.poc)} tone={viab.tone} />
          <StatCard label="Return on GDV" value={formatPct(R.rogdv)} />
          <StatCard label={isResidual ? 'Residual land' : 'Profit'} value={fM(isResidual ? R.residualNet : R.profit)} tone="rgb(var(--status-green, 30 122 85))" />
          <StatCard label="Peak debt" value={fM(R.facility)} />
          <StatCard label="GDV" value={fM(R.gdv)} />
        </div>

        <AppraisalFieldEvidence key={dealId} dealId={dealId} />
        {saved?.fieldSnapshot && <FieldCostReview key={saved.id} input={saved.input} snapshot={saved.fieldSnapshot}
          blocked={sourceReviewUnverified || dirty || save.isPending || restore.isPending || saveVersion.isPending || saveFieldCost.isPending}
          onDraftChange={setFieldReviewDirty} pending={saveFieldCost.isPending} error={saveFieldCost.error?.message}
          onSave={(proposed, fieldCost) => saveFieldCost.mutate({ dealId, input: proposed, fieldCost, asNewVersion: true, label: 'Reviewed field allowance', expectedUpdatedAt: heldVersion ?? undefined })} />}
        {saved && (saved.fieldCostReviews?.length || saved.fieldCostReviewsState === 'unreadable') ? <section aria-label="Field allowance review history" className="mt-5 rounded-card border border-border-std bg-surface p-4">
          <h2 className="text-[15px] font-semibold">Field allowance review history</h2>
          {fieldCostReviewLines(saved.fieldCostReviews, sourceReviewUnverified ? 'unverified' : saved.fieldCostReviewsState, dirty).map((line, index) => <p key={index} className="mt-2 whitespace-pre-wrap break-words text-sm">{line}</p>)}
        </section> : null}

        {!sourceReviewUnverified && saved?.fieldSnapshot && <section aria-label="Version field snapshot" className="mt-5 rounded-card border border-border-std bg-surface p-4">
          <h2 className="text-[15px] font-semibold">Field snapshot · {saved.label}</h2>
          <p className="mt-2 text-[12px] text-ink-2">Captured by {saved.fieldSnapshot.capturedBy} on {new Date(saved.fieldSnapshot.capturedAt).toLocaleString('en-GB', { timeZone: 'Europe/London' })} (London time). Historical context only: later task changes do not update this snapshot. It is included in the Excel Field evidence sheet, and appraisal PDFs, but not Red Book reports. It is not approval or an input adjustment.</p>
          <ul className="mt-3 space-y-3 text-[12px]">{saved.fieldSnapshot.tasks.map(task => <li key={task.id}>
            <p className="font-semibold">{task.title} · {task.done ? 'completed at capture' : 'open at capture'}</p>
            {task.inspectionEvidence ? <p className="whitespace-pre-wrap">{task.inspectionEvidence.room.name}: {task.inspectionEvidence.room.notes || 'No recorded note'} · condition {task.inspectionEvidence.room.condition || 'not rated'}</p> : <p>No inspection observation was captured for this task.</p>}
          </li>)}</ul>
        </section>}
        {!sourceReviewUnverified && saved?.fieldSnapshotState === 'unreadable' && <p role="status" className="mt-3 text-sm">This version's field snapshot could not be read. Its evidence status cannot be confirmed.</p>}


        {saved && (
          <div className="mt-5">
            <Panel level={2} title="Source input review">
              {sourceReviewUnverified ? <div role="status" className="space-y-2 text-[12px] text-ink-2">
                <p>The source input review cannot be confirmed for this editor snapshot. Exports will mark its review status as unverified.</p>
                <Button size="sm" variant="secondary" loading={isFetching} onClick={() => { void refetch(); }}>Refresh source review</Button>
              </div> : saved.sourceReview ? <div className="space-y-2 text-[12px] text-ink-2">
                <p>{saved.sourceReview.inputsUnchanged && !dirty ? 'Saved inputs match the recorded review.' : 'Inputs have changed. The recorded review does not cover these inputs.'}</p>
                <p>Reviewed by {saved.sourceReview.reviewerName} on {new Date(saved.sourceReview.reviewedAt).toLocaleString('en-GB', { timeZone: 'Europe/London' })} (London time).</p>
                <p>This records an input acknowledgement, not professional approval or independently verified evidence.</p>
                {saved.sourceReview.sample && <p className="font-semibold">Worked example: these inputs were not extracted from project documents.</p>}
                {saved.sourceReview.documents.some(d => d.status !== 'unchanged') && <p className="font-semibold">A reviewed source is superseded, changed or missing. Check the source record before relying on this appraisal.</p>}
                {saved.sourceReview.omissions.length > 0 && <p className="font-semibold">The review recorded incomplete source coverage. Read the reported omissions below.</p>}
                <details>
                  <summary className="cursor-pointer font-semibold">Original versus saved units</summary>
                  <div className="mt-2 space-y-2 break-words">
                    {unitComparisonLines(saved.sourceReview.unitComparison, dirty).map((line, index) => <p key={index}>{line}</p>)}
                  </div>
                </details>
                <details>
                  <summary className="cursor-pointer font-semibold">Original extracted unit schedule</summary>
                  <div className="mt-2 space-y-2 break-words">
                    <p>Historical server output before corrections, not the current unit schedule. Row numbers refer only to this original extraction; no match to current units is inferred. Values, confidence and source text are not independently verified.</p>
                    {!saved.sourceReview.originalExtractedUnits ? <p>No original extracted unit schedule was recorded for this review.</p> : !saved.sourceReview.originalExtractedUnits.length ? <p>The original extraction contained no unit rows.</p> : <ol className="space-y-3">
                      {saved.sourceReview.originalExtractedUnits.map((unit, index) => <li key={index}>
                        <p className="font-semibold">Original row {index + 1}: {unit.label}</p>
                        <p>Count: {unit.count} · Area per unit (sq ft): {unit.area} · Sales value (£ per sq ft): {unit.value}</p>
                        <p>Original confidence label: {unit.conf}</p>
                        <p className="whitespace-pre-wrap">Original source text (unverified): {unit.source}</p>
                      </li>)}
                    </ol>}
                  </div>
                </details>
                <details>
                  <summary className="cursor-pointer font-semibold">Original versus saved assumptions</summary>
                  <div className="mt-2 space-y-2">
                    <p>Compares original server output with the last saved inputs. Differences do not establish who changed a value or whether it is correct.</p>
                    <p>Scope: directly mapped scheme assumptions only. Unit schedules, build cost lines, CIL, S106 and later-added inputs are not compared.</p>
                    {dirty ? <p role="status">Save and refresh before comparing: this editor contains unsaved changes.</p> : saved.sourceReview.extractionComparison ? <ul className="space-y-2">
                      {saved.sourceReview.extractionComparison.map(row => <li key={row.field}>
                        <span className="font-semibold">{row.label}</span>: original {row.originalValue}; saved {row.savedValue} — {row.changed ? 'Changed' : 'Same'}
                        <span className="block">Original origin: {row.originalOrigin}</span>
                      </li>)}
                    </ul> : <p>No original extraction comparison is available for this review.</p>}
                  </div>
                </details>
                <details>
                  <summary className="cursor-pointer font-semibold">Reviewed sources and reported omissions</summary>
                  <div className="mt-2 space-y-2 break-words">
                    {!saved.sourceReview.documents.length && <p>No uploaded source documents were recorded with this review.</p>}
                    {saved.sourceReview.documents.map(d => <p key={d.id}>
                      {d.url ? <a href={d.url} target="_blank" rel="noopener noreferrer" className="text-brand-ink underline">{d.name}</a> : <span>{d.name} — source {d.status}</span>}
                      <span className="block break-all text-[11px]">Upload fingerprint (SHA-256): {d.sha256 ?? 'Not recorded for this source review'}</span>
                    </p>)}
                    {(saved.sourceReview.references ?? []).map((r, i) => <p key={`ref-${i}`}>Unit {r.unitIndex + 1}: {r.unitLabel} — {saved.sourceReview?.documents.find(d => d.id === r.documentId)?.name ?? 'Source unavailable'}{r.page !== null ? `, PDF page ${r.page}` : ''}{r.locator ? `, ${r.locator}` : ''} (user-entered reference; source {saved.sourceReview?.documents.find(d => d.id === r.documentId)?.status ?? 'unavailable'})</p>)}
                    {saved.sourceReview.omissions.map((o, i) => <p key={i}>{o.name}: {o.reason}</p>)}
                    <p>Fingerprints record bytes received at upload; stored bytes are not rechecked here or at export. Document identity is checked against the data room; file contents and cited regions have not been independently verified.</p>
                  </div>
                </details>
              </div> : <p className="text-[12px] text-ink-2">{saved.sourceReviewState === 'unreadable' ? 'The stored source input review could not be read. Its review status cannot be confirmed.' : 'No source input review is recorded for this version.'}</p>}
            </Panel>
          </div>
        )}

        <div className="mt-5 grid grid-cols-1 gap-4 lg:[grid-template-columns:minmax(0,1fr)_330px]">
          <div>
            {/* tabs */}
            <nav className="flex gap-1 border-b border-border-strong overflow-x-auto">
              {TABS.map(([k, label]) => (
                <button
                  key={k}
                  onClick={() => setTab(k)}
                  className="px-3.5 py-2.5 text-[13.5px] whitespace-nowrap transition-colors"
                  style={{
                    borderBottom: `2px solid ${tab === k ? 'rgb(var(--brand-ink, 20 80 59))' : 'transparent'}`,
                    color: tab === k ? 'rgb(var(--ink, 22 32 27))' : 'rgb(var(--inactive, 138 144 138))',
                    fontWeight: tab === k ? 600 : 500,
                  }}
                >
                  {label}
                </button>
              ))}
            </nav>

            <div className="mt-4 flex flex-col gap-4">
              {tab === 'general' && (
                <Panel level={2} title="Scheme">
                  <div className="grid grid-cols-2 gap-3">
                    <div className="col-span-2 text-[14px] font-semibold">{deal?.name}</div>
                    <div className="text-[12.5px] text-ink-2">{deal?.address}</div>
                    <div className="text-[12.5px]"><AssetBadge type={deal?.assetType} /></div>
                    <div className="col-span-2 text-[12px] text-ink-3">
                      Figures {deal?.figureStatus?.toLowerCase()} · probability {deal?.probability}% · stage {deal?.stage?.replace('_', ' / ').toLowerCase()}
                    </div>
                  </div>
                </Panel>
              )}

              {tab === 'revenue' && (
                <>
                  <Panel level={2}
                    title="Unit schedule"
                    right={<Button variant="secondary" size="sm" onClick={() => set({ units: [...input.units, { label: 'New unit type', count: 1, area: 1000, cap: 200 }] })}>+ Add unit</Button>}
                  >
                    <div className="overflow-x-auto">
                    <table className="w-full min-w-[520px]">
                      <thead>
                        <tr>
                          <th className="label-mono text-ink-3 text-left pb-2">Unit type</th>
                          <th className="label-mono text-ink-3 text-right pb-2 w-16">No.</th>
                          <th className="label-mono text-ink-3 text-right pb-2 w-24">Area {U.unit}</th>
                          <th className="label-mono text-ink-3 text-right pb-2 w-24">£/{U.unit}</th>
                          <th className="label-mono text-ink-3 text-right pb-2 w-24">Value</th>
                          <th className="w-8" />
                        </tr>
                      </thead>
                      <tbody>
                        {input.units.map((u, i) => (
                          <tr key={i} className="hover:bg-sunken transition-colors">
                            <td className="py-1.5 pr-2 border-t border-border-faint">
                              <input className="w-full" aria-label={`Unit type ${i + 1} label`} value={u.label} onChange={(e) => set({ units: input.units.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)) })} />
                            </td>
                            {(['count', 'area', 'cap'] as const).map((k) => (
                              <td key={k} className="py-1.5 px-1 border-t border-border-faint">
                                <input
                                  type="number"
                                  className="w-full text-right fig"
                                  aria-label={`${u.label} ${UNIT_COL_ARIA[k](U.unitSpoken)}`}
                                  value={k === 'area' ? U.areaField(u.area) : k === 'cap' ? U.rateField(u.cap) : u.count}
                                  onChange={(e) => {
                                    const typed = parseFloat(e.target.value) || 0;
                                    const v = k === 'area' ? U.areaFromField(typed) : k === 'cap' ? U.rateFromField(typed) : typed;
                                    set({ units: input.units.map((x, j) => (j === i ? { ...x, [k]: v } : x)) });
                                  }}
                                />
                              </td>
                            ))}
                            <td className="fig text-right text-[12.5px] font-semibold border-t border-border-faint">{fM(u.count * u.area * u.cap)}</td>
                            <td className="text-right border-t border-border-faint">
                              <button aria-label={`Remove ${u.label}`} className="text-ink-3 hover:text-status-red px-1" onClick={() => set({ units: input.units.filter((_, j) => j !== i) })}>×</button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    </div>
                    {phases?.length ? (
                      <div className="mt-3 rounded-[10px] bg-sunken-2 px-3 py-2.5 text-[11.5px] text-ink-2 leading-snug">
                        This scheme is phased — the accommodation on the <b className="font-semibold">Phases</b> tab drives
                        GDV and the programme. The schedule above is kept but not used.
                      </div>
                    ) : null}
                    <div className="mt-3 flex gap-6 border-t border-border-std pt-3">
                      <Kv k="NIA" v={U.area(R.nia)} />
                      <Kv k="GIA (via efficiency)" v={U.area(R.gia)} />
                      <Kv k={U.terms.gdv} v={fM(R.gdv)} tone="rgb(var(--brand-ink, 20 80 59))" />
                    </div>
                  </Panel>
                  <Panel level={2} title="Efficiency & disposal">
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                      <NumField label="NIA / GIA efficiency" suffix="%" value={input.efficiency} onChange={(v) => set({ efficiency: v })} />
                      <NumField label="Sales agent" suffix="%" value={input.disposal.agentPct} onChange={(v) => set({ disposal: { ...input.disposal, agentPct: v } })} />
                      <NumField label="Sales legal" suffix="%" value={input.disposal.legalPct} onChange={(v) => set({ disposal: { ...input.disposal, legalPct: v } })} />
                    </div>
                    <div className="mt-3 text-[12px] text-ink-2">Disposal costs <span className="fig font-semibold">{fM(R.saleCosts)}</span></div>
                  </Panel>
                </>
              )}

              {tab === 'phases' && (
                phases?.length && R.phases?.length ? (
                  <>
                    <Panel level={2}
                      title="Programme"
                      right={<Button variant="secondary" size="sm" onClick={addPhase}>+ Add phase</Button>}
                    >
                      {/* one bar per phase: build then sales, on the scheme's month axis */}
                      <div className="flex flex-col gap-2.5">
                        {R.phases.map((p, i) => {
                          const span = R.period + R.salesMonths;
                          const pct = (m: number) => (m / span) * 100;
                          return (
                            <div key={i} className="flex items-center gap-3">
                              <span className="w-[104px] shrink-0 truncate text-[12.5px] font-medium" title={p.name}>{p.name}</span>
                              <div className="relative flex-1 h-[22px] rounded-[7px] bg-sunken-2 overflow-hidden">
                                <div
                                  className="absolute inset-y-0 rounded-[6px]"
                                  data-mark="phase-build"
                                  style={{ left: `${pct(p.start - 1)}%`, width: `${pct(p.buildMonths)}%`, background: 'rgb(var(--brand-ink, 20 80 59))' }}
                                  title={`Build — months ${p.start}–${p.practicalCompletion}`}
                                />
                                <div
                                  data-mark="phase-sales"
                                  className="absolute inset-y-0 rounded-[6px]"
                                  style={{
                                    left: `${pct(p.practicalCompletion)}%`,
                                    width: `${pct(p.salesMonths)}%`,
                                    background: 'rgb(var(--tint-green-deep, 223 239 231))',
                                    boxShadow: 'inset 0 0 0 1px rgb(var(--band-edge))',
                                  }}
                                  title={`Sales — months ${p.practicalCompletion + 1}–${p.end}`}
                                />
                              </div>
                              <span className="fig w-[92px] shrink-0 text-right text-[11.5px] text-ink-2">{monthLabel(p.start)}–{monthLabel(p.end)}</span>
                            </div>
                          );
                        })}
                      </div>
                      <div className="mt-3 flex gap-6 flex-wrap border-t border-border-std pt-3">
                        <Kv k="Programme" v={`${R.period + R.salesMonths} months`} />
                        <Kv k="On site until" v={monthLabel(R.period)} />
                        <Kv k="Peak debt" v={fM(R.facility)} tone="rgb(var(--brand-ink, 20 80 59))" />
                      </div>
                      <div className="mt-2.5 text-[11px] text-ink-3 leading-snug">
                        Phases share one facility. Receipts from a completed phase repay it while a later phase is still
                        drawing — that is what holds peak debt down. Dark bar = on site, light bar = selling.
                      </div>
                    </Panel>

                    {phases.map((ph, i) => {
                      const calc = R.phases![i];
                      return (
                        <Panel
                          key={i}
                          header={
                            <input
                              className="text-[13px] font-semibold w-[220px]"
                              aria-label={`Phase ${i + 1} name`}
                              value={ph.name}
                              onChange={(e) => setPhase(i, { name: e.target.value })}
                            />
                          }
                          right={
                            <div className="flex items-center gap-2">
                              <span className="fig text-[11.5px] text-ink-2">{fM(calc.gdv)} · {U.area(calc.nia)}</span>
                              <Button variant="secondary" size="sm" onClick={() => setPhases(phases.filter((_, j) => j !== i))}>Remove</Button>
                            </div>
                          }
                        >
                          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                            <NumField label="Starts month" value={ph.start} step={1} onChange={(v) => setPhase(i, { start: Math.max(1, Math.round(v)) })} />
                            <NumField label="Build" suffix="months" value={ph.buildMonths} step={1} onChange={(v) => setPhase(i, { buildMonths: Math.max(1, Math.round(v)) })} />
                            <NumField label="Sales" suffix="months" value={ph.salesMonths} step={1} onChange={(v) => setPhase(i, { salesMonths: Math.max(1, Math.round(v)) })} />
                            <NumField
                              label="Absorption"
                              suffix="units/mo"
                              value={ph.absorptionUnitsPerMonth ?? 0}
                              step={1}
                              onChange={(v) => setPhase(i, { absorptionUnitsPerMonth: v > 0 ? v : undefined })}
                            />
                          </div>

                          <div className="mt-3 overflow-x-auto">
                            <table className="w-full min-w-[520px]">
                              <thead>
                                <tr>
                                  <th className="label-mono text-ink-3 text-left pb-2">Unit type</th>
                                  <th className="label-mono text-ink-3 text-right pb-2 w-16">No.</th>
                                  <th className="label-mono text-ink-3 text-right pb-2 w-24">Area {U.unit}</th>
                                  <th className="label-mono text-ink-3 text-right pb-2 w-24">£/{U.unit}</th>
                                  <th className="label-mono text-ink-3 text-right pb-2 w-24">Value</th>
                                  <th className="w-8" />
                                </tr>
                              </thead>
                              <tbody>
                                {ph.units.map((u, ui) => (
                                  <tr key={ui} className="hover:bg-sunken transition-colors">
                                    <td className="py-1.5 pr-2 border-t border-border-faint">
                                      <input
                                        className="w-full"
                                        aria-label={`${ph.name} unit ${ui + 1} label`}
                                        value={u.label}
                                        onChange={(e) => setPhase(i, { units: ph.units.map((x, j) => (j === ui ? { ...x, label: e.target.value } : x)) })}
                                      />
                                    </td>
                                    {(['count', 'area', 'cap'] as const).map((k) => (
                                      <td key={k} className="py-1.5 px-1 border-t border-border-faint">
                                        <input
                                          type="number"
                                          className="w-full text-right fig"
                                          aria-label={`${ph.name} ${u.label} ${UNIT_COL_ARIA[k](U.unitSpoken)}`}
                                          value={k === 'area' ? U.areaField(u.area) : k === 'cap' ? U.rateField(u.cap) : u.count}
                                          onChange={(e) => {
                                            const typed = parseFloat(e.target.value) || 0;
                                            const v = k === 'area' ? U.areaFromField(typed) : k === 'cap' ? U.rateFromField(typed) : typed;
                                            setPhase(i, { units: ph.units.map((x, j) => (j === ui ? { ...x, [k]: v } : x)) });
                                          }}
                                        />
                                      </td>
                                    ))}
                                    <td className="fig text-right text-[12.5px] font-semibold border-t border-border-faint">{fM(u.count * u.area * u.cap)}</td>
                                    <td className="text-right border-t border-border-faint">
                                      <button
                                        aria-label={`Remove ${u.label} from ${ph.name}`}
                                        className="text-ink-3 hover:text-status-red px-1"
                                        onClick={() => setPhase(i, { units: ph.units.filter((_, j) => j !== ui) })}
                                      >
                                        ×
                                      </button>
                                    </td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                          <div className="mt-2.5 flex items-center justify-between gap-3">
                            <Button
                              variant="secondary"
                              size="sm"
                              onClick={() => setPhase(i, { units: [...ph.units, { label: 'New unit type', count: 1, area: 900, cap: 350 }] })}
                            >
                              + Add unit
                            </Button>
                            <span className="fig text-[11.5px] text-ink-2">
                              Construction {fM(calc.cost)} · completes {monthLabel(calc.practicalCompletion)}
                            </span>
                          </div>

                          {/* cost overrides — blank inherits the scheme, so a podium
                              block can price above a later terrace */}
                          <div className="mt-4 border-t border-border-std pt-3">
                            <div className="label-mono text-ink-3 mb-2">Cost overrides — blank inherits the scheme</div>
                            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                              <div className="block">
                                <span className="label-mono text-ink-3 block mb-1">Build rate (£/{U.unit})</span>
                                <div className="fig text-[15px] font-semibold h-[38px] flex items-center">
                                  £{U.rateNum(calc.buildRate)}
                                  <span className="ml-2 label-mono text-ink-3">{ph.trades?.length ? 'phase rates' : 'scheme rates'}</span>
                                </div>
                              </div>
                              <label className="block">
                                <span className="label-mono text-ink-3 block mb-1">Professional fees (%)</span>
                                <input
                                  type="number"
                                  className="w-full fig"
                                  aria-label={`${ph.name} professional fees`}
                                  placeholder={`${input.profFeePct} (scheme)`}
                                  value={ph.profFeePct ?? ''}
                                  onChange={(e) => setPhase(i, { profFeePct: e.target.value === '' ? undefined : parseFloat(e.target.value) || 0 })}
                                />
                              </label>
                              <label className="block">
                                <span className="label-mono text-ink-3 block mb-1">Contingency (%)</span>
                                <input
                                  type="number"
                                  className="w-full fig"
                                  aria-label={`${ph.name} contingency`}
                                  placeholder={`${input.contingencyPct} (scheme)`}
                                  value={ph.contingencyPct ?? ''}
                                  onChange={(e) => setPhase(i, { contingencyPct: e.target.value === '' ? undefined : parseFloat(e.target.value) || 0 })}
                                />
                              </label>
                            </div>

                            {/* Trade breakdown. A phase inherits the scheme's trades until it
                                needs its own — a podium is not a terrace — and each trade can
                                carry its own window, timed from the PHASE's first month. */}
                            <div className="mt-4 border-t border-border-faint pt-3">
                              <div className="flex items-center justify-between gap-3">
                                <span className="label-mono text-ink-3">
                                  Trades — {ph.trades?.length ? 'this phase' : 'inherited from the scheme'}
                                </span>
                                {ph.trades?.length ? (
                                  <Button variant="secondary" size="sm" onClick={() => setPhase(i, { trades: undefined })}>
                                    Use scheme trades
                                  </Button>
                                ) : (
                                  <Button
                                    variant="secondary"
                                    size="sm"
                                    onClick={() => setPhase(i, { trades: input.trades.map((t) => ({ label: t.label, rate: t.rate })) })}
                                  >
                                    Break down by trade
                                  </Button>
                                )}
                              </div>

                              {(ph.trades?.length ? ph.trades : input.trades).map((t, ti) => {
                                const own = !!ph.trades?.length;
                                return (
                                  <div key={ti} className="flex items-center gap-2.5 py-1.5 border-t border-border-faint first:border-t-0">
                                    {own ? (
                                      <input
                                        className="flex-1 min-w-0"
                                        aria-label={`${ph.name} trade ${ti + 1} label`}
                                        value={t.label}
                                        onChange={(e) => setPhase(i, { trades: ph.trades!.map((x, j) => (j === ti ? { ...x, label: e.target.value } : x)) })}
                                      />
                                    ) : (
                                      <span className="flex-1 min-w-0 truncate text-[12.5px] text-ink-2">{t.label}</span>
                                    )}
                                    {own ? (
                                      <input
                                        type="number"
                                        className="w-20 text-right fig"
                                        aria-label={`${ph.name} ${t.label} rate per ${U.unitSpoken}`}
                                        value={U.rateField(t.rate)}
                                        onChange={(e) => setPhase(i, { trades: ph.trades!.map((x, j) => (j === ti ? { ...x, rate: U.rateFromField(parseFloat(e.target.value) || 0) } : x)) })}
                                      />
                                    ) : (
                                      <span className="fig w-20 text-right text-[12.5px] text-ink-2">£{U.rateField(t.rate)}</span>
                                    )}
                                    {own && (
                                      <TimingFields
                                        timing={t.timing}
                                        buildMonths={ph.buildMonths}
                                        onChange={(timing) => setPhase(i, { trades: ph.trades!.map((x, j) => (j === ti ? { ...x, timing } : x)) })}
                                      />
                                    )}
                                    <span className="fig w-24 text-right text-[12px] text-ink-2">{fM(t.rate * calc.gia)}</span>
                                    {own && (
                                      <button
                                        aria-label={`Remove ${t.label} from ${ph.name}`}
                                        className="text-ink-3 hover:text-status-red px-1"
                                        onClick={() => setPhase(i, { trades: ph.trades!.filter((_, j) => j !== ti) })}
                                      >
                                        ×
                                      </button>
                                    )}
                                  </div>
                                );
                              })}

                              {ph.trades?.length ? (
                                <div className="mt-2 flex items-center justify-between gap-3">
                                  <Button
                                    variant="secondary"
                                    size="sm"
                                    onClick={() => setPhase(i, { trades: [...ph.trades!, { label: 'New trade', rate: 0 }] })}
                                  >
                                    + Add trade
                                  </Button>
                                  <span className="fig text-[11.5px] text-ink-2">
                                    {U.rate(calc.buildRate)} · construction {fM(calc.build)}
                                  </span>
                                </div>
                              ) : (
                                <div className="mt-2 text-[11px] text-ink-3 leading-snug">
                                  Timing runs from this phase's first month on site. Break the phase down to give a
                                  trade its own rate or its own window.
                                </div>
                              )}
                            </div>

                            <div className="mt-3 flex items-center justify-between gap-3">
                              <span className="label-mono text-ink-3">Costs booked to this phase</span>
                              <Button
                                variant="secondary"
                                size="sm"
                                onClick={() => setPhase(i, { otherCosts: [...(ph.otherCosts ?? []), { label: 'New cost', amount: 0 }] })}
                              >
                                + Add cost
                              </Button>
                            </div>
                            {(ph.otherCosts ?? []).map((o, oi) => (
                              <div key={oi} className="flex items-center gap-3 py-1.5 border-t border-border-faint">
                                <input
                                  className="flex-1"
                                  aria-label={`${ph.name} cost ${oi + 1} label`}
                                  value={o.label}
                                  onChange={(e) => setPhase(i, { otherCosts: (ph.otherCosts ?? []).map((x, j) => (j === oi ? { ...x, label: e.target.value } : x)) })}
                                />
                                <input
                                  type="number"
                                  className="w-32 text-right fig"
                                  aria-label={`${ph.name} cost ${oi + 1} amount`}
                                  value={o.amount}
                                  onChange={(e) => setPhase(i, { otherCosts: (ph.otherCosts ?? []).map((x, j) => (j === oi ? { ...x, amount: parseFloat(e.target.value) || 0 } : x)) })}
                                />
                                <TimingFields
                                  timing={o.timing}
                                  buildMonths={ph.buildMonths}
                                  onChange={(timing) => setPhase(i, { otherCosts: (ph.otherCosts ?? []).map((x, j) => (j === oi ? { ...x, timing } : x)) })}
                                />
                                <button
                                  aria-label={`Remove ${o.label} from ${ph.name}`}
                                  className="text-ink-3 hover:text-status-red px-1"
                                  onClick={() => setPhase(i, { otherCosts: (ph.otherCosts ?? []).filter((_, j) => j !== oi) })}
                                >
                                  ×
                                </button>
                              </div>
                            ))}
                            <div className="mt-2 text-[11px] text-ink-3 leading-snug">
                              Timing here runs from the phase's own first month on site, not the project's. Phase total{' '}
                              <span className="fig font-semibold">{fM(calc.cost + calc.otherTotal)}</span> at{' '}
                              <span className="fig font-semibold">{U.rate(calc.buildRate)}</span>.
                            </div>
                          </div>
                        </Panel>
                      );
                    })}
                  </>
                ) : (
                  <Panel level={2} title="Programme">
                    <EmptyState
                      title="Single-phase scheme"
                      cta={
                        <Button
                          size="sm"
                          onClick={() =>
                            setPhases([
                              {
                                name: 'Phase 1',
                                start: 1,
                                buildMonths: input.finance.periodMonths,
                                salesMonths: input.finance.salesMonths,
                                units: input.units.length ? input.units : [{ label: 'New unit type', count: 10, area: 900, cap: 350 }],
                              },
                            ])
                          }
                        >
                          Split into phases
                        </Button>
                      }
                    >
                      Build the scheme in phases and each one draws, completes and sells on its own clock. The accommodation
                      moves onto the phases, and receipts from an early phase repay the facility while a later one is still
                      drawing.
                    </EmptyState>
                  </Panel>
                )
              )}

              {tab === 'income' && (
                inc && R.income ? (
                  <>
                    <Panel level={2}
                      title="Rent roll"
                      right={
                        <div className="flex gap-1.5">
                          <Button variant="secondary" size="sm" onClick={() => setIncome({ lines: [...inc.lines, startingIncomeLine(deal?.assetType)] })}>+ Add line</Button>
                          <Button variant="secondary" size="sm" onClick={() => set({ income: undefined })}>Remove</Button>
                        </div>
                      }
                    >
                      <div className="overflow-x-auto">
                        <table className="w-full min-w-[820px]">
                          <thead>
                            <tr>
                              <th className="label-mono text-ink-3 text-left pb-2">Tenancy / space</th>
                              <th className="label-mono text-ink-3 text-right pb-2 w-16">No.</th>
                              <th className="label-mono text-ink-3 text-right pb-2 w-24">Area {U.unit}</th>
                              <th className="label-mono text-ink-3 text-right pb-2 w-24">Rent £/{U.unit}</th>
                              <th className="label-mono text-ink-3 text-right pb-2 w-20">Void %</th>
                              <th className="label-mono text-ink-3 text-right pb-2 w-24">ERV £/{U.unit}</th>
                              <th className="label-mono text-ink-3 text-right pb-2 w-20">Review yrs</th>
                              <th className="label-mono text-ink-3 text-right pb-2 w-20">Yield %</th>
                              <th className="label-mono text-ink-3 text-right pb-2 w-28">Rent £/yr</th>
                              <th className="w-8" />
                            </tr>
                          </thead>
                          <tbody>
                            {inc.lines.map((l, i) => (
                              <tr key={i} className="hover:bg-sunken transition-colors">
                                <td className="py-1.5 pr-2 border-t border-border-faint">
                                  <input className="w-full" aria-label={`Tenancy ${i + 1} label`} value={l.label} onChange={(e) => setLine(i, { label: e.target.value })} />
                                </td>
                                {(['count', 'area', 'rentPsf', 'voidPct'] as const).map((k) => (
                                  <td key={k} className="py-1.5 px-1 border-t border-border-faint">
                                    <input
                                      type="number"
                                      className="w-full text-right fig"
                                      aria-label={`${l.label} ${RENT_COL_ARIA[k](U.unitSpoken)}`}
                                      value={k === 'area' ? U.areaField(l.area) : k === 'rentPsf' ? U.rateField(l.rentPsf) : k === 'voidPct' ? l.voidPct ?? 0 : l[k]}
                                      onChange={(e) => {
                                        const typed = parseFloat(e.target.value) || 0;
                                        setLine(i, { [k]: k === 'area' ? U.areaFromField(typed) : k === 'rentPsf' ? U.rateFromField(typed) : typed });
                                      }}
                                    />
                                  </td>
                                ))}
                                {/* blank inherits: ERV = passing rent, yield = scheme yield */}
                                {(['ervPsf', 'yearsToReview', 'yieldPct'] as const).map((k) => (
                                  <td key={k} className="py-1.5 px-1 border-t border-border-faint">
                                    <input
                                      type="number"
                                      className="w-full text-right fig"
                                      aria-label={`${l.label} ${RENT_COL_ARIA[k](U.unitSpoken)}`}
                                      placeholder={k === 'ervPsf' ? String(U.rateField(l.rentPsf)) : k === 'yieldPct' ? String(inc.yieldPct) : '—'}
                                      value={k === 'ervPsf' ? (l.ervPsf == null ? '' : U.rateField(l.ervPsf)) : l[k] ?? ''}
                                      onChange={(e) => {
                                        if (e.target.value === '') return setLine(i, { [k]: undefined });
                                        const typed = parseFloat(e.target.value) || 0;
                                        setLine(i, { [k]: k === 'ervPsf' ? U.rateFromField(typed) : typed });
                                      }}
                                    />
                                  </td>
                                ))}
                                <td className="fig text-right text-[12.5px] font-semibold border-t border-border-faint">{formatSigned(R.income!.lines[i]?.grossRent ?? 0)}</td>
                                <td className="text-right border-t border-border-faint">
                                  <button aria-label={`Remove ${l.label}`} className="text-ink-3 hover:text-status-red px-1" onClick={() => setIncome({ lines: inc.lines.filter((_, j) => j !== i) })}>×</button>
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                      <div className="mt-3 flex gap-6 flex-wrap border-t border-border-std pt-3">
                        <Kv k="Lettable area" v={U.area(R.income.totalArea)} />
                        <Kv k="Gross rent" v={`${formatSigned(R.income.grossRent)} pa`} />
                        <Kv k="Blended rent" v={U.rate(R.income.blendedRentPsf, 2)} />
                      </div>
                    </Panel>

                    <Panel level={2}
                      title="Capitalisation"
                      right={
                        <SegmentedToggle
                          options={[['perpetuity', 'Perpetuity'], ['termReversion', 'Term & reversion'], ['hardcore', 'Hardcore']]}
                          value={(inc.method ?? 'perpetuity') as never}
                          onChange={(m) => setIncome({ method: m as IncomeInput['method'] })}
                        />
                      }
                    >
                      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                        <NumField label={U.terms.allRisksYield} suffix="%" value={inc.yieldPct} step={0.05} onChange={(v) => setIncome({ yieldPct: v })} />
                        <NumField label="Purchaser's costs" suffix="%" value={inc.purchaserCostsPct ?? 6.8} step={0.1} onChange={(v) => setIncome({ purchaserCostsPct: v })} />
                        <NumField label="Non-recoverables" suffix="% of rent" value={inc.nonRecoverablePct} step={0.5} onChange={(v) => setIncome({ nonRecoverablePct: v })} />
                        <NumField label="Fixed deductions" suffix="£/yr" value={inc.annualDeductions ?? 0} onChange={(v) => setIncome({ annualDeductions: v })} />
                        <NumField label="Let-up void" suffix="months" value={inc.letUpMonths ?? 0} step={1} onChange={(v) => setIncome({ letUpMonths: v })} />
                        {(inc.method ?? 'perpetuity') !== 'perpetuity' && (
                          <NumField
                            label="Reversion yield"
                            suffix="%"
                            step={0.05}
                            value={inc.reversionYieldPct ?? inc.yieldPct}
                            onChange={(v) => setIncome({ reversionYieldPct: v })}
                          />
                        )}
                      </div>

                      {/* the valuation ladder — every step the engine takes, in order */}
                      <div className="mt-4 border-t border-border-std pt-3">
                        {([
                          ['Gross rent', R.income.grossRent],
                          ['Void allowance', -R.income.voidAllowance],
                          ['Non-recoverables', -R.income.nonRecoverable],
                          ['Fixed deductions', -R.income.deductions],
                          [U.terms.netRent, R.income.netRent, 'sub'],
                          ...(R.income.lines.some((l) => l.isReversionary)
                            ? ([
                                ['Term — passing rent', R.income.lines.reduce((a, l) => a + l.termValue, 0)],
                                [
                                  R.income.method === 'hardcore' ? 'Top slice — deferred uplift' : 'Reversion — ERV deferred',
                                  R.income.lines.reduce((a, l) => a + l.reversionValue, 0),
                                ],
                                ['Gross capital value', R.income.grossCapitalValue, 'sub'],
                              ] as Array<[string, number, string?]>)
                            : ([[`Years purchase @ ${inc.yieldPct}%`, R.income.grossCapitalValue, 'mult']] as Array<[string, number, string?]>)),
                          [`Let-up void — ${inc.letUpMonths ?? 0} months`, -R.income.letUpDeduction],
                          [`Purchaser's costs`, -R.income.purchaserCosts],
                          ['Investment value in GDV', R.income.netCapitalValue, 'final'],
                        ] as Array<[string, number, string?]>).map(([label, val, kind]) => (
                          <div
                            key={label}
                            className={`flex justify-between py-[7px] border-t first:border-t-0 ${kind === 'final' || kind === 'sub' ? 'border-border-std' : 'border-border-faint'}`}
                          >
                            <span className={kind === 'final' ? 'text-[13px] font-bold text-brand-ink' : kind === 'sub' ? 'text-[12.5px] font-semibold' : 'text-[12px] text-ink-2'}>
                              {label}
                              {kind === 'mult' && <span className="fig text-ink-3"> · YP {R.income!.yearsPurchase.toFixed(2)}</span>}
                            </span>
                            <span
                              className="fig"
                              style={{
                                fontWeight: kind === 'final' ? 700 : kind === 'sub' ? 600 : 500,
                                fontSize: kind === 'final' ? 14 : 12,
                                color: kind === 'final' ? 'rgb(var(--brand-ink, 20 80 59))' : val < 0 ? 'rgb(var(--status-red, 178 58 46))' : 'rgb(var(--ink, 22 32 27))',
                              }}
                            >
                              {formatSigned(val)}
                            </span>
                          </div>
                        ))}
                      </div>

                      <div className="mt-3 flex gap-6 flex-wrap border-t border-border-std pt-3">
                        <Kv k="Net initial yield" v={formatPct(R.income.netInitialYield, 2)} tone="rgb(var(--brand-ink, 20 80 59))" />
                        {R.income.lines.some((l) => l.isReversionary) && (
                          <>
                            <Kv k="Reversionary yield" v={formatPct(R.income.reversionaryYield, 2)} />
                            <Kv k="Equivalent yield" v={formatPct(R.income.equivalentYield, 2)} />
                          </>
                        )}
                        <Kv k="Capital value" v={U.rate(R.income.capitalValuePsf)} />
                        <Kv k="Share of GDV" v={formatPct(R.gdv > 0 ? R.investmentValue / R.gdv : 0, 0)} />
                      </div>
                      <div className="mt-3 text-[11px] text-ink-3 leading-snug">
                        {R.income.lines.some((l) => l.isReversionary)
                          ? R.income.method === 'hardcore'
                            ? 'The passing rent is capitalised in perpetuity as the bottom slice; the uplift to ERV is a top slice deferred to review. Leave ERV blank on a line and it is rack-rented.'
                            : 'The passing rent is valued for the term, then the ERV in perpetuity deferred to the review date. Leave ERV blank on a line and it is rack-rented.'
                          : 'Net rent is capitalised in perpetuity at the all-risks yield; the let-up void is taken as a capital deduction, which is why the net initial yield sits above the capitalisation yield.'}{' '}
                        The lettable area counts towards GIA, so the held space carries its share of build cost.
                      </div>
                    </Panel>
                    {dcf && dcfIn ? (
                      <Panel level={2}
                        title="Growth-explicit DCF"
                        right={
                          <Button variant="secondary" size="sm" onClick={() => set({ dcf: undefined })}>
                            Remove
                          </Button>
                        }
                      >
                        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
                          <NumField label="Hold" suffix="years" step={1} value={dcfIn.holdYears} onChange={(v) => setDcf({ holdYears: Math.max(1, Math.round(v)) })} />
                          <NumField label="Rental growth" suffix="% pa" step={0.25} value={dcfIn.rentalGrowthPct} onChange={(v) => setDcf({ rentalGrowthPct: v })} />
                          <NumField label="Discount rate" suffix="%" step={0.25} value={dcfIn.discountRatePct} onChange={(v) => setDcf({ discountRatePct: v })} />
                          <NumField label={U.terms.exitYield} suffix="%" step={0.05} value={dcfIn.exitYieldPct} onChange={(v) => setDcf({ exitYieldPct: v })} />
                          <NumField label="Sale costs" suffix="%" step={0.05} value={dcfIn.exitCostsPct ?? 0} onChange={(v) => setDcf({ exitCostsPct: v })} />
                          <NumField label="Review cycle" suffix="years" step={1} value={dcfIn.reviewCycleYears ?? 5} onChange={(v) => setDcf({ reviewCycleYears: Math.max(1, Math.round(v)) })} />
                        </div>

                        <div className="mt-4 overflow-x-auto">
                          <table className="w-full min-w-[520px]">
                            <thead>
                              <tr>
                                <th className="label-mono text-ink-3 text-left pb-2 w-16">Year</th>
                                <th className="label-mono text-ink-3 text-right pb-2">Net rent</th>
                                <th className="label-mono text-ink-3 text-right pb-2 w-28">PV factor</th>
                                <th className="label-mono text-ink-3 text-right pb-2">Present value</th>
                              </tr>
                            </thead>
                            <tbody>
                              {dcf.years.map((y) => (
                                <tr key={y.year} className="hover:bg-sunken transition-colors">
                                  <td className="py-1.5 text-[12px] fig border-t border-border-faint">
                                    {y.year}
                                    {y.reviewed && <span className="ml-1.5 label-mono text-brand-ink">REVIEW</span>}
                                  </td>
                                  <td className="py-1.5 text-right fig text-[12px] border-t border-border-faint">{formatSigned(y.rent)}</td>
                                  <td className="py-1.5 text-right fig text-[12px] text-ink-2 border-t border-border-faint">{y.discountFactor.toFixed(4)}</td>
                                  <td className="py-1.5 text-right fig text-[12px] border-t border-border-faint">{formatSigned(y.presentValue)}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>

                        <div className="mt-3 border-t border-border-std pt-3">
                          {([
                            ['PV of income over the hold', dcf.incomePv],
                            [`Exit — ${formatSigned(dcf.exitRent)} pa at ${dcfIn.exitYieldPct}%`, dcf.exitValueGross],
                            ['Sale costs', -dcf.exitCosts],
                            [`PV of the sale (year ${dcfIn.holdYears})`, dcf.exitPv, 'sub'],
                            ['Net present value', dcf.netPresentValue, 'final'],
                          ] as Array<[string, number, string?]>).map(([label, val, kind]) => (
                            <div key={label} className={`flex justify-between py-[7px] border-t first:border-t-0 ${kind ? 'border-border-std' : 'border-border-faint'}`}>
                              <span className={kind === 'final' ? 'text-[13px] font-bold text-brand-ink' : kind ? 'text-[12.5px] font-semibold' : 'text-[12px] text-ink-2'}>{label}</span>
                              <span
                                className="fig"
                                style={{
                                  fontWeight: kind === 'final' ? 700 : kind ? 600 : 500,
                                  fontSize: kind === 'final' ? 14 : 12,
                                  color: kind === 'final' ? 'rgb(var(--brand-ink))' : val < 0 ? 'rgb(var(--status-red, 178 58 46))' : 'rgb(var(--ink, 22 32 27))',
                                }}
                              >
                                {formatSigned(val)}
                              </span>
                            </div>
                          ))}
                        </div>

                        <div className="mt-3 flex gap-6 flex-wrap border-t border-border-std pt-3">
                          <Kv k="Equated yield" v={formatPct(dcf.equatedYield, 2)} tone="rgb(var(--brand-ink))" />
                          <Kv k="Capitalised value" v={fM(R.income.netCapitalValue)} />
                          <Kv
                            k="DCF vs capitalised"
                            v={`${dcf.netPresentValue >= R.income.netCapitalValue ? '+' : '−'}${fM(Math.abs(dcf.netPresentValue - R.income.netCapitalValue))}`}
                            tone={dcf.netPresentValue >= R.income.netCapitalValue ? 'rgb(var(--status-green, 30 122 85))' : 'rgb(var(--status-red, 178 58 46))'}
                          />
                          <Kv k="Value from the sale" v={formatPct(dcf.pvFromExit, 0)} />
                        </div>
                        <div className="mt-3 text-[11px] text-ink-3 leading-snug">
                          A cross-check, not the reported value: <b className="font-semibold">GDV stays on the capitalisation</b>.
                          The all-risks yield prices growth implicitly; this states it. The equated yield is the discount rate at
                          which the two agree — with nil growth it equals the all-risks yield.
                        </div>

                        {/* growth × exit yield: the two assumptions a DCF is least
                            sure of. Steps are percentage POINTS — the units a yield
                            is argued in — and every cell runs the same engine. */}
                        {dcfGrid && (
                          <div className="mt-4 border-t border-border-std pt-3">
                            <div className="flex items-baseline justify-between">
                              <span className="text-[12px] font-semibold">Sensitivity — growth × exit yield</span>
                              <span className="text-[11px] text-ink-3">
                                {dcfSubCap > 0
                                  ? `† ${dcfSubCap} of ${dcfGrid.flat().length} below the capitalisation`
                                  : 'all above the capitalisation'}
                              </span>
                            </div>
                            <div className="mt-2 overflow-x-auto">
                              <table className="w-full border-collapse text-[11px]">
                                <thead>
                                  <tr>
                                    <th className="text-left font-semibold text-ink-3 py-1 pr-2">growth ↓ / exit →</th>
                                    {dcfGrid[0].map((c, ci) => (
                                      <th key={ci} className="fig text-right font-semibold text-ink-3 py-1 px-2">
                                        {c.exitYieldPct.toFixed(2)}%
                                      </th>
                                    ))}
                                  </tr>
                                </thead>
                                <tbody>
                                  {dcfGrid.map((row, ri) => (
                                    <tr key={ri}>
                                      <td className="fig text-ink-2 py-1 pr-2 whitespace-nowrap">
                                        {row[0].rentalGrowthPct < 0 ? '−' : ''}
                                        {Math.abs(row[0].rentalGrowthPct)}% pa
                                      </td>
                                      {row.map((c, ci) => (
                                        <td
                                          key={ci}
                                          className="fig text-right py-1 px-2 whitespace-nowrap"
                                          style={{
                                            fontWeight: c.isBase ? 700 : 500,
                                            outline: c.isBase ? '2px solid rgb(var(--brand-ink))' : 'none',
                                            outlineOffset: -2,
                                            color:
                                              c.vsCapitalisation < 1
                                                ? 'rgb(var(--status-red, 178 58 46))'
                                                : c.ratio >= 1.02
                                                  ? 'rgb(var(--status-green, 30 122 85))'
                                                  : 'rgb(var(--ink, 22 32 27))',
                                          }}
                                        >
                                          {fM(c.netPresentValue)}
                                          {c.vsCapitalisation < 1 && ' †'}
                                        </td>
                                      ))}
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            </div>
                          </div>
                        )}
                      </Panel>
                    ) : (
                      <Panel level={2} title="Growth-explicit DCF">
                        <EmptyState
                          title="Value implicitly, or state the growth"
                          cta={<Button size="sm" onClick={() => set({ dcf: DEFAULT_DCF })}>Run a DCF</Button>}
                        >
                          The capitalisation above prices rental growth implicitly, inside the yield. A DCF states it: project the
                          rent through its reviews, sell at the end, and discount at a target rate. It cross-checks the
                          capitalisation — it never replaces it.
                        </EmptyState>
                      </Panel>
                    )}
                  </>
                ) : (
                  <Panel level={2} title="Investment value">
                    {/*
                      An operated asset is not a sales scheme with a let corner — it IS the rent roll, so
                      "No held element" reads as though the screen has misunderstood the deal. The taxonomy
                      knows which classes those are (`incomeLed`), and the two states say different things:
                      one invites an optional addition, the other points out something missing.
                    */}
                    {isIncomeLed(deal?.assetType) ? (
                      <EmptyState
                        title="No rent roll yet"
                        cta={<Button size="sm" onClick={() => set({ income: startingIncome(deal?.assetType) })}>Add a rent roll</Button>}
                      >
                        {assetLabel(deal?.assetType)} is valued on the income it produces, so this is where its value comes
                        from — not the unit schedule. Add the rent roll and the engine capitalises the net rent at your
                        yield, net of purchaser's costs.
                      </EmptyState>
                    ) : (
                      <EmptyState
                        title="No held element"
                        cta={<Button size="sm" onClick={() => set({ income: startingIncome(deal?.assetType) })}>Add a rent roll</Button>}
                      >
                        If part of the scheme is retained and let rather than sold on, add a rent roll. The engine capitalises
                        the net rent at your yield and adds the capital value — net of purchaser's costs — to GDV.
                      </EmptyState>
                    )}
                  </Panel>
                )
              )}

              {tab === 'build' && (
                <Panel level={2}
                  title="Trade-level build rates"
                  right={
                    <div className="flex gap-1.5 flex-wrap justify-end">
                      {Object.keys(PRESETS).map((k) => (
                        <Button key={k} variant="secondary" size="sm" onClick={() => set({ trades: input.trades.map((t, i) => ({ ...t, rate: PRESETS[k][i] ?? t.rate })) })}>
                          {k[0].toUpperCase() + k.slice(1)}
                        </Button>
                      ))}
                    </div>
                  }
                >
                  {input.trades.map((t, i) => (
                    <div key={i} className="flex items-center gap-3 py-1.5 border-t border-border-faint first:border-t-0">
                      <span className="flex-1 text-[12.5px]">{t.label}</span>
                      <input
                        type="number"
                        className="w-20 text-right fig"
                        aria-label={`${t.label} rate per ${U.unit}`}
                        value={U.rateField(t.rate)}
                        onChange={(e) => set({ trades: input.trades.map((x, j) => (j === i ? { ...x, rate: U.rateFromField(parseFloat(e.target.value) || 0) } : x)) })}
                      />
                      <span className="fig w-20 text-right text-[12px] text-ink-2">{fM(t.rate * R.gia)}</span>
                      <TimingFields
                        timing={t.timing}
                        buildMonths={R.period}
                        onChange={(timing) => set({ trades: input.trades.map((x, j) => (j === i ? { ...x, timing } : x)) })}
                      />
                    </div>
                  ))}
                  <div className="mt-3 border-t border-border-std pt-3 grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <NumField label="Professional fees" suffix="%" value={input.profFeePct} onChange={(v) => set({ profFeePct: v })} />
                    <NumField label="Contingency" suffix="%" value={input.contingencyPct} onChange={(v) => set({ contingencyPct: v })} />
                  </div>
                  <div className="mt-3 flex gap-6">
                    <Kv k="Build rate" v={U.rate(R.buildRate)} tone="rgb(var(--brand-ink, 20 80 59))" />
                    <Kv k="All-in construction" v={fM(R.build + R.fees + R.cont)} />
                  </div>
                </Panel>
              )}

              {tab === 'other' && (
                <Panel level={2}
                  title={`Other costs — ${U.terms.planningObligation}, ${U.terms.infraLevy}, PM, surveys`}
                  right={<Button variant="secondary" size="sm" onClick={() => set({ otherCosts: [...input.otherCosts, { label: 'New cost', amount: 0 }] })}>+ Add cost</Button>}
                >
                  {input.otherCosts.map((o, i) => (
                    <div key={i} className="flex flex-wrap items-center gap-3 py-3 [&_input]:min-h-11 [&_button]:min-h-11 sm:[&_input]:min-h-0 sm:[&_button]:min-h-0 border-t border-border-faint first:border-t-0">
                      <input className="min-w-0 w-full sm:w-auto sm:flex-1" aria-label={`Cost ${i + 1} label`} value={o.label} onChange={(e) => set({ otherCosts: input.otherCosts.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)) })} />
                      <input
                        type="number"
                        className="w-32 text-right fig"
                        aria-label={`${o.label} amount`}
                        value={o.amount}
                        onChange={(e) => set({ otherCosts: input.otherCosts.map((x, j) => (j === i ? { ...x, amount: parseFloat(e.target.value) || 0 } : x)) })}
                      />
                      <TimingFields
                        timing={o.timing}
                        buildMonths={R.period}
                        onChange={(timing) => set({ otherCosts: input.otherCosts.map((x, j) => (j === i ? { ...x, timing } : x)) })}
                      />
                      <button aria-label={`Remove ${o.label}`} className="text-ink-3 hover:text-status-red px-3 ml-auto" onClick={() => set({ otherCosts: input.otherCosts.filter((_, j) => j !== i) })}>×</button>
                    </div>
                  ))}
                  <div className="mt-2 text-[11px] text-ink-3 leading-snug">
                    Start month and duration control when each line is spent. Leave them and the line follows the scheme
                    profile across the build; set 1 month for a lump such as a {U.terms.planningObligation} payment on implementation.
                  </div>
                  <div className="mt-3 border-t border-border-std pt-3">
                    <Kv k="Other costs total" v={fM(R.otherTotal)} tone="rgb(var(--brand-ink, 20 80 59))" />
                  </div>
                </Panel>
              )}

              {tab === 'finance' && (
                <>
                  <Panel level={2} title="Debt terms">
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                      <NumField label="Loan to cost" suffix="%" value={input.finance.ltcPct} onChange={(v) => set({ finance: { ...input.finance, ltcPct: v } })} />
                      <NumField label="Interest rate" suffix="% pa" value={input.finance.ratePct} onChange={(v) => set({ finance: { ...input.finance, ratePct: v } })} />
                      <NumField label="Arrangement fee" suffix="%" value={input.finance.arrangementFeePct} onChange={(v) => set({ finance: { ...input.finance, arrangementFeePct: v } })} />
                      <NumField label="Build period" suffix="months" value={input.finance.periodMonths} onChange={(v) => set({ finance: { ...input.finance, periodMonths: v } })} />
                      <NumField label="Sales period" suffix="months" value={input.finance.salesMonths} onChange={(v) => set({ finance: { ...input.finance, salesMonths: v } })} />
                      <label className="block">
                        <span className="label-mono text-ink-3 block mb-1">Absorption (units/month — optional)</span>
                        <input
                          type="number"
                          step="any"
                          className="w-full fig"
                          placeholder="even spread"
                          value={input.finance.absorptionUnitsPerMonth ?? ''}
                          onChange={(e) => {
                            const v = parseFloat(e.target.value);
                            set({ finance: { ...input.finance, absorptionUnitsPerMonth: Number.isFinite(v) && v > 0 ? v : undefined } });
                          }}
                        />
                        <span className="block mt-1 text-[10.5px] text-ink-3">
                          {input.finance.absorptionUnitsPerMonth
                            ? `Derived sales period: ${R.salesMonths} months (revenue lands as units sell)`
                            : 'Blank = even spread over the sales period'}
                        </span>
                      </label>
                      <NumField label="Mezzanine to" suffix="% of cost" value={mezz?.toPct ?? input.finance.ltcPct} onChange={(v) => setMezz({ toPct: v })} />
                      <NumField label="Mezzanine rate" suffix="% pa" value={mezz?.ratePct ?? 0} onChange={(v) => setMezz({ ratePct: v })} />
                      <NumField label="Avg drawn factor" suffix="%" value={mezz?.drawFactorPct ?? 55} onChange={(v) => setMezz({ drawFactorPct: v })} />
                    </div>
                    <div className="mt-3.5 flex gap-6 border-t border-border-std pt-3 flex-wrap">
                      <Kv k="Facility (peak)" v={fM(R.facility)} />
                      <Kv k="Rolled-up interest" v={fM(R.interest)} />
                      <Kv k="Finance total" v={fM(R.finance)} tone="rgb(var(--brand-ink, 20 80 59))" />
                      <Kv k="Equity" v={fM(R.equity)} />
                    </div>
                    <p className="mt-2 text-[11px] text-ink-3">Interest compounds monthly on the drawn balance; only the LTC share of each month's spend is drawn.</p>
                  </Panel>
                  <Panel level={2} title="Capital stack">
                    <div className="flex h-9 rounded-[9px] overflow-hidden border border-border-std">
                      <div style={{ width: `${(stack.senior / stack.total) * 100}%`, background: 'rgb(var(--brand-ink, 20 80 59))' }} title="Senior" />
                      <div style={{ width: `${(stack.mezzanine / stack.total) * 100}%`, background: statusTokens.amber.dot }} title="Mezzanine" />
                      <div style={{ width: `${(stack.equity / stack.total) * 100}%`, background: accent.muted3 }} title="Equity + land" />
                    </div>
                    <div className="mt-3 grid grid-cols-3 gap-3">
                      <Kv k={`Senior · ${input.finance.ltcPct}% LTC`} v={fM(stack.senior)} dot={brandInk} />
                      <Kv k={`Mezz to ${Math.max(mezz?.toPct ?? input.finance.ltcPct, input.finance.ltcPct)}%`} v={stack.mezzanine < 1 ? '—' : fM(stack.mezzanine)} dot={statusTokens.amber.dot} />
                      <Kv k="Equity + land" v={fM(stack.equity)} dot={accent.muted3} />
                    </div>
                    <div className="mt-2 flex gap-6">
                      <Kv k="Blended debt cost" v={`${stack.blendedRatePct.toFixed(1)}%`} />
                      <Kv k="Mezz interest (approx)" v={stack.mezzanine < 1 ? '—' : fM(stack.mezzanineInterest)} />
                    </div>
                    {/*
                      Said plainly, because these figures sit beside engine ones.
                      The appraisal's finance cost, profit, return on cost and
                      residual land value are senior-only; treating mezzanine
                      cost as an appraisal input is a modelling decision nobody
                      has made, and a reader would otherwise assume it had been.
                    */}
                    {stack.mezzanine >= 1 && (
                      <p className="mt-2.5 text-[11px] leading-[1.5] text-ink-3">
                        The mezzanine is shown in the stack and its interest is indicative. The appraisal&rsquo;s finance
                        cost, profit and residual land value are senior debt only.
                      </p>
                    )}
                  </Panel>
                </>
              )}

              {tab === 'site' && (
                <Panel level={2} title="Site purchase basis">
                  <SegmentedToggle
                    options={[
                      ['residual', 'Residual — solve land at target profit'],
                      ['profit', 'Profit — fix land, read return'],
                    ]}
                    value={input.site.mode}
                    onChange={(m) => set({ site: { ...input.site, mode: m } })}
                  />
                  <div className="mt-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                    {!isResidual && <NumField label="Fixed land price" suffix="£" value={input.site.landFixed} onChange={(v) => set({ site: { ...input.site, landFixed: v } })} />}
                    <NumField label="Acquisition costs" suffix={`% — ${U.terms.landTax}, legal, agent`} value={input.site.acqPct} onChange={(v) => set({ site: { ...input.site, acqPct: v } })} />
                    {isResidual && <NumField label="Target profit on GDV" suffix="%" value={input.targetProfitOnGdvPct} onChange={(v) => set({ targetProfitOnGdvPct: v })} />}
                  </div>
                  <div className="mt-4 flex gap-6 flex-wrap border-t border-border-std pt-3">
                    <Kv k={isResidual ? 'Residual site value' : 'Land value (input)'} v={formatSigned(R.residualNet)} tone="rgb(var(--brand-ink, 20 80 59))" />
                    <Kv k="Land incl. acquisition" v={fM(R.landGross)} />
                    <Kv k="Land % of GDV" v={R.gdv > 0 ? formatPct(R.landGross / R.gdv) : '—'} />
                    <Kv k="Developer profit" v={fM(R.profit)} tone="rgb(var(--status-green, 30 122 85))" />
                  </div>
                </Panel>
              )}

              {tab === 'cashflow' && (
                <Panel level={2}
                  title={period === 'month' ? 'Monthly cashflow' : period === 'quarter' ? 'Quarterly cashflow' : 'Annual cashflow'}
                  right={
                    <div className="flex items-center gap-3 flex-wrap justify-end">
                      <SegmentedToggle
                        options={[['month', 'Monthly'], ['quarter', 'Quarterly'], ['year', 'Annual']]}
                        value={period as never}
                        onChange={(p) => setPeriod(p as Periodicity)}
                      />
                      <SegmentedToggle
                        options={[['scurve', 'S-curve'], ['even', 'Even'], ['front', 'Front'], ['back', 'Back']]}
                        value={(input.finance.spendProfile ?? 'scurve') as never}
                        onChange={(p) => set({ finance: { ...input.finance, spendProfile: p } })}
                      />
                      <select aria-label="Start month" value={startM} onChange={(e) => set({ startMonth: parseInt(e.target.value) })}>
                        {MONTHS_FULL.map((m, i) => (
                          <option key={m} value={i}>{m}</option>
                        ))}
                      </select>
                      <input type="number" aria-label="Start year" className="w-20 fig" value={startY} onChange={(e) => set({ startYear: parseInt(e.target.value) || 2026 })} />
                    </div>
                  }
                >
                  {/* flows + cumulative J-curve, one shared month axis */}
                  <CashflowChart rows={cash.rows} peak={cash.peak} pcMonth={R.period} monthLabel={monthLabel} />
                  <div className="mt-4 max-h-[340px] overflow-y-auto overflow-x-auto">
                    <table className="w-full min-w-[560px]">
                      <thead className="sticky top-0 bg-surface">
                        <tr>
                          {[period === 'month' ? 'Month' : period === 'quarter' ? 'Quarter' : 'Year', 'Cost', 'Interest', 'Revenue', 'Net', 'Cumulative'].map((h, i) => (
                            <th key={h} className={`label-mono text-ink-3 pb-2 ${i === 0 ? 'text-left' : 'text-right'}`}>{h}</th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {periodRows.map((r, i) => (
                          <tr key={r.from} style={{ background: i % 2 === 1 ? 'rgb(var(--sunken, 251 252 251))' : 'rgb(var(--surface, 255 255 255))' }}>
                            <td className="py-1.5 text-[12px] fig whitespace-nowrap">{r.label}</td>
                            <td className="py-1.5 text-right fig text-[12px]">{r.cost ? fM(r.cost) : '—'}</td>
                            <td className="py-1.5 text-right fig text-[12px]">{r.intr ? fM(r.intr) : '—'}</td>
                            <td className="py-1.5 text-right fig text-[12px]">{r.rev ? fM(r.rev) : '—'}</td>
                            <td className="py-1.5 text-right fig text-[12px]" style={{ color: r.net < 0 ? 'rgb(var(--status-red, 178 58 46))' : 'rgb(var(--status-green, 30 122 85))' }}>{formatSigned(r.net)}</td>
                            <td className="py-1.5 text-right fig text-[12px]" style={{ color: r.cum < 0 ? 'rgb(var(--status-red, 178 58 46))' : 'rgb(var(--ink, 22 32 27))' }}>{formatSigned(r.cum)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </Panel>
              )}

              {tab === 'returns' && (
                <>
                  <Panel level={2} title="Profit bridge — GDV to developer profit">
                    <ProfitBridge
                      steps={[
                        ['Build', R.build],
                        ['Fees & cont.', R.fees + R.cont],
                        [`${U.terms.infraLevy} · ${U.terms.planningObligation}`, R.otherTotal],
                        ['Finance', R.finance],
                        ['Sale costs', R.saleCosts],
                        ['Land', R.landGross],
                      ]}
                      profit={R.profit}
                    />
                  </Panel>
                  <Panel level={2} title="JV structure">
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                      <NumField label="GP co-invest" suffix="% of equity" value={input.jv!.gpCoinvestPct} onChange={(v) => set({ jv: { ...input.jv!, gpCoinvestPct: v } })} />
                      <NumField label="Preferred return" suffix="% pa compounded" value={input.jv!.prefPct} onChange={(v) => set({ jv: { ...input.jv!, prefPct: v } })} />
                      <NumField label="Promote" suffix="% of residual" value={input.jv!.promotePct} onChange={(v) => set({ jv: { ...input.jv!, promotePct: v } })} />
                    </div>
                  </Panel>
                  <Panel level={2} title="Equity waterfall — four tiers">
                    {(
                      [
                        ['1 · Return of capital', fM(R.equity)],
                        [`2 · Preferred @ ${input.jv!.prefPct}% over ${jv.holdYears.toFixed(1)} yrs`, fM(jv.prefTotal)],
                        ['3 · Residual profit', fM(jv.residualProfit)],
                        [`4 · Promote @ ${input.jv!.promotePct}%`, fM(jv.promote)],
                      ] as Array<[string, string]>
                    ).map(([k, v]) => (
                      <div key={k} className="flex justify-between py-2 border-t border-border-faint first:border-t-0 text-[12.5px]">
                        <span className="text-ink-2">{k}</span>
                        <span className="fig font-semibold">{v}</span>
                      </div>
                    ))}
                    <div className="mt-3 grid grid-cols-2 gap-3">
                      {(
                        [
                          ['LP (investors)', jv.lp],
                          ['GP (developer)', jv.gp],
                        ] as Array<[string, typeof jv.lp]>
                      ).map(([label, p]) => (
                        <div key={label} className="rounded-card border border-border-strong p-4 bg-sunken">
                          <div className="label-mono text-ink-3">{label}</div>
                          <div className="fig mt-1.5 text-[19px] font-semibold tracking-[-0.5px]">{fM(p.total)}</div>
                          <div className="mt-2 flex flex-col gap-1 text-[11.5px] text-ink-2">
                            <span>Equity <b className="fig">{fM(p.equity)}</b></span>
                            <span>Profit share <b className="fig">{fM(p.profit)}</b></span>
                            <span>MOIC <b className="fig">{p.moic.toFixed(2)}×</b> · IRR <b className="fig">{p.irr == null ? 'N/A' : formatPct(p.irr)}</b></span>
                          </div>
                        </div>
                      ))}
                    </div>
                  </Panel>
                </>
              )}
            </div>

            {/*
              THE ANALYSIS GETS THE ROOM, because it is the reason the screen exists.

              Both of these used to sit in the 330px right rail beside the inputs.
              Measured at a 1440px viewport on the demo scheme: the rail was 330px
              wide, the sensitivity grid rendered as a six-column money table 282px
              across with 32px cells, and its own heading wrapped mid-phrase
              ("Sensitivity — GDV ×" / "build") — while the main column beside it
              ran 1,315px of empty grey on the General tab, 62% of the page. Nine of
              the ten tabs were over 40% dead. The depth was not missing; it was
              drawn three times too small next to the space it needed.

              They sit under the tab's inputs now, at the full width of the main
              column, side by side from `xl` where there is room for two and stacked
              below it. The rail keeps the running residual — the figure a valuer
              watches change while editing, narrow by nature and a good fit for
              330px — and the tab's tasks.
            */}
            <div className="grid grid-cols-1 gap-4 xl:[grid-template-columns:minmax(0,1fr)_minmax(0,1fr)]">
              <Panel level={2}
                title="Sensitivity — GDV × build"
                right={
                  <SegmentedToggle
                    options={[['roc', 'RoC'], ['profit', 'Profit'], ['residual', 'Residual']]}
                    value={sensTab}
                    onChange={(v) => { setSensTouched(true); setSensTab(v); }}
                  />
                }
              >
                {/**
                  * A PINNED metric states its one value and why, instead of drawing
                  * it twenty-five times. The grid is not hidden behind a judgement
                  * about what a valuer wants to see — the tab is still there, and
                  * choosing it tells them what the model does rather than handing
                  * them a wall of the same number to misread as "insensitive".
                  */}
                {sensResponse === 'pinned' ? (
                  <div role="status">
                    <div className="fig text-[22px] font-semibold text-brand-ink">{fmtMetric(sens[0]![0]!.value)}</div>
                    <div className="text-[11px] text-ink-2 leading-relaxed mt-1">{sensNote}</div>
                    <button
                      className="mt-2 text-[11.5px] font-semibold text-brand-ink hover:underline"
                      onClick={() => { setSensTouched(true); setSensTab(sensStructure.preferred); }}
                    >
                      Sensitise {sensStructure.preferred === 'residual' ? 'the residual land value' : sensStructure.preferred === 'roc' ? 'return on cost' : 'profit'} instead →
                    </button>
                  </div>
                ) : (
                <>
                {/* a metric that answers on one axis only says so, rather than
                    leaving a reader to wonder why every row is identical */}
                {sensNote && <div className="mb-2 text-[10.5px] text-ink-2 leading-relaxed">{sensNote}</div>}
                <table className="w-full">
                  <thead>
                    <tr>
                      <th className="label-mono text-ink-3 text-left pb-1.5">Build ↓</th>
                      {steps.map((s) => (
                        <th key={s} className="label-mono text-ink-3 text-right pb-1.5">{colLabel(s)}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {sens.map((row, ri) => (
                      <tr key={ri}>
                        <td className="fig text-[10.5px] text-ink-3 py-[3px]">{colLabel(steps.slice().reverse()[ri])}</td>
                        {row.map((cell, ci) => (
                          <td key={ci} className="p-[2px]">
                            <div
                              className="fig rounded-[5px] px-1 py-[5px] text-right text-[10.5px] font-medium"
                              style={{ ...cellStyle(cell.value, cell.ratio), outline: cell.isBase ? '2px solid rgb(var(--brand-ink, 20 80 59))' : 'none' }}
                            >
                              {fmtMetric(cell.value)}
                            </div>
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
                <div className="mt-1.5 text-[10.5px] text-ink-3">Columns: GDV. Rows: build cost. Base cell outlined.</div>
                </>
                )}
              </Panel>

              <Panel level={2}
                title="Risk — Monte Carlo"
                right={<span className="fig text-[10.5px] text-ink-3">{risk.iterations} runs · land held at {fM(risk.landFixed)}</span>}
              >
                {(() => {
                  return (
                    <>
                      {/* the SHAPE, not three numbers — see charts.tsx. The old band
                          drew P10–P90 as a flat rectangle, which draws every
                          distribution identically whatever its tail. */}
                      <div data-mark="mc-range">
                        <ProfitDistribution
                          bins={risk.histogram}
                          p10={risk.profit.p10}
                          p50={risk.profit.p50}
                          p90={risk.profit.p90}
                          probLoss={risk.probLoss}
                          iterations={risk.iterations}
                        />
                      </div>
                      <div className="mt-3 grid grid-cols-2 gap-2.5">
                        <div className="rounded-[10px] bg-tint-success px-3 py-2.5">
                          <div className="label-mono text-ink-3">Prob ≥ target profit</div>
                          <div className="fig text-[16px] font-semibold text-brand-ink">{Math.round(risk.probAtTarget * 100)}%</div>
                        </div>
                        <div className="rounded-[10px] px-3 py-2.5" style={{ background: risk.probLoss > 0.1 ? 'rgb(var(--status-red-bg, 249 234 231))' : 'rgb(var(--sunken-2, 240 239 233))' }}>
                          <div className="label-mono text-ink-3">Prob of loss</div>
                          <div className="fig text-[16px] font-semibold" style={{ color: risk.probLoss > 0.1 ? 'rgb(var(--status-red, 178 58 46))' : 'rgb(var(--ink-2b, 110 114 105))' }}>
                            {Math.round(risk.probLoss * 100)}%
                          </div>
                        </div>
                      </div>
                      <div className="mt-2 text-[10.5px] text-ink-3 leading-snug">
                        Sales ±7.5% / build ±5% (1σ, normal). PoC band {formatPct(risk.poc.p10)}–{formatPct(risk.poc.p90)}.
                      </div>
                    </>
                  );
                })()}
              </Panel>
            </div>
          </div>

          {/*
            The rail STICKS, which it could not do while it was 2,100px tall.
            Shedding the two analysis panels left the running residual and the
            tab's tasks, so it now fits a screen — and the residual is the figure
            somebody is watching while they change an input twelve rows down.
          */}
          <aside className="flex flex-col gap-4 self-start lg:sticky lg:top-4">
            <Panel
              header={
                <div>
                  <h2 className="label-mono text-ink-3">{isResidual ? 'Residual land value' : 'Fixed land price → profit'}</h2>
                  <div className="fig text-[24px] font-semibold tracking-[-1px] text-brand-ink">{formatSigned(isResidual ? R.residualNet : R.profit)}</div>
                </div>
              }
              right={<Dot color={viab.dot} size={10} />}
            >
              {breakdown.map(([label, val, final]) => (
                <div key={label} className={`flex justify-between py-[7px] border-t ${final ? 'border-border-std' : 'border-border-faint'} first:border-t-0`}>
                  <span className={final ? 'text-[13px] font-bold text-brand-ink' : 'text-[12px] text-ink-2'}>{label}</span>
                  <span className="fig" style={{ fontWeight: final ? 700 : 500, fontSize: final ? 14 : 12, color: final ? 'rgb(var(--brand-ink, 20 80 59))' : val < 0 ? 'rgb(var(--status-red, 178 58 46))' : 'rgb(var(--ink, 22 32 27))' }}>
                    {formatSigned(val)}
                  </span>
                </div>
              ))}
              <div className="mt-2 pt-2 border-t border-border-std flex justify-between text-[12px] text-ink-2">
                <span>Total cost</span>
                <span className="fig font-semibold">{fM(R.totalCost)}</span>
              </div>
            </Panel>

            <Panel level={2} title={`Tasks — ${aspect}`} right={<span className="fig text-[11px] text-ink-3">{tasks?.filter((t) => !t.done).length ?? 0} open</span>}>
              {toggleTask.isError && <TaskStatusRecovery pending={toggleTask.isPending} onRetry={() => { if (toggleTask.variables) toggleTask.mutate(toggleTask.variables); }} onRefresh={() => { void utils.tasks.list.invalidate(); }} onDismiss={() => toggleTask.reset()} />}
              <div className="flex flex-col gap-1.5">
                {(tasks ?? []).map((t) => (
                  <button
                    key={t.id}
                    className="flex items-center gap-2.5 py-1 text-left group disabled:opacity-60"
                    aria-pressed={t.done}
                    disabled={toggleTask.isPending}
                    {...writeAttrs()}
                    onClick={() => toggleTask.mutate({ id: t.id, done: !t.done })}
                  >
                    <span
                      className="w-[16px] h-[16px] rounded-[5px] border inline-flex items-center justify-center shrink-0"
                      style={{ background: t.done ? brand[700] : 'rgb(var(--surface, 255 255 255))', borderColor: t.done ? brand[700] : 'rgb(var(--checkbox-border, 210 209 202))' }}
                    >
                      {t.done && <svg aria-hidden="true" width="9" height="9" viewBox="0 0 24 24" fill="none" stroke={onFill} strokeWidth="3.2"><path d="M4 12l5 5L20 7" /></svg>}
                    </span>
                    <span className="flex-1 text-[12px]" style={{ color: t.done ? 'rgb(var(--ink-3b, 182 181 173))' : 'rgb(var(--ink, 22 32 27))', textDecoration: t.done ? 'line-through' : 'none' }}>{t.title}</span>
                    <Avatar initials={t.assignee} size={20} />
                  </button>
                ))}
                {(tasks ?? []).length === 0 && <div className="text-[11.5px] text-ink-3b py-2">No tasks for this aspect yet.</div>}
              </div>
              {/* wraps: a firm's team is as long as it is, and a row that cannot wrap pushed
                  the whole page past the viewport by the width of its last avatar */}
              <div className="mt-2.5 flex flex-wrap gap-1.5 items-center">
                <input
                  className="flex-1 min-w-[140px]"
                  placeholder={`Add ${aspect.toLowerCase()} task…`}
                  {...writeAttrs()}
                  value={newTask}
                  onChange={(e) => setNewTask(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && newTask.trim() && !createTask.isPending) {
                      createTask.mutate({ dealId, title: newTask.trim(), aspect, assigneeId: newWho });
                      setNewTask('');
                    }
                  }}
                />
                {assignees.map((w) => (
                  <button key={w.id} aria-label={`Assign new task to ${w.name}`} aria-pressed={newWho === w.id} onClick={() => setNewWho(w.id)} className="rounded-full" style={{ outline: newWho === w.id ? '2px solid rgb(var(--brand-ink, 20 80 59))' : 'none', outlineOffset: 1 }}>
                    <Avatar initials={w.initials} size={24} />
                  </button>
                ))}
              </div>
            </Panel>
          </aside>
        </div>
      </main>

      {/* version history — every figure stays traceable */}
      <Drawer open={versionsOpen} onClose={() => setVersionsOpen(false)} title="Appraisal versions" width={520}>
        <div className="flex gap-2 mb-4">
          <input
            className="flex-1"
            placeholder="Label this version — e.g. “Post-tender build rates”"
            {...writeAttrs()}
            value={versionLabel}
            onChange={(e) => setVersionLabel(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && versionLabel.trim() && !saveVersion.isPending && !saveFieldCost.isPending && !fieldReviewDirty && !save.isPending && !restore.isPending && !fieldSnapshotBlocked) saveVersion.mutate({ dealId, input, asNewVersion: true, label: versionLabel.trim(), fieldTasks: fieldTasksToCapture });
            }}
          />
          <Button writes
            loading={saveVersion.isPending}
            disabled={fieldReviewDirty || saveFieldCost.isPending || !versionLabel.trim() || save.isPending || restore.isPending || fieldSnapshotBlocked}
            onClick={() =>
              saveVersion.mutate({ dealId, input, asNewVersion: true, label: versionLabel.trim(), note: versionNote.trim() || undefined, fieldTasks: fieldTasksToCapture })
            }
          >
            Save as version
          </Button>
        </div>
        <div className="mb-4 space-y-2 text-[12px]">
          <label className="flex items-start gap-2">
            <input type="checkbox" {...writeAttrs()} checked={includeFieldSnapshot} disabled={saveVersion.isPending} onChange={e => setIncludeFieldSnapshot(e.target.checked)} />
            Include field follow-ups in this version
          </label>
          <p className="text-ink-2">Captures task status and recorded observations at this point. It does not approve evidence, adjust financial inputs, or include photos. Captured snapshots are included in Excel exports, and appraisal PDFs, but not Red Book reports.</p>
          {includeFieldSnapshot && <>
            {fieldSnapshotBlocked && <p role="status">Field follow-ups must load successfully, contain readable evidence, and number between 1 and 100 before capture.</p>}
            <Button size="sm" variant="secondary" loading={fieldTasksForVersion.isFetching} onClick={() => { void fieldTasksForVersion.refetch(); }}>Refresh capture preview</Button>
            <ul className="space-y-2">{fieldTasksForVersion.data?.map(task => <li key={task.id}>{task.title} — {task.done ? 'completed' : 'open'}<p className="text-ink-2">{task.inspectionEvidence?.room.notes || (task.inspectionEvidenceState === 'unreadable' ? 'Unreadable evidence' : 'No captured observation')}</p></li>)}</ul>
          </>}
        </div>
        {/* the diff can show what moved; only the author can say why */}
        <input
          className="w-full mb-4"
          placeholder="Why this version? — e.g. “Rebased on the tender return from Kier”"
          value={versionNote}
          onChange={(e) => setVersionNote(e.target.value)}
        />
        <div className="flex flex-col gap-2.5">
          {(versions ?? []).map((v) => {
            const cur = versions?.find((x) => x.isCurrent)?.headline;
            const d = v.headline && cur && !v.isCurrent ? v.headline.residualNet - cur.residualNet : null;
            return (
              <div key={v.id} data-version={v.label} className="rounded-card border border-border-strong p-3.5" style={v.isCurrent ? { borderColor: 'rgb(var(--brand-ink, 20 80 59))', background: 'rgb(var(--sunken, 251 252 251))' } : undefined}>
                <div className="flex items-center gap-2">
                  <span className="text-[13px] font-semibold">{v.label}</span>
                  {v.isCurrent && <span className="label-mono rounded-[6px] bg-tint-success text-brand-ink px-1.5 py-[2px]">CURRENT</span>}
                  <span className="label-mono text-ink-3">{v.source}</span>
                  <span className="fig ml-auto text-[10.5px] text-ink-3">
                    {new Date(v.updatedAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}{' '}
                    {new Date(v.updatedAt).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}
                  </span>
                </div>
                {v.headline && (
                  <div className="mt-2 flex gap-5 flex-wrap">
                    <Kv k="GDV" v={fM(v.headline.gdv)} />
                    <Kv k="Residual" v={fM(v.headline.residualNet)} />
                    <Kv k="Profit" v={fM(v.headline.profit)} />
                    <Kv k="RoC" v={formatPct(v.headline.poc)} tone={v.headline.poc >= 0.17 ? 'rgb(var(--status-green, 30 122 85))' : v.headline.poc >= 0.1 ? 'rgb(var(--status-amber, 154 98 18))' : 'rgb(var(--status-red, 178 58 46))'} />
                    {d != null && Math.round(d) !== 0 && (
                      <Kv k="Residual vs current" v={`${d > 0 ? '+' : '−'}${fM(Math.abs(d))}`} tone={d > 0 ? 'rgb(var(--status-green, 30 122 85))' : 'rgb(var(--status-red, 178 58 46))'} />
                    )}
                  </div>
                )}
                {v.note && <div className="mt-2 text-[11.5px] text-ink-2 italic">“{v.note}”</div>}
                <ReviewRow version={v} dealId={dealId} />
                {!v.isCurrent && (
                  <div className="mt-2.5 flex gap-2">
                    <Button
                      writes
                      variant="secondary"
                      size="sm"
                      disabled={fieldReviewDirty || restore.isPending || save.isPending || saveVersion.isPending || saveFieldCost.isPending}
                      onClick={() => {
                        if (dirty && !window.confirm('Restore this version and replace your unsaved appraisal edits?')) return;
                        restore.mutate({ dealId, versionId: v.id });
                      }}
                    >
                      Restore as current
                    </Button>
                    <Button variant="secondary" size="sm" onClick={() => setCompareId(compareId === v.id ? null : v.id)}>
                      {compareId === v.id ? 'Hide changes' : 'What changed'}
                    </Button>
                  </div>
                )}
                {compareId === v.id && <VersionDiff dealId={dealId} fromId={v.id} toId={versions?.find((x) => x.isCurrent)?.id ?? v.id} />}
              </div>
            );
          })}
          {(versions ?? []).length === 0 && <div className="text-[12px] text-ink-3 py-4 text-center">No saved versions yet — save the appraisal first.</div>}
        </div>
        <div className="mt-4 text-[10.5px] text-ink-3 leading-relaxed">
          Restoring never rewrites history — the old version's inputs become a new current version, and the audit trail records who restored what.
        </div>
      </Drawer>
    </div>
  );
}

/**
 * Review state and the two decisions, on the version they apply to.
 *
 * The approve button is shown only to admins, but the STATUS is shown to
 * everyone: an analyst needs to know their work is waiting on someone, and
 * hiding that would make the queue invisible to the person who cares most.
 */
function ReviewRow({
  version,
  dealId,
}: {
  version: { id: string; label: string; updatedAt: Date; review: { status: string; submittedBy: string | null; reviewedBy: string | null; note: string | null; selfApproved: boolean } };
  dealId: string;
}) {
  // Each keyed version owns its draft: deciding on another row must not copy
  // or clear this reviewer note.
  const [note, setNote] = useState('');
  const [reloading, setReloading] = useState(false);
  const utils = trpc.useUtils();
  const principal = getPrincipal();
  const isAdmin = principal?.role === 'ADMIN';
  const refresh = () => {
    utils.appraisal.versions.invalidate(dealId);
    utils.appraisal.getCurrent.invalidate(dealId);
  };
  const submit = trpc.appraisal.submitForReview.useMutation({
    // this screen shows the error where it happened; see App.tsx
    meta: { inlineError: true }, onSuccess: refresh });
  const decide = trpc.appraisal.review.useMutation({
    // this screen shows the error where it happened; see App.tsx
    meta: { inlineError: true }, onSuccess: () => { setNote(''); refresh(); } });

  const r = version.review;
  const chip: Record<string, { label: string; status: 'green' | 'amber' | 'neutral' | 'red' }> = {
    draft: { label: 'DRAFT', status: 'neutral' },
    in_review: { label: 'IN REVIEW', status: 'amber' },
    approved: { label: 'APPROVED', status: 'green' },
    changes_requested: { label: 'CHANGES REQUESTED', status: 'red' },
  };
  const c = chip[r.status] ?? chip.draft!;

  return (
    <div className="mt-2.5 flex flex-col gap-2">
      <div className="flex items-center gap-2 flex-wrap">
        <StatusChip status={c.status} label={c.label} />
        {r.status === 'approved' && r.reviewedBy && (
          <span className="text-[11px] text-ink-3">
            by {r.reviewedBy}
            {/* said out loud rather than left for a reader to infer */}
            {r.selfApproved && ' (their own work)'}
          </span>
        )}
        {r.status === 'in_review' && r.submittedBy && (
          <span className="text-[11px] text-ink-3">submitted by {r.submittedBy}</span>
        )}
      </div>
      {r.note && <div className="text-[11.5px] text-ink-2">Reviewer: “{r.note}”</div>}

      {r.status !== 'approved' && r.status !== 'in_review' && (
        <div>
          <Button writes variant="secondary" size="sm" loading={submit.isPending} onClick={() => submit.mutate({ versionId: version.id })}>
            Submit for review
          </Button>
        </div>
      )}

      {r.status === 'in_review' && isAdmin && (
        <div className="flex flex-col gap-2">
          <input
            className="w-full"
            aria-label={`Review note for ${version.label}`}
            placeholder="Note — required when sending it back"
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
          <div className="flex gap-2">
            <Button writes size="sm" loading={decide.isPending} onClick={() => decide.mutate({ versionId: version.id, expectedUpdatedAt: version.updatedAt, decision: 'approve', note: note.trim() || undefined })}>
              Approve
            </Button>
            <Button
              writes
              variant="secondary"
              size="sm"
              disabled={!note.trim() || decide.isPending}
              onClick={() => decide.mutate({ versionId: version.id, expectedUpdatedAt: version.updatedAt, decision: 'request_changes', note: note.trim() })}
            >
              Request changes
            </Button>
          </div>
        </div>
      )}
      {decide.error && <div className="text-[11.5px]" role="alert">
        <p>{decide.error.message}</p>
        <Button variant="secondary" size="sm" loading={reloading} onClick={async () => {
          setReloading(true);
          try { await utils.appraisal.versions.fetch(dealId, { staleTime: 0, retry: false }); decide.reset(); }
          catch { /* Keep the conflict and note visible so reload can be retried. */ }
          finally { setReloading(false); }
        }}>Reload versions</Button>
      </div>}
      {submit.error && <div className="text-[11.5px]" style={{ color: 'rgb(var(--status-red, 178 58 46))' }}>{submit.error.message}</div>}
    </div>
  );
}

/**
 * What changed between a version and the current one, and what it did to the
 * answer. Rendered where the reviewer already is — inside the versions drawer —
 * because a diff you have to go and find is a diff nobody reads.
 */
function VersionDiff({ dealId, fromId, toId }: { dealId: string; fromId: string; toId: string }) {
  const { data, isLoading } = trpc.appraisal.compare.useQuery({ fromId, toId }, { enabled: fromId !== toId });
  void dealId;

  if (fromId === toId) return <div className="mt-2.5 text-[11.5px] text-ink-3">This is the current version.</div>;
  if (isLoading) return <div className="mt-2.5 text-[11.5px] text-ink-3">Comparing…</div>;
  if (!data) return null;

  const fmt = (val: number | string | null, unit: string) => {
    if (val === null) return '—';
    if (typeof val === 'string') return val;
    if (unit === 'money') return fM(val);
    if (unit === 'pct') return `${val}%`;
    if (unit === 'psf') return `£${val}`;
    if (unit === 'months') return `${val} mo`;
    return String(val);
  };

  const impact = [
    ['GDV', data.impact.gdv],
    ['Total cost', data.impact.totalCost],
    ['Profit', data.impact.profit],
    ['Residual land', data.impact.residualNet],
  ] as Array<[string, { before: number; after: number }]>;

  return (
    // marked so a reader — human or test — can address this block on its own: the
    // appraisal behind the drawer uses several of the same labels
    <div className="mt-3 border-t border-border-std pt-3" data-version-diff>
      <div className="text-[11px] uppercase tracking-wide text-ink-3 mb-2">
        {data.from.label} → {data.to.label}
      </div>

      {data.diff.identical ? (
        // worth saying explicitly: two versions with the same inputs is a real
        // finding, not an empty screen
        <div className="text-[11.5px] text-ink-2">No inputs differ between these versions.</div>
      ) : (
        <div className="flex flex-col gap-1">
          {data.diff.changes.map((c) => (
            <div key={c.path} className="flex items-baseline gap-2 text-[11.5px]">
              <span className="text-ink-2 flex-1 min-w-0 truncate">{c.label}</span>
              <span className="fig text-ink-3">{fmt(c.before, c.unit)}</span>
              <span className="text-ink-3">→</span>
              <span className="fig font-semibold">{fmt(c.after, c.unit)}</span>
            </div>
          ))}
        </div>
      )}

      <div className="mt-3 flex flex-wrap gap-4">
        {impact.map(([label, v]) => {
          const delta = v.after - v.before;
          const moved = Math.abs(delta) >= 1;
          return (
            <div key={label}>
              <div className="text-[10px] uppercase tracking-wide text-ink-3">{label}</div>
              <div className="fig text-[12px] font-semibold">
                {fM(v.after)}
                {moved && (
                  <span
                    className="ml-1 font-medium"
                    style={{ color: delta > 0 ? 'rgb(var(--status-green, 30 122 85))' : 'rgb(var(--status-red, 178 58 46))' }}
                  >
                    {delta > 0 ? '+' : '−'}
                    {fM(Math.abs(delta))}
                  </span>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function Kv({ k, v, tone, dot }: { k: string; v: string; tone?: string; dot?: string }) {
  return (
    <div>
      <div className="label-mono text-ink-3 flex items-center gap-1.5">{dot && <Dot color={dot} size={7} />}{k}</div>
      <div className="fig mt-0.5 text-[14px] font-semibold" style={tone ? { color: tone } : undefined}>{v}</div>
    </div>
  );
}

function AssetBadge({ type }: { type?: string }) {
  if (!type) return null;
  return <span className="text-[12.5px] text-ink-2">{assetLabel(type)}</span>;
}
