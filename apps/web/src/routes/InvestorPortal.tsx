import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { brand, brandInk, neutral, onFill, status as statusTokens } from '@apex/ui-tokens';
import { clearSession, getPrincipal, trpc } from '../lib/trpc';
import { loadFailure } from '../lib/load-failure';
import { fM, fmtBytes } from '../lib/format';
import { formatPct } from '@apex/appraisal-engine';
import { Avatar, Button, Icon, Skeleton, SkeletonRows, Td, Th, TopBar } from '../components/ui';

const fdate = (d: Date | string | null | undefined) =>
  d ? new Date(d).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }) : '—';

/** Deal stage → LP-facing chip, per the prototype's status map. */
const STAGE_CHIP: Record<string, { label: string; text: string; bg: string }> = {
  CONSTRUCTION: { label: 'CONSTRUCTION', text: brandInk, bg: neutral.tintSuccess },
  SALES_LETTING: { label: 'IN SALES', text: statusTokens.blue.text, bg: statusTokens.blue.bg },
  COMPLETED: { label: 'REALISED', text: statusTokens.green.text, bg: statusTokens.green.bg },
};

/** The API's investorPosition helper is loosely typed (`any` internals), so re-assert row shapes locally. */
type HoldingRow = {
  dealName: string;
  dealAddress: string;
  stage: string;
  assetType: string;
  committed: number;
  called: number;
  distributed: number;
  irr: number | null;
};
type CashflowRow = { kind: string; label: string; amount: number; date: Date };

const greeting = () => {
  const h = new Date().getHours();
  return h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening';
};

