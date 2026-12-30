import { expect, test, type Page } from '@playwright/test';

/**
 * What the field app may put in the valuer's own value box.
 *
 * The inspection's `reconciledValue` is the surveyor's opinion of Market Value:
 * saved on the record, sent to the workbench, and the workbench's reconciliation
 * is what reaches the Red Book. Whatever sits in that box when they press Send
 * is a professional opinion with their name on it.
 *
 * Measured in the browser on 30 December at 420px, `/field?dealId=…` on Kingsway
 * Retail Units — a seeded scheme with NO comparables — the valuation screen
 * opened holding £3,596,358, beside its own two statements that nothing
 * supported it:
 *
 *   RECONCILED VALUE   £3,596,358        No evidence confidence
 *   Report readiness   Comparables · 0   Reconciled value set ✓
 *
 * That figure is the deal's GDV — the gross development value of the COMPLETED
 * SCHEME — because the opening effect read
 * `indicated > 0 ? indicated : Math.round(deal?.gdv ?? 0)`. It is not a Market
 * Value of the property being inspected under any method, and the screen then
 * ticked "Reconciled value set" for a figure nobody set. Measured after the fix,
 * same deal: the box is empty and readiness falls from 50% to 25%, which is what
 * the record actually holds.
 *
 * `lib/field-valuation.test.ts` holds the decision at its boundaries, including
 * the structural half — `openingValue` is not given the deal, so there is no
 * second figure in scope to fall back to. What this adds is that the screen asks
 * it: a component that ignored the module and kept its own fallback passes every
 * unit test and fails here.
 */

async function signIn(page: Page) {
  await page.goto('/login');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByText('Deal tools')).toBeVisible();
}

const call = (page: Page, path: string, body: unknown) =>
  page.evaluate(
    ([p, b]) =>
      fetch(`/trpc/${p}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${localStorage.getItem('apex_token')}` },
        body: JSON.stringify({ json: b }),
      })
        .then((r) => r.json())
        .then((j) => ({ ok: !j.error, data: j.result?.data?.json ?? null, err: j.error?.json?.message ?? null })),
    [path, body] as const,
  );

/** enough of an appraisal to give the engine a net internal area */
const APPRAISAL_INPUT = {
  units: [{ label: '2-bed apartments', count: 8, area: 750, cap: 420 }],
  efficiency: 85,
  trades: [{ label: 'Superstructure', rate: 118 }],
  profFeePct: 11,
  contingencyPct: 5,
  otherCosts: [],
  finance: { ltcPct: 60, ratePct: 7.5, periodMonths: 18, salesMonths: 4, arrangementFeePct: 1.5, spendProfile: 'scurve' },
  site: { mode: 'residual', landFixed: 0, acqPct: 6.8 },
  disposal: { agentPct: 1.5, legalPct: 0.5 },
  targetProfitOnGdvPct: 20,
};

/** zero adjustments, so the supported rate is the base rate this spec can check */
const COMPS = [
  { address: '14 Evidence Row, Bournemouth', basePsf: 400 },
  { address: '22 Evidence Row, Bournemouth', basePsf: 430 },
  { address: '31 Evidence Row, Bournemouth', basePsf: 460 },
];

/** rate every area, which is what unlocks the valuation screen */
async function reachValuation(page: Page) {
  for (let i = 0; i < 24; i++) {
    const condition = page.getByRole('button', { name: 'Condition 3', exact: true });
    if (!(await condition.count())) break;
    await condition.first().click();
    const next = page.getByRole('button', { name: /^Next area/ });
    if (!(await next.count())) break;
    await next.first().click();
  }
  await page.getByRole('button', { name: /valuation/i }).first().click();
  await expect(page.getByLabel('Reconciled value')).toBeVisible();
}

