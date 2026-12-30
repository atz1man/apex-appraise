import { expect, test, type Page } from '@playwright/test';

/**
 * A claim about the firm, printed on documents that go to a lender.
 *
 * Measured on the demo workspace: "RICS Regulated" appeared on the Red Book
 * cover, again as a seal beside the valuer's signature, and on the terms of
 * engagement the client signs — as a literal in two components, for every firm
 * on the platform. `Organisation` held no field that could ever have made it
 * true, so the mark said exactly the same thing about a regulated firm and an
 * unregulated one.
 *
 * The Red Book already had to be cured of this one level down, where the
 * valuer's name and RICS registration number were hardcoded and "belong to a
 * real registered valuer who has never seen the property". There the claim was
 * about a person; here it is about the firm.
 *
 * Driven in both states rather than read: a component that ignored the declared
 * number and hardcoded the mark passes any test that only ever sees one of them.
 */

const signIn = async (page: Page) => {
  await page.goto('/login');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByText('Deal tools')).toBeVisible();
};

const mutate = (page: Page, path: string, json: unknown) =>
  page.evaluate(
    ([p, body]) =>
      fetch(`/trpc/${p}`, {
        method: 'POST',
        headers: { authorization: `Bearer ${localStorage.getItem('apex_token')}`, 'content-type': 'application/json' },
        body: JSON.stringify({ json: body }),
      })
        .then((r) => r.json())
        .then((j) => ({ ok: !j.error, data: j.result?.data?.json ?? null, err: j.error?.json?.message ?? null })),
    [path, json] as const,
  );

const MARK = /RICS\s*Regulated/i;
const NUMBER = '907731';

test('the RICS mark appears only where the firm has declared its number', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);

  const created = await mutate(page, 'deals.create', {
    name: `Regulation Check ${Date.now()}`,
    address: '1 Register Row, Bournemouth',
    assetType: 'RESIDENTIAL',
    stage: 'APPRAISAL',
  });
  expect(created, `could not create a deal: ${created.err}`).toMatchObject({ ok: true });
  const id = (created.data as { id: string }).id;
  const saved = await mutate(page, 'appraisal.save', {
    dealId: id,
    input: {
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
    },
    label: 'Base',
  });
  expect(saved, `appraisal.save failed: ${saved.err}`).toMatchObject({ ok: true });

  const documents = async () => {
    await page.goto(`/deal/${id}/redbook`);
    await page.waitForSelector('.a4-page', { timeout: 20_000 });
    const report = await page.locator('body').innerText();
    await page.goto(`/deal/${id}/engagement/document`);
    await page.waitForSelector('.a4-page', { timeout: 20_000 });
    return { report, terms: await page.locator('body').innerText() };
  };

  /** put the workspace back however this test ends — the demo firm is shared */
  const restore = async (value: string) => {
    const res = await mutate(page, 'org.update', { ricsFirmNumber: value });
    expect(res, `org.update failed: ${res.err}`).toMatchObject({ ok: true });
  };

  const before = ((await mutate(page, 'org.update', {})).data as { ricsFirmNumber?: string })?.ricsFirmNumber ?? '';

  try {
    // ---- nothing declared: no mark anywhere ----
    await restore('');
    const bare = await documents();
    expect(bare.report, 'the report claimed RICS regulation the firm has not declared').not.toMatch(MARK);
    expect(bare.terms, 'the terms claimed RICS regulation the firm has not declared').not.toMatch(MARK);

    // ---- declared: the mark appears, and carries the number a reader can check ----
    await restore(NUMBER);
    const marked = await documents();
    expect(marked.report, 'the mark went missing once the firm declared its number').toMatch(MARK);
    expect(marked.report, 'the mark named no number, so nobody can check it').toContain(NUMBER);
    expect(marked.terms).toMatch(MARK);
    expect(marked.terms).toContain(NUMBER);
  } finally {
    await restore(before);
  }
});


/**
 * The Red Book may weight its approaches, and may conclude on a figure that is
 * not their blend — but it must not say it blended them when it did not.
 *
 * Section 3 shows three approaches, each with a "Weight N%". Those weights are
 * deliberate: they follow the scheme rather than sitting at a fixed 70/20/10,
 * and `screens.spec.ts` holds them to it. They express EMPHASIS, which is what
 * the prose above them says — primary reliance on the comparable method, the
 * others "prepared as cross-checks and afforded limited weight".
 *
 * The conclusion beneath was headed "Reconciled Market Value", which claims a
 * different thing: an arithmetic. Measured on the seeded scheme:
 *
 *   Comparable  £14,925,000 × 70%  = 10,447,500
 *   DRC         £10,847,000 × 20%  =  2,169,400
 *   Investment  £13,975,000 × 10%  =  1,397,500
 *                                    ——————————
 *                                     14,014,400   against a stated 14,925,000
 *
 * £910,600 apart, under a valuer's signature. The Market Value is
 * `reportedMarketValue(R.gdv)` — the derivation `one-engine-sweep` owns — so
 * the value is right and the word was wrong.
 *
 * Stated as the general property, so either half can move: weight them how you
 * like, conclude where you like, but if the page calls the conclusion a
 * reconciliation then the weights have to produce it.
 */