export default function InvestorPortal() {
  const navigate = useNavigate();
  const principal = getPrincipal();
  const isInternal = principal?.principalType === 'internal';

  // internal users preview any investor; investor principals see only their own
  const listQ = trpc.investors.list.useQuery(undefined, { enabled: isInternal });
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const effectiveId = selectedId ?? listQ.data?.[0]?.id ?? null;
  const getQ = trpc.investors.get.useQuery(effectiveId ?? '', { enabled: isInternal && !!effectiveId });
  const myQ = trpc.investors.myPosition.useQuery(undefined, { enabled: !isInternal });
  const contactQ = trpc.investors.myContact.useQuery(undefined, { enabled: !isInternal });

  const inv = isInternal ? getQ.data : myQ.data;
  const isLoading = isInternal ? listQ.isLoading || getQ.isLoading : myQ.isLoading;
  const error = isInternal ? getQ.error : myQ.error;

  const signOut = () => {
    clearSession();
    navigate('/login');
  };

  const pos = inv?.position;
  const calledPct = pos && pos.committed > 0 ? pos.called / pos.committed : null;

  return (
    <div className="min-h-screen">
      <TopBar
        crumb="Investor portal"
        right={
          <>
            {isInternal && listQ.data && (
              <>
                <span className="text-[12px] text-ink-3">Viewing as</span>
                <select
                  className="h-[34px] font-semibold text-[12.5px] min-w-0 max-w-full"
                  aria-label="Viewing as investor"
                  value={effectiveId ?? ''}
                  onChange={(e) => setSelectedId(e.target.value)}
                >
                  {listQ.data.map((i) => (
                    <option key={i.id} value={i.id}>
                      {i.name}
                    </option>
                  ))}
                </select>
              </>
            )}
            {inv && <Avatar initials={inv.initials} size={34} />}
            <Button variant="ghost" size="sm" onClick={signOut}>
              Sign out
            </Button>
          </>
        }
      />
      <main className="max-w-[1320px] mx-auto px-4 sm:px-6 pb-14">
        {isLoading ? (
          <div aria-busy="true">
            <div className="mt-6">
              <Skeleton width={240} height={11} />
              <Skeleton width={340} height={26} className="mt-3" />
            </div>
            {/* position card placeholders */}
            <div className="mt-[18px] grid gap-3.5 [grid-template-columns:repeat(auto-fit,minmax(150px,1fr))] lg:[grid-template-columns:repeat(auto-fit,minmax(170px,1fr))]">
              {[0, 1, 2, 3, 4].map((i) => (
                <Skeleton key={i} height={92} className="rounded-card" />
              ))}
            </div>
            <div className="mt-5 grid gap-5 items-start lg:[grid-template-columns:minmax(0,1fr)_340px]">
              {/* holdings row placeholders */}
              <section className="bg-surface border border-border-strong rounded-panel shadow-rest p-5">
                <Skeleton width={140} height={16} className="mb-4" />
                <SkeletonRows rows={5} height={30} />
              </section>
              <div className="flex flex-col gap-4">
                <Skeleton height={150} className="rounded-card" />
                <Skeleton height={110} className="rounded-card" />
              </div>
            </div>
          </div>
        ) : error || !inv ? (
          /*
           * Two different facts wearing one sentence, which is the conflation
           * `lib/load-failure.ts` was written to end and whose own comment names
           * this shape. `error || !inv` merges a query that FAILED with a holding
           * that is genuinely absent, and then asserted the second of them —
           * "your investor account isn't linked to a position yet" — so an LP
           * reading it during an outage was told, in the firm's own voice, that
           * they hold nothing. They may hold millions. The remedy differs too:
           * one is waited out, the other is a telephone call.
           *
           * It is also a SCREEN and headed itself with a styled `<div>`, so this
           * state rendered no heading of any level while the statement below it
           * has its `h1` — the same defect as the buyer portal's refusal, found
           * in the same measurement, and invisible to `screen-heading` for the
           * same reason: the file does contain an `<h1`.
           *
           * `loadFailure`'s FORBIDDEN wording is not used, as on the buyer portal:
           * it tells the reader to ask an admin of the workspace, which is written
           * for a colleague and not for somebody's investor.
           */
          <div className="mt-14 max-w-md mx-auto bg-surface border border-border-strong rounded-panel shadow-rest p-6 text-center">
            <h1 className="text-[15px] font-semibold">
              {!error ? 'No position on your account yet' : loadFailure(error, 'statement').title}
            </h1>
            <p className="mt-2 text-[12.5px] text-ink-2b leading-relaxed">
              {!error
                ? "Your investor account isn't linked to a position yet. Please contact the managing firm and we'll put it right."
                : loadFailure(error, 'statement').detail}
            </p>
            <div className="mt-4 flex justify-center">
              <Button variant="secondary" onClick={signOut}>
                Sign out
              </Button>
            </div>
          </div>
        ) : (
          <>
            {/* greeting */}
            <div className="mt-6 flex items-end justify-between gap-4 flex-wrap">
              <div>
                <div className="label-mono text-ink-3 tracking-[1px] text-[11px]">
                  Investor statement · {new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })}
                </div>
                <h1 className="mt-1.5 text-[24px] font-bold tracking-[-0.6px]">
                  {greeting()}, {inv.contactFirst || inv.name}
                </h1>
              </div>
              <div className="text-[12px] text-ink-3">
                {inv.name} · {formatPct(inv.sharePct / 100, 0)} share of the LP base
              </div>
            </div>

            {/* position cards */}
            {pos && (
              <div className="mt-[18px] grid gap-3.5 [grid-template-columns:repeat(auto-fit,minmax(150px,1fr))] lg:[grid-template-columns:repeat(auto-fit,minmax(170px,1fr))]">
                <div
                  className="rounded-card px-[18px] py-4 text-white shadow-dark-card"
                  style={{ background: `linear-gradient(155deg,${brand[600]},${brand[700]})` }}
                >
                  <div className="label-mono" style={{ color: 'rgba(255,255,255,0.6)' }}>
                    Committed
                  </div>
                  <div className="fig mt-1.5 text-[22px] font-semibold tracking-[-1px]">{fM(pos.committed)}</div>
                </div>
                <div className="bg-surface border border-border-strong rounded-card shadow-rest px-[18px] py-4">
                  <div className="label-mono text-ink-3">Called / drawn</div>
                  <div className="fig mt-1.5 text-[22px] font-semibold tracking-[-1px]">{fM(pos.called)}</div>
                  {calledPct != null && <div className="mt-0.5 text-[11px] text-ink-3">{formatPct(calledPct, 0)} of committed</div>}
                </div>
                <div className="bg-surface border border-border-strong rounded-card shadow-rest px-[18px] py-4">
                  <div className="label-mono text-ink-3">Distributed</div>
                  <div className="fig mt-1.5 text-[22px] font-semibold tracking-[-1px] text-brand-ink">{fM(pos.distributed)}</div>
                </div>
                {/*
                  These two were constants — 21.4% and 1.42×, printed for every
                  investor of every firm. They are computed now, and each is
                  named for what the data supports: a capital-weighted IRR over
                  the deals with one recorded, and distributions per pound
                  drawn. Neither is a "net IRR", which would be after fees and
                  carry over a full dated ledger this product does not hold.
                */}
                <div className="bg-surface border border-border-strong rounded-card shadow-rest px-[18px] py-4">
                  <div className="label-mono text-ink-3">Portfolio IRR</div>
                  <div className="fig mt-1.5 text-[22px] font-semibold tracking-[-1px]">
                    {pos.portfolioIrr != null ? formatPct(pos.portfolioIrr, 1) : '—'}
                  </div>
                  <div className="mt-0.5 text-[11px] text-ink-3">
                    {pos.portfolioIrr != null ? 'capital-weighted, realised deals' : 'no deal has returned yet'}
                  </div>
                </div>
                <div className="bg-surface border border-border-strong rounded-card shadow-rest px-[18px] py-4">
                  <div className="label-mono text-ink-3">DPI</div>
                  <div className="fig mt-1.5 text-[22px] font-semibold tracking-[-1px]">
                    {pos.dpi != null ? `${pos.dpi.toFixed(2)}×` : '—'}
                  </div>
                  <div className="mt-0.5 text-[11px] text-ink-3">
                    {pos.dpi != null ? 'distributed per £1 called' : 'nothing called yet'}
                  </div>
                </div>
              </div>
            )}

            <div className="mt-5 grid gap-5 items-start lg:[grid-template-columns:minmax(0,1fr)_340px]">
              <div className="flex flex-col gap-4">
                {/* holdings */}
                <section className="bg-surface border border-border-strong rounded-panel shadow-rest p-5">
                  <h2 className="text-[16px] font-semibold tracking-[-0.3px] mb-3.5">Your holdings</h2>
                  <div className="overflow-x-auto">
                  <table className="w-full border-collapse">
                    <thead>
                      <tr>
                        <Th>Deal</Th>
                        <Th right>Committed</Th>
                        <Th right>Distributed</Th>
                        {/* the deal's own recorded IRR — not an LP net-of-fees figure */}
                        <Th right>Deal IRR</Th>
                        <Th className="pl-4">Stage</Th>
                      </tr>
                    </thead>
                    <tbody>
                      {inv.holdings.map((h: HoldingRow) => {
                        const chip = STAGE_CHIP[h.stage] ?? { label: h.stage, text: statusTokens.neutral.text, bg: statusTokens.neutral.bg };
                        return (
                          <tr key={h.dealName}>
                            <Td>
                              <div className="text-[13px] font-semibold">{h.dealName}</div>
                              <div className="text-[10.5px] text-ink-3">{h.dealAddress}</div>
                            </Td>
                            <Td right fig>
                              {fM(h.committed)}
                            </Td>
                            <Td right fig style={{ color: h.distributed > 0 ? statusTokens.green.text : undefined }}>
                              {h.distributed > 0 ? fM(h.distributed) : '—'}
                            </Td>
                            <Td right fig className="font-semibold">
                              {/* null is unrecorded; a recorded zero or a loss prints */}
                              {h.irr != null ? formatPct(h.irr, 1) : '—'}
                            </Td>
                            <Td className="pl-4">
                              <span className="label-mono inline-flex rounded-[7px] px-2 py-1" style={{ color: chip.text, background: chip.bg }}>
                                {chip.label}
                              </span>
                            </Td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                  </div>
                </section>

                {/* cashflow history */}
                <section className="bg-surface border border-border-strong rounded-panel shadow-rest p-5">
                  <h2 className="text-[16px] font-semibold tracking-[-0.3px] mb-1.5">Cashflow history</h2>
                  {inv.cashflows.length === 0 ? (
                    <div className="mt-3">
                      <div className="text-[12.5px] text-ink-3b">No distributions or capital calls yet.</div>
                    </div>
                  ) : (
                    <div className="flex flex-col">
                      {inv.cashflows.map((c: CashflowRow, i: number) => {
                        const isDist = c.kind === 'dist';
                        const tone = isDist ? statusTokens.green : statusTokens.red;
                        return (
                          <div key={`${c.label}-${i}`} className="flex items-center gap-3.5 py-[11px] border-b border-border-faint last:border-b-0">
                            <span className="shrink-0 w-[34px] h-[34px] rounded-[9px] flex items-center justify-center" style={{ background: tone.bg }}>
                              <Icon d={isDist ? 'M12 19V5|M5 12l7-7 7 7' : 'M12 5v14|M5 12l7 7 7-7'} size={16} color={tone.text} />
                            </span>
                            <div className="flex-1 min-w-0">
                              <div className="text-[13px] font-semibold truncate">{c.label}</div>
                              <div className="text-[10.5px] text-ink-3">{fdate(c.date)}</div>
                            </div>
                            <span className="fig text-[14px] font-semibold" style={{ color: tone.text }}>
                              {isDist ? `+${fM(c.amount)}` : fM(c.amount)}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </section>
              </div>

              {/* side rail */}
              <div className="flex flex-col gap-4 lg:sticky lg:top-[78px]">
                {/**
                  * Every notice still outstanding, soonest first, each saying
                  * whether it is due or already OVERDUE.
                  *
                  * There was one, and it was chosen by date: a call stopped being
                  * "open" the instant its due date passed, which is the moment it
                  * becomes most urgent — and it then appeared in the payment
                  * history below as money the LP had sent. A scheme also draws
                  * down in tranches, so an investor behind on two notices was
                  * shown one.
                  */}
                {inv.openCapitalCalls.map((call, i) => (
                  <section
                    key={`${call.label}-${i}`}
                    className="rounded-card px-[18px] py-4"
                    style={
                      call.overdue
                        ? { background: 'rgb(var(--status-red-bg, 253 242 240))', border: '1px solid rgb(var(--status-red, 178 58 46) / 0.4)' }
                        : { background: 'rgb(var(--notice-bg, 251 243 230))', border: '1px solid rgb(var(--notice-border, 235 220 188))' }
                    }
                  >
                    <div className="flex items-center gap-[9px]">
                      <span
                        className="w-[26px] h-[26px] rounded-[8px] flex items-center justify-center"
                        style={{ background: call.overdue ? 'rgb(var(--status-red, 178 58 46))' : statusTokens.amber.text }}
                      >
                        <Icon d="M12 8v5|M12 16h.01|M10.3 3.9 2 18a2 2 0 0 0 1.7 3h16.6a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z" size={15} color={onFill} />
                      </span>
                      <span
                        className="text-[13px] font-semibold"
                        style={{ color: call.overdue ? 'rgb(var(--status-red, 178 58 46))' : 'rgb(var(--notice-ink, 122 78 14))' }}
                      >
                        {call.overdue ? 'Capital call overdue' : 'Capital call open'}
                      </span>
                    </div>
                    <p
                      className="mt-2.5 text-[12.5px] leading-[1.5] m-0"
                      style={{ color: call.overdue ? 'rgb(var(--status-red, 178 58 46))' : 'rgb(var(--notice-ink, 122 78 14))' }}
                    >
                      {call.label}{call.deal ? ` — ${call.deal}` : ''}.
                    </p>
                    <div className="mt-3 flex items-baseline justify-between">
                      <span className="text-[11px]" style={{ color: call.overdue ? 'rgb(var(--status-red, 178 58 46))' : statusTokens.amber.text }}>
                        Your share
                      </span>
                      <span
                        className="fig text-[18px] font-semibold"
                        style={{ color: call.overdue ? 'rgb(var(--status-red, 178 58 46))' : 'rgb(var(--notice-ink, 122 78 14))' }}
                      >
                        {fM(call.amount)}
                      </span>
                    </div>
                    <div
                      className="mt-1 text-[11px] text-right"
                      style={{ color: call.overdue ? 'rgb(var(--status-red, 178 58 46))' : statusTokens.amber.text }}
                    >
                      {call.overdue ? 'was due ' : 'due '}{fdate(call.due)}
                    </div>
                    {/*
                      * No "View drawdown notice" button: it had no handler and
                      * no document to open. The notice itself, when the firm
                      * shares it, is a document in the panel below.
                      */}
                  </section>
                ))}

                {/*
                  * Documents shared with this investor.
                  *
                  * This panel used to draw `Investor.documents` — a JSON list of
                  * names on the investor row that nothing but the demo seed ever
                  * wrote, with a download icon on each that downloaded nothing.
                  * It now lists the documents the firm flagged for investors on
                  * the deals this LP holds in, each a link to the file, signed
                  * for this viewer. A document the firm holds no file for is
                  * named without a link rather than linked to nothing.
                  */}
                <section className="bg-surface border border-border-strong rounded-card shadow-rest px-[18px] py-4">
                  <h2 className="text-[13px] font-semibold">Documents</h2>
                  <div className="mt-2 flex flex-col">
                    {inv.documents.length === 0 ? (
                      <div className="text-[12px] text-ink-3b py-2">No documents shared yet.</div>
                    ) : (
                      inv.documents.map((d) => {
                        const inner = (
                          <>
                            <span
                              className="shrink-0 w-[26px] h-8 rounded-[5px] flex items-center justify-center fig text-[7px] font-semibold uppercase"
                              style={{ background: statusTokens.red.bg, color: statusTokens.red.text }}
                            >
                              {d.ext}
                            </span>
                            <span className="flex-1 min-w-0">
                              <span className="block text-[12px] font-medium truncate">{d.name}</span>
                              <span className="block text-[10px] text-ink-3">
                                {d.dealName} · {fdate(d.addedAt)}{d.url ? ` · ${fmtBytes(d.sizeBytes)}` : ' · held by the firm'}
                              </span>
                            </span>
                            {d.url && <Icon d="M12 3v13|M8 12l4 4 4-4|M5 21h14" size={15} color={neutral.ink3} />}
                          </>
                        );
                        const rowClass = 'flex items-center gap-2.5 py-2 px-1 -mx-1 border-b border-border-faint last:border-b-0 text-left';
                        return d.url ? (
                          <a
                            key={d.id}
                            href={d.url}
                            target="_blank"
                            rel="noreferrer"
                            className={`${rowClass} group cursor-pointer hover:bg-sunken transition-colors`}
                            title={`Open ${d.name}`}
                            aria-label={`Open ${d.name}`}
                          >
                            {inner}
                          </a>
                        ) : (
                          <div key={d.id} className={rowClass}>
                            {inner}
                          </div>
                        );
                      })
                    )}
                  </div>
                </section>

                {/* manager contact — the real administrator at the managing firm */}
                <section className="bg-surface border border-border-strong rounded-card shadow-rest px-[18px] py-4">
                  <h2 className="text-[13px] font-semibold">Your manager</h2>
                  {contactQ.data?.manager ? (
                    <div className="mt-3 flex items-center gap-[11px]">
                      <Avatar initials={contactQ.data.manager.initials} size={40} />
                      <div className="flex-1 min-w-0">
                        <div className="text-[13px] font-semibold truncate">{contactQ.data.manager.name}</div>
                        <div className="text-[11px] text-ink-3 truncate">{contactQ.data.firm}</div>
                      </div>
                      <a
                        href={`mailto:${contactQ.data.manager.email}`}
                        className="w-[34px] h-[34px] rounded-[9px] border border-border-strong flex items-center justify-center hover:bg-sunken transition-colors"
                        title={`Email ${contactQ.data.manager.name}`}
                        aria-label={`Email ${contactQ.data.manager.name}`}
                      >
                        <Icon d="M4 4h16v12H5.2L4 17.2z" size={16} color={brand[700]} strokeWidth={1.9} />
                      </a>
                    </div>
                  ) : (
                    <div className="mt-2.5 text-[11.5px] leading-[1.5] text-ink-3">
                      {contactQ.isLoading ? 'Loading…' : `No named contact is set at ${contactQ.data?.firm || 'the managing firm'} yet.`}
                    </div>
                  )}
                </section>
              </div>
            </div>
          </>
        )}
      </main>
    </div>
  );
}
