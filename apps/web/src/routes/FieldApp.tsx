import { lazy, Suspense, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { fieldDraftKey, parseFieldDraft, fieldDraftContent, type FieldDraft } from '../lib/field-draft';
import { InspectionConflict } from '../components/InspectionConflict';
import { SiteMap } from '../components/SiteMap';
import { assetLabel } from '@apex/types/asset-classes';
import { openingValue } from '../lib/field-valuation';
import { trpc, getPrincipal, getToken } from '../lib/trpc';
import { awaitingAttribution, canSend, queueSentence, roomIndexFor, type QueuedPhoto } from '../lib/photo-queue';
import { bringForward, drainOnce, forgetAttributed } from '../lib/photo-drain';
import { indexedDbPhotoStore, type PhotoStore } from '../lib/photo-store';
import { fM, formatMoneyFull, n0 } from '../lib/format';
import { useUnits } from '../lib/region';
import { Button, Spinner, TopBar , writeAttrs} from '../components/ui';
import { unsavedWork, unsavedMessage } from '../lib/unsaved';
import { loadFailure } from '../lib/load-failure';
import { accent, brand, brandInk, fixed, neutral, onFill, placeholderGradients } from '@apex/ui-tokens';

// The project follow-up tools load only when a project is opened.
const FieldFollowups = lazy(() => import('../components/FieldFollowups').then(module => ({ default: module.FieldFollowups })));

/**
 * `photos` is a list of `SitePhoto` ids, not a count.
 *
 * The shutter used to do `photos + 1`. The viewfinder was a static gradient
 * labelled "CAPTURING · <ROOM>", the thumbnails were decorative gradients out of
 * the design tokens, and the inspection reached the workbench reporting "12
 * photos" of a property nobody had photographed — on the record `audit.ts` names
 * a lender's credit committee and an RICS review as the readers of. The schema's
 * own comment on `Inspection.rooms` has said `photos[]` since the model was
 * written; the app degraded it to a tally.
 */
type Room = { name: string; condition: number; photos: string[]; notes: string };
type Weights = { salesComparison: number; cost: number; income: number };
type Screen = 'appraisals' | 'detail' | 'inspection' | 'comps' | 'valuation' | 'sent';

/** Room list per the prototype's inspection screen. */
const DEFAULT_ROOM_NAMES = ['Exterior', 'Living areas', 'Kitchen', 'Bathrooms', 'Basement'];
const defaultRooms = (): Room[] => DEFAULT_ROOM_NAMES.map((name) => ({ name, condition: 0, photos: [], notes: '' }));
const DEFAULT_WEIGHTS: Weights = { salesComparison: 60, cost: 20, income: 20 };

/** Unified native-feel press feedback for the phone UI's ad-hoc buttons (44px touch targets kept in markup). */
const PRESS = 'transition-all duration-150 active:scale-[0.97] motion-reduce:transition-none motion-reduce:active:scale-100';

/**
 * Placeholder art for a deal card that has no photograph — declared placeholder,
 * not a claim. It used to be the inspection THUMBNAILS as well, standing in for
 * photographs the app said it had taken; those are real images now.
 */
const THUMBS = placeholderGradients.stone;

// ---------- in-frame chrome ----------

function StatusBar({ light = false }: { light?: boolean }) {
  // real phones have a real status bar — the simulated one is desktop-demo chrome
  if (typeof window !== 'undefined' && window.matchMedia('(max-width: 560px)').matches) {
    return <div className="flex-none h-2" />;
  }
  return (
    <div className={`flex-none z-20 h-[50px] flex items-center justify-between px-[26px] pt-[15px] pb-2 ${light ? 'text-white' : 'text-ink'}`}>
      <div className="text-[16px] font-semibold tracking-[-0.2px]">9:41</div>
      <div className="flex items-center gap-[7px]">
        <svg aria-hidden="true" width="18" height="12" viewBox="0 0 18 12" fill="currentColor"><rect x="0" y="8" width="3" height="4" rx="1" /><rect x="5" y="5" width="3" height="7" rx="1" /><rect x="10" y="2.5" width="3" height="9.5" rx="1" /><rect x="15" y="0" width="3" height="12" rx="1" opacity="0.35" /></svg>
        <svg aria-hidden="true" width="17" height="12" viewBox="0 0 17 12" fill="currentColor"><path d="M8.5 2C11.3 2 13.9 3.1 15.8 4.9L17 3.6C14.8 1.4 11.8 0 8.5 0S2.2 1.4 0 3.6L1.2 4.9C3.1 3.1 5.7 2 8.5 2Z" /><path d="M8.5 6C9.9 6 11.2 6.6 12.2 7.5L13.4 6.2C12 4.9 10.3 4 8.5 4S5 4.9 3.6 6.2L4.8 7.5C5.8 6.6 7.1 6 8.5 6Z" /><circle cx="8.5" cy="10" r="1.8" /></svg>
        <svg aria-hidden="true" width="27" height="13" viewBox="0 0 27 13" fill="none"><rect x="0.5" y="0.5" width="22" height="12" rx="3.5" stroke="currentColor" opacity="0.4" /><rect x="2" y="2" width="17" height="9" rx="2" fill="currentColor" /><path d="M24.5 4.5V8.5C25.5 8.2 26 7.4 26 6.5S25.5 4.8 24.5 4.5Z" fill="currentColor" /></svg>
      </div>
    </div>
  );
}

function HomeBar() {
  return (
    <div className="h-6 flex items-center justify-center">
      <div className="w-[140px] h-[5px] rounded-[3px] bg-ink" />
    </div>
  );
}

function BackBtn({ onClick, light = false }: { onClick: () => void; light?: boolean }) {
  return (
    <button
      onClick={onClick}
      aria-label="Back"
      className={`w-11 h-11 -ml-2 flex items-center justify-center rounded-full ${PRESS} ${light ? 'bg-white/25 text-white' : 'text-ink'}`}
      style={light ? { backdropFilter: 'blur(8px)' } : undefined}
    >
      <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="m15 5-7 7 7 7" /></svg>
    </button>
  );
}

const TAB_ICONS: Record<string, ReactNode> = {
  appraisals: <svg aria-hidden="true" width="23" height="23" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><rect x="5" y="4" width="14" height="17" rx="2.5" /><path d="M9 3.6h6a1 1 0 0 1 1 1V6a1 1 0 0 1-1 1H9a1 1 0 0 1-1-1V4.6a1 1 0 0 1 1-1Z" /><path d="M9 11.5h6M9 15h4" /></svg>,
  inspection: <svg aria-hidden="true" width="23" height="23" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M4 8.5A2.5 2.5 0 0 1 6.5 6h1.2l1-1.6A1 1 0 0 1 9.6 4h4.8a1 1 0 0 1 .8.4l1 1.6h1.3A2.5 2.5 0 0 1 20 8.5V17a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8.5Z" /><circle cx="12" cy="12.4" r="3.1" /></svg>,
  comps: <svg aria-hidden="true" width="23" height="23" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round"><path d="M5 20v-7M12 20V5M19 20v-9" /></svg>,
  valuation: <svg aria-hidden="true" width="23" height="23" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M7 3.6h7l4 4V20a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V4.6a1 1 0 0 1 1-1Z" /><path d="M13.5 3.6V8h4.4" /><path d="M9 13h6M9 16.5h6" /></svg>,
};

function TabBar({ active, onGo }: { active: Screen; onGo: (s: Screen) => void }) {
  const tabs: Array<[Screen, string]> = [
    ['appraisals', 'Appraisals'],
    ['inspection', 'Inspect'],
    ['comps', 'Comps'],
    ['valuation', 'Valuation'],
  ];
  return (
    <div className="flex-none bg-surface/95 border-t border-border-std px-3.5 pt-2.5" style={{ backdropFilter: 'blur(18px)' }}>
      <div className="flex">
        {tabs.map(([key, label]) => {
          const on = active === key;
          return (
            <button key={key} onClick={() => onGo(key)} className={`flex-1 min-h-[44px] flex flex-col items-center gap-1 ${PRESS}`} style={{ color: on ? 'rgb(var(--brand-ink, 20 80 59))' : 'rgb(var(--ink-3, 154 160 154))' }}>
              {TAB_ICONS[key]}
              <span className="text-[10px]" style={{ fontWeight: on ? 600 : 500 }}>{label}</span>
            </button>
          );
        })}
      </div>
      <HomeBar />
    </div>
  );
}

function CtaBar({ children }: { children: ReactNode }) {
  return (
    <div className="flex-none bg-surface/95 border-t border-border-std px-[18px] pt-3" style={{ backdropFilter: 'blur(18px)' }}>
      {children}
      <HomeBar />
    </div>
  );
}

const CHECK = <svg aria-hidden="true" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"><path d="m5 12 5 5 9-10" /></svg>;
const STAR = <svg aria-hidden="true" width="15" height="15" viewBox="0 0 24 24" fill="currentColor"><path d="M12 2l2.6 7.2L22 9.6l-5.8 4.6L18 22l-6-4.2L6 22l1.8-7.8L2 9.6l7.4-.4L12 2Z" /></svg>;
const ARROW = <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M5 12h14M13 6l6 6-6 6" /></svg>;

const netAdjFmt = (pts: number) => (pts === 0 ? '—' : `${pts > 0 ? '+' : '−'}${Math.abs(pts).toFixed(1)}%`);
const netAdjColor = (pts: number) => (pts > 0 ? 'rgb(var(--status-green, 30 122 85))' : pts < 0 ? 'rgb(var(--status-red, 178 58 46))' : 'rgb(var(--ink-3, 154 160 154))');

// ---------- main ----------

export default function FieldApp() {
  /** floor areas and rates in the firm's own unit — words and units only */
  const U = useUnits();
  const [isMobile, setIsMobile] = useState(() => typeof window !== 'undefined' && window.matchMedia('(max-width: 560px)').matches);
  useEffect(() => {
    const mq = window.matchMedia('(max-width: 560px)');
    const onChange = () => setIsMobile(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);
  const utils = trpc.useUtils();
  const { data: dealsData, isLoading: dealsLoading, error: dealsError, refetch: refetchDeals } = trpc.deals.list.useQuery({});
  const deals = dealsData?.deals ?? [];

  const [searchParams, setSearchParams] = useSearchParams();
  const requestedDeal = searchParams.get('dealId') ?? '';
  const [screen, setScreen] = useState<Screen>(requestedDeal ? 'detail' : 'appraisals');
  const [dealId, setDealId] = useState(requestedDeal);
  useEffect(() => {
    if (requestedDeal) { setDealId(requestedDeal); setScreen('detail'); }
  }, [requestedDeal]);
  const [q, setQ] = useState('');

  useEffect(() => {
    if (!dealId && deals.length) setDealId(deals[0].id);
  }, [deals, dealId]);

  // one round-trip for every deal's inspection status — powers the dashboard chips
  const { data: inspStatuses } = trpc.inspections.statuses.useQuery(undefined, { staleTime: 15_000 });

  const deal = deals.find((d) => d.id === dealId);
  const { data: inspection, isLoading: inspectionLoading, error: inspectionError, refetch: refetchInspection } = trpc.inspections.get.useQuery(dealId, { enabled: !!dealId });
  const { data: compsData, isLoading: compsLoading, error: compsError, refetch: refetchComps } = trpc.comparables.list.useQuery(dealId, { enabled: !!dealId });
  const { data: appraisal, isLoading: appraisalLoading, error: appraisalError, refetch: refetchAppraisal } = trpc.appraisal.getCurrent.useQuery(dealId, { enabled: !!dealId });

  // ---- per-deal local inspection state (hydrated from the saved inspection) ----
  const [rooms, setRooms] = useState<Room[]>(defaultRooms());
  const [current, setCurrent] = useState(0);
  const [weights, setWeights] = useState<Weights>(DEFAULT_WEIGHTS);
  const [value, setValue] = useState<number | null>(null);
  const [hydratedFor, setHydratedFor] = useState('');
  // Keep the concurrency stamp with the editable snapshot, not live query data.
  const [held, setHeld] = useState<Date | null>(null);
  const draftKey = searchParams.get('deviceDraft') !== 'ignore' && getPrincipal()?.userId && dealId ? fieldDraftKey(getPrincipal()!.userId, dealId) : '';
  const [draftBaseline, setDraftBaseline] = useState('');
  const [recoverable, setRecoverable] = useState<FieldDraft | null>(null);
  const [draftNotice, setDraftNotice] = useState<string | null>(null);
  const [draftStorageError, setDraftStorageError] = useState(false);
  const [draftReadFailed, setDraftReadFailed] = useState(false);

  useEffect(() => {
    if (!dealId || inspection === undefined || hydratedFor === dealId) return;
    if (inspection) {
      setRooms(inspection.rooms.length ? inspection.rooms : defaultRooms());
      setWeights(inspection.approachWeights);
      setValue(inspection.reconciledValue);
    } else {
      setRooms(defaultRooms());
      setWeights(DEFAULT_WEIGHTS);
      setValue(null);
    }
    setDraftBaseline(fieldDraftContent({
      rooms: inspection?.rooms.length ? inspection.rooms : defaultRooms(),
      weights: inspection?.approachWeights ?? DEFAULT_WEIGHTS,
      value: inspection?.reconciledValue ?? null,
    }));
    setRecoverable(null);
    setDraftNotice(null);
    setDraftStorageError(false);
    setDraftReadFailed(false);
    try {
      const raw = draftKey ? localStorage.getItem(draftKey) : null;
      if (raw) setRecoverable(parseFieldDraft(raw));
    } catch {
      setDraftStorageError(true);
      setDraftReadFailed(true);
      setDraftNotice('Device draft could not be read. Keep this page open until your inspection is saved to the project.');
    }
    setHeld(inspection?.updatedAt ?? null);
    setCurrent(0);
    setHydratedFor(dealId);
  }, [dealId, inspection, hydratedFor, draftKey]);

  useEffect(() => {
    if (!draftKey || hydratedFor !== dealId || recoverable || draftReadFailed || !draftBaseline) return;
    const content = fieldDraftContent({ rooms, weights, value });
    try {
      if (content === draftBaseline) {
        localStorage.removeItem(draftKey);
        return;
      }
      localStorage.setItem(draftKey, JSON.stringify({ rooms, weights, value, held: held?.toISOString() ?? null }));
      setDraftStorageError(false);
      setDraftNotice('Draft saved on this device. Save to the project to share it with the office.');
    } catch {
      setDraftStorageError(true);
      setDraftNotice('Device draft could not be saved. Keep this page open and save to the project before leaving.');
    }
  }, [draftKey, dealId, hydratedFor, recoverable, draftReadFailed, draftBaseline, rooms, weights, value, held]);

  const rated = rooms.filter((r) => r.condition > 0).length;
  // the count of photographs FILED, which is what the record claims — a shot
  // still uploading or failed is not one of them
  const photoTotal = rooms.reduce((a, r) => a + r.photos.length, 0);
  const pct = rooms.length ? (rated / rooms.length) * 100 : 0;

  const nia = appraisal?.result.nia ?? 0;
  const comps = compsData?.comps ?? [];
  const summary = compsData?.summary;
  const supported = summary?.supportedPsf ?? 0;
  const indicated = Math.round(supported * nia);

  /**
   * What the value box opens with, if anything. This read
   * `indicated > 0 ? indicated : Math.round(deal?.gdv ?? 0)` — so on a scheme
   * with no comparables the box opened holding the deal's GROSS DEVELOPMENT
   * VALUE as the surveyor's opinion of Market Value. `lib/field-valuation.ts`
   * holds the rule and the measurement; the deal is deliberately not passed.
   */
  const opening = openingValue(supported, nia);
  useEffect(() => {
    if (screen !== 'valuation' || value != null) return;
    if (opening.value != null) setValue(opening.value);
  }, [screen, value, opening.value]);

  /**
   * The inspection this device is holding.
   *
   * Sent back on every save so the server can refuse one built on a copy the
   * workbench has already changed. Taken from the save's own response too, so a
   * second save does not depend on a refetch landing in between — which offline
   * it will not.
   */
  const save = trpc.inspections.save.useMutation({
    onSuccess: (res, variables) => {
      // A late response for another project must not replace the open project's stamp.
      if (variables.dealId !== dealId) return;
      setDraftBaseline(fieldDraftContent({ rooms: variables.rooms.map(r => ({ ...r, notes: r.notes ?? '', photos: r.photos ?? [] })), weights: variables.approachWeights, value: variables.reconciledValue }));
      try {
        if (draftKey) localStorage.removeItem(draftKey);
        setDraftNotice('Inspection saved to the project.');
        setDraftStorageError(false);
        setDraftReadFailed(false);
      } catch {
        setDraftNotice('Inspection saved to the project, but the older device draft could not be removed.');
        setDraftStorageError(true);
      }
      setHeld(res.updatedAt);
      utils.inspections.get.invalidate();
      /**
       * Forget the queue records this save has FILED — and only on the strength
       * of the response.
       *
       * `inspections.save` verifies every photograph id against `SitePhoto` and
       * refuses the whole save if one is unknown, so the ids that come BACK are
       * the only proof the inspection names them. Clearing the queue on what the
       * screen was holding would, on a refused save, lose the attribution of a
       * photograph that is safely uploaded — and nothing would ever put it back.
       */
      const named = res.rooms.flatMap((r) => r.photos);
      void forgetAttributed(storeRef.current!, named).then((gone) => {
        if (gone) void refreshQueue();
      });
    },
  });

  const setRoom = (i: number, patch: Partial<Room>) => setRooms((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)));

  /* ----------------------------- the camera ----------------------------- */

  /**
   * A real camera, and a real upload.
   *
   * `snap()` was `photos + 1`. Everything the surveyor could see said a
   * photograph had been taken — the viewfinder chrome, the shutter, the
   * thumbnails, the count on the review screen — and nothing had. The upload
   * route it needed already existed and was already tenant-checked and audited
   * (`POST /uploads/photo` → `SitePhoto`); the field app was the one surface that
   * never called it.
   *
   * Two capture paths, both real. `getUserMedia` for the in-app viewfinder, and
   * the file input as the fallback — which is not a consolation prize: it is what
   * works when permission is refused, when there is no camera, in an embedded
   * web view, and it opens the phone's own camera app, which focuses better than
   * ours will.
   */
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const [cameraState, setCameraState] = useState<'off' | 'live' | 'unavailable'>('off');

  /**
   * The stream is released when the inspection screen closes.
   *
   * A field app that holds the camera open behind another screen keeps the
   * indicator lit and drains the battery of the device somebody is standing in a
   * building with.
   */
  const stopCamera = useCallback(() => {
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    setCameraState('off');
  }, []);

  useEffect(() => {
    if (screen !== 'inspection') {
      stopCamera();
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } } });
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        streamRef.current = stream;
        if (videoRef.current) videoRef.current.srcObject = stream;
        setCameraState('live');
      } catch {
        // refused, absent, or an insecure origin. The file input is the path.
        if (!cancelled) setCameraState('unavailable');
      }
    })();
    return () => {
      cancelled = true;
      stopCamera();
    };
  }, [screen, stopCamera]);

  /**
   * Where a photograph waits for a connection.
   *
   * Capture requires durable storage; refusing a write must be visible.
   */
  const storeRef = useRef<PhotoStore>(indexedDbPhotoStore);
  const [captureError, setCaptureError] = useState<string | null>(null);
  const [queued, setQueued] = useState<QueuedPhoto[]>([]);
  /** Records whose upload is in the air right now — what holds the send. */
  const [inFlight, setInFlight] = useState<string[]>([]);
  const [online, setOnline] = useState(() => (typeof navigator === 'undefined' ? true : navigator.onLine));

  /**
   * Local previews of what is still waiting, so a WAITING thumbnail is the
   * PHOTOGRAPH and not a grey square.
   *
   * A review thumbnail is how a surveyor catches a blurred shot of the floor,
   * and it is needed most on the one the server has not got yet. The URLs are
   * minted and revoked HERE rather than inside a `setState` updater: React
   * double-invokes those under StrictMode, which would leak one URL per shot or
   * revoke one still on screen, and the built app CI drives has no StrictMode to
   * show it (`CLAUDE.md` records that asymmetry). The ref is the authority;
   * state is only how the render learns.
   */
  const previewsRef = useRef<Record<string, string>>({});
  const [previews, setPreviews] = useState<Record<string, string>>({});

  /** The queue as the screen reads it, refreshed after anything touches the store. */
  const refreshQueue = useCallback(async () => {
    const rows = await storeRef.current!.all();
    setQueued(rows.map((r) => r.record));
    const prev = previewsRef.current;
    const next: Record<string, string> = {};
    for (const { record, blob } of rows) {
      // an uploaded one is shown from the server's own signed URL instead
      if (record.photoId) continue;
      next[record.localId] = prev[record.localId] ?? URL.createObjectURL(blob);
    }
    for (const [id, url] of Object.entries(prev)) if (!next[id]) URL.revokeObjectURL(url);
    previewsRef.current = next;
    setPreviews(next);
    return rows;
  }, []);

  // and released when the app closes, whatever state the queue is in
  useEffect(
    () => () => {
      for (const url of Object.values(previewsRef.current)) URL.revokeObjectURL(url);
      previewsRef.current = {};
    },
    [],
  );

  /**
   * One pass of the queue: upload what is due, then show what came back.
   *
   * `drainOnce` owns the record bookkeeping (`lib/photo-drain.ts`); this owns the
   * token, the route and what the screen does with the answer. It runs for EVERY
   * deal, not just the one open — a surveyor who regains signal in the car must
   * not have to open three deals to flush them — and the attribution to a room
   * happens separately, below, because a room can only be written while its
   * inspection is in hand.
   */
  const draining = useRef(false);
  const drain = useCallback(async () => {
    if (draining.current) return;
    draining.current = true;
    try {
      await drainOnce(storeRef.current!, async (record, blob) => {
        setInFlight((f) => [...f, record.localId]);
        const form = new FormData();
        form.append('dealId', record.dealId);
        form.append('caption', `${record.roomName} — site inspection`);
        form.append('takenAt', record.takenAt);
        form.append('file', blob, `${record.localId}.jpg`);
        try {
          const res = await fetch('/uploads/photo', {
            method: 'POST',
            headers: { authorization: `Bearer ${getToken() ?? ''}` },
            body: form,
          });
          if (!res.ok) return { ok: false as const, error: `HTTP ${res.status}` };
          const { id } = (await res.json()) as { id: string };
          return { ok: true as const, photoId: id };
        } catch (e) {
          return { ok: false as const, error: e instanceof Error ? e.message : 'no connection' };
        } finally {
          // in a `finally`, because a throw here would otherwise hold the send
          // for the rest of the session on a photograph nothing is doing
          setInFlight((f) => f.filter((id) => id !== record.localId));
        }
      });
      await refreshQueue();
      utils.photos.list.invalidate(dealId);
    } finally {
      draining.current = false;
    }
  }, [dealId, refreshQueue, utils]);

  /**
   * When to come back.
   *
   * On mount, so a tab reopened after a lost connection flushes what the last
   * session could not. On `online`, which is the event that matters — it fires
   * the moment the phone has signal again. And on a slow timer while anything is
   * waiting, because `navigator.onLine` is true on a network that cannot reach
   * this server, which is exactly a site with wifi and no route out.
   */
  useEffect(() => {
    void refreshQueue().then(() => drain());
    const wake = () => {
      setOnline(true);
      // the backoff was waiting for exactly this, so it is spent rather than
      // served out — `bringForward` says why the attempt count survives it
      void bringForward(storeRef.current!).then(() => drain());
    };
    const sleep = () => setOnline(false);
    window.addEventListener('online', wake);
    window.addEventListener('offline', sleep);
    return () => {
      window.removeEventListener('online', wake);
      window.removeEventListener('offline', sleep);
    };
  }, [drain, refreshQueue]);

  const waiting = queued.filter((q) => !q.photoId).length;
  useEffect(() => {
    if (waiting === 0) return;
    const t = setInterval(() => void drain(), 20_000);
    return () => clearInterval(t);
  }, [waiting, drain]);

  /**
   * Uploaded photographs this deal's inspection does not name yet.
   *
   * Written into the room the record names — by NAME, because the room list is
   * rebuilt from the inspection on every open and a stored index can attribute a
   * kitchen to a basement. A room that no longer exists leaves the photograph
   * where it is: on the deal, in the site log, unattributed rather than attached
   * to whichever room now sits at that index.
   */
  useEffect(() => {
    if (!dealId || !rooms.length) return;
    const mine = awaitingAttribution(queued, dealId);
    if (!mine.length) return;
    setRooms((rs) => {
      let changed = false;
      const next = rs.map((r) => ({ ...r, photos: [...r.photos] }));
      for (const q of mine) {
        const i = roomIndexFor(q, next);
        if (i == null) continue;
        if (!next[i]!.photos.includes(q.photoId!)) {
          next[i]!.photos.push(q.photoId!);
          changed = true;
        }
      }
      return changed ? next : rs;
    });
  }, [queued, dealId, rooms.length]);

  /** Queued photographs of THIS deal, as thumbnails in their own rooms. */
  const queuedForRoom = useCallback(
    (roomIndex: number) =>
      queued.filter((q) => q.dealId === dealId && !q.photoId && roomIndexFor(q, rooms) === roomIndex),
    [queued, dealId, rooms],
  );

  /**
   * Take the photograph: store it first, then try to send it.
   *
   * The write to the store comes BEFORE the upload attempt and before anything is
   * put on screen, because a crash between the two is the one window in which a
   * photograph can be lost — and the whole point of the queue is that there is no
   * such window.
   */
  const addShot = useCallback(
    async (blob: Blob) => {
      const roomIndex = current;
      const roomName = rooms[roomIndex]?.name ?? 'Area';
      const localId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      try {
        await storeRef.current!.put(
          {
            localId,
            dealId,
            roomName,
            roomIndex,
            takenAt: new Date().toISOString().slice(0, 10),
            queuedAt: Date.now(),
            attempts: 0,
          },
          blob,
        );
      } catch {
        setCaptureError('Photograph not saved. Device storage is unavailable or full. Keep the original photo if available. Free space or enable browser storage, then add or retake the photograph.');
        return;
      }
      setCaptureError(null);
      await refreshQueue();
      void drain();
    },
    [current, rooms, dealId, refreshQueue, drain],
  );

  /** The shutter: the frame on screen, as a JPEG. */
  const snap = useCallback(() => {
    const video = videoRef.current;
    if (cameraState !== 'live' || !video || !video.videoWidth) {
      fileRef.current?.click();
      return;
    }
    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    canvas.getContext('2d')?.drawImage(video, 0, 0);
    canvas.toBlob((blob) => blob && void addShot(blob), 'image/jpeg', 0.85);
  }, [cameraState, addShot]);

  /** Signed URLs for photographs already on the deal, so a reopened inspection shows them. */
  const { data: dealPhotos } = trpc.photos.list.useQuery(dealId, { enabled: !!dealId && screen === 'inspection' });
  const savedUrl = (id: string) => dealPhotos?.find((p) => p.id === id)?.url;

  /**
   * Both scoped to THIS deal, though the drain is not.
   *
   * A photograph queued or uploading against another deal still goes up — that
   * is the point of draining every deal — but it is not what this inspection
   * will or will not name, so it is neither a reason to hold this send nor
   * something to mention beside it.
   */
  const mine = queued.filter((q) => q.dealId === dealId);
  const mineInFlight = mine.filter((q) => inFlight.includes(q.localId)).length;
  const sendBlocked = !canSend(mineInFlight);
  const queueWarning = queueSentence(mine, online, mineInFlight);

  const saveDraft = () =>
    save.mutate({ id: inspection?.id, dealId, rooms, reconciledValue: value, approachWeights: weights, status: 'draft', expectedUpdatedAt: held ?? undefined });
  const sendToWorkbench = () =>
    save.mutate(
      { id: inspection?.id, dealId, rooms, reconciledValue: value, approachWeights: weights, status: 'submitted', expectedUpdatedAt: held ?? undefined },
      { onSuccess: () => setScreen('sent') },
    );

  const go = (s: Screen) => {
    if (s !== 'appraisals' && !dealId) return;
    const unsaved = unsavedWork();
    if (s !== screen && unsaved && !confirm(unsavedMessage(unsaved))) return;
    setScreen(s);
  };

  const principal = getPrincipal();
  const today = new Date().toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
  const wSum = weights.salesComparison + weights.cost + weights.income || 1;

  const conf =
    !summary || comps.length === 0
      ? { label: 'No evidence', color: 'rgb(var(--ink-2b, 110 114 105))', bg: 'rgb(var(--sunken-2, 240 239 233))', dot: 'rgb(var(--ink-3, 154 160 154))' }
      : summary.avgGrossAdjustment < 8
        ? { label: 'High', color: 'rgb(var(--status-green, 30 122 85))', bg: 'rgb(var(--tint-success-2, 228 241 234))', dot: 'rgb(var(--status-green, 30 122 85))' }
        : summary.avgGrossAdjustment < 15
          ? { label: 'Medium', color: 'rgb(var(--status-amber, 154 98 18))', bg: 'rgb(var(--tint-amber-soft, 246 236 217))', dot: 'rgb(var(--status-amber-dot, 199 169 91))' }
          : { label: 'Low', color: 'rgb(var(--status-red, 178 58 46))', bg: 'rgb(var(--tint-red-soft, 247 229 226))', dot: 'rgb(var(--status-red, 178 58 46))' };

  const filtered = deals.filter(
    (d) => !q || d.name.toLowerCase().includes(q.toLowerCase()) || d.address.toLowerCase().includes(q.toLowerCase()),
  );
  const nextUnrated = rooms.findIndex((r, i) => r.condition === 0 && i !== current);

  const readiness: Array<[string, boolean]> = [
    [`Areas rated · ${rated} / ${rooms.length}`, rated === rooms.length && rooms.length > 0],
    [`Photos · ${photoTotal}`, photoTotal > 0],
    [`Comparables · ${comps.length}`, comps.length >= 3],
    ['Reconciled value set', (value ?? 0) > 0],
  ];
  const readyPct = Math.round((readiness.filter(([, ok]) => ok).length / readiness.length) * 100);

  const conflict = save.error?.data?.code === 'CONFLICT' && save.variables?.dealId === dealId ? (
    <InspectionConflict dealId={dealId} latestUrl={`/field?dealId=${dealId}&deviceDraft=ignore`}
      draft={{ source: 'field', baseUpdatedAt: held, rooms, reconciledValue: value, approachWeights: weights }} />
  ) : null;

  // ---------- screens ----------

  const appraisalsScreen = (
    <>
      <StatusBar />
      <div className="flex-1 overflow-y-auto pb-3.5">
        <div className="px-[22px] pt-1.5 flex justify-between items-start">
          <div>
            <div className="label-mono text-ink-3 font-medium tracking-[0.6px]">{today}</div>
            <h1 className="mt-[3px] text-[27px] font-bold tracking-[-0.6px] leading-tight">Appraisals</h1>
            <div className="mt-0.5 text-[13px] text-ink-2">Good morning, {principal?.name?.split(' ')[0] ?? 'surveyor'}</div>
          </div>
          <div className="w-[42px] h-[42px] rounded-full flex items-center justify-center text-white text-[14px] font-semibold" style={{ background: `linear-gradient(135deg,${brand[500]},${brand[700]})` }}>
            {principal?.initials ?? 'AO'}
          </div>
        </div>

        {/* search */}
        <div className="mx-[22px] mt-4 flex items-center gap-2.5 bg-surface border border-border-std rounded-[14px] px-3.5 min-h-[44px]">
          <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="rgb(var(--ink-3, 154 160 154))" strokeWidth="1.9" strokeLinecap="round"><circle cx="11" cy="11" r="7" /><path d="m20 20-3.2-3.2" /></svg>
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            aria-label="Search address or scheme"
            placeholder="Search address or scheme"
            className="flex-1 !border-0 !bg-transparent !p-0 text-[14px] !shadow-none"
            style={{ boxShadow: 'none' }}
          />
        </div>

        {/* insight banner */}
        {indicated > 0 && deal && (
          <div className="mx-[22px] mt-3.5 flex gap-[11px] items-start bg-tint-success border border-[rgb(var(--border-green-soft,_214_230_221))] rounded-[14px] p-3">
            <div className="flex-none w-[26px] h-[26px] rounded-[8px] bg-brand-700 flex items-center justify-center">
              <svg aria-hidden="true" width="15" height="15" viewBox="0 0 24 24" fill={onFill}><path d="M12 2l1.6 4.4L18 8l-4.4 1.6L12 14l-1.6-4.4L6 8l4.4-1.6L12 2Z" /><path d="M19 13l.8 2.2L22 16l-2.2.8L19 19l-.8-2.2L16 16l2.2-.8L19 13Z" /></svg>
            </div>
            <div className="text-[12.5px] leading-[1.45]" style={{ color: 'rgb(var(--ink-green-deep, 30 92 69))' }}>
              Comparable evidence supports <b className="font-semibold fig">{fM(indicated)}</b> for {deal.name}.
            </div>
          </div>
        )}

        {/* stats */}
        <div className="flex gap-2.5 mx-[22px] mt-3.5">
          {(
            [
              ['Active files', deals.length, 'rgb(var(--ink, 22 32 27))'],
              ['In progress', Object.values(inspStatuses ?? {}).filter((s) => s.status !== 'submitted').length, 'rgb(var(--status-amber, 154 98 18))'],
              ['Submitted', Object.values(inspStatuses ?? {}).filter((s) => s.status === 'submitted').length, 'rgb(var(--status-green, 30 122 85))'],
            ] as Array<[string, number, string]>
          ).map(([label, v, tone]) => (
            <div key={label} className="flex-1 bg-surface border border-border-std rounded-card px-3 py-[13px]">
              <div className="fig text-[22px] font-semibold tracking-[-1px]" style={{ color: tone }}>{v}</div>
              <div className="mt-0.5 text-[11px] text-ink-2b">{label}</div>
            </div>
          ))}
        </div>

        {/* job cards */}
        <div className="mx-[22px] mt-4 flex flex-col gap-2.5">
          {dealsLoading && <div className="py-10 flex justify-center"><Spinner /></div>}
          {!dealsLoading && filtered.length === 0 && (
            <div
              {...(dealsError ? { role: 'alert' as const, 'data-testid': 'load-error' } : {})}
              className="border border-dashed border-[rgb(var(--dashed,218_217_210))] rounded-[13px] py-8 px-4 text-center text-[12.5px] text-ink-3b"
            >
              {dealsError ? (
                <>
                  {loadFailure(dealsError, 'jobs').title}
                  <button onClick={() => refetchDeals()} className="block mx-auto mt-2 min-h-6 px-2 text-[12.5px] font-semibold text-brand-ink">
                    Try again
                  </button>
                </>
              ) : (
                <>No appraisal jobs{q ? ' match your search' : ' assigned yet'}.</>
              )}
            </div>
          )}
          {filtered.map((d) => {
            const i = deals.findIndex((x) => x.id === d.id);
            const insp = inspStatuses?.[d.id];
            const chip =
              insp?.status === 'submitted'
                ? { t: 'SUBMITTED', c: 'rgb(var(--status-green, 30 122 85))', bg: 'rgb(var(--tint-success-2, 228 241 234))' }
                : insp
                  ? { t: 'IN PROGRESS', c: 'rgb(var(--status-amber, 154 98 18))', bg: 'rgb(var(--tint-amber-soft, 246 236 217))' }
                  : { t: 'TO INSPECT', c: 'rgb(var(--ink-2b, 110 114 105))', bg: 'rgb(var(--sunken-2, 240 239 233))' };
            const p = insp?.progressPct ?? 0;
            const barColor = insp?.status === 'submitted' ? 'rgb(var(--status-green, 30 122 85))' : p > 0 ? 'rgb(var(--brand-ink, 20 80 59))' : 'rgb(var(--border-std, 236 235 229))';
            return (
              <button
                key={d.id}
                onClick={() => { setDealId(d.id); setSearchParams({ dealId: d.id }, { replace: true }); setScreen('detail'); }}
                className={`bg-surface border border-border-std rounded-[18px] p-3 flex gap-3 text-left w-full cursor-pointer hover:bg-sunken ${PRESS}`}
              >
                <div className="flex-none w-[74px] h-[74px] rounded-[13px]" style={{ background: THUMBS[i % THUMBS.length] }} />
                <div className="flex-1 min-w-0">
                  <div className="flex justify-between items-start gap-2">
                    <div className="text-[15px] font-semibold tracking-[-0.2px] truncate">{d.name}</div>
                    <span className="flex-none label-mono px-[9px] py-1 rounded-[8px]" style={{ color: chip.c, background: chip.bg }}>{chip.t}</span>
                  </div>
                  <div className="mt-[3px] text-[11.5px] text-ink-3 truncate">{d.address} · {assetLabel(d.assetType).toLowerCase()}</div>
                  <div className="mt-2.5 flex items-center gap-2">
                    <div className="flex-1 h-1.5 rounded-[3px] bg-border-std overflow-hidden">
                      <div className="h-full rounded-[3px]" style={{ width: `${p}%`, background: barColor }} />
                    </div>
                    <span className="fig text-[11px] font-medium text-ink-2">{Math.round(p)}%</span>
                  </div>
                  <div className="mt-2 flex justify-between items-center">
                    <span className="text-[11px] text-ink-2b">{d.stage.replace('_', ' / ').toLowerCase()}</span>
                    <span className="fig text-[12.5px] font-semibold">{formatMoneyFull(d.gdv)}</span>
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      </div>
      <TabBar active="appraisals" onGo={go} />
    </>
  );

  const detailScreen = deal && (
    <>
      <div className="flex-1 overflow-y-auto">
        {/* hero */}
        <div className="relative h-[248px]" style={{ background: placeholderGradients.scene }}>
          <div className="absolute inset-0" style={{ background: 'linear-gradient(180deg,rgba(10,20,15,0.28) 0%,rgba(10,20,15,0) 32%,rgba(10,20,15,0) 52%,rgba(10,20,15,0.55) 100%)' }} />
          <div className="absolute top-[54px] left-[18px] right-[18px] flex justify-between">
            <BackBtn light onClick={() => go('appraisals')} />
          </div>
          <div className="absolute left-5 bottom-[18px] right-5">
            <span className="inline-flex px-[9px] py-1 rounded-[7px] bg-white/85 label-mono" style={{ color: 'rgb(var(--brand-ink, 20 80 59))' }}>
              FILE #{deal.id.slice(-6).toUpperCase()}
            </span>
            <div className="mt-2 text-[22px] font-bold tracking-[-0.5px] text-white">{deal.name}</div>
            <div className="text-[13px] text-white/85">{deal.address}</div>
          </div>
        </div>

        <section aria-label="Project connection" className="mx-[18px] mt-4 rounded-card border border-border-std bg-surface p-4">
          <h2 className="text-[15px] font-semibold">Connected project</h2>
          <p className="mt-1 text-[12px] text-ink-2">This inspection, appraisal and evidence belong to {deal.name}.</p>
          <dl className="mt-3 space-y-2 text-[12px]">
            <div><dt className="text-ink-3">Current appraisal</dt><dd data-testid="field-appraisal-context">{appraisalError ? 'Appraisal could not be loaded' : appraisalLoading ? 'Loading appraisal…' : appraisal ? `${appraisal.label} · ${appraisal.reviewStatus.replaceAll('_', ' ').toLowerCase()}` : 'No appraisal saved yet'}</dd></div>
            <div><dt className="text-ink-3">Saved inspection</dt><dd>{inspectionError ? 'Inspection could not be loaded' : inspectionLoading ? 'Loading inspection…' : inspection ? inspection.status === 'submitted' ? 'Submitted to the workbench' : 'Draft saved to this project' : 'Not started'}</dd></div>
            <div><dt className="text-ink-3">Comparable evidence</dt><dd>{compsError ? 'Comparables could not be loaded' : compsLoading ? 'Loading evidence…' : `${comps.length} comparable${comps.length === 1 ? '' : 's'} saved to this project`}</dd></div>
          </dl>
          <div className="mt-3 flex flex-wrap gap-2">
            <Button to={`/deal/${deal.id}`} size="sm" className="min-h-11" variant="secondary">Project overview</Button>
            <Button to={`/deal/${deal.id}/appraisal`} size="sm" className="min-h-11" variant="secondary">Current appraisal</Button>
            <Button to={`/deal/${deal.id}/workbench`} size="sm" className="min-h-11" variant="secondary">Inspection workbench</Button>
            <Button to={`/deal/${deal.id}/dataroom`} size="sm" className="min-h-11" variant="secondary">Project documents</Button>
            <Button size="sm" className="min-h-11" variant="ghost" onClick={() => { void refetchInspection(); void refetchAppraisal(); void refetchComps(); void refetchDeals(); }}>Refresh project context</Button>
          </div>
          <p className="mt-3 text-[11px] text-ink-3">Save inspection observations to share them with the desk. They do not automatically change the appraisal figures.</p>
        </section>

        <Suspense fallback={<p role="status" className="m-4 text-[12px]">Loading field follow-ups…</p>}><FieldFollowups key={deal.id} dealId={deal.id} /></Suspense>

        {/* key facts */}
        <div className="flex bg-surface border-b border-border-std py-[15px] px-1.5">
          {(
            [
              [nia > 0 ? U.areaNum(nia) : '—', `NIA ${U.unit}`],
              [appraisal ? n0(appraisal.input.units.reduce((a, u) => a + u.count, 0)) : '—', 'Units'],
              [`${Math.round(deal.roc * 100)}%`, 'RoC'],
              [`${deal.probability}%`, 'Prob.'],
            ] as Array<[string, string]>
          ).map(([v, label]) => (
            <div key={label} className="flex-1 text-center border-r border-border-std last:border-r-0">
              <div className="fig text-[16px] font-semibold">{v}</div>
              <div className="mt-0.5 text-[10px] text-ink-3">{label}</div>
            </div>
          ))}
        </div>

        {/* valuation summary */}
        <div className="mx-[18px] mt-4 bg-surface border border-border-std rounded-[18px] p-4">
          <div className="flex justify-between items-start">
            <div>
              <div className="label-mono text-ink-3">Estimated value</div>
              <div className="fig mt-[5px] text-[30px] font-semibold tracking-[-1.5px]">{formatMoneyFull(deal.gdv)}</div>
            </div>
            <span className="flex items-center gap-[5px] px-[9px] py-[5px] rounded-[9px]" style={{ background: conf.bg }}>
              <span className="w-[7px] h-[7px] rounded-full" style={{ background: conf.dot }} />
              <span className="text-[11px] font-semibold" style={{ color: conf.color }}>{conf.label}</span>
            </span>
          </div>
          {summary && comps.length > 0 && nia > 0 && (
            <div className="mt-3.5">
              <div className="relative h-1.5 rounded-[3px] bg-border-std">
                <div className="absolute top-0 bottom-0 rounded-[3px]" style={{ left: '18%', right: '24%', background: `linear-gradient(90deg,${brand[500]},${brand[700]})` }} />
                <div className="absolute left-1/2 -translate-x-1/2 -top-[3px] w-3 h-3 rounded-full bg-brand-700 border-2 border-surface" />
              </div>
              <div className="mt-2 flex justify-between fig text-[11px] font-medium text-ink-2b">
                <span>{formatMoneyFull(Math.round(summary.range.lo * nia))}</span>
                <span>{formatMoneyFull(Math.round(summary.range.hi * nia))}</span>
              </div>
            </div>
          )}
        </div>

        {/* detail rows */}
        <div className="mx-5 mt-3 mb-[18px]">
          {(
            [
              ['Asset type', assetLabel(deal.assetType)],
              ['Stage', deal.stage.replace('_', ' / ').toLowerCase()],
              ['Figures', deal.figureStatus.toLowerCase()],
              ['Next milestone', deal.nextMilestone ?? '—'],
              ['Owner', deal.owner?.name ?? '—'],
            ] as Array<[string, string]>
          ).map(([k, v], i, arr) => (
            <div key={k} className={`flex justify-between py-[13px] ${i < arr.length - 1 ? 'border-b border-border-faint' : ''}`}>
              <span className="text-[13px] text-ink-2b">{k}</span>
              <span className="text-[13px] font-medium capitalize">{v}</span>
            </div>
          ))}
        </div>
      </div>
      <CtaBar>
        <div className="flex gap-2.5">
          <button
            onClick={() => go('inspection')}
            className={`flex-1 flex items-center justify-center gap-2 h-[52px] rounded-[15px] bg-brand-700 text-white text-[15px] font-semibold ${PRESS}`}
          >
            {inspection?.status === 'submitted' ? 'Review inspection' : rated > 0 ? 'Continue inspection' : 'Start inspection'} {ARROW}
          </button>
          <button
            onClick={() => go('comps')}
            aria-label="Comparable sales"
            className={`flex-none w-[52px] h-[52px] rounded-[15px] border border-border-strong bg-surface flex items-center justify-center text-brand-ink ${PRESS}`}
          >
            {TAB_ICONS.comps}
          </button>
        </div>
      </CtaBar>
    </>
  );

  const inspectionScreen = deal && (
    <>
      <StatusBar />
      <div className="flex-none px-[22px] pt-1.5 pb-3.5">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-1">
            <BackBtn onClick={() => setScreen('detail')} />
            <div>
              <div className="text-[19px] font-bold tracking-[-0.4px]">Inspection</div>
              <div className="text-[11.5px] text-ink-3">{deal.name}</div>
            </div>
          </div>
          <button onClick={saveDraft} disabled={save.isPending} {...writeAttrs()} className={`min-h-[44px] px-2 rounded-[10px] text-[13px] font-semibold text-brand-ink disabled:opacity-50 disabled:active:scale-100 ${PRESS}`}>
            {save.isPending ? <Spinner /> : 'Save'}
          </button>
        </div>
        <div className="mt-3 flex items-center gap-2.5">
          <div className="flex-1 h-[7px] rounded-[4px] bg-border-std overflow-hidden">
            <div className="h-full transition-all" style={{ width: `${pct}%`, background: `linear-gradient(90deg,${brand[500]},${brand[700]})` }} />
          </div>
          <span className="fig text-[11.5px] font-medium text-ink-2">{rated} / {rooms.length} areas</span>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto px-[22px] pb-4">
        {conflict}
        {/**
          * The viewfinder, showing the camera.
          *
          * It was a static gradient (`placeholderGradients.street`) with the
          * framing marks drawn over it and a chip reading "CAPTURING · KITCHEN".
          * Everything a surveyor could see said a photograph was being taken.
          *
          * The shutter falls back to the phone's own camera app when the stream
          * is not live — permission refused, no camera, an embedded web view —
          * and that is a real path rather than a consolation one: it focuses
          * better than this will, and it is the only one that works on an
          * insecure origin.
          */}
        <div className="relative h-[188px] rounded-[18px] overflow-hidden" style={{ background: fixed.ink }}>
          <video
            ref={videoRef}
            autoPlay
            muted
            playsInline
            aria-label={`Camera — ${rooms[current]?.name ?? 'area'}`}
            className="absolute inset-0 w-full h-full object-cover"
            style={{ display: cameraState === 'live' ? 'block' : 'none' }}
          />
          {cameraState !== 'live' && (
            <div className="absolute inset-0 flex items-center justify-center px-6 text-center">
              <span className="text-[12px]" style={{ color: fixed.white }}>
                {cameraState === 'off'
                  ? 'Starting the camera…'
                  : 'No camera here — the shutter opens your phone’s camera instead.'}
              </span>
            </div>
          )}
          {[
            { top: 12, left: 12, borderTop: '2.5px solid rgba(255,255,255,0.85)', borderLeft: '2.5px solid rgba(255,255,255,0.85)', borderRadius: '3px 0 0 0' },
            { top: 12, right: 12, borderTop: '2.5px solid rgba(255,255,255,0.85)', borderRight: '2.5px solid rgba(255,255,255,0.85)', borderRadius: '0 3px 0 0' },
            { bottom: 60, left: 12, borderBottom: '2.5px solid rgba(255,255,255,0.85)', borderLeft: '2.5px solid rgba(255,255,255,0.85)', borderRadius: '0 0 0 3px' },
            { bottom: 60, right: 12, borderBottom: '2.5px solid rgba(255,255,255,0.85)', borderRight: '2.5px solid rgba(255,255,255,0.85)', borderRadius: '0 0 3px 0' },
          ].map((st, i) => (
            <div key={i} className="absolute w-5 h-5" style={st} />
          ))}
          {/* the chip says what is true: live only when a stream is running */}
          <div className="absolute top-3.5 left-1/2 -translate-x-1/2 px-[11px] py-1 rounded-[8px] label-mono text-white" style={{ background: 'rgba(12,18,14,0.5)', backdropFilter: 'blur(6px)' }}>
            {cameraState === 'live' ? `LIVE · ${rooms[current]?.name.toUpperCase()}` : rooms[current]?.name.toUpperCase()}
          </div>
          <div className="absolute bottom-0 left-0 right-0 h-[54px] flex items-center justify-center gap-[26px]" style={{ background: 'rgba(12,18,14,0.42)', backdropFilter: 'blur(10px)' }}>
            <svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="rgba(255,255,255,0.9)" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="5" width="14" height="14" rx="2" /><path d="m17 9 4-2v10l-4-2" /></svg>
            <button
              onClick={snap}
              {...writeAttrs()}
              aria-label="Take photo"
              className={`w-11 h-11 rounded-full bg-surface ${PRESS}`}
              style={{ border: '3px solid rgba(255,255,255,0.55)', boxShadow: '0 0 0 2px rgba(12,18,14,0.42)' }}
            />
            <svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="rgba(255,255,255,0.9)" strokeWidth="1.8" strokeLinecap="round"><path d="M4 7V5a1 1 0 0 1 1-1h2M17 4h2a1 1 0 0 1 1 1v2M20 17v2a1 1 0 0 1-1 1h-2M7 20H5a1 1 0 0 1-1-1v-2" /></svg>
          </div>
        </div>
        {/* the fallback path, and what Playwright drives: a real file, really uploaded */}
        <input
          ref={fileRef}
          type="file"
          accept="image/*"
          capture="environment"
          {...writeAttrs()}
          aria-label={`Add a photograph of ${rooms[current]?.name ?? 'this area'}`}
          className="sr-only"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) addShot(file);
            e.target.value = '';
          }}
        />

        {captureError && <p role="alert" className="mt-3 text-sm text-status-red">{captureError}</p>}

        {/* current area card */}
        {rooms[current] && (
          <div className="mt-4 bg-surface border border-border-std rounded-[18px] p-[15px]">
            <div className="flex items-center justify-between">
              <div className="text-[15px] font-semibold">{rooms[current].name}</div>
              {rooms[current].condition > 0 ? (
                <span className="label-mono px-2.5 py-1 rounded-[8px] bg-tint-success-2 text-status-green">C{rooms[current].condition}</span>
              ) : (
                <span className="label-mono px-2.5 py-1 rounded-[8px] bg-sunken-2 text-ink-2b">UNRATED</span>
              )}
            </div>
            <div className="mt-3">
              <div className="label-mono text-ink-3">Condition</div>
              <div className="mt-1 flex gap-1">
                {[1, 2, 3, 4, 5].map((n) => {
                  const on = rooms[current].condition >= n;
                  return (
                    <button
                      key={n}
                      onClick={() => setRoom(current, { condition: n })}
                      aria-label={`Condition ${n}`}
                      className={`w-11 h-11 flex items-center justify-center rounded-full ${PRESS}`}
                    >
                      <span
                        className="w-[22px] h-[22px] rounded-full transition-all"
                        style={{ background: on ? brand[700] : neutral.surface, border: on ? 'none' : '2px solid rgb(var(--dashed, 218 217 210))' }}
                      />
                    </button>
                  );
                })}
                <span className="ml-auto self-center text-[11px] text-ink-3">1 poor — 5 excellent</span>
              </div>
            </div>
            {/**
              * The photographs, which are photographs.
              *
              * These were three decorative gradients, drawn `Math.min(photos, 3)`
              * times from a counter.
              *
              * A WAITING one is marked rather than hidden, and has no Retry on it:
              * the blob is in IndexedDB, the drain is on a backoff, and a control
              * whose only effect is to ask sooner is furniture. It is dimmed with
              * a count of its attempts so the surveyor can see the queue working.
              */}
            <div className="mt-3 flex gap-2 overflow-x-auto">
              {queuedForRoom(current).map((q) => (
                <div key={q.localId} className="relative flex-none w-[78px] aspect-square rounded-[11px] overflow-hidden bg-sunken-2">
                  {previews[q.localId] && (
                    <img
                      src={previews[q.localId]}
                      alt={`${rooms[current].name} photograph, waiting to upload`}
                      className="w-full h-full object-cover"
                      style={{ opacity: 0.45 }}
                    />
                  )}
                  {/* an OPAQUE band rather than a scrim over the image: a
                      translucent label's contrast depends on the photograph
                      under it, which `e2e/contrast.spec.ts` cannot measure and a
                      surveyor cannot control. This is the pair the tile already
                      used, so the sweep's answer for it still holds. */}
                  <span className="absolute inset-x-0 bottom-0 flex flex-col items-center justify-center label-mono text-center px-1 py-0.5 bg-sunken-2 text-ink-2b">
                    WAITING
                    {q.attempts > 0 && <span className="fig text-[9px]">{q.attempts} tries</span>}
                  </span>
                </div>
              ))}
              {/* the ones the server holds, including any attributed this session */}
              {rooms[current].photos.map((id) => {
                const url = savedUrl(id);
                return url ? (
                  <img key={id} src={url} alt={`${rooms[current].name} photograph`} className="flex-none w-[78px] aspect-square rounded-[11px] object-cover" />
                ) : (
                  <div key={id} className="flex-none w-[78px] aspect-square rounded-[11px] bg-sunken-2" />
                );
              })}
              <button onClick={snap} {...writeAttrs()} aria-label={`Add a photograph of ${rooms[current].name}`} className={`flex-none w-[78px] aspect-square rounded-[11px] flex items-center justify-center ${PRESS}`} style={{ border: '1.5px dashed rgb(var(--checkbox-border, 210 209 202))' }}>
                <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke={brandInk} strokeWidth="2" strokeLinecap="round"><path d="M12 6v12M6 12h12" /></svg>
              </button>
              <span className="fig self-center text-[11px] text-ink-2 whitespace-nowrap">
                {rooms[current].photos.length} filed
                {queuedForRoom(current).length > 0 ? ` · ${queuedForRoom(current).length} waiting` : ''}
              </span>
            </div>
            {/**
              * What a WAITING tile means, said beside the tile.
              *
              * The valuation screen says this too, before the record is sent,
              * which is the decision point. This is the other moment it is
              * needed: a surveyor watching an upload not complete has to know
              * whether to take the photograph again, and the answer — it is on
              * this device and the tab can close — is not inferable from a
              * dimmed square.
              */}
            {queueWarning && (
              <div role="status" className="mt-2.5 text-[11.5px] text-ink-2 leading-relaxed">
                {queueWarning}
              </div>
            )}
            <input
              className="mt-3 w-full text-[12.5px]"
              aria-label={`Notes for ${rooms[current].name}`}
              placeholder="Notes — condition, defects, finishes…"
              value={rooms[current].notes}
              onChange={(e) => setRoom(current, { notes: e.target.value })}
            />
          </div>
        )}

        {/* area checklist */}
        <div className="mt-3.5 flex flex-col gap-[9px]">
          {rooms.map((r, i) => (
            <button
              key={r.name}
              onClick={() => setCurrent(i)}
              className={`flex items-center gap-[11px] bg-surface rounded-[13px] px-[15px] py-[13px] min-h-[48px] text-left cursor-pointer hover:bg-sunken ${PRESS}`}
              style={{ border: i === current ? '1.5px solid rgb(var(--brand-ink, 20 80 59))' : '1px solid rgb(var(--border-std, 236 235 229))' }}
            >
              {r.condition > 0 ? (
                <span className="flex-none w-5 h-5 rounded-[6px] bg-tint-success-2 flex items-center justify-center text-status-green">{CHECK}</span>
              ) : (
                <span className="flex-none w-5 h-5 rounded-[6px]" style={{ border: '2px solid rgb(var(--dashed, 218 217 210))' }} />
              )}
              <span className={`flex-1 text-[13.5px] font-medium ${r.condition > 0 ? 'text-ink' : 'text-ink-2b'}`}>{r.name}</span>
              <span className="fig text-[11px] font-medium" style={{ color: r.condition > 0 ? 'rgb(var(--status-green, 30 122 85))' : 'rgb(var(--ink-faint, 192 191 184))' }}>
                {/* `photos` is a LIST now, and `{r.photos}` rendered the ids
                    themselves — React concatenates an array of strings, so the
                    checklist read "cmx1…cmx2… ph". Counted, and the count
                    includes what is still queued: the surveyor photographed the
                    area whether or not the server has it yet. */}
                {r.photos.length + queuedForRoom(i).length} ph · {r.condition > 0 ? `C${r.condition}` : 'C—'}
              </span>
            </button>
          ))}
        </div>
      </div>

      <CtaBar>
        {nextUnrated >= 0 ? (
          <button onClick={() => setCurrent(nextUnrated)} className={`w-full flex items-center justify-center gap-2 h-[52px] rounded-[15px] bg-brand-700 text-white text-[15px] font-semibold ${PRESS}`}>
            Next area: {rooms[nextUnrated].name} {ARROW}
          </button>
        ) : (
          <button onClick={() => setScreen('valuation')} className={`w-full flex items-center justify-center gap-2 h-[52px] rounded-[15px] bg-brand-700 text-white text-[15px] font-semibold ${PRESS}`}>
            Review valuation {ARROW}
          </button>
        )}
      </CtaBar>
    </>
  );

  const compsScreen = deal && (
    <>
      <StatusBar />
      <div className="flex-none px-[22px] pt-1.5 pb-3 flex items-center gap-1">
        <BackBtn onClick={() => setScreen('detail')} />
        <div className="text-[19px] font-bold tracking-[-0.4px]">Comparable sales</div>
      </div>
      <div className="flex-1 overflow-y-auto px-[22px] pb-4">
        <SiteMap height={200} pins={comps.flatMap(c => c.lat != null && c.lng != null ? [{ lat: c.lat, lng: c.lng, label: c.address, kind: 'comp' as const }] : [])} />
        <p className="mt-2 text-[11px] text-ink-3">Only saved comparable coordinates are plotted. Locations have not been verified on site; this map does not establish proximity to the subject or title boundaries.</p>
        <Link to={`/deal/${deal.id}/comparables`} className="inline-flex min-h-11 items-center text-[12px] font-semibold text-brand-ink">Review project comparables →</Link>

        {/* subject row */}
        <div className="mt-3.5 flex items-center gap-2.5 px-[13px] py-[11px] rounded-[13px] bg-brand-700 text-white">
          {STAR}
          <span className="flex-1 text-[13px] font-medium truncate">Subject — {deal.name}</span>
          {nia > 0 && <span className="fig text-[13px] font-semibold text-white/90">{n0(nia)} sf</span>}
        </div>

        {/* comp cards */}
        {comps.length === 0 && (
          <div className="mt-3 border border-dashed border-[rgb(var(--dashed,218_217_210))] rounded-[13px] py-8 px-4 text-center text-[12.5px] text-ink-3b">
            No comparables logged for this scheme yet — add them on the desktop workbench.
          </div>
        )}
        <div className="mt-3 flex flex-col gap-2.5">
          {comps.map((c, i) => {
            const adj = summary?.comps[i];
            return (
              <div key={c.id} className="bg-surface border border-border-std rounded-card p-3.5">
                <div className="flex justify-between items-start gap-2">
                  <div className="min-w-0">
                    <div className="text-[14px] font-semibold truncate">{c.address}</div>
                    <div className="mt-0.5 text-[11px] text-ink-3 truncate">{c.meta || 'Comparable sale'}</div>
                  </div>
                  <span className="flex-none w-[22px] h-[22px] rounded-[7px] bg-brand-700 flex items-center justify-center text-white">{CHECK}</span>
                </div>
                <div className="mt-3 flex items-end justify-between">
                  <div>
                    <div className="label-mono text-ink-3 font-normal">BASE</div>
                    <div className="fig text-[16px] font-semibold">£{U.rateNum(c.basePsf)}<span className="text-[11px] text-ink-3">/{U.unit}</span></div>
                  </div>
                  <div className="text-center">
                    <div className="label-mono text-ink-3 font-normal">NET ADJ</div>
                    <div className="fig text-[13px] font-semibold" style={{ color: netAdjColor(adj?.netAdjustment ?? 0) }}>{netAdjFmt(adj?.netAdjustment ?? 0)}</div>
                  </div>
                  <div className="text-right">
                    <div className="label-mono text-ink-3 font-normal">ADJUSTED</div>
                    <div className="fig text-[16px] font-semibold text-brand-ink">£{U.rateNum(adj?.adjustedPsf ?? c.basePsf)}<span className="text-[11px] text-ink-3">/{U.unit}</span></div>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* summary + tab bar */}
      <div className="flex-none bg-surface/95 border-t border-border-std" style={{ backdropFilter: 'blur(18px)' }}>
        <div className="flex items-center justify-between px-[22px] py-3 border-b border-border-faint">
          <span className="text-[12px] text-ink-2b">{comps.length} comps · supported {U.rate(supported)}</span>
          <span className="flex items-baseline gap-[7px]">
            <span className="text-[11px] text-ink-3">Indicated</span>
            <span className="fig text-[16px] font-semibold text-brand-ink">{indicated > 0 ? formatMoneyFull(indicated) : '—'}</span>
          </span>
        </div>
        <div className="px-3.5 pt-2.5">
          <div className="flex">
            {(
              [
                ['appraisals', 'Appraisals'],
                ['inspection', 'Inspect'],
                ['comps', 'Comps'],
                ['valuation', 'Valuation'],
              ] as Array<[Screen, string]>
            ).map(([key, label]) => (
              <button key={key} onClick={() => go(key)} className={`flex-1 min-h-[44px] flex flex-col items-center gap-1 ${PRESS}`} style={{ color: key === 'comps' ? 'rgb(var(--brand-ink, 20 80 59))' : 'rgb(var(--ink-3, 154 160 154))' }}>
                {TAB_ICONS[key]}
                <span className="text-[10px]" style={{ fontWeight: key === 'comps' ? 600 : 500 }}>{label}</span>
              </button>
            ))}
          </div>
          <HomeBar />
        </div>
      </div>
    </>
  );

  const valuationScreen = deal && (
    <>
      <StatusBar />
      <div className="flex-none px-[22px] pt-1.5 pb-3 flex items-center gap-1">
        <BackBtn onClick={() => setScreen('detail')} />
        <div className="text-[19px] font-bold tracking-[-0.4px]">Valuation</div>
      </div>
      <div className="flex-1 overflow-y-auto px-[22px] pb-4">
        {conflict}
        {/* hero value */}
        <div className="relative rounded-[20px] overflow-hidden p-5" style={{ background: `linear-gradient(155deg,${brand[600]} 0%,${brand[700]} 60%,${brand[800]} 100%)` }}>
          <div className="absolute rounded-full" style={{ top: -30, right: -30, width: 140, height: 140, background: 'rgba(255,255,255,0.06)' }} />
          <div className="relative flex justify-between items-center">
            <div className="label-mono font-medium text-white/60">Reconciled value</div>
            <span className="flex items-center gap-[5px] px-[9px] py-1 rounded-[8px] bg-white/15">
              <span className="w-1.5 h-1.5 rounded-full" style={{ background: accent[300] }} />
              <span className="text-[10px] font-semibold text-white">{conf.label} confidence</span>
            </span>
          </div>
          <div className="relative mt-2 flex items-baseline">
            <span className="fig text-[26px] font-semibold text-white/60">£</span>
            <input
              inputMode="numeric"
              value={value != null ? value.toLocaleString('en-GB') : ''}
              placeholder="0"
              onChange={(e) => {
                const digits = e.target.value.replace(/[^0-9]/g, '');
                setValue(digits ? parseInt(digits, 10) : null);
              }}
              className="fig flex-1 min-w-0 !bg-transparent !border-0 !p-0 text-[36px] font-semibold tracking-[-2px] !text-white"
              style={{ boxShadow: 'none' }}
              aria-label="Reconciled value"
            />
          </div>
          <div className="relative mt-1 text-[11px] text-white/60">
            Effective date · {new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}
          </div>
          {/*
            * A figure the valuer did not type has to say what it is, or accepting
            * it is accepting a number of unknown provenance. Shown only while the
            * box still holds exactly what was offered.
            */}
          {opening.basis && value === opening.value && (
            <div className="relative mt-1.5 text-[11px] text-white/60">{opening.basis}</div>
          )}
          {summary && comps.length > 0 && nia > 0 && (
            <div className="relative mt-4">
              <div className="relative h-1.5 rounded-[3px] bg-white/20">
                <div className="absolute top-0 bottom-0 rounded-[3px] bg-white/55" style={{ left: '16%', right: '22%' }} />
                <div className="absolute -top-[3px] w-3 h-3 rounded-full bg-white" style={{ left: '48%' }} />
              </div>
              <div className="mt-2 flex justify-between fig text-[11px] font-medium text-white/75">
                <span>{fM(Math.round(summary.range.lo * nia))}</span>
                <span>{fM(Math.round(summary.range.hi * nia))}</span>
              </div>
            </div>
          )}
        </div>

        {/* approach weighting */}
        <div className="mt-4 label-mono text-ink-3">Approach weighting</div>
        <div className="mt-2.5 bg-surface border border-border-std rounded-card p-[15px] flex flex-col gap-3.5">
          {(
            [
              ['salesComparison', 'Sales comparison', 'rgb(var(--brand-ink, 20 80 59))'],
              ['cost', 'Cost approach', brand[400]],
              ['income', 'Income approach', 'rgb(var(--ink-3, 154 160 154))'],
            ] as Array<[keyof Weights, string, string]>
          ).map(([key, label, color]) => (
            <div key={key}>
              <div className="flex justify-between items-baseline">
                <span className="text-[13px] font-medium">{label}</span>
                <span className="fig text-[12px] font-semibold text-brand-ink">{Math.round((weights[key] / wSum) * 100)}%</span>
              </div>
              <div className="mt-1.5 flex items-center gap-2.5">
                <input
                  type="range"
                  min={0}
                  max={100}
                  value={weights[key]}
                  onChange={(e) => setWeights((w) => ({ ...w, [key]: parseInt(e.target.value, 10) }))}
                  className="flex-1 h-11 !border-0 !bg-transparent !p-0"
                  style={{ accentColor: color, boxShadow: 'none' }}
                  aria-label={`${label} weight`}
                />
                <span className="fig w-8 text-right text-[11px] text-ink-2">{weights[key]}</span>
              </div>
            </div>
          ))}
          <div className="text-[10.5px] text-ink-3 border-t border-border-faint pt-2.5">Weights normalise to 100% across the three approaches.</div>
        </div>

        {/* insight */}
        {comps.length > 0 && summary && (
          <div className="mt-3.5 flex gap-[11px] items-start bg-tint-success border border-[rgb(var(--border-green-soft,_214_230_221))] rounded-[14px] p-[13px]">
            <div className="flex-none w-[26px] h-[26px] rounded-[8px] bg-brand-700 flex items-center justify-center">
              <svg aria-hidden="true" width="15" height="15" viewBox="0 0 24 24" fill={onFill}><path d="M12 2l1.6 4.4L18 8l-4.4 1.6L12 14l-1.6-4.4L6 8l4.4-1.6L12 2Z" /></svg>
            </div>
            <div className="text-[12.5px] leading-[1.45]" style={{ color: 'rgb(var(--ink-green-deep, 30 92 69))' }}>
              {comps.length} comp{comps.length === 1 ? '' : 's'}, avg gross adjustment {summary.avgGrossAdjustment.toFixed(1)}pts — supports a{' '}
              <b className="font-semibold">{conf.label.toLowerCase()} confidence</b> rating.
            </div>
          </div>
        )}

        {/* report readiness */}
        <div className="mt-3.5 bg-surface border border-border-std rounded-card p-[15px]">
          <div className="flex justify-between items-center">
            <span className="text-[13px] font-semibold">Report readiness</span>
            <span className="fig text-[12px] font-semibold" style={{ color: readyPct === 100 ? 'rgb(var(--status-green, 30 122 85))' : 'rgb(var(--status-amber, 154 98 18))' }}>{readyPct}%</span>
          </div>
          <div className="mt-3 grid grid-cols-2 gap-2.5">
            {readiness.map(([label, ok]) => (
              <div key={label} className="flex items-center gap-2">
                <span className="w-[18px] h-[18px] rounded-[6px] flex items-center justify-center" style={{ background: ok ? 'rgb(var(--tint-success-2, 228 241 234))' : 'rgb(var(--tint-amber-soft, 246 236 217))' }}>
                  {ok ? (
                    <svg aria-hidden="true" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="rgb(var(--status-green, 30 122 85))" strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round"><path d="m5 12 5 5 9-10" /></svg>
                  ) : (
                    <svg aria-hidden="true" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="rgb(var(--status-amber, 154 98 18))" strokeWidth="2.4" strokeLinecap="round"><path d="M12 8v5M12 16h.01" /></svg>
                  )}
                </span>
                <span className={`text-[12px] ${ok ? 'text-ink' : 'text-ink-2b'}`}>{label}</span>
              </div>
            ))}
          </div>
        </div>
      </div>

      <CtaBar>
        {/**
          * What is not filed yet, said before the record is sent.
          *
          * An upload IN FLIGHT holds the send — the photograph is a second away
          * and sending now files an inspection that does not name it. A queued
          * one does not: it is on the device and will go on its own, so the
          * sentence reassures rather than warns. `lib/photo-queue.ts` holds that
          * decision and its boundaries.
          */}
        {queueWarning && (
          <div role="status" className="mb-2 text-[11.5px] text-ink-2 leading-relaxed">
            {queueWarning}
          </div>
        )}
        <button
          onClick={sendToWorkbench}
          disabled={save.isPending || !value || sendBlocked}
          {...writeAttrs()}
          className={`w-full flex items-center justify-center gap-2 h-[52px] rounded-[15px] bg-brand-700 text-white text-[15px] font-semibold disabled:opacity-50 disabled:active:scale-100 ${PRESS}`}
        >
          {save.isPending ? (
            <Spinner />
          ) : (
            <>
              <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke={onFill} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M4 17V5a2 2 0 0 1 2-2h10M8 21h10a2 2 0 0 0 2-2V9M16 3l4 4-4 4M20 7H9" /></svg>
              Send to workbench
            </>
          )}
        </button>
      </CtaBar>
    </>
  );

  const sentScreen = deal && (
    <>
      <StatusBar />
      <div className="flex-1 flex flex-col items-center justify-center px-8 text-center">
        <div className="w-16 h-16 rounded-full bg-tint-success-2 flex items-center justify-center text-status-green">
          <svg aria-hidden="true" width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round"><path d="m5 12 5 5 9-10" /></svg>
        </div>
        <div className="mt-5 text-[21px] font-bold tracking-[-0.5px]">Sent to workbench</div>
        <div className="mt-1.5 text-[13px] text-ink-2 leading-[1.5]">
          {deal.name} — {value != null ? formatMoneyFull(value) : '—'} reconciled, {rated} of {rooms.length} areas rated, {photoTotal} photos.
        </div>
        <Link
          to={`/deal/${dealId}/workbench`}
          className={`mt-7 w-full flex items-center justify-center gap-2 h-[52px] rounded-[15px] bg-brand-700 text-white text-[15px] font-semibold ${PRESS}`}
        >
          Open valuation workbench {ARROW}
        </Link>
        <button onClick={() => setScreen('appraisals')} className={`mt-2.5 w-full h-[48px] rounded-[15px] text-[14px] font-semibold text-ink-2 hover:bg-sunken ${PRESS}`}>
          Back to appraisals
        </button>
      </div>
      <div className="flex-none">
        <HomeBar />
      </div>
    </>
  );

  const draftRecovery = deal && hydratedFor === dealId && screen !== 'appraisals' ? (
    <div className="px-4 py-2 text-xs bg-surface border-b border-line" role={draftStorageError ? 'alert' : 'status'}>
      {recoverable ? <>
        <p>A device draft is available. Restore it before editing, or keep the saved project version. Nothing is sent automatically.</p>
        <div className="flex flex-wrap gap-2 mt-2">
          <Button size="sm" onClick={() => {
            setRooms(recoverable.rooms); setWeights(recoverable.weights); setValue(recoverable.value);
            setHeld(recoverable.held ? new Date(recoverable.held) : null);
            setRecoverable(null);
            setDraftNotice('Device draft restored. Save to the project to share it; newer office changes will be checked.');
          }}>Restore device draft</Button>
          <Button size="sm" variant="secondary" onClick={() => {
            if (!confirm('Discard this device draft and keep the saved project version?')) return;
            try { localStorage.removeItem(draftKey); setRecoverable(null); setDraftNotice(null); }
            catch { setDraftStorageError(true); setDraftNotice('Device draft could not be removed.'); }
          }}>Discard device draft</Button>
        </div>
        {draftStorageError && <p role="alert">{draftNotice}</p>}
      </> : draftNotice}
    </div>
  ) : null;

  const screens = dealsLoading && !deals.length ? (
    <div className="flex-1 flex items-center justify-center"><Spinner /></div>
  ) : requestedDeal && !deal && screen !== 'appraisals' ? (
    <div role="status" className="p-6 text-[13px]"><p>{dealsError ? 'The project could not be loaded.' : 'This project is unavailable in your workspace.'}</p><Button className="mt-3" onClick={() => { setSearchParams({}); setDealId(''); setScreen('appraisals'); }}>Choose a project</Button></div>
  ) : deal && hydratedFor !== dealId && !inspectionError && screen !== 'appraisals' ? (
    <div role="status" className="p-6 text-sm">Loading inspection and device draft…</div>
  ) : (
    <>
      {draftRecovery}
      {screen === 'appraisals' && appraisalsScreen}
      {!recoverable && screen === 'detail' && detailScreen}
      {!recoverable && screen === 'inspection' && inspectionScreen}
      {!recoverable && screen === 'comps' && compsScreen}
      {!recoverable && screen === 'valuation' && valuationScreen}
      {!recoverable && screen === 'sent' && sentScreen}
    </>
  );

  // On a real phone (or installed PWA) the field app runs full-bleed — the
  // actual mobile product, with safe-area padding. The desktop keeps the
  // presentation bezel for demos.
  if (isMobile) {
    return (
      <div
        className="fixed inset-0 bg-canvas flex flex-col overflow-hidden"
        style={{ paddingTop: 'env(safe-area-inset-top)', paddingBottom: 'env(safe-area-inset-bottom)' }}
      >
        {screens}
      </div>
    );
  }

  return (
    <div className="min-h-screen">
      <TopBar
        crumb="Field app"
        right={
          deal ? (
            <Button to={`/deal/${dealId}/workbench`} variant="secondary" size="sm">
              Open valuation workbench →
            </Button>
          ) : undefined
        }
      />
      <main className="flex flex-col items-center gap-4 py-10 px-6">
        {/* iOS device frame */}
        <div
          className="flex-none rounded-[54px] p-[11px]"
          style={{ background: fixed.deviceFrame, boxShadow: '0 32px 64px -22px rgba(20,30,25,0.5), 0 8px 22px rgba(0,0,0,0.16)' }}
        >
          <div className="relative w-[390px] h-[822px] rounded-[44px] overflow-hidden bg-canvas flex flex-col">
            {/* dynamic island */}
            <div className="absolute top-[11px] left-1/2 -translate-x-1/2 w-[118px] h-[34px] rounded-[20px] z-30" style={{ background: fixed.deviceNotch }} />
            {screens}
          </div>
        </div>
        <div className="label-mono text-ink-3 font-medium tracking-[1px]">Field companion — mobile web workspace</div>
      </main>
    </div>
  );
}