test('the Red Book does not call its conclusion a reconciliation unless the weights produce it', async ({ page }) => {
  test.setTimeout(60_000);
  await signIn(page);
  const id = await page.evaluate(async () => {
    const r = await fetch('/trpc/deals.list', { headers: { authorization: `Bearer ${localStorage.getItem('apex_token')}` } });
    const j = await r.json();
    return j.result.data.json.deals.find((d: { name: string }) => d.name.startsWith('Harbour')).id as string;
  });
  await page.goto(`/deal/${id}/redbook`);
  await expect(page.locator('.a4-page').first()).toBeVisible();

  const methodology = page.locator('.a4-page').filter({ hasText: 'Valuation methodology' });
  const text = await methodology.innerText();

  /**
   * Read the approach CARDS, not a regex across the page.
   *
   * The first version of this matched "£value, one line, Weight N%", and a
   * mutation printing the weight one line further down walked straight past it
   * — the check reporting success for a question it had stopped asking. Same
   * lesson as the residual table in `report-figures.spec.ts`.
   */
  /**
   * The cards are read by their testid and parsed from their own text, rather
   * than selected per name. A `filter({ hasText: /^Comparable\\b/ })` looks right
   * and silently loses the card that matters: Playwright filters on
   * textContent, where "Comparable" runs straight into "Not applied" with no
   * separator, and `\\b` needs a word boundary that two words joined do not give
   * — so the unapplied cards went missing and the count read as an absence.
   */
  const cards = await methodology.getByTestId('approach-card').evaluateAll((els) =>
    els.map((el) => (el as HTMLElement).innerText),
  );
  const approaches: Array<{ value: number; weight: number }> = [];
  let notApplied = 0;
  for (const t of cards) {
    if (!/^(Comparable|DRC|Investment)\b/.test(t)) continue;
    if (/Not applied/.test(t)) {
      notApplied += 1;
      continue;
    }
    const w = /Weight\s*(\d+)\s*%/.exec(t);
    const v = /£([\d,]+)/.exec(t);
    if (w && v) approaches.push({ value: Number(v[1]!.replace(/,/g, '')), weight: Number(w[1]) });
  }

  /**
   * Teeth now, not only under a future change. This read `toHaveLength(3)`, on
   * the grounds that "the panel is still three weighted approaches" — and since
   * `appliedWeights` landed it is three CARDS, of which only the approaches that
   * were applied carry a weight, so on this deal it is two weighted and one
   * reading "Not applied" (the investment method, there being no rent roll). The
   * comment credited screens.spec.ts with pinning the count, and I wrote in the
   * commit and in CLAUDE.md that it pins no such thing. IT DOES — "the approaches
   * panel weights the investment method by how income-led the scheme is", which
   * read every "Weight N%" on the page in order and indexed position 2. I had
   * grepped that file with a `head -10` and reported the absence of what the
   * truncation hid, then shipped it; CI failed on it twenty minutes later. The
   * original comment was right and the correction was the error.
   * What the count is FOR is that a card silently vanishing must not read as an
   * honest absence, so all three are still accounted for and at least one must
   * carry a weight, or the blend below is computed over nothing.
   */
  expect(approaches.length + notApplied, 'a Red Book approach card has gone missing').toBe(3);
  expect(approaches.length, 'no approach on the page carries a weight').toBeGreaterThan(0);
  expect(approaches.reduce((a, x) => a + x.weight, 0), 'the weights total 100%').toBe(100);

  const stated = /market value\s*\n\s*£([\d,]+)/i.exec(text);
  expect(stated, 'the Red Book states a Market Value').not.toBeNull();
  const mv = Number(stated![1]!.replace(/,/g, ''));

  /** does the page claim the conclusion IS the blend? */
  const claimsABlend = /reconcil|weighted average|blend/i.test(text);
  if (!claimsABlend) return;

  const blend = approaches.reduce((a, x) => a + (x.value * x.weight) / 100, 0);
  expect(
    Math.abs(blend - mv),
    `the page calls its conclusion a reconciliation, but the weights give £${Math.round(blend).toLocaleString('en-GB')} against a stated £${mv.toLocaleString('en-GB')}`,
  ).toBeLessThanOrEqual(1000); // the statement is rounded to the nearest £1,000
});