test('the field app offers no value the evidence has not produced', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);

  const name = `Field Valuation ${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const created = await call(page, 'deals.create', {
    name,
    address: '3 Evidence Row, Bournemouth',
    postcode: 'BH1 1AA',
    assetType: 'RESIDENTIAL',
    stage: 'APPRAISAL',
    // a headline GDV, which is exactly the figure the defect reached for
    gdv: 5_000_000,
  });
  expect(created, `could not create a deal: ${created.err}`).toMatchObject({ ok: true });
  const dealId = (created.data as { id: string }).id;

  const saved = await call(page, 'appraisal.save', { dealId, input: APPRAISAL_INPUT, label: 'Base' });
  expect(saved, `appraisal.save failed: ${saved.err}`).toMatchObject({ ok: true });

  // ---- no comparables: the box opens EMPTY and nothing claims it was set ----
  await page.goto(`/field?dealId=${dealId}`);
  await page.getByRole('button', { name: /Start inspection|Continue inspection/ }).first().click();
  await reachValuation(page);

  const box = page.getByLabel('Reconciled value');
  expect(
    await box.inputValue(),
    'the value box opened holding a figure on a deal with no comparable evidence',
  ).toBe('');

  const body = await page.locator('body').innerText();
  expect(body, 'the screen should say there is no evidence to grade').toMatch(/No evidence confidence/i);
  expect(body, 'the comparables count should be zero on this deal').toMatch(/Comparables\s*·\s*0/);
  /**
   * The specific fabrication this replaced: the deal's own GDV. Read off the
   * engine rather than trusted from the create, since `syncDealHeadline` rewrites
   * the headline from the appraisal the moment one is saved.
   */
  const current = await call(page, 'appraisal.getCurrent', dealId);
  const gdv = (current.data as { result?: { gdv: number } } | null)?.result?.gdv ?? 0;
  expect(gdv, 'no current appraisal on this deal').toBeGreaterThan(0);
  for (const shape of [Math.round(gdv).toLocaleString('en-GB'), '5,000,000']) {
    expect(body, `the gross development value (${shape}) is still offered as a Market Value`).not.toContain(shape);
  }

  // ---- with comparables: the box opens on the figure they support, and says so ----
  for (const comp of COMPS) {
    const res = await call(page, 'comparables.upsert', { dealId, ...comp });
    expect(res, `comparables.upsert failed: ${res.err}`).toMatchObject({ ok: true });
  }
  await page.goto(`/field?dealId=${dealId}`);
  await page.getByRole('button', { name: /Start inspection|Continue inspection/ }).first().click();
  await reachValuation(page);

  /**
   * Wait for the screen to KNOW it has evidence before reading the box. The
   * first version read the input the moment the screen appeared and passed
   * locally and failed in CI, where `comparables.list` had not resolved yet —
   * the opening figure cannot exist before the rate it is computed from does,
   * so waiting for the evidence is part of stating the claim rather than a
   * weakening of it. The confidence chip is the screen's own report of that:
   * it reads "No evidence" until the summary arrives.
   */
  await expect(page.getByText(/No evidence confidence/i), 'the screen never saw the comparables').toHaveCount(0);
  await expect
    .poll(async () => (await box.inputValue()).replace(/[^0-9]/g, ''), {
      message: 'the box offered nothing although the evidence supports a figure',
    })
    .not.toBe('');
  const offered = (await box.inputValue()).replace(/[^0-9]/g, '');
  /**
   * The supported rate across the net internal area — the comparable method, as
   * the engine derives it from this deal's own evidence. Within a pound of the
   * engine's own figures rather than a number typed here.
   */
  const nia = (current.data as { result: { nia: number } }).result.nia;
  const comps = await page.evaluate(
    (id) =>
      fetch(`/trpc/comparables.list?input=${encodeURIComponent(JSON.stringify({ json: id }))}`, {
        headers: { authorization: `Bearer ${localStorage.getItem('apex_token')}` },
      })
        .then((r) => r.json())
        .then((j) => j.result?.data?.json?.summary?.supportedPsf as number),
    dealId,
  );
  expect(comps, 'the API reports no supported rate').toBeGreaterThan(0);
  expect(Number(offered), 'the offered figure is not the supported rate across the area').toBeCloseTo(
    Math.round(comps * nia),
    -0.5,
  );

  expect(
    await page.locator('body').innerText(),
    'a figure the valuer did not type must say what it is',
  ).toMatch(/supported rate across the net internal area/i);
});
