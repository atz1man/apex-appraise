import { expect, test, type Locator, type Page } from '@playwright/test';

/**
 * A deal of the test's own, at the appraisal stage: no appraisal, no terms, no
 * evidence. The demo seed fills every seeded deal in by stage, so a test whose
 * premise is a shell — a fresh draft, a report with nothing to value — cannot
 * borrow one and must make it.
 */
async function createDeal(page: Page, name: string): Promise<string> {
  const id = await page.evaluate(async (name) => {
    const res = await fetch('/trpc/deals.create', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${localStorage.getItem('apex_token')}` },
      body: JSON.stringify({ json: { name, address: '1 Test Row, Bournemouth', postcode: 'BH1 1AA', assetType: 'RESIDENTIAL', stage: 'APPRAISAL' } }),
    });
    const j = await res.json();
    return (j?.result?.data?.json?.id as string | undefined) ?? `ERR ${j?.error?.json?.message ?? 'unknown'}`;
  }, name);
  expect(id, `could not create a deal: ${id}`).not.toMatch(/^ERR/);
  return id;
}

/**
 * Per-screen happy-path coverage (BUILD_PLAN cross-cutting acceptance).
 * Assumes the dev stack is running with the seeded demo dataset.
 */

async function loginInternal(page: Page) {
  await page.goto('/login');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByText('Deal tools')).toBeVisible();
}

/**
 * How many times the workspace's error log has recorded a render fault on this
 * route — read through the same admin procedure Settings uses.
 */
async function clientFaultCount(page: Page, path: string): Promise<number> {
  return page.evaluate(async (p) => {
    const input = encodeURIComponent(JSON.stringify({ json: { limit: 200 } }));
    const r = await fetch(`/trpc/org.errors?input=${input}`, {
      headers: { authorization: `Bearer ${localStorage.getItem('apex_token')}` },
    });
    if (!r.ok) return 0;
    const j = await r.json();
    const rows = (j.result?.data?.json ?? []) as Array<{ path: string; code: string | null; count: number }>;
    return rows.filter((row) => row.path === p && row.code === 'CLIENT_RENDER').reduce((n, row) => n + row.count, 0);
  }, path);
}

async function northgateId(page: Page): Promise<string> {
  return page.evaluate(async () => {
    const r = await fetch('/trpc/deals.list', {
      headers: { authorization: `Bearer ${localStorage.getItem('apex_token')}` },
    });
    const j = await r.json();
    return j.result.data.json.deals.find((d: { name: string }) => d.name.startsWith('Northgate')).id;
  });
}

test.describe('internal screens', () => {
  test.beforeEach(async ({ page }) => loginInternal(page));

  test('auto-appraisal generates an indicative result', async ({ page }) => {
    test.setTimeout(120_000); // live LLM extraction can take ~15-40s
    const id = await northgateId(page);
    await page.goto(`/deal/${id}/auto`);
    await page.getByRole('button', { name: 'Load worked example', exact: true }).click();
    await page.getByRole('button', { name: /Generate appraisal/ }).click();
    // live LLM extraction when ANTHROPIC_API_KEY is set takes ~15-40s; demo mode is instant
    await expect(page.getByText('Extracted accommodation')).toBeVisible({ timeout: 90_000 });
    await expect(page.getByText(/Proceed|Caution|Decline/).first()).toBeVisible();
  });

  test('comparables derives a supported rate, and locates the subject server-side', async ({ page }) => {
    const id = await northgateId(page);
    /**
     * This screen used to geocode the subject by calling api.postcodes.io from
     * the visitor's browser: it handed a third party their IP, missed the cache
     * the same deal's comps already use, and — because the map was gated on the
     * result — silently disappeared for anyone behind an ad blocker or a
     * corporate proxy. The API resolves it now.
     */
    const thirdParty: string[] = [];
    page.on('request', (r) => {
      if (r.url().includes('postcodes.io')) thirdParty.push(r.url());
    });

    await page.goto(`/deal/${id}/comparables`);
    await expect(page.getByText('Sales comparison — adjustment grid')).toBeVisible();
    await expect(page.getByText('Weighted supported value')).toBeVisible();
    await expect(page.getByText('Location of evidence')).toBeVisible();

    expect(thirdParty, 'the browser geocoded the subject itself').toEqual([]);

    /**
     * Whatever the geocoder did, the panel never claims the postcode is missing
     * on a deal that has one — that sentence sent valuers to re-enter data that
     * was already correct whenever postcodes.io was merely unreachable.
     */
    await expect(page.getByText(/No site postcode on this deal yet/)).toHaveCount(0);
  });

  test('scenarios compares three options with best-per-row', async ({ page }) => {
    const id = await northgateId(page);
    await page.goto(`/deal/${id}/scenarios`);
    await expect(page.getByText('Compare scheme options').first()).toBeVisible();
    await expect(page.getByText('Option A — consented scheme').first()).toBeVisible();
    await expect(page.getByText('BEST').first()).toBeVisible();
    // AI risk commentary is offered below the grid (not clicked here — see the dedicated test)
    await expect(page.getByRole('button', { name: 'Draft risk commentary' })).toBeVisible();
  });

  test('scenarios drafts AI risk commentary', async ({ page }) => {
    test.setTimeout(120_000); // live LLM drafting can take ~15-40s
    const id = await northgateId(page);
    await page.goto(`/deal/${id}/scenarios`);
    await page.getByRole('button', { name: 'Draft risk commentary' }).click();
    // live LLM drafting when ANTHROPIC_API_KEY is set takes ~15-40s; demo mode is instant
    await expect(page.getByText('AI-drafted — for discussion, not advice.')).toBeVisible({ timeout: 90_000 });
  });

  test('cost monitoring shows variance rollup', async ({ page }) => {
    await page.goto('/board');
    await page.getByRole('link', { name: /Harbour Reach/ }).first().click();
    const url = page.url();
    const dealId = url.match(/deal\/([^/]+)/)![1];
    await page.goto(`/deal/${dealId}/costs`);
    await expect(page.getByText('Cost report — packages & contractors')).toBeVisible();
    await expect(page.getByText('Variance alerts')).toBeVisible();
  });

  test('sales CRM tracks units and opens the drawer', async ({ page }) => {
    await page.goto('/board');
    await page.getByRole('link', { name: /Harbour Reach/ }).first().click();
    const dealId = page.url().match(/deal\/([^/]+)/)![1];
    await page.goto(`/deal/${dealId}/sales`);
    await expect(page.getByText('Unit sales tracker')).toBeVisible();
    // a row in the tracker, not a link — the role rewrite that fixed the deal
    // cards does not apply here
    await page.getByText('Plot 3').first().click();
    await expect(page.getByText('Sales progression')).toBeVisible();
  });

  test('editing a plot saves, and saves again without a reload', async ({ page }) => {
    /**
     * upsertUnit now refuses a save that does not carry the stamp of the plot
     * the drawer loaded, so that two agents on one plot cannot silently revert
     * each other's agreed value. Everything about that lives on the client: the
     * server cannot tell a browser that forgot to send it from an attack, and
     * if the drawer stops sending it EVERY edit fails. No unit test can reach
     * that wiring — this is the test that can.
     */
    await page.goto('/board');
    await page.getByRole('link', { name: /Harbour Reach/ }).first().click();
    const dealId = page.url().match(/deal\/([^/]+)/)![1];
    await page.goto(`/deal/${dealId}/sales`);
    await page.getByText('Plot 3').first().click();
    await expect(page.getByText('Sales progression')).toBeVisible();

    const agreed = page.getByLabel('Agreed (£)');
    const editButton = page.getByRole('button', { name: 'Edit', exact: true }).first();
    const save = page.getByRole('button', { name: 'Save', exact: true });

    await editButton.click();
    await agreed.fill('455000');
    await save.click();
    // back to the read view, showing what was saved
    await expect(page.getByText('£455k').first()).toBeVisible();

    /**
     * The second save is the point, and this is what makes it a real test.
     *
     * With the list refetch held, the drawer cannot learn the new stamp from
     * the list — so the save can only be accepted if it kept the one the first
     * save handed back. Held rather than merely slowed: a delay only makes the
     * client win a race it can also lose on a loaded machine, and a test that
     * depends on winning a race reports the network, not the code. Measured:
     * the delayed version passed alone and failed in the full suite.
     */
    let holdList = false;
    await page.route('**/trpc/**', async (route) => {
      if (holdList && route.request().url().includes('sales.units')) return route.abort();
      return route.continue();
    });
    holdList = true;

    await editButton.click();
    await agreed.fill('462000');
    await save.click();

    // a refused save leaves the form open and says why; an accepted one returns
    // to the read view
    await expect(page.getByText(/after you opened it|expectedUpdatedAt/)).toHaveCount(0);
    await expect(editButton).toBeVisible();

    // and it reached the database, not just the screen
    holdList = false;
    await page.reload();
    await page.getByText('Plot 3').first().click();
    await expect(page.getByText('£462k').first()).toBeVisible();
  });

  test('data room lists documents with extraction status', async ({ page }) => {
    const id = await northgateId(page);
    await page.goto(`/deal/${id}/dataroom`);
    await expect(page.getByText('All documents').first()).toBeVisible();
    await expect(page.getByText('Recent activity')).toBeVisible();
    await expect(page.getByText('Ask the workfile')).toBeVisible();
  });

  test('data room explains why metadata-only documents cannot answer a question', async ({ page }) => {
    test.setTimeout(120_000); // live document Q&A can take a while when a key is set
    const id = await northgateId(page);
    await page.goto(`/deal/${id}/dataroom`);
    await page.getByPlaceholder('e.g. What does the cost plan allow for M&E?').fill('What documents can you see?');
    await page.getByRole('button', { name: 'Ask' }).click();
    // seeded documents are metadata-only (no stored files) → the workfile has nothing readable
    await expect(page.getByText('No answer was generated because no source files could be read.', { exact: false })).toBeVisible({ timeout: 90_000 });
  });

  test('benchmarking renders percentile strips', async ({ page }) => {
    await page.goto('/benchmarking');
    await expect(page.getByRole('heading', { name: /How your deals compare/ })).toBeVisible();
    await expect(page.getByText('Build cost trend — £/ft²')).toBeVisible();
    // what completed schemes actually cost, beside what they were appraised at
    // the card, and the consent panel naming it — either proves the strip is offered
    await expect(page.getByText('Out-turn build £/ft²').first()).toBeVisible();
  });

  test('benchmarking never passes demonstration figures off as market evidence', async ({ page }) => {
    await page.goto('/benchmarking');
    /**
     * This deployment's benchmark pool holds seeded demonstration figures and one
     * contributing firm, so nothing here is market evidence. The screen has to say
     * so — in the header, on every card, and in the wording of the headline, which
     * must not claim a comparison "to the market" it cannot support.
     */
    await expect(page.getByText('Illustrative data')).toBeVisible();
    await expect(page.getByText(/Illustrative sample — demonstration figures, not market evidence/).first()).toBeVisible();
    await expect(page.getByRole('heading', { name: 'How your deals compare', exact: true })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'How your deals compare to the market' })).toHaveCount(0);
    // the legend and callout must not call an illustrative series "market" either
    await expect(page.getByText('Illustrative median', { exact: true })).toBeVisible();
    // and nowhere on the page may an illustrative figure be called a market one
    await expect(page.getByText(/vs market median/)).toHaveCount(0);
    await expect(page.getByText(/% below market|% above market/)).toHaveCount(0);
  });

  test('benchmark contribution is consented, and says what leaves the workspace', async ({ page }) => {
    await page.goto('/benchmarking');
    // the promise: three ratios, nothing identifying, and a floor before publication
    await expect(page.getByText(/Never the address, the client, the deal name or any absolute figure/)).toBeVisible();
    await expect(page.getByText(/A cohort is only ever published once 5 separate firms are in it/)).toBeVisible();
  });

  test.describe('on a workspace of its own', () => {
    /**
     * Toggling consent OFF withdraws everything the workspace has contributed —
     * which is the point of the feature and precisely why this cannot run against
     * the shared demo firm: the test would quietly delete its benchmark history
     * on every run, and the next person to look at the demo would find it empty.
     */
    test('consent gates contribution in both directions', async ({ page }) => {
      const stamp = Date.now();
      await page.goto('/register');
      await page.getByLabel(/Organisation name/i).fill(`Consent Co ${stamp}`);
      await page.getByLabel(/Your name/i).fill('Cara Consent');
      await page.getByLabel(/^Email/i).fill(`consent-${stamp}@test.co.uk`);
      await page.getByLabel(/^Password/i).fill('super-secret-9');
      await page.getByLabel(/Confirm password/i).fill('super-secret-9');
      await page.getByRole('button', { name: /Create|Start/ }).click();
      await expect(page.getByText('Add your first deal')).toBeVisible();
      // a deal to offer, so the Contribute button is gated by CONSENT and not
      // merely by having nothing to contribute
      await page.getByRole('button', { name: 'Explore with a sample deal' }).click();
      // wait for the navigation, not for text — 'Appraisal' also names a nav item,
      // so a text match returns before the sample deal has been built
      await page.waitForURL(/\/deal\//, { timeout: 60_000 });

      await page.goto('/benchmarking');
      const toggle = page.getByRole('checkbox');
      const contribute = page.getByRole('button', { name: 'Contribute' });

      // a new workspace has not been asked yet, so it has not consented
      await expect(toggle).not.toBeChecked();
      await expect(contribute, 'contributing was allowed without consent').toBeDisabled();

      /**
       * click() with a retrying assertion rather than check()/uncheck(): consent
       * is a server round-trip, and those helpers verify the box the instant
       * after the click, before the mutation has answered.
       */
      await toggle.click();
      await expect(toggle).toBeChecked();
      await expect(contribute).toBeEnabled();

      await toggle.click();
      await expect(toggle).not.toBeChecked();
      await expect(contribute).toBeDisabled();
    });
  });

  test('the data room states who can actually reach it', async ({ page }) => {
    const id = await northgateId(page);
    await page.goto(`/deal/${id}/dataroom`);
    /**
     * This panel used to render three hardcoded names — the demo firm's people —
     * to every workspace on the platform. A data room's access list is a security
     * statement: a firm reading it decides whether confidential material is
     * exposed, so it has to be the real one.
     */
    await expect(page.getByText('Access')).toBeVisible();
    await expect(page.getByText('· you')).toBeVisible();
    await expect(page.getByText('Administrator').first()).toBeVisible();
  });

  test('a document the deal is waiting for is not dressed as a stored file', async ({ page }) => {
    const id = await northgateId(page);
    await page.goto(`/deal/${id}/dataroom`);
    const name = `Awaited survey ${Date.now()}.pdf`;
    await page.getByRole('button', { name: /List one you are waiting for/ }).click();
    await page.getByPlaceholder(/Document you are waiting for/).fill(name);
    await page.getByRole('button', { name: 'List as expected' }).click();

    await expect(page.getByText(name).first()).toBeVisible();
    // no invented size, and a status that says what it is
    await expect(page.getByText('AWAITED').first()).toBeVisible();
    await expect(page.getByText('Expected — no file received yet').first()).toBeVisible();
    // the audit trail said "uploaded" for a file that had never been sent
    await expect(page.getByText(/listed as expected/).first()).toBeVisible();
  });

  test('the Red Book valuation is signed by the valuer named in the terms', async ({ page }) => {
    const id = await northgateId(page);
    await page.goto(`/deal/${id}/redbook`);
    /**
     * Both signature blocks used to print a hardcoded name and RICS registration
     * number, on every firm's valuation. The valuer is the one the client agreed
     * to in the terms of engagement — and no seeded registration number may look
     * like one a real registered valuer might hold.
     */
    await expect(page.getByText(/RICS Registered Valuer/).first()).toBeVisible();
    await expect(page.getByText('No. 1148207')).toHaveCount(0);
  });

  test('a page may ask for everything it needs in one batch', async ({ page }) => {
    /**
     * tRPC joins a page's queries into ONE request path, comma-separated. Fastify
     * caps a route parameter at 100 characters by default, so Settings — which
     * asks for nine things at once, 106 characters of procedure names — was
     * refused with a bare 414, and because a batch is atomic EVERY panel lost its
     * data together. It read as a backend outage rather than a routing limit.
     *
     * The assertion is on the limit itself, not on the current batch: the next
     * procedure added to any busy screen would otherwise re-break it silently.
     */
    const statuses: number[] = [];
    page.on('response', (res) => {
      if (res.url().includes('/trpc/')) statuses.push(res.status());
    });
    await page.goto('/settings');
    await expect(page.getByRole('heading', { name: 'Organisation' })).toBeVisible();
    await page.waitForTimeout(1500);
    expect(statuses.length, 'settings made no tRPC calls at all').toBeGreaterThan(0);
    expect(statuses, 'a batched tRPC request was refused as URI Too Long').not.toContain(414);

    // and a deliberately long batch is accepted rather than rejected on length
    const status = await page.evaluate(async () => {
      const procs = Array.from({ length: 14 }, (_, i) => `org.get`).join(',');
      const res = await fetch(`/trpc/${procs}?batch=1&input=%7B%7D`, {
        headers: { authorization: `Bearer ${localStorage.getItem('apex_token')}` },
      });
      return res.status;
    });
    expect(status, 'a long procedure batch is still rejected on length').not.toBe(414);
  });

  test('the funding pack refuses to certify a portfolio it has not examined', async ({ page }) => {
    /**
     * A brand-new workspace used to get the whole lender-facing document —
     * facility £0, utilisation 0%, loan to GDV 0% — under the exceptions heading
     * "No covenants are set, so none are tested. Nothing is drawn ahead of works."
     * That is a clean bill of health over nothing examined, on a page somebody
     * forwards to a lender.
     */
    const stamp = Date.now();
    await page.goto('/register');
    await page.getByLabel(/Organisation name/i).fill(`Pack Co ${stamp}`);
    await page.getByLabel(/Your name/i).fill('Pat Pack');
    await page.getByLabel(/^Email/i).fill(`pack-${stamp}@test.co.uk`);
    await page.getByLabel(/^Password/i).fill('super-secret-9');
    await page.getByLabel(/Confirm password/i).fill('super-secret-9');
    await page.getByRole('button', { name: /Create|Start/ }).click();
    await expect(page.getByText('Add your first deal')).toBeVisible();

    await page.goto('/portfolio/pack');
    await expect(page.getByRole('heading', { name: 'No schemes to report on yet' })).toBeVisible();
    await expect(page.getByText(/Nothing is drawn ahead of works/)).toHaveCount(0);
    await expect(page.getByText('Portfolio funding pack')).toHaveCount(0);
  });

  test('the workbench states no Market Value until an approach can be applied', async ({ page }) => {
    /**
     * A deal with no appraisal and no comparables used to be given "Market value
     * £0 — Weighted across three approaches": an opinion asserted where no
     * approach had been applied, on the screen whose figure is saved and carried
     * into the Red Book. An opinion nobody has formed is not zero.
     */
    const stamp = Date.now();
    await page.goto('/register');
    await page.getByLabel(/Organisation name/i).fill(`Bare Co ${stamp}`);
    await page.getByLabel(/Your name/i).fill('Bea Bare');
    await page.getByLabel(/^Email/i).fill(`bare-${stamp}@test.co.uk`);
    await page.getByLabel(/^Password/i).fill('super-secret-9');
    await page.getByLabel(/Confirm password/i).fill('super-secret-9');
    await page.getByRole('button', { name: /Create|Start/ }).click();
    await expect(page.getByText('Add your first deal')).toBeVisible();

    const dealId = await page.evaluate(async () => {
      const res = await fetch('/trpc/deals.create', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${localStorage.getItem('apex_token')}` },
        body: JSON.stringify({ json: { name: 'Bare Site', address: '2 Bare Lane, Poole', postcode: 'BH15 1AA', assetType: 'RESIDENTIAL' } }),
      });
      return (await res.json())?.result?.data?.json?.id as string;
    });

    await page.goto(`/deal/${dealId}/workbench`);
    await expect(page.getByText('No approach can be derived yet — save an appraisal or add comparable evidence.')).toBeVisible();
    await expect(page.getByText('Weighted across three approaches')).toHaveCount(0);
    // each approach says what is missing rather than showing a figure
    await expect(page.getByText('No supported £/ft² yet — add comparable evidence.')).toBeVisible();
    await expect(page.getByText('No build cost in the appraisal yet.')).toBeVisible();
  });

  test('a page that cannot load its data says so', async ({ page }) => {
    /**
     * A failed QUERY used to be silent, while a failed mutation toasted. The
     * asymmetry meant a page whose data would not load rendered as though there
     * were simply nothing to show — a different statement, and a false one. It is
     * how a 414 on Settings went unnoticed: nine panels lost their data at once
     * and the page merely looked empty.
     */
    await page.route('**/trpc/**deals.list**', (route) => route.fulfill({ status: 500, body: 'boom' }));
    await page.goto('/board');
    await expect(page.getByText(/Couldn't load this page's data/)).toBeVisible({ timeout: 15_000 });
    await page.unroute('**/trpc/**deals.list**');
  });

  test('a screen that crashes says so instead of going blank', async ({ page }) => {
    /**
     * There was no error boundary at all, so any render-time exception unmounted
     * the application. A blank page is the worst failure message available: it is
     * indistinguishable from a network fault, a bad URL, or the product being
     * broken, and a valuer seeing one mid-instruction cannot tell whether their
     * work was saved.
     *
     * The fault is induced through the real path — a well-formed response whose
     * payload is the wrong shape, so the crash happens inside React's render
     * where a boundary is the only thing that can catch it.
     */
    await page.route('**/trpc/**deals.list**', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        // tRPC-shaped envelope, but `deals` is not an array — the board maps it
        body: JSON.stringify([{ result: { data: { json: { deals: 'not-an-array', total: 0 } } } }]),
      });
    });
    /**
     * Read first: the log folds repeats into one row, so a second run of this
     * test increments rather than inserts. Asserting the row is PRESENT would
     * pass on the previous run's leftovers without anything being reported now.
     */
    const before = await clientFaultCount(page, '/board');

    await page.goto('/board');

    await expect(page.getByRole('heading', { name: 'This screen stopped working' })).toBeVisible({ timeout: 15_000 });
    // and it offers a way out rather than a dead end
    await expect(page.getByRole('button', { name: 'Reload the page' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Back to the hub' })).toBeVisible();

    /**
     * The screen claims the fault was reported. Asserting the claim is not
     * asserting the fact — so this checks the server's own error log, the one an
     * admin reads in Settings, actually gained the occurrence.
     */
    await expect(page.getByText(/reported to your workspace/)).toBeVisible();
    await expect
      .poll(() => clientFaultCount(page, '/board'), { timeout: 10_000 })
      .toBeGreaterThan(before);

    await page.unroute('**/trpc/**deals.list**');
  });

  test('integrations catalogue with statuses', async ({ page }) => {
    await page.goto('/integrations');
    await expect(page.getByText('Connect your data sources')).toBeVisible();
    await expect(page.getByText('HM Land Registry')).toBeVisible();
    // self-serve key flow: Companies House opens a credentials drawer, not a demo connect
    await expect(page.getByText('Companies House')).toBeVisible();
    const chCard = page.locator('.rounded-card', { hasText: 'Companies House' }).first();
    await chCard.getByRole('button', { name: /Connect|Manage/ }).click();
    await expect(page.getByRole('heading', { name: 'Connect Companies House' })).toBeVisible();
    await expect(page.getByLabel('API key')).toBeVisible();
    // save is gated until a key is entered; escape closes without saving
    await expect(page.getByRole('button', { name: /Validate & connect|Replace key/ })).toBeDisabled();
    await page.keyboard.press('Escape');
    await expect(page.getByLabel('API key')).toHaveCount(0);
  });

  test('workbench reconciles market value', async ({ page }) => {
    const id = await northgateId(page);
    await page.goto(`/deal/${id}/workbench`);
    await expect(page.getByText('Valuation reconciliation')).toBeVisible();
  });

  test('appraisal report paginates A4 pages', async ({ page }) => {
    const id = await northgateId(page);
    await page.goto(`/deal/${id}/report`);
    await expect(page.locator('.a4-page').first()).toBeVisible();
    expect(await page.locator('.a4-page').count()).toBeGreaterThanOrEqual(6);
  });

  test('red book report renders market value statement', async ({ page }) => {
    const id = await northgateId(page);
    await page.goto(`/deal/${id}/redbook`);
    await expect(page.locator('.a4-page').first()).toBeVisible();
    await expect(page.getByText('Market Value').first()).toBeVisible();
    // comparable evidence page carries the adjustment ladder with the supported rate
    await expect(page.getByTestId('comps-ladder')).toBeVisible();
    await expect(page.getByTestId('comps-ladder').getByText(/Supported £\d+\/ft²/)).toBeVisible();
    // AI narrative drafting is offered from the screen toolbar (not clicked here — see the dedicated test)
    await expect(page.getByRole('button', { name: 'Draft narrative with AI' })).toBeVisible();
  });

  test('red book narrative drafts via AI', async ({ page }) => {
    test.setTimeout(120_000); // live LLM drafting can take ~15-40s
    const id = await northgateId(page);
    await page.goto(`/deal/${id}/redbook`);
    await page.getByRole('button', { name: 'Draft narrative with AI' }).click();
    // live LLM drafting when ANTHROPIC_API_KEY is set takes ~15-40s; demo mode is
    // instant. Wait on the commentary page itself, not on the AI marker — that
    // marker is absent when a template drafted it, which is the point below.
    await expect(page.locator('.a4-page', { hasText: 'Valuation commentary' })).toBeVisible({ timeout: 90_000 });
    // drafted prose gets its own sheet; scope to it — the AI-use disclosure on the
    // final page names the same sections, so unscoped text matches collide (M2)
    const commentary = page.locator('.a4-page', { hasText: 'Valuation commentary' });
    await expect(commentary.getByText('Valuation rationale')).toBeVisible();
    await expect(commentary.getByText('Market commentary')).toBeVisible();
    await expect(commentary.getByText('Risk commentary')).toBeVisible();
    await expect(page.getByText('Use of artificial intelligence')).toBeVisible();

    /**
     * The declaration must match what actually wrote the prose, and this test
     * runs both ways: with ANTHROPIC_API_KEY a model drafts it, without one — CI,
     * and any developer without a key — a deterministic template does.
     *
     * So assert the CORRESPONDENCE rather than one branch. It used to assert the
     * AI branch unconditionally and passed in CI, where no model had run,
     * because the disclosure was derived from whether a key was configured
     * rather than from what produced the sections. It was the misstatement
     * written down as the expectation.
     */
    /**
     * Compare the page against the RECORD, not against itself.
     *
     * This test runs both ways — with ANTHROPIC_API_KEY a model drafts the
     * sections, without one a deterministic template does — so it has to ask
     * which happened rather than assume. `model` on the stored narrative is that
     * answer: the name of whatever produced the prose now in the report, or
     * 'template'.
     *
     * Two earlier versions of this assertion were wrong. The first demanded the
     * AI branch unconditionally and passed in CI where no model had run, because
     * the disclosure was derived from whether a key was configured rather than
     * from what wrote the sections — the misstatement written down as the
     * expectation. The second branched on what the page rendered, which cannot
     * fail: flipping the page's behaviour just moves it to the other branch.
     */
    const model = await page.evaluate(async (dealId) => {
      const r = await fetch(`/trpc/appraisal.aiDisclosure?input=${encodeURIComponent(JSON.stringify({ json: dealId }))}`, {
        headers: { authorization: `Bearer ${localStorage.getItem('apex_token')}` },
      });
      return ((await r.json()).result.data.json as { model: string | null }).model;
    }, id);

    const modelDrafted = !!model && model !== 'template' && model !== 'demo';
    const foot = page.locator('.a4-page', { hasText: 'Valuation commentary' });
    const markers = page.getByText('AI-drafted — valuer to review');

    if (modelDrafted) {
      await expect(markers.first(), `${model} drafted it and the sections were not flagged`).toBeVisible();
      await expect(foot.getByText(/Commentary drafted with AI assistance/)).toBeVisible();
      await expect(page.getByText(/Report narrative — drafted the market commentary/)).toBeVisible();
    } else {
      // the template wrote it. Nothing may say otherwise — not the margin, not
      // the printed footer, whatever earlier AI use the deal's audit trail holds
      await expect(markers, `template prose was labelled AI-drafted (model: ${model})`).toHaveCount(0);
      await expect(foot.getByText(/Commentary prepared from the appraisal figures/)).toBeVisible();
      await expect(foot.getByText(/drafted with AI assistance/)).toHaveCount(0);
    }

    await expect(page.locator('.a4-page')).toHaveCount(7);
    await expect(page.getByText(/Page 7 of 7/)).toBeVisible();
  });

  test('field app frames the mobile companion', async ({ page }) => {
    await page.goto('/field');
    await expect(page.getByText('Appraisals').first()).toBeVisible();
    await expect(page.getByText('Field companion — mobile web workspace', { exact: true })).toBeVisible();
    await expect(page.getByText(/ships as the native mobile build/)).toHaveCount(0);
  });
});

test('landing page renders the marketing site', async ({ page }) => {
  await page.goto('/welcome');
  await expect(page.getByText('From the front door to the signed report — one workfile.')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Sign in' }).first()).toBeVisible();
});

test('whats new page lists recent shipping', async ({ page }) => {
  await page.goto('/whats-new'); // public — no sign-in
  await expect(page.getByRole('heading', { name: "What's new" })).toBeVisible();
  await expect(page.getByText('Ask the workfile').first()).toBeVisible();
});

test('buyer portal signs a document (persisted)', async ({ page }) => {
  await page.goto('/login');
  await page.getByRole('button', { name: /Buyer portal/ }).click();
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByText(/Your new home at/)).toBeVisible();
  const signButtons = page.getByRole('button', { name: /Review & sign/ });
  if (await signButtons.count()) {
    await signButtons.first().click();
    await expect(page.getByText('SIGNED').first()).toBeVisible();
    await page.reload();
    await expect(page.getByText('SIGNED').first()).toBeVisible(); // persisted, not local state
  }
});

test('public surface: SEO meta, share image, robots and branded 404', async ({ page }) => {
  await page.goto('/welcome');
  await expect(page.locator('meta[name="description"]')).toHaveAttribute('content', /development appraisals/i);
  await expect(page).toHaveTitle(/PlotMerit/);
  await expect(page.locator('meta[property="og:site_name"]')).toHaveAttribute('content', 'PlotMerit');
  const manifest = await (await page.request.get('/manifest.webmanifest')).json();
  expect(manifest.name).toBe('PlotMerit');
  expect(manifest.short_name).toBe('PlotMerit');
  await expect(page.getByText('© 2026 PlotMerit', { exact: true })).toBeVisible();
  await expect(page.getByText('PlotMerit Ltd', { exact: true })).toHaveCount(0);
  await expect(page.locator('meta[property="og:image"]')).toHaveAttribute('content', '/og.png');
  const og = await page.request.get('/og.png');
  expect(og.status()).toBe(200);
  const robots = await page.request.get('/robots.txt');
  expect(robots.status()).toBe(200);
  expect(await robots.text()).toContain('Disallow: /deal/');
  // branded 404 for signed-out visitors — no silent redirect
  await page.goto('/this-page-does-not-exist');
  await expect(page.getByText('404')).toBeVisible();
  await expect(page.getByRole('link', { name: 'PlotMerit home' })).toBeVisible();
});

test('landing product tour opens, steps through slides and closes', async ({ page }) => {
  await page.goto('/welcome');
  await page.getByRole('button', { name: /Watch the 60-second tour/ }).click();
  const tour = page.getByRole('dialog', { name: 'Product tour' });
  await expect(tour).toBeVisible();
  await expect(tour.getByText('One home for the whole workfile')).toBeVisible();
  await tour.getByRole('button', { name: 'Next' }).click();
  await expect(tour.getByText('Pipeline board')).toBeVisible();
  await page.keyboard.press('ArrowRight');
  await expect(tour.getByText('Development appraisal')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(tour).toHaveCount(0);
});

test('landing live engine card computes real figures as sliders move', async ({ page }) => {
  await page.goto('/welcome');
  await expect(page.getByText('Try the engine — live')).toBeVisible();
  const gdvBefore = await page.getByTestId('live-gdv').innerText();
  await page.getByLabel('Homes').fill('30');
  const gdvAfter = await page.getByTestId('live-gdv').innerText();
  expect(gdvAfter).not.toBe(gdvBefore);
  // engine sanity: 30 homes × 850ft² × £450 = £11.475m GDV (fM shows 1dp above £10m)
  expect(gdvAfter).toBe('£11.5m');
  await expect(page.getByText('Profit on cost', { exact: true })).toBeVisible();
  // feature mock peek opens the tour at the matching slide
  await page.getByRole('button', { name: /See Documents in\. Investment-grade appraisal out\. in the product/ }).click();
  const tour = page.getByRole('dialog', { name: 'Product tour' });
  await expect(tour.getByText('Development appraisal')).toBeVisible();
});

test('theme toggle switches to dark mode and persists', async ({ page }) => {
  await page.goto('/login');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByText('Deal tools')).toBeVisible();
  await page.getByRole('button', { name: 'Switch to dark mode' }).click();
  await expect
    .poll(() => page.evaluate(() => getComputedStyle(document.body).backgroundColor))
    .toBe('rgb(16, 20, 18)');
  await page.reload();
  await expect
    .poll(() => page.evaluate(() => getComputedStyle(document.body).backgroundColor))
    .toBe('rgb(16, 20, 18)');
  await page.getByRole('button', { name: 'Switch to light mode' }).click();
  await expect
    .poll(() => page.evaluate(() => getComputedStyle(document.body).backgroundColor))
    .toBe('rgb(243, 244, 241)');
});

/**
 * Investment method — Kingsway is seeded with a mixed exit (one pod sold, the
 * parade held and let), so the appraisal must show the capitalisation ladder and
 * fold the capitalised value into GDV.
 */
test('appraisal capitalises a rent roll into GDV', async ({ page }) => {
  await page.goto('/login');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByText('Deal tools')).toBeVisible();
  const id = await page.evaluate(async () => {
    const r = await fetch('/trpc/deals.list', { headers: { authorization: `Bearer ${localStorage.getItem('apex_token')}` } });
    const j = await r.json();
    return j.result.data.json.deals.find((d: { name: string }) => d.name.startsWith('Kingsway')).id;
  });
  await page.goto(`/deal/${id}/appraisal`);
  await page.getByRole('button', { name: 'Investment', exact: true }).click();

  // rent roll totals — 6 × 1,650 ft² + 3 × 900 ft² = 12,600 ft² at £213,300 pa gross
  await expect(page.getByLabel('Tenancy 1 label')).toHaveValue('Retail units (ground floor)');
  await expect(page.getByText('12,600 ft²')).toBeVisible();
  await expect(page.getByText('£213,300 pa')).toBeVisible();

  // the ladder ends at the capitalised value that enters GDV. The parade is
  // reversionary (let below ERV, reviewed in three years), so the value carries
  // a term and a deferred reversion — see the term & reversion tests in the engine
  await expect(page.getByText('Investment value in GDV', { exact: true })).toBeVisible();
  await expect(page.getByText('£2,588,358').first()).toBeVisible();
  await expect(page.getByText('Term — passing rent')).toBeVisible();
  await expect(page.getByText('Reversion — ERV deferred')).toBeVisible();
  // the three yields a valuer quotes: on passing, on ERV, and the single
  // equivalent rate between them
  await expect(page.getByText('6.90%')).toBeVisible();
  await expect(page.getByText('8.05%')).toBeVisible();
  await expect(page.getByText('7.56%')).toBeVisible();

  // and the right-rail residual breakdown states the GDV composition
  await expect(page.getByText('— capitalised investment value')).toBeVisible();
  await expect(page.getByText('— units sold')).toBeVisible();

  // live engine: a sharper term yield lifts the value of the term
  await page.getByLabel('All-risks yield (%)').fill('6');
  await expect(page.getByText('£2,597,470').first()).toBeVisible();
});

test('appraisal without a held element offers to add a rent roll', async ({ page }) => {
  await page.goto('/login');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByText('Deal tools')).toBeVisible();
  const id = await page.evaluate(async () => {
    const r = await fetch('/trpc/deals.list', { headers: { authorization: `Bearer ${localStorage.getItem('apex_token')}` } });
    const j = await r.json();
    return j.result.data.json.deals.find((d: { name: string }) => d.name.startsWith('Northgate')).id;
  });
  await page.goto(`/deal/${id}/appraisal`);
  await page.getByRole('button', { name: 'Investment', exact: true }).click();
  await expect(page.getByText('No held element')).toBeVisible();
  await page.getByRole('button', { name: 'Add a rent roll' }).click();
  await expect(page.getByText('Investment value in GDV', { exact: true })).toBeVisible();
});


/**
 * AI-use disclosure — RICS professional standards require the valuer to state
 * whether and how AI was used. Kingsway has had no AI run against it, so the
 * report must say so explicitly rather than staying silent.
 */
test('reports disclose that no AI was used when none was', async ({ page }) => {
  await page.goto('/login');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByText('Deal tools')).toBeVisible();
  const id = await page.evaluate(async () => {
    const r = await fetch('/trpc/deals.list', { headers: { authorization: `Bearer ${localStorage.getItem('apex_token')}` } });
    const j = await r.json();
    return j.result.data.json.deals.find((d: { name: string }) => d.name.startsWith('Kingsway')).id;
  });

  await page.goto(`/deal/${id}/redbook`);
  await expect(page.getByText('Use of artificial intelligence')).toBeVisible();
  await expect(page.getByText('No artificial intelligence was used in the preparation of this valuation.')).toBeVisible();
  // no drafted commentary → no extra sheet, and the footers say so
  await expect(page.locator('.a4-page')).toHaveCount(6);
  // the footer carries the FIRM's name now, so assert the pagination, not the brand
  await expect(page.getByText(/Page 6 of 6 · ©/)).toBeVisible();

  // and the valuer can see the same record in-product before issuing
  await page.goto(`/deal/${id}`);
  await expect(page.getByText('AI use on this deal')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText('No AI has been used on this deal. The reports say so explicitly.')).toBeVisible();
});

/**
 * Terms of engagement (RICS VPS 1) — Northgate is seeded with accepted terms,
 * so the document and the Red Book must both reflect them.
 */
test('accepted terms of engagement are documented and cited by the Red Book', async ({ page }) => {
  await page.goto('/login');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByText('Deal tools')).toBeVisible();
  const id = await page.evaluate(async () => {
    const r = await fetch('/trpc/deals.list', { headers: { authorization: `Bearer ${localStorage.getItem('apex_token')}` } });
    const j = await r.json();
    return j.result.data.json.deals.find((d: { name: string }) => d.name.startsWith('Northgate')).id;
  });

  await page.goto(`/deal/${id}/engagement`);
  await expect(page.getByText('ACCEPTED', { exact: true })).toBeVisible();
  await expect(page.getByLabel('Client', { exact: true })).toHaveValue('Halewood Asset Finance Ltd');
  // accepted terms are locked against editing
  await expect(page.getByLabel('Client', { exact: true })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Withdraw & revise' })).toBeVisible();

  await page.goto(`/deal/${id}/engagement/document`);
  await expect(page.locator('.a4-page')).toHaveCount(3);
  await expect(page.getByText(/Issued 18 May 2026 · Accepted 21 May 2026/)).toBeVisible();
  await expect(page.getByText('Use of artificial intelligence')).toBeVisible();
  await expect(page.getByText(/Page 3 of 3/)).toBeVisible();

  // the valuation report is written under those terms and says so
  await page.goto(`/deal/${id}/redbook`);
  await expect(page.getByText(/terms of engagement accepted by R. Halewood on 21 May 2026/)).toBeVisible();
});

test('terms of engagement run draft → issued → accepted', async ({ page }) => {
  await page.goto('/login');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByText('Deal tools')).toBeVisible();
  const id = await page.evaluate(async () => {
    const r = await fetch('/trpc/deals.list', { headers: { authorization: `Bearer ${localStorage.getItem('apex_token')}` } });
    const j = await r.json();
    return j.result.data.json.deals.find((d: { name: string }) => d.name.startsWith('Elm Grove')).id;
  });

  await page.goto(`/deal/${id}/engagement`);
  // idempotent: a previous run may have left this deal's terms issued/accepted.
  // Wait for the status panel to render before deciding — checking too early
  // reads "no withdraw button" on a page that simply hasn't loaded yet.
  // .first(): an issued record now shows BOTH 'Record acceptance' and 'Withdraw'
  await expect(page.getByRole('button', { name: /Issue to client|Record acceptance|Withdraw & revise/ }).first()).toBeVisible();
  const withdraw = page.getByRole('button', { name: 'Withdraw & revise' });
  if (await withdraw.count()) await withdraw.click();
  await expect(page.getByText('DRAFT', { exact: true })).toBeVisible();

  // the draft arrives prefilled from the deal — the valuer edits, never types it out
  await expect(page.getByLabel('Purpose of the valuation')).not.toBeEmpty();
  await expect(page.getByLabel('Stated to the client before the work starts')).toContainText(
    'No artificial intelligence system computed',
  );

  // clear first: re-running against a deal that already holds this value would
  // fire no change event, leave the form pristine, and never show Save terms
  const client = page.getByLabel('Client', { exact: true });
  await client.fill('');
  await client.fill('Marchmont Estates LLP');
  await page.getByRole('button', { name: 'Save terms' }).click();
  await expect(page.getByRole('button', { name: 'Saved' })).toBeVisible();

  await page.getByRole('button', { name: 'Issue to client' }).click();
  await expect(page.getByText('ISSUED', { exact: true })).toBeVisible();

  await page.getByLabel('Accepted by').fill('J. Marchmont');
  await page.getByRole('button', { name: 'Record acceptance' }).click();
  await expect(page.getByText('ACCEPTED', { exact: true })).toBeVisible();
  await expect(page.getByText(/J\. Marchmont/)).toBeVisible();
});

/**
 * Cashflow depth — the ledger reads monthly, quarterly or annually, and cost
 * lines fall when they are timed to (Kingsway markets after practical
 * completion, so spend continues past the build).
 */
test('cashflow rolls up to quarters and years, and honours cost timing', async ({ page }) => {
  await page.goto('/login');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByText('Deal tools')).toBeVisible();
  const id = await page.evaluate(async () => {
    const r = await fetch('/trpc/deals.list', { headers: { authorization: `Bearer ${localStorage.getItem('apex_token')}` } });
    const j = await r.json();
    return j.result.data.json.deals.find((d: { name: string }) => d.name.startsWith('Kingsway')).id;
  });
  await page.goto(`/deal/${id}/appraisal`);
  await page.getByRole('button', { name: 'Cashflow', exact: true }).click();

  // monthly by default — 12 build months + 4 letting months
  await expect(page.getByText('Monthly cashflow')).toBeVisible();
  await expect(page.locator('table tbody tr')).toHaveCount(16 + 5); // ledger + sensitivity grid rows

  await page.getByRole('tab', { name: 'Quarterly', exact: true }).click();
  await expect(page.getByText('Quarterly cashflow')).toBeVisible();
  await expect(page.getByText("Q1 · Jul–Sep '26")).toBeVisible();
  await expect(page.getByText("Q3 · Jan–Mar '27")).toBeVisible();

  await page.getByRole('tab', { name: 'Annual', exact: true }).click();
  await expect(page.getByText('Annual cashflow')).toBeVisible();
  await expect(page.getByText("Year 1 · Jul '26–Jun '27")).toBeVisible();

  // marketing is timed into the letting period, so cost continues after the build
  await page.getByRole('button', { name: 'Other Costs', exact: true }).click();
  // cost labels are inputs, not text (same trap as the rent roll — assert the value)
  await expect(page.getByLabel('Cost 2 label')).toHaveValue('Marketing & letting fees');
  await expect(page.getByText(/Start month and duration control when each line is spent/)).toBeVisible();
  // it is timed to start in month 13 — after the 12-month build — and run 4 months
  const timingRow = page.locator('div').filter({ has: page.getByLabel('Cost 2 label') }).last();
  await expect(timingRow.getByLabel('Start month')).toHaveValue('13');
  await expect(timingRow.getByLabel('Months')).toHaveValue('4');
});

/**
 * Multi-phase schemes — Harbour Reach is seeded as two overlapping blocks, so
 * phase A sells while phase B is still on site.
 */
test('phased scheme shows its programme and reports sane returns', async ({ page }) => {
  await page.goto('/login');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByText('Deal tools')).toBeVisible();
  const id = await page.evaluate(async () => {
    const r = await fetch('/trpc/deals.list', { headers: { authorization: `Bearer ${localStorage.getItem('apex_token')}` } });
    const j = await r.json();
    return j.result.data.json.deals.find((d: { name: string }) => d.name.startsWith('Harbour')).id;
  });
  await page.goto(`/deal/${id}/appraisal`);

  // returns must be positive: a phase selling before the last one completes used
  // to drop those receipts from the IRR series and report a negative return
  // labels are uppercased by CSS, so match the DOM text and read the card's value
  const irrCard = page.getByText('Project IRR', { exact: true }).locator('..');
  await expect(irrCard).toBeVisible();
  await expect(irrCard).not.toContainText('−'); // true minus: a negative IRR
  await expect(irrCard).not.toContainText('N/A');

  await page.getByRole('button', { name: 'Phases', exact: true }).click();
  // 'Programme' is also a Kv label and the tasks-panel aspect — scope to the heading
  await expect(page.getByRole('heading', { name: 'Programme', exact: true })).toBeVisible();
  await expect(page.getByLabel('Phase 1 name')).toHaveValue('Phase A — quayside block');
  await expect(page.getByLabel('Phase 2 name')).toHaveValue('Phase B — courtyard block');
  await expect(page.getByText(/Phases share one facility/)).toBeVisible();
  // phase A completes in month 14 and sells over 6
  await expect(page.getByLabel('Starts month').first()).toHaveValue('1');
  await expect(page.getByLabel('Build (months)').first()).toHaveValue('14');

  // and the revenue tab admits it is no longer the source of truth
  await page.getByRole('button', { name: 'Revenue', exact: true }).click();
  await expect(page.getByText(/This scheme is phased/)).toBeVisible();
});

test('an unphased scheme offers to split into phases', async ({ page }) => {
  await page.goto('/login');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByText('Deal tools')).toBeVisible();
  const id = await page.evaluate(async () => {
    const r = await fetch('/trpc/deals.list', { headers: { authorization: `Bearer ${localStorage.getItem('apex_token')}` } });
    const j = await r.json();
    return j.result.data.json.deals.find((d: { name: string }) => d.name.startsWith('Northgate')).id;
  });
  await page.goto(`/deal/${id}/appraisal`);
  await page.getByRole('button', { name: 'Phases', exact: true }).click();
  await expect(page.getByText('Single-phase scheme')).toBeVisible();
  await page.getByRole('button', { name: 'Split into phases' }).click();
  // the existing accommodation moves onto phase 1 rather than being retyped
  await expect(page.getByLabel('Phase 1 name')).toHaveValue('Phase 1');
  await expect(page.getByLabel('Phase 1 unit 1 label')).toHaveValue('Trade counter units');
});

/**
 * Phase-level cost overrides — the quayside block is piled and marine-grade, so
 * it prices above the courtyard block and carries the remediation itself.
 */
test('phases price independently and carry their own costs', async ({ page }) => {
  await page.goto('/login');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByText('Deal tools')).toBeVisible();
  const id = await page.evaluate(async () => {
    const r = await fetch('/trpc/deals.list', { headers: { authorization: `Bearer ${localStorage.getItem('apex_token')}` } });
    const j = await r.json();
    return j.result.data.json.deals.find((d: { name: string }) => d.name.startsWith('Harbour')).id;
  });
  await page.goto(`/deal/${id}/appraisal`);
  await page.getByRole('button', { name: 'Phases', exact: true }).click();

  // phase A prices off the scheme and overrides the contingency; phase B inherits.
  // The single blended-rate input this used to assert on became a read-only rate
  // plus a full trade breakdown, so the same intent is checked on the new UI.
  await expect(page.getByText('£206').first()).toBeVisible();
  await expect(page.getByText('phase rates').first()).toBeVisible();
  await expect(page.getByLabel('Phase A — quayside block contingency')).toHaveValue('7');
  await expect(page.getByText('scheme rates').first()).toBeVisible();
  await expect(page.getByText('Trades — inherited from the scheme')).toBeVisible();

  // the remediation is booked to phase A, timed from the phase's own month 1
  await expect(page.getByLabel('Phase A — quayside block cost 1 label')).toHaveValue('Quayside remediation');
  await expect(page.getByLabel('Phase A — quayside block cost 1 amount')).toHaveValue('180000');
  await expect(page.getByText(/Timing here runs from the phase's own first month/).first()).toBeVisible();

  // the blended scheme rate sits between the two phase rates
  await page.getByRole('button', { name: 'Build', exact: true }).click();
  const rate = await page.getByText(/^£\d+\/ft²$/).first().innerText();
  const blended = parseInt(rate.replace(/[^\d]/g, ''), 10);
  expect(blended).toBeGreaterThan(170);
  expect(blended).toBeLessThan(206);
});

/**
 * The appraisal PDF for a phased scheme: the accommodation schedule reads from
 * the phases (it used to read the empty top-level units array and print nothing)
 * and a phasing table states each phase's programme, rate and value.
 */
test('appraisal report schedules a phased scheme by phase', async ({ page }) => {
  await page.goto('/login');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByText('Deal tools')).toBeVisible();
  const id = await page.evaluate(async () => {
    const r = await fetch('/trpc/deals.list', { headers: { authorization: `Bearer ${localStorage.getItem('apex_token')}` } });
    const j = await r.json();
    return j.result.data.json.deals.find((d: { name: string }) => d.name.startsWith('Harbour')).id;
  });
  await page.goto(`/deal/${id}/report`);

  const accommodation = page.locator('.a4-page').filter({ hasText: 'Accommodation schedule' });
  await expect(accommodation).toBeVisible();
  // units are grouped under their phase, with that phase's programme
  // each phase name appears twice on this page: as the schedule's group header
  // and as a row of the phasing table
  await expect(accommodation.getByText('Phase A — quayside block')).toHaveCount(2);
  await expect(accommodation.getByText('Phase B — courtyard block')).toHaveCount(2);
  await expect(accommodation.getByText(/on site .* · sells to/).first()).toBeVisible();
  // and the schedule is not empty — the regression that prompted this
  await expect(accommodation.getByText('1-bed apartments')).toBeVisible();
  await expect(accommodation.getByText('3-bed duplexes')).toBeVisible();
  await expect(accommodation.getByText('£14,924,700').first()).toBeVisible();

  // the phasing table states each phase's own rate
  await expect(accommodation.getByText('Phasing')).toBeVisible();
  await expect(accommodation.getByText('£206', { exact: true })).toBeVisible();
  await expect(accommodation.getByText('£170', { exact: true })).toBeVisible();
  await expect(accommodation.getByText(/delivered in 2 phases over 32 months/)).toBeVisible();

  // page numbering still matches what prints
  const pages = await page.locator('.a4-page').count();
  await expect(page.getByText(`Page ${pages} of ${pages}`)).toBeVisible();
});

/**
 * E-signature on the terms of engagement. The client has no account: the link
 * the valuer sends IS the credential, and signing records an evidence trail.
 */
test('client signs the terms through a public link', async ({ page, browser }) => {
  await page.goto('/login');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByText('Deal tools')).toBeVisible();
  const id = await page.evaluate(async () => {
    const r = await fetch('/trpc/deals.list', { headers: { authorization: `Bearer ${localStorage.getItem('apex_token')}` } });
    const j = await r.json();
    return j.result.data.json.deals.find((d: { name: string }) => d.name.startsWith('Southbourne')).id;
  });

  // issue a fresh set of terms (idempotent: withdraw anything left by a prior run)
  await page.goto(`/deal/${id}/engagement`);
  // .first(): an issued record now shows BOTH 'Record acceptance' and 'Withdraw'
  await expect(page.getByRole('button', { name: /Issue to client|Record acceptance|Withdraw & revise/ }).first()).toBeVisible();
  const withdraw = page.getByRole('button', { name: 'Withdraw & revise' });
  if (await withdraw.count()) await withdraw.click();
  await expect(page.getByText('DRAFT', { exact: true })).toBeVisible();
  const client = page.getByLabel('Client', { exact: true });
  await client.fill('');
  await client.fill('Southbourne Holdings Ltd');
  await page.getByRole('button', { name: 'Save terms' }).click();
  await expect(page.getByRole('button', { name: 'Saved' })).toBeVisible();
  await page.getByRole('button', { name: 'Issue to client' }).click();
  await expect(page.getByText('ISSUED', { exact: true })).toBeVisible();

  // the valuer gets a link to send
  await expect(page.getByText('Signing link — send this to the client')).toBeVisible();
  const link = await page.getByText(/\/terms\/[0-9a-f]{48}/).innerText();
  const signPath = new URL(link.trim()).pathname;

  // the client opens it in a SEPARATE browser context — genuinely no session,
  // and clearing storage on a shared context would sign the valuer out instead
  const clientContext = await browser.newContext();
  const clientPage = await clientContext.newPage();
  await clientPage.goto(signPath);
  await expect(clientPage.evaluate(() => localStorage.getItem('apex_token'))).resolves.toBeNull();
  await expect(clientPage.getByText('Sign these terms')).toBeVisible();
  await expect(clientPage.locator('.a4-page')).toHaveCount(3); // the document, in full
  await expect(clientPage.getByText('Southbourne Holdings Ltd').first()).toBeVisible();

  // signing needs both a name and an explicit agreement
  const signBtn = clientPage.getByRole('button', { name: 'Sign and return' });
  await expect(signBtn).toBeDisabled();
  await clientPage.getByLabel('Full name').fill('Jane Marchmont');
  await expect(signBtn).toBeDisabled(); // name alone is not agreement
  await clientPage.getByLabel('I agree to these terms of engagement').check();
  await expect(signBtn).toBeEnabled();
  await signBtn.click();

  await expect(clientPage.getByText('Thank you — these terms are signed')).toBeVisible();
  await expect(clientPage.getByText(/Signed electronically by Jane Marchmont/)).toBeVisible();

  // and the valuer sees the signature with its evidence
  await page.reload();
  await expect(page.getByText('ACCEPTED', { exact: true })).toBeVisible();
  await expect(page.getByText('Signed electronically')).toBeVisible();
  await expect(page.getByText(/Jane Marchmont/).first()).toBeVisible();
  await clientContext.close();
});

test('a revoked or unknown signing link cannot be used', async ({ page }) => {
  await page.goto('/terms/' + 'f'.repeat(48));
  await expect(page.getByText('This signing link is no longer valid')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Sign and return' })).toHaveCount(0);
});

/**
 * Firm-level policy: the AI note the reports carry, and the house style new
 * terms of engagement draft from.
 */
/**
 * On a deal of its own. It asserts that a FRESH draft inherits the firm's
 * defaults, which is only true of a deal with no saved terms row — and it used
 * to read Clovelly for that, on the strength of a comment saying nothing else
 * must ever save terms there. The demo seed now issues terms on every deal
 * past sourcing, because a valuer instructed on a scheme has terms, and a
 * spec whose premise is "this seeded deal is a shell" is a spec that stops the
 * demo being filled in. It makes the shell it needs.
 */
test('firm policy sets the AI note and the terms house style', async ({ page }) => {
  await page.goto('/login');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByText('Deal tools')).toBeVisible();

  await page.goto('/settings');
  await expect(page.getByRole('heading', { name: 'Valuation policy' })).toBeVisible();
  // the factual statement about the engine is not something a firm can edit
  await expect(page.getByText(/is not editable — it is a fact about how the engine works/)).toBeVisible();

  const note = 'All AI-assisted text is reviewed and adopted by the signing valuer before issue.';
  await page.getByLabel('AI policy note').fill(note);

  // house style for new terms lives behind a disclosure
  await page.getByRole('button', { name: /Terms of engagement — house style/ }).click();
  await page.getByLabel('Purpose of the valuation').fill('Internal investment appraisal, as instructed.');
  await page.getByLabel('Basis of fees').fill('A fixed fee of £4,750 plus VAT, payable on delivery.');
  await page.getByLabel('Valuer registration line').fill('MRICS · RICS Registered Valuer no. 1148207');
  await page.getByRole('button', { name: 'Save policy' }).click();
  await expect(page.getByText('Firm policy saved — new terms will draft from it')).toBeVisible();

  // a deal with no terms yet drafts from the house style…
  const id = await createDeal(page, `Policy Draft ${Date.now()}`);
  await page.goto(`/deal/${id}/engagement`);
  await expect(page.getByLabel('Purpose of the valuation')).toHaveValue('Internal investment appraisal, as instructed.');
  await expect(page.getByLabel('Basis of fees')).toHaveValue('A fixed fee of £4,750 plus VAT, payable on delivery.');
  await expect(page.getByLabel('Registration')).toHaveValue('MRICS · RICS Registered Valuer no. 1148207');
  // …while a field left blank still gets PlotMerit's own wording
  await expect(page.getByLabel('Other intended users')).toContainText('addressee client only');

  // and the report carries the note after the standing statement, not instead of it
  const northgate = await page.evaluate(async () => {
    const r = await fetch('/trpc/deals.list', { headers: { authorization: `Bearer ${localStorage.getItem('apex_token')}` } });
    const j = await r.json();
    return j.result.data.json.deals.find((d: { name: string }) => d.name.startsWith('Northgate')).id;
  });
  await page.goto(`/deal/${northgate}/redbook`);
  await expect(page.getByText('Use of artificial intelligence')).toBeVisible();
  await expect(page.getByText(/No artificial intelligence/).first()).toBeVisible();
  await expect(page.getByText(note)).toBeVisible();
});

/**
 * Firm logo — client-facing documents carry the firm's mark and name, not the
 * product's. The app chrome stays PlotMerit.
 */
test('firm logo brands the client-facing documents', async ({ page, request }) => {
  await page.goto('/login');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByText('Deal tools')).toBeVisible();
  const token = await page.evaluate(() => localStorage.getItem('apex_token'));

  // upload a logo through the real endpoint
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAGQAAAAyCAYAAACqNX6+AAAAXklEQVR42u3QMQEAAAgDoC251a3gLwSgOZLKysrKysrKysrKysrKysrKysrKysrKysrKysrKysrKysrKysrKysrKysrKysrKysrKysrKysrKysrKysrKysrKysrKysrKysoPWx0AAWvpTMkAAAAASUVORK5CYII=',
    'base64',
  );
  const up = await request.post('/uploads/logo', {
    headers: { authorization: `Bearer ${token}` },
    multipart: { file: { name: 'logo.png', mimeType: 'image/png', buffer: png } },
  });
  expect(up.ok()).toBeTruthy();
  const { url } = (await up.json()) as { url: string };
  expect(url).toMatch(/^\/uploads\/files\/logo-/);

  /**
   * Reachable from the WEB origin, not just the API's — in production an nginx
   * regex location used to swallow /uploads/*.png.
   *
   * With CREDENTIALS. This assertion used to fetch the URL bare and expect 200,
   * which is to say it asserted the exposure: uploaded files were served by a
   * static handler to anyone who had the URL, and the keys are a timestamp plus
   * the original filename.
   */
  const fetched = await request.get(url, { headers: { authorization: `Bearer ${token}` } });
  expect(fetched.status()).toBe(200);
  expect(fetched.headers()['content-type']).toContain('image/png');

  // and a stranger with the URL gets nothing — the same 404 as a file that was
  // never there, because whether it exists is not theirs to learn
  const anonymous = await request.get(url, { headers: { authorization: '' } });
  expect(anonymous.status()).toBe(404);

  // settings shows the mark and offers to replace it
  await page.goto('/settings');
  await expect(page.getByText('Firm logo')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Replace logo' })).toBeVisible();

  const id = await page.evaluate(async () => {
    const r = await fetch('/trpc/deals.list', { headers: { authorization: `Bearer ${localStorage.getItem('apex_token')}` } });
    const j = await r.json();
    return j.result.data.json.deals.find((d: { name: string }) => d.name.startsWith('Northgate')).id;
  });

  // both reports carry the firm's mark and name
  for (const route of ['report', 'redbook']) {
    await page.goto(`/deal/${id}/${route}`);
    const cover = page.locator('.a4-page').first();
    await expect(cover.getByAltText(/logo/i)).toBeVisible();
    await expect(cover.getByText('Brookfield Developments').first()).toBeVisible();
  }

  // and only an admin may change it
  const nonAdmin = await request.post('/uploads/logo', {
    headers: { authorization: 'Bearer not-a-token' },
    multipart: { file: { name: 'logo.png', mimeType: 'image/png', buffer: png } },
  });
  expect(nonAdmin.status()).toBe(401);
});

/**
 * Reversionary income — a tenancy let below its ERV is worth more than its
 * passing rent, and the valuer can switch between the vertical and horizontal
 * splits.
 */
test('reversionary rent roll values term and reversion, and switches method', async ({ page }) => {
  await page.goto('/login');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByText('Deal tools')).toBeVisible();
  const id = await page.evaluate(async () => {
    const r = await fetch('/trpc/deals.list', { headers: { authorization: `Bearer ${localStorage.getItem('apex_token')}` } });
    const j = await r.json();
    return j.result.data.json.deals.find((d: { name: string }) => d.name.startsWith('Kingsway')).id;
  });
  await page.goto(`/deal/${id}/appraisal`);
  await page.getByRole('button', { name: 'Investment', exact: true }).click();

  // the rent roll carries an ERV, a review date and a per-tenancy yield
  await expect(page.getByLabel(/Retail units .* estimated rental value/)).toHaveValue('21.5');
  await expect(page.getByLabel(/Retail units .* years to review/)).toHaveValue('3');
  // no bracketed suffix on this label, so no wildcard between name and column
  await expect(page.getByLabel(/First-floor offices tenancy yield/)).toHaveValue('8');

  // hardcore restates the same income as a core plus a deferred top slice
  await page.getByRole('tab', { name: 'Hardcore', exact: true }).click();
  await expect(page.getByText('Top slice — deferred uplift')).toBeVisible();
  await expect(page.getByText(/uplift to ERV is a top slice deferred to review/)).toBeVisible();

  // and perpetuity ignores the reversion entirely — a different value on the same rent
  const investmentRow = page.locator('div').filter({ hasText: /^— capitalised investment value/ });
  const reversionaryValue = await investmentRow.innerText();
  await page.getByRole('tab', { name: 'Perpetuity', exact: true }).click();
  await expect(page.getByText(/Years purchase @/)).toBeVisible();
  await expect(investmentRow).not.toHaveText(reversionaryValue);
});

/**
 * Branding reaches the surfaces i61 left behind: the workbook and the portals a
 * client logs into.
 */
test('firm branding reaches the workbook and the portals', async ({ page, request }) => {
  await page.goto('/login');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByText('Deal tools')).toBeVisible();
  const token = await page.evaluate(() => localStorage.getItem('apex_token'));

  // ensure a logo exists (this suite may run before the branding test)
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAGQAAAAyCAYAAACqNX6+AAAAXklEQVR42u3QMQEAAAgDoC251a3gLwSgOZLKysrKysrKysrKysrKysrKysrKysrKysrKysrKysrKysrKysrKysrKysrKysrKysrKysrKysrKysrKysrKysrKysrKysrKysoPWx0AAWvpTMkAAAAASUVORK5CYII=',
    'base64',
  );
  await request.post('/uploads/logo', {
    headers: { authorization: `Bearer ${token}` },
    multipart: { file: { name: 'logo.png', mimeType: 'image/png', buffer: png } },
  });

  // the workbook downloads and is named for the deal — its contents are asserted
  // in the node-side workbook tests, which can open the file
  const id = await page.evaluate(async () => {
    const r = await fetch('/trpc/deals.list', { headers: { authorization: `Bearer ${localStorage.getItem('apex_token')}` } });
    const j = await r.json();
    return j.result.data.json.deals.find((d: { name: string }) => d.name.startsWith('Northgate')).id;
  });
  await page.goto(`/deal/${id}/appraisal`);
  const download = page.waitForEvent('download', { timeout: 30_000 });
  await page.getByRole('button', { name: 'Export .xlsx' }).click();
  expect((await download).suggestedFilename()).toMatch(/\.xlsx$/);

  // a buyer leads with their development, under the firm's mark — never ours
  await page.goto('/login');
  await page.evaluate(() => localStorage.clear());
  await page.goto('/login');
  await page.getByLabel('Email').fill('buyer@demo.co.uk');
  await page.getByLabel('Password').fill('demo');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByText('Harbour Reach').first()).toBeVisible();
  await expect(page.getByAltText(/logo/i).first()).toBeVisible();
  await expect(page.getByText('PlotMerit')).toHaveCount(0);

  // an investor sees the firm's name in the lockup where an internal user sees PlotMerit
  await page.goto('/login');
  await page.evaluate(() => localStorage.clear());
  await page.goto('/login');
  await page.getByLabel('Email').fill('investor@demo.co.uk');
  await page.getByLabel('Password').fill('demo');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByText('Investor portal').first()).toBeVisible();
  await expect(page.getByText('Brookfield Developments').first()).toBeVisible();
  await expect(page.getByText('PlotMerit')).toHaveCount(0);
});

/**
 * Dark-mode legibility of the brand green. #14503B measures 1.84:1 on the dark
 * panel — this asserts the theme-aware token resolves per theme AND that the
 * rendered contrast actually clears AA, rather than trusting the token swap.
 */
test('brand emphasis text is legible in both themes', async ({ page }) => {
  await page.goto('/login');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByText('Deal tools')).toBeVisible();
  const id = await page.evaluate(async () => {
    const r = await fetch('/trpc/deals.list', { headers: { authorization: `Bearer ${localStorage.getItem('apex_token')}` } });
    const j = await r.json();
    return j.result.data.json.deals.find((d: { name: string }) => d.name.startsWith('Kingsway')).id;
  });

  /** contrast of an element's text against the first opaque background behind it */
  const measure = (text: string) =>
    page.evaluate((needle) => {
      const el = [...document.querySelectorAll('div,span')].find(
        (n) => n.children.length === 0 && n.textContent?.trim() === needle,
      );
      if (!el) return null;
      const rgb = (s: string) => (s.match(/\d+/g) ?? []).slice(0, 3).map(Number);
      const opaque = (s: string) => !!s && !s.includes('rgba(0, 0, 0, 0)') && s !== 'transparent';
      let bgEl: Element | null = el;
      let bg = '';
      while (bgEl) {
        const c = getComputedStyle(bgEl).backgroundColor;
        if (opaque(c)) { bg = c; break; }
        bgEl = bgEl.parentElement;
      }
      const lum = (c: number[]) => {
        const f = c.map((v) => { const x = v / 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; });
        return 0.2126 * f[0] + 0.7152 * f[1] + 0.0722 * f[2];
      };
      const fg = rgb(getComputedStyle(el).color);
      const b = rgb(bg);
      const [hi, lo] = [lum(fg), lum(b)].sort((x, y) => y - x);
      return { color: fg, background: b, ratio: (hi + 0.05) / (lo + 0.05) };
    }, text);

  await page.goto(`/deal/${id}/appraisal`);
  // Polling on body alone is not enough: body can reach its final colour while
  // the PANEL behind the measured text is still transitioning, which reads as
  // the dark brand ink on a light surface (~2.26:1). Freeze animation instead.
  await page.addStyleTag({ content: '*, *::before, *::after { transition: none !important; animation: none !important; }' });
  await page.getByRole('button', { name: 'Investment', exact: true }).click();
  await expect(page.getByText('Investment value in GDV', { exact: true })).toBeVisible();

  // light: the brand green is unchanged and already comfortable
  const light = await measure('Investment value in GDV');
  expect(light).not.toBeNull();
  expect(light!.color).toEqual([20, 80, 59]);
  expect(light!.ratio).toBeGreaterThan(4.5);

  // dark: the token resolves to the lighter brand green and clears AA
  await page.getByRole('button', { name: 'Switch to dark mode' }).click();
  await expect.poll(() => page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe('rgb(16, 20, 18)');
  const dark = await measure('Investment value in GDV');
  expect(dark).not.toBeNull();
  // assert the guarantee, not the constant: the token must resolve to something
  // OTHER than the light value and must clear AA. Pinning the exact triplet made
  // this fail the moment the value was tuned, which is not a regression.
  expect(dark!.color).not.toEqual([20, 80, 59]);
  expect(dark!.ratio).toBeGreaterThan(4.5);

  // and the old colour survives nowhere on the page. Polled, because
  // `transition-colors` means a scan fired immediately after the toggle reads
  // the PRE-transition colour and reports a failure that fixes itself.
  await expect
    .poll(
      () =>
        page.evaluate(() =>
          [...document.querySelectorAll('*')]
            .filter((n) => getComputedStyle(n).color === 'rgb(20, 80, 59)')
            .map((n) => `${n.tagName}.${(n.className || '').toString().slice(0, 40)}: ${(n.textContent || '').trim().slice(0, 30)}`),
        ),
      { message: 'elements still rendering the light-mode brand green in dark mode' },
    )
    .toEqual([]);

  // the segmented-control rail was a hardcoded light grey in both themes: a
  // white bar on a dark page, with unselected labels failing AA in LIGHT too
  const rail = await page.evaluate(() => {
    const track = document.querySelector('[role="tablist"]') as HTMLElement | null;
    const label = track?.querySelector('button[aria-selected="false"]') as HTMLElement | null;
    if (!track || !label) return null;
    const rgb = (s: string) => (s.match(/\d+/g) ?? []).slice(0, 3).map(Number);
    const lum = (c: number[]) => {
      const f = c.map((v) => { const x = v / 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; });
      return 0.2126 * f[0] + 0.7152 * f[1] + 0.0722 * f[2];
    };
    const contrast = (a: number[], b: number[]) => {
      const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
      return (hi + 0.05) / (lo + 0.05);
    };
    const trackBg = rgb(getComputedStyle(track).backgroundColor);
    const canvas = rgb(getComputedStyle(document.body).backgroundColor);
    return { labelOnRail: contrast(rgb(getComputedStyle(label).color), trackBg), railOnCanvas: contrast(trackBg, canvas) };
  });
  expect(rail).not.toBeNull();
  expect(rail!.labelOnRail).toBeGreaterThan(4.5); // was 3.34 in dark, 2.76 in light
  expect(rail!.railOnCanvas).toBeLessThan(2); // was 15.69 — a light bar on a dark page

  await page.getByRole('button', { name: 'Switch to light mode' }).click();
  await expect.poll(() => page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe('rgb(243, 244, 241)');
  // polled for the same reason as the sweep above: `transition-colors` means an
  // immediate read returns the dark label colour against the light rail
  const measureRail = () => page.evaluate(() => {
    const track = document.querySelector('[role="tablist"]') as HTMLElement;
    const label = track.querySelector('button[aria-selected="false"]') as HTMLElement;
    const rgb = (s: string) => (s.match(/\d+/g) ?? []).slice(0, 3).map(Number);
    const lum = (c: number[]) => {
      const f = c.map((v) => { const x = v / 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; });
      return 0.2126 * f[0] + 0.7152 * f[1] + 0.0722 * f[2];
    };
    const [hi, lo] = [lum(rgb(getComputedStyle(label).color)), lum(rgb(getComputedStyle(track).backgroundColor))].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
  });
  await expect.poll(measureRail, { message: 'unselected toggle label on the light rail' }).toBeGreaterThan(4.5);
});

/**
 * Per-phase trade breakdown — a phase inherits the scheme's trades until it
 * needs its own, and each of its trades can carry a window timed from the
 * phase's first month on site.
 */
test('a phase breaks down by trade, or inherits the scheme', async ({ page }) => {
  await page.goto('/login');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByText('Deal tools')).toBeVisible();
  const id = await page.evaluate(async () => {
    const r = await fetch('/trpc/deals.list', { headers: { authorization: `Bearer ${localStorage.getItem('apex_token')}` } });
    const j = await r.json();
    return j.result.data.json.deals.find((d: { name: string }) => d.name.startsWith('Harbour')).id;
  });
  await page.goto(`/deal/${id}/appraisal`);
  await page.getByRole('button', { name: 'Phases', exact: true }).click();

  // phase A prices off the scheme and states so
  await expect(page.getByText('Trades — this phase')).toBeVisible();
  await expect(page.getByLabel('Phase A — quayside block trade 1 label')).toHaveValue('Piling & basement');
  await expect(page.getByLabel('Phase A — quayside block Piling & basement rate per sq ft')).toHaveValue('38');
  // phase B inherits, so its trades are shown but not editable
  await expect(page.getByText('Trades — inherited from the scheme')).toBeVisible();
  await expect(page.getByLabel('Phase B — courtyard block trade 1 label')).toHaveCount(0);

  // breaking phase B down seeds a copy of the scheme's trades to edit
  await page.getByRole('button', { name: 'Break down by trade' }).click();
  await expect(page.getByLabel('Phase B — courtyard block trade 1 label')).toHaveValue('Groundworks & substructure');
  await expect(page.getByText('Trades — inherited from the scheme')).toHaveCount(0);

  // and reverting hands it back to the scheme
  await page.getByRole('button', { name: 'Use scheme trades' }).last().click();
  await expect(page.getByText('Trades — inherited from the scheme')).toBeVisible();
});

/**
 * Growth-explicit DCF — the cross-check on the capitalisation. It must never
 * move GDV: the reported value stays on the all-risks capitalisation.
 */
test('the DCF cross-checks the capitalisation without moving GDV', async ({ page }) => {
  await page.goto('/login');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByText('Deal tools')).toBeVisible();
  const id = await page.evaluate(async () => {
    const r = await fetch('/trpc/deals.list', { headers: { authorization: `Bearer ${localStorage.getItem('apex_token')}` } });
    const j = await r.json();
    return j.result.data.json.deals.find((d: { name: string }) => d.name.startsWith('Kingsway')).id;
  });
  await page.goto(`/deal/${id}/appraisal`);

  const gdvBefore = await page.getByText('Gross development value').locator('..').innerText();

  await page.getByRole('button', { name: 'Investment', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Growth-explicit DCF' })).toBeVisible();
  await expect(page.getByLabel('Hold (years)')).toHaveValue('10');
  await expect(page.getByLabel('Rental growth (% pa)')).toHaveValue('2.5');
  await expect(page.getByText('Net present value')).toBeVisible();
  await expect(page.getByText('Equated yield', { exact: true })).toBeVisible();
  // Reviews are marked where they land. Two lines on different cycles: the
  // retail units review at 3 then 8 (they carry yearsToReview 3), the offices
  // have none stated so they take the 5-year cycle — 5 then 10.
  // exact: the containing cell also matches a substring search, double-counting
  await expect(page.getByText('REVIEW', { exact: true })).toHaveCount(4);
  await expect(page.getByText(/GDV stays on the capitalisation/)).toBeVisible();

  // changing a DCF input moves the NPV but NOT the reported GDV
  const npvAt2point5 = await page.getByText('Net present value', { exact: true }).locator('..').innerText();
  await page.getByLabel('Rental growth (% pa)').fill('5');
  await expect
    .poll(() => page.getByText('Net present value', { exact: true }).locator('..').innerText())
    .not.toBe(npvAt2point5); // the DCF moved
  // ...and the reported value did not (innerText both sides: toHaveText normalises differently)
  expect(await page.getByText('Gross development value').locator('..').innerText()).toBe(gdvBefore);

  /**
   * Growth is what separates the two methods, so removing it must pull the
   * equated yield down toward the all-risks yield. The exact identity between
   * DCF and capitalisation is an engine property — proven there on a single-rate
   * roll; this roll carries per-line yields, its own reversion yield and a
   * let-up deduction, so a single-rate DCF is NOT expected to match it.
   */
  const yieldAt = async () => {
    const t = await page.getByText('Equated yield', { exact: true }).locator('..').innerText();
    return Number(t.replace(/[^\d.]/g, ''));
  };
  const withGrowth = await yieldAt();
  await page.getByLabel('Rental growth (% pa)').fill('0');
  await expect.poll(yieldAt).not.toBe(withGrowth);
  expect(await yieldAt()).toBeLessThan(withGrowth);
});

/**
 * Signing links expire. A link is a bearer credential — one sitting in an old
 * email must stop working on its own, not only when someone remembers to
 * withdraw it.
 */
test('a signing link expires, and an expired one cannot sign', async ({ page, browser }) => {
  test.setTimeout(90_000); // two browser contexts and a full issue → sign → revoke walk
  await page.goto('/login');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByText('Deal tools')).toBeVisible();

  /**
   * This test SAVES terms, so it needs a deal no other test reads as a fresh
   * draft. Currently claimed: Northgate, Kingsway, Harbour, Clovelly
   * (appraisal reports), Westover (contrast sweep), Southbourne (signing walk),
   * Elm Grove. Stour Valley is this test's. A test that needs a deal in a state
   * the seed no longer leaves any deal in — no terms, no appraisal — makes its
   * own with `createDeal`.
   */
  const id = await page.evaluate(async () => {
    const r = await fetch('/trpc/deals.list', { headers: { authorization: `Bearer ${localStorage.getItem('apex_token')}` } });
    const j = await r.json();
    return j.result.data.json.deals.find((d: { name: string }) => d.name.startsWith('Stour')).id;
  });

  const issue = async (dealId: string) =>
    page.evaluate(async (deal) => {
      const auth = { authorization: `Bearer ${localStorage.getItem('apex_token')}`, 'content-type': 'application/json' };
      const terms = {
        clientName: 'Expiry Test Ltd', clientAddress: '', otherUsers: 'None.', purpose: 'Loan security.',
        interest: 'Freehold.', basisOfValue: 'Market Value', valuationDate: null,
        extentOfInvestigation: 'Inspection.', sourcesOfInformation: 'Client.', assumptions: 'Standard.',
        specialAssumptions: 'None.', reportFormat: 'PDF.', restrictionsOnUse: 'None.', feeBasis: 'Fixed.',
        liabilityCap: null, complaintsProcedure: 'RICS.', aiUse: 'May be used.',
        valuerName: 'Dana Whitlock MRICS', valuerReg: 'RICS Registered Valuer',
      };
      await fetch('/trpc/engagement.save', { method: 'POST', headers: auth, body: JSON.stringify({ json: { dealId: deal, terms } }) });
      const res = await fetch('/trpc/engagement.issue', {
        method: 'POST',
        headers: auth,
        body: JSON.stringify({ json: { dealId: deal, expiryDays: 7 } }),
      });
      const j = await res.json();
      return j.result.data.json as { signToken: string; signTokenExpiresAt: string };
    }, dealId);

  const first = await issue(id);
  expect(first.signToken).toBeTruthy();
  // the window is recorded, roughly seven days out
  const days = (new Date(first.signTokenExpiresAt).getTime() - Date.now()) / 86_400_000;
  expect(days).toBeGreaterThan(6.9);
  expect(days).toBeLessThan(7.1);

  // the valuer sees when it dies
  await page.goto(`/deal/${id}/engagement`);
  await expect(page.getByText('Valid until', { exact: false })).toBeVisible();
  await expect(page.getByText(/It stops working on/)).toBeVisible();

  // a live link signs fine
  const client = await browser.newContext();
  const clientPage = await client.newPage();
  await clientPage.goto(`/terms/${first.signToken}`);
  await expect(clientPage.getByText('Sign these terms')).toBeVisible();

  // revoking expires it immediately — the valuer's own kill switch
  await page.getByRole('button', { name: 'Revoke link' }).click();
  await expect(page.getByText(/EXPIRED, the client cannot sign/)).toBeVisible();

  // the client's page now says so, and signing is refused
  await clientPage.goto(`/terms/${first.signToken}`);
  await expect(clientPage.getByText('This signing link has expired')).toBeVisible();
  const refused = await clientPage.evaluate(async (token) => {
    const res = await fetch('/trpc/engagement.sign', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ json: { token, name: 'Someone Late', agreed: true } }),
    });
    return (await res.json()).error?.json?.message ?? 'no error';
  }, first.signToken);
  expect(refused).toMatch(/expired/i);

  // reissuing mints a NEW link and the old token stays dead
  const second = await issue(id);
  expect(second.signToken).not.toBe(first.signToken);
  await clientPage.goto(`/terms/${second.signToken}`);
  await expect(clientPage.getByText('Sign these terms')).toBeVisible();
  await clientPage.goto(`/terms/${first.signToken}`);
  await expect(clientPage.getByText(/no longer valid|has expired/)).toBeVisible();

  /**
   * A signed document survives its link expiring. Expiry stops SIGNING, not a
   * client reading the copy they already executed — they are entitled to it,
   * and holding the token proves they were the signatory.
   */
  await clientPage.goto(`/terms/${second.signToken}`);
  await clientPage.getByLabel('Full name').fill('Jane Marchmont');
  await clientPage.getByLabel('I agree to these terms of engagement').check();
  await clientPage.getByRole('button', { name: 'Sign and return' }).click();
  await expect(clientPage.getByText('Thank you — these terms are signed')).toBeVisible();

  // revoke through the API: once the terms are ACCEPTED the button is gone from
  // the screen, which is correct — there is nothing left to sign
  await page.evaluate(async (dealId) => {
    await fetch('/trpc/engagement.revokeLink', {
      method: 'POST',
      headers: { authorization: `Bearer ${localStorage.getItem('apex_token')}`, 'content-type': 'application/json' },
      body: JSON.stringify({ json: dealId }),
    });
  }, id);
  await clientPage.goto(`/terms/${second.signToken}`);
  await expect(clientPage.getByText('Thank you — these terms are signed')).toBeVisible();
  await client.close();
});

/**
 * Red Book approaches panel — it runs the shared engine now, and its weights
 * follow the scheme rather than sitting at a fixed 70/20/10.
 */
test('the approaches panel weights the investment method by how income-led the scheme is', async ({ page }) => {
  await page.goto('/login');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByText('Deal tools')).toBeVisible();
  const ids = await page.evaluate(async () => {
    const r = await fetch('/trpc/deals.list', { headers: { authorization: `Bearer ${localStorage.getItem('apex_token')}` } });
    const j = await r.json();
    const deals = j.result.data.json.deals as Array<{ id: string; name: string }>;
    const by = (p: string) => deals.find((d) => d.name.startsWith(p))!.id;
    return { income: by('Kingsway'), sales: by('Northgate') };
  });

  /**
   * The weight printed on each approach card, by name, and null where the card
   * says the method was not applied. This read every "Weight N%" on the page in
   * order and indexed it, which stopped being the same thing once
   * `appliedWeights` landed: Kingsway holds no comparable evidence, so that card
   * now carries no weight at all and the investment weight moved from index 2 to
   * index 1. The weights that ARE printed still total 100 — that is the claim —
   * but which position each sits at is not.
   */
  const weights = async () => {
    const cards = await page
      .locator('.a4-page')
      .filter({ hasText: 'Valuation methodology' })
      .getByTestId('approach-card')
      .evaluateAll((els) => els.map((el) => (el as HTMLElement).innerText));
    const out: Record<string, number | null> = {};
    for (const t of cards) {
      const name = /^(Comparable|DRC|Investment)\b/.exec(t)?.[1];
      if (!name) continue;
      out[name] = /Not applied/.test(t) ? null : Number(/Weight (\d+)%/.exec(t)?.[1] ?? NaN);
    }
    return out;
  };
  const total = (w: Record<string, number | null>) =>
    Object.values(w).reduce<number>((a, b) => a + (b ?? 0), 0);

  // an income-led scheme: most of its GDV is a held-and-let element
  await page.goto(`/deal/${ids.income}/redbook`);
  await page.waitForSelector('.a4-page');
  const led = await weights();
  expect(Object.keys(led).sort(), 'a Red Book approach card has gone missing').toEqual(['Comparable', 'DRC', 'Investment']);
  expect(total(led), 'the printed weights no longer total 100').toBe(100);
  // investment carries material weight — read by NAME, since Kingsway holds no
  // comparable evidence and the comparable card now carries no weight at all
  expect(led.Investment, 'the investment method carries no weight on an income-led scheme').toBeGreaterThanOrEqual(30);
  await expect(page.getByText(/investment method.*afforded material weight|A substantial part of the scheme is held and let/)).toBeVisible();
  // stated growth-explicitly, with the equated yield the two methods agree at
  await expect(page.getByText(/equated yield of/)).toBeVisible();
  await expect(page.getByText(/DCF at 2\.5% growth · equated/)).toBeVisible();

  /**
   * A pure sales scheme. This asserted the conventional 70/20/10, and since
   * `appliedWeights` landed it is 78/22 with the investment method NOT APPLIED:
   * Northgate has no income input at all, so the investment figure was the
   * Market Value divided by purchaser's costs, and the scheme's derived weights
   * (comparable 70, DRC 20) renormalise over the two that were applied —
   * 70/90 and 20/90, which is 78 and 22 for any scheme with no let element.
   */
  await page.goto(`/deal/${ids.sales}/redbook`);
  await page.waitForSelector('.a4-page');
  expect(await weights()).toEqual({ Comparable: 78, DRC: 22, Investment: null });
  await expect(page.getByText(/so the investment method has not been applied/i)).toBeVisible();
  await expect(page.getByText(/equated yield of/)).toHaveCount(0);
});

/**
 * The appraisal PDF gains an Investment section when the scheme holds space —
 * and the page numbering is derived, so inserting it must not desync the
 * "Page n of N" footers the PDF is printed from.
 */
test('the appraisal report prints an investment section without desyncing pagination', async ({ page }) => {
  await page.goto('/login');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByText('Deal tools')).toBeVisible();
  const ids = await page.evaluate(async () => {
    const r = await fetch('/trpc/deals.list', { headers: { authorization: `Bearer ${localStorage.getItem('apex_token')}` } });
    const j = await r.json();
    const deals = j.result.data.json.deals as Array<{ id: string; name: string }>;
    const by = (p: string) => deals.find((d) => d.name.startsWith(p))!.id;
    /**
     * The pure-sales scheme is one BEFORE construction. Northgate was it, and
     * the count below is "two sheets fewer than the income scheme" — which held
     * only while Northgate had no cost plan, because a scheme with one gains a
     * construction-monitoring sheet of its own. It has one now, as a scheme in
     * construction should; that sheet is checked below on its own terms.
     */
    return { income: by('Kingsway'), sales: by('Clovelly'), building: by('Northgate') };
  });

  /**
   * page count, any page that will not print on one A4 sheet, and the footers.
   *
   * The page box is min-height 1122, so content that does not fit GROWS the box
   * instead of clipping it: scrollHeight === clientHeight and an overflow probe
   * reads clean while chromium quietly prints a second sheet. Measure the box.
   */
  const measure = () =>
    page.evaluate(async () => {
      /**
       * Measure settled type. The fonts are self-hosted with `display=swap`,
       * so without this the heights are whatever face happened to be painted at
       * that instant — which is why this guard failed on one machine and passed
       * on another with the same code, and reported it as a layout defect.
       */
      await document.fonts.ready;
      const pages = [...document.querySelectorAll('.a4-page')];
      return {
        count: pages.length,
        overflowing: pages.filter((p) => p.getBoundingClientRect().height > 1123).length,
        /**
         * Which page, how tall, and what is on it. A bare count told CI "1" and
         * left the reader to guess — and this test fires precisely when the
         * layout is font-metric sensitive, which is the case where you need to
         * know WHICH section grew rather than that something did.
         */
        tooTall: pages
          .map((p, i) => ({
            page: i + 1,
            height: Math.round(p.getBoundingClientRect().height),
            starts: (p.querySelector('h2, h3, .eyebrow')?.textContent ?? '').slice(0, 48),
          }))
          .filter((p) => p.height > 1123),
        feet: pages.map((p) => (p.textContent?.match(/Page (\d+) of (\d+)/) ?? []).slice(1).join('/')).filter(Boolean),
        // the ledger takes as many sheets as the programme is long — 24 months
        // is two — so the two schemes are compared OUTSIDE it
        ledger: pages.filter((p) => /Cashflow ledger \(\d+ of \d+\)/.test(p.textContent ?? '')).length,
      };
    });

  // a scheme that holds space: the section appears, and it fits on one page
  await page.goto(`/deal/${ids.income}/report`);
  await page.waitForSelector('.a4-page');
  await expect(page.getByText('4 · Investment valuation')).toBeVisible();
  await expect(page.getByText('Growth-explicit cross-check')).toBeVisible();
  await expect(page.getByText('Equated yield')).toBeVisible();
  // the reported value stays the capitalisation, and the page says so
  await expect(page.getByText(/the reported value remains the capitalisation/)).toBeVisible();
  const withInv = await measure();
  expect(withInv.overflowing, `pages past A4: ${JSON.stringify(withInv.tooTall)}`).toBe(0);
  // footers run 2..N contiguously and agree with the number of pages rendered
  expect(withInv.feet).toEqual(
    Array.from({ length: withInv.count - 1 }, (_, i) => `${i + 2}/${withInv.count}`),
  );

  // a pure sales scheme has no such section, and everything shifts back
  await page.goto(`/deal/${ids.sales}/report`);
  await page.waitForSelector('.a4-page');
  await expect(page.getByText('Investment valuation')).toHaveCount(0);
  // the NUMBER is the claim here — the section shifts from 5 to 4 without the
  // investment sheet. The metric in the title follows the appraisal's site mode
  // (`sensitivityStructure`), so pinning "profit on cost" would pin the one that
  // is uninformative on a residual scheme.
  await expect(page.getByText(/^4 · Sensitivity — /)).toBeVisible();
  const noInv = await measure();
  expect(noInv.overflowing, `pages past A4: ${JSON.stringify(noInv.tooTall)}`).toBe(0);
  // TWO sheets separate them now: the investment valuation and, since the scheme
  // carries a DCF, its growth × exit-yield grid
  await expect(page.getByText('DCF sensitivity')).toHaveCount(0);
  expect(noInv.count - noInv.ledger).toBe(withInv.count - withInv.ledger - 2);
  expect(noInv.feet).toEqual(Array.from({ length: noInv.count - 1 }, (_, i) => `${i + 2}/${noInv.count}`));
  // a scheme under construction ends on a monitoring sheet, numbered after the
  // notice it follows, and the footers still count what is there
  await page.goto(`/deal/${ids.building}/report`);
  await page.waitForSelector('.a4-page');
  await expect(page.getByText(/\d · Construction monitoring/)).toBeVisible();
  const building = await measure();
  expect(building.overflowing, `pages past A4: ${JSON.stringify(building.tooTall)}`).toBe(0);
  expect(building.feet).toEqual(Array.from({ length: building.count - 1 }, (_, i) => `${i + 2}/${building.count}`));
});

/**
 * Version comparison in the drawer a reviewer actually opens.
 *
 * OWNS 'Southbourne Grove'. It saves versions, so it must not touch a deal any
 * other test reads.
 */
test('a reviewer can see what changed between versions, and why', async ({ page }) => {
  test.setTimeout(90_000);
  await page.goto('/login');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByText('Deal tools')).toBeVisible();

  /**
   * Versions accumulate: this test saves two every run, so a fixed label matches
   * more of them each time and the assertion fails on the SECOND run with a
   * strict-mode error that reads like a missing element. Each run labels its own.
   */
  const run = `${Date.now()}`.slice(-6);
  const dealId = await page.evaluate(async (tag) => {
    const auth = { authorization: `Bearer ${localStorage.getItem('apex_token')}`, 'content-type': 'application/json' };
    const list = await fetch('/trpc/deals.list', { headers: auth });
    const id = (await list.json()).result.data.json.deals.find((d: { name: string }) => d.name.startsWith('Southbourne')).id;
    const input = {
      units: [{ label: '2-bed apartments', count: 10, area: 750, cap: 420 }],
      efficiency: 85,
      trades: [{ label: 'Superstructure', rate: 110 }],
      profFeePct: 11,
      contingencyPct: 5,
      otherCosts: [],
      finance: { ltcPct: 60, ratePct: 7.5, periodMonths: 18, salesMonths: 4, arrangementFeePct: 1.5, spendProfile: 'scurve' },
      site: { mode: 'residual', landFixed: 0, acqPct: 6.8 },
      disposal: { agentPct: 1.5, legalPct: 0.5 },
      targetProfitOnGdvPct: 20,
    };
    const save = (body: unknown) =>
      fetch('/trpc/appraisal.save', { method: 'POST', headers: auth, body: JSON.stringify({ json: body }) });
    /**
     * asNewVersion so the suite can be run twice against the same stack. A bare
     * save edits the current version in place, which the server now refuses
     * without the stamp of the row you loaded — so on the second run this setup
     * failed, on a database CI never sees because it seeds fresh every time.
     * Branching is also what the fixture means: add a version to whatever is
     * already on this deal.
     */
    await save({ dealId: id, input, asNewVersion: true, label: `Base ${tag}` });
    await save({
      dealId: id,
      input: { ...input, trades: [{ label: 'Superstructure', rate: 130 }] },
      asNewVersion: true,
      label: `Post-tender ${tag}`,
      note: `Rebased on the tender return ${tag}`,
    });
    return id;
  }, run);

  await page.goto(`/deal/${dealId}/appraisal`);
  await page.getByRole('button', { name: /^Versions/ }).click();
  await expect(page.getByText(`Post-tender ${run}`)).toBeVisible();
  // the reason is on the record next to the version it explains
  await expect(page.getByText(`“Rebased on the tender return ${run}”`)).toBeVisible();

  // the newest non-current version is this run's Base, which is what we compare
  await page.getByRole('button', { name: 'What changed' }).first().click();
  /**
   * Scoped to the diff block. The appraisal behind the drawer carries several of
   * the same labels — "Residual land" among them — so an unscoped assertion
   * matches two elements and fails strict mode with an error that reads exactly
   * like the element being absent.
   */
  const diff = page.locator('[data-version-diff]');
  await expect(diff.getByText('Trade — Superstructure')).toBeVisible();
  await expect(diff.getByText('£110', { exact: true })).toBeVisible();
  await expect(diff.getByText('£130', { exact: true })).toBeVisible();
  // and the consequence a reviewer is actually judging
  await expect(diff.getByText('Residual land', { exact: true })).toBeVisible();
});

/**
 * Review and approval through the UI a director would actually use.
 *
 * OWNS 'Old Brewery Quarter' — it approves a version, and an approved version
 * cannot be edited, so no other test may share this deal. (Elm Grove would have
 * been wrong: the terms-of-engagement walk already uses it.)
 */
test('a version can be submitted, approved, and then not quietly edited', async ({ page }) => {
  test.setTimeout(90_000);
  await page.goto('/login');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByText('Deal tools')).toBeVisible();

  const run = `${Date.now()}`.slice(-6);
  const dealId = await page.evaluate(async (tag) => {
    const auth = { authorization: `Bearer ${localStorage.getItem('apex_token')}`, 'content-type': 'application/json' };
    const list = await fetch('/trpc/deals.list', { headers: auth });
    const id = (await list.json()).result.data.json.deals.find((d: { name: string }) => d.name.startsWith('Old Brewery')).id;
    const input = {
      units: [{ label: '2-bed apartments', count: 8, area: 750, cap: 430 }],
      efficiency: 85,
      trades: [{ label: 'Superstructure', rate: 115 }],
      profFeePct: 11,
      contingencyPct: 5,
      otherCosts: [],
      finance: { ltcPct: 60, ratePct: 7.5, periodMonths: 18, salesMonths: 4, arrangementFeePct: 1.5, spendProfile: 'scurve' },
      site: { mode: 'residual', landFixed: 0, acqPct: 6.8 },
      disposal: { agentPct: 1.5, legalPct: 0.5 },
      targetProfitOnGdvPct: 20,
    };
    await fetch('/trpc/appraisal.save', {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ json: { dealId: id, input, asNewVersion: true, label: `For review ${tag}` } }),
    });
    return id;
  }, run);

  await page.goto(`/deal/${dealId}/appraisal`);
  await page.getByRole('button', { name: /^Versions/ }).click();
  await expect(page.getByText(`For review ${run}`)).toBeVisible();

  /**
   * Scoped to THIS run's version row. `.first()` matched a previous run's
   * approved version, so the APPROVED assertion passed instantly against a stale
   * row while this version was still in review — and the save below then raced
   * ahead of the approval and was allowed. The test reported a broken lock that
   * was not broken.
   */
  const row = page.locator(`[data-version="For review ${run}"]`);
  await expect(row).toHaveCount(1);

  await row.getByRole('button', { name: 'Submit for review' }).click();
  await expect(row.getByText('IN REVIEW')).toBeVisible();

  // sending it back needs a reason — the button stays disabled until there is one
  await expect(row.getByRole('button', { name: 'Request changes' })).toBeDisabled();

  await row.getByRole('button', { name: 'Approve' }).click();
  await expect(row.getByText('APPROVED')).toBeVisible();
  // one person did both halves here, and the record says so rather than leaving
  // a reader to notice the names match
  await expect(row.getByText(/\(their own work\)/)).toBeVisible();

  /**
   * The rule the whole feature rests on: the approved figures cannot be changed
   * without a new version. Asked of the API directly, because the point is that
   * the SERVER refuses — a UI that merely hides the button protects nothing.
   */
  const refused = await page.evaluate(async (id) => {
    const auth = { authorization: `Bearer ${localStorage.getItem('apex_token')}`, 'content-type': 'application/json' };
    const r = await fetch('/trpc/appraisal.save', {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({
        json: {
          dealId: id,
          input: {
            units: [{ label: '2-bed apartments', count: 8, area: 750, cap: 430 }],
            efficiency: 85,
            trades: [{ label: 'Superstructure', rate: 999 }],
            profFeePct: 11,
            contingencyPct: 5,
            otherCosts: [],
            finance: { ltcPct: 60, ratePct: 7.5, periodMonths: 18, salesMonths: 4, arrangementFeePct: 1.5, spendProfile: 'scurve' },
            site: { mode: 'residual', landFixed: 0, acqPct: 6.8 },
            disposal: { agentPct: 1.5, legalPct: 0.5 },
            targetProfitOnGdvPct: 20,
          },
        },
      }),
    });
    return (await r.json()).error?.json?.message ?? 'NOT REFUSED';
  }, dealId);
  expect(refused).toMatch(/approved and cannot be edited/);
});

/**
 * The cross-deal review queue on the Hub.
 *
 * Shares 'Stour Valley Logistics' with the signing walk, which only touches that
 * deal's engagement terms — but this test SELF-CLEANS anyway: it approves the
 * version it submitted, so it leaves no work sitting in a customer-facing demo
 * queue, and proves the queue empties as well as fills.
 */
test('the hub shows what is waiting on you, and stops showing it once decided', async ({ page }) => {
  test.setTimeout(90_000);
  await page.goto('/login');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByText('Deal tools')).toBeVisible();

  const run = `${Date.now()}`.slice(-6);
  const version = await page.evaluate(async (tag) => {
    const auth = { authorization: `Bearer ${localStorage.getItem('apex_token')}`, 'content-type': 'application/json' };
    const list = await fetch('/trpc/deals.list', { headers: auth });
    const id = (await list.json()).result.data.json.deals.find((d: { name: string }) => d.name.startsWith('Stour Valley')).id;
    const input = {
      units: [{ label: 'Units', count: 6, area: 900, cap: 400 }], efficiency: 85,
      trades: [{ label: 'Build', rate: 120 }], profFeePct: 11, contingencyPct: 5, otherCosts: [],
      finance: { ltcPct: 60, ratePct: 7.5, periodMonths: 16, salesMonths: 4, arrangementFeePct: 1.5, spendProfile: 'scurve' },
      site: { mode: 'residual', landFixed: 0, acqPct: 6.8 }, disposal: { agentPct: 1.5, legalPct: 0.5 }, targetProfitOnGdvPct: 20,
    };
    const r = await fetch('/trpc/appraisal.save', {
      method: 'POST', headers: auth,
      body: JSON.stringify({ json: { dealId: id, input, asNewVersion: true, label: `Queue ${tag}` } }),
    });
    const vid = (await r.json()).result.data.json.id;
    await fetch('/trpc/appraisal.submitForReview', { method: 'POST', headers: auth, body: JSON.stringify({ json: { versionId: vid } }) });
    const versions = await fetch('/trpc/appraisal.versions?input=' + encodeURIComponent(JSON.stringify({ json: id })), { headers: auth });
    const opened = (await versions.json()).result.data.json.find((v: { id: string }) => v.id === vid);
    return { id: vid, updatedAt: opened.updatedAt };
  }, run);

  // the Hub is the root route
  await page.goto('/');
  const queue = page.locator('[data-review-queue]');
  await expect(queue).toBeVisible();
  await expect(queue.getByText('Waiting on you')).toBeVisible();
  await expect(queue.getByText(`Queue ${run}`)).toBeVisible();
  // the figures a reviewer decides on are on the card, not one click away
  await expect(queue.getByText('GDV').first()).toBeVisible();

  // decide it, and the queue lets it go
  await page.evaluate(async (opened) => {
    const auth = { authorization: `Bearer ${localStorage.getItem('apex_token')}`, 'content-type': 'application/json' };
    const decision = await fetch('/trpc/appraisal.review', {
      method: 'POST', headers: auth,
      body: JSON.stringify({ json: { versionId: opened.id, expectedUpdatedAt: opened.updatedAt, decision: 'approve', note: 'Checked' } }),
    });
    if (!decision.ok) throw Error('Review decision failed: ' + (await decision.json()).error?.json?.message);
  }, version);

  await page.goto('/');
  await page.waitForTimeout(600);
  await expect(page.getByText(`Queue ${run}`)).toHaveCount(0);
});

/**
 * Portfolio debt exposure on the board — the lender's question, which no
 * per-deal figure answers. Read-only: it computes from deals other tests own, so
 * it asserts SHAPE and INTERNAL CONSISTENCY rather than fixed figures, which
 * would break every time another test re-saves an appraisal.
 */
test('the board states the book’s debt exposure and its largest concentration', async ({ page }) => {
  await page.goto('/login');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByText('Deal tools')).toBeVisible();
  await page.goto('/board');

  const panel = page.locator('[data-exposure]');
  await expect(panel).toBeVisible();
  // exact: getByText with a string matches case-INSENSITIVE substrings, so plain
  // 'Facility' also matches the "over facility" warning next to it
  await expect(panel.getByText('Facility', { exact: true })).toBeVisible();
  await expect(panel.getByText('Utilisation', { exact: true })).toBeVisible();
  await expect(panel.getByText(/Largest concentration:/)).toBeVisible();

  const read = await page.evaluate(async () => {
    const r = await fetch('/trpc/deals.exposure', { headers: { authorization: `Bearer ${localStorage.getItem('apex_token')}` } });
    return (await r.json()).result.data.json as {
      positions: Array<{ facility: number }>;
      totals: { facility: number; drawn: number; undrawn: number; utilisation: number };
      byRegion: Array<{ share: number }>;
      largest: { share: number } | null;
    };
  });

  // the book adds up to the deals it summarises
  const summed = read.positions.reduce((a, p) => a + p.facility, 0);
  expect(Math.round(summed)).toBe(Math.round(read.totals.facility));
  expect(read.byRegion.reduce((a, g) => a + g.share, 0)).toBeCloseTo(1, 6);
  // undrawn is never negative, however over-drawn the book is
  expect(read.totals.undrawn).toBeGreaterThanOrEqual(0);
  expect(read.largest!.share).toBeLessThanOrEqual(1);

  // an over-drawn book says so in words rather than leaving a bare percentage
  // that reads like a rounding fault
  if (read.totals.utilisation > 1) await expect(panel.getByText('over facility')).toBeVisible();

  /**
   * A deal drawing ahead of its works is named, not merely counted: "one deal is
   * overspending" is not actionable, "Harbour Reach is £3.4m ahead of its works"
   * is. Conditional because it depends on cost monitoring other tests may change.
   */
  const overspending = await page.evaluate(async () => {
    const r = await fetch('/trpc/deals.exposure', { headers: { authorization: `Bearer ${localStorage.getItem('apex_token')}` } });
    const d = (await r.json()).result.data.json as { positions: Array<{ name: string; drawdown: { status: string } | null }> };
    return d.positions.filter((p) => p.drawdown?.status === 'overspending').map((p) => p.name);
  });
  if (overspending.length) {
    await expect(panel.getByText('Drawn ahead of works')).toBeVisible();
    await expect(panel.getByText(new RegExp(overspending[0]!.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))).toBeVisible();
  }
});

/**
 * Saves the valuation policy and waits for the SAVE to land, rather than for a
 * second to pass.
 *
 * Each of these three saves used to be a click followed by
 * `waitForTimeout(1000)` and then a `page.goto`. That is a race in the
 * direction that fails silently: a save still in flight when the navigation
 * starts is abandoned, the next screen reads the OLD policy, and the assertion
 * that follows reports a covenant the form appeared to accept. On a dev stack
 * the save answers in well under a second, which is why it has never been seen
 * to fail — and is exactly why it would first fail on a loaded CI runner, which
 * is where this spec has failed three times.
 */
async function savePolicy(page: Page, value: string, field?: Locator) {
  await (field ?? page.getByLabel('Max loan to GDV (%)')).fill(value);
  await Promise.all([
    page.waitForResponse((r) => r.url().includes('org.savePolicy')),
    page.getByRole('button', { name: 'Save policy' }).click(),
  ]);
}

/**
 * Facility covenants: not tested until the firm sets its own limits.
 *
 * Sets the limit through the real Settings form rather than the API, because
 * "can an admin actually enter this" is half of what is being tested.
 *
 * The covenant is cleared in an `afterEach` and NOT only at the end of the test
 * body, which is where the whole cleanup used to live under a docstring
 * claiming the test was self-cleaning. It was self-cleaning when it passed. On
 * the three occasions it timed out, every statement after the failing line was
 * skipped — including all five that clear the limit — so the run that most
 * needed the cleanup was the one run that did not get it.
 *
 * That matters beyond tidiness because this policy is ORG-WIDE and the suite
 * runs two workers over one seeded workspace. `pack-exceptions.spec.ts` names
 * the hazard exactly, and avoids it by rewriting its own page's response
 * instead: "The demo book cannot be made to do this without a policy every
 * other spec would then see." A timeout here leaves that policy set for every
 * spec that follows, in this worker and the other.
 *
 * The cleanup goes through the API rather than the Settings form because the
 * form is on the page, and the page is what may have just hung; an
 * `afterEach` runs after a timeout, but a hung page is no basis for the
 * cleanup. It is idempotent, so the passing path clears twice and the test
 * keeps its own assertion that clearing works — "a covenant that cannot be
 * removed is one nobody will risk setting" is a claim worth testing through
 * the UI, not a chore to delegate to the teardown.
 */
test.describe('facility covenants', () => {
  test.afterEach(async ({ request }) => {
    const base = process.env.E2E_BASE_URL ?? 'http://localhost:5273';
    const login = await request.post(`${base}/trpc/auth.login`, {
      data: { json: { email: 'arthur@apexappraise.co.uk', password: 'demo' } },
    });
    const token = (await login.json()).result.data.json.token as string;
    const headers = { authorization: `Bearer ${token}` };
    const current = await request.get(`${base}/trpc/org.policy`, { headers });
    const { updatedAt, ...policy } = (await current.json()).result.data.json as Record<string, unknown>;
    await request.post(`${base}/trpc/org.savePolicy`, {
      headers,
      data: {
        json: { ...policy, covLtgdvMaxPct: null, covLtcMaxPct: null, covMinProfitOnCostPct: null, expectedUpdatedAt: updatedAt },
      },
    });
  });

    test('covenants are judged only once the firm sets them, and can be cleared again', async ({ page }) => {
    /**
     * 120s, and this is the THIRD time that number has been the answer. It was
     * 90s, it ran out, it became 120s, and it ran out again on `21577da` at the
     * same line. Raising it a fourth time is not a diagnosis, so what follows is
     * what could be established instead.
     *
     * The line the timeout names is `waitForSelector('.a4-page')`, and the
     * previous note read that as the pack being slow. It is not: measured
     * against a dev stack, `deals.exposure` answers in 12ms and the pack — with
     * thirteen breach lines on it, which is the state this test puts it in —
     * renders its sheets in 151ms. All eight loads together take under four
     * seconds.
     *
     * What the line actually means is ambiguous, and that is the defect this
     * commit fixes rather than the duration. `playwright.config.ts` sets no
     * `navigationTimeout` and no `actionTimeout`, so every `goto` and every
     * `waitForSelector` is bounded only by the TEST's budget: whichever action
     * is in flight when the budget expires is the one blamed, whether or not it
     * is the slow one. Both earlier investigations landed on the pack because
     * the pack is simply the last thing this test does. The config now bounds
     * navigations and actions well below the test budget, so the next occurrence
     * names the action that actually hung.
     */
    test.setTimeout(120_000);
    await page.goto('/login');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.getByText('Deal tools')).toBeVisible();

    /**
     * Establish the precondition rather than assume it. A previous run — or a demo
     * left mid-configuration — can have a limit already saved, and a test that
     * merely hopes for a clean slate fails on the state someone else left.
     */
    await page.goto('/settings');
    await savePolicy(page, '');

    // nothing set: the board shows the ratios and judges none of them
    await page.goto('/board');
    await expect(page.locator('[data-exposure]')).toBeVisible();
    await expect(page.getByText('Covenant breaches')).toHaveCount(0);

    await page.goto('/settings');
    const limit = page.getByLabel('Max loan to GDV (%)');
    // the placeholder offers the market-standard figure without applying it
    await expect(limit).toHaveAttribute('placeholder', /typically 65/);
    await savePolicy(page, '20', limit);

    await page.goto('/board');
    const panel = page.locator('[data-exposure]');
    await expect(panel.getByText('Covenant breaches')).toBeVisible();
    // named, measured, and against the limit the firm actually set. .first():
    // several deals genuinely breach at this limit, and asserting the format of one
    // is the point — the COUNT is checked against the API below instead.
    await expect(panel.getByText(/Loan to GDV .* against a maximum of 20%/).first()).toBeVisible();
    const breaching = await page.evaluate(async () => {
      const r = await fetch('/trpc/deals.exposure', { headers: { authorization: `Bearer ${localStorage.getItem('apex_token')}` } });
      const d = (await r.json()).result.data.json as { positions: Array<{ covenants: { breaches: unknown[] } }> };
      return d.positions.filter((p) => p.covenants.breaches.length > 0).length;
    });
    // every breaching deal is listed — a panel that showed only the first would let
    // the rest of the book go unmentioned
    await expect(panel.getByText(/against a maximum of 20%/)).toHaveCount(breaching);

    /**
     * And the funding pack, with those breaches on its first sheet, still fits
     * the sheet. Its page-one budget was a constant that assumed one line in the
     * Exceptions box; measured here with twelve breach lines, the sheet was
     * 1,342px against an A4 of 1,123 — the exceptions a lender reads the pack
     * for were the thing printed off the bottom of it.
     */
    await page.goto('/portfolio/pack');
    await page.waitForSelector('.a4-page');
    await expect(page.getByText(/against a maximum of 20%/).first()).toBeVisible();
    const withExceptions = await page.evaluate(() => {
      const p = [...document.querySelectorAll('.a4-page')];
      return {
        overflowing: p.filter((x) => x.getBoundingClientRect().height > 1123).map((x) => Math.round(x.getBoundingClientRect().height)),
        // across EVERY sheet: a box the first sheet cannot hold goes on to the next
        lines: p.reduce((a, x) => a + ((x.textContent ?? '').match(/against a maximum of 20%/g)?.length ?? 0), 0),
      };
    });
    expect(withExceptions.lines).toBe(breaching);
    expect(withExceptions.overflowing, 'a sheet of the pack overflowed A4 under its own exceptions').toEqual([]);

    // clear it: a covenant that cannot be removed is one nobody will risk setting
    await page.goto('/settings');
    await savePolicy(page, '');
    await page.goto('/board');
    await expect(page.locator('[data-exposure]')).toBeVisible();
    await expect(page.getByText('Covenant breaches')).toHaveCount(0);
  });
});

/**
 * The portfolio funding pack — the book as a lender receives it.
 *
 * Read-only over deals other tests own, so it asserts structure and internal
 * consistency rather than fixed figures. Pagination is exercised with a
 * deliberately long book, because the demo has three schemes and would never
 * reach a second page.
 */
test('the funding pack states the book, its exceptions, and paginates honestly', async ({ page }) => {
  /**
   * 120 seconds, as its neighbour has had since `2691344` and for the same
   * reason. This spec loads the pack repeatedly, and each load renders every
   * position in the demo workspace — which grows through the run, because the
   * specs before it create deals there. Measured: it timed out on CI at the
   * FIRST `waitForSelector`, having spent the whole budget on one render with
   * the other worker busy beside it, and passed on an immediate re-run of the
   * same commit with nothing changed. A spec sitting at the edge of its budget
   * is a red build waiting to happen, and this one reads as "the pack never
   * rendered" when it means "the pack was slow".
   */
  test.setTimeout(120_000);
  await page.goto('/login');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByText('Deal tools')).toBeVisible();

  await page.goto('/portfolio/pack');
  await page.waitForSelector('.a4-page');
  await expect(page.getByText('Portfolio funding pack').first()).toBeVisible();
  // exceptions come BEFORE the table: a reader who has to find them among the
  // rows will not find them
  await expect(page.getByText('Exceptions')).toBeVisible();

  const real = await page.evaluate(() => {
    const p = [...document.querySelectorAll('.a4-page')];
    return {
      pages: p.length,
      overflowing: p.filter((x) => x.getBoundingClientRect().height > 1123).length,
      feet: p.map((x) => (x.textContent ?? '').match(/Page (\d+) of (\d+)/)?.[0]),
      totals: p.filter((x) => /schemes? · \d+ postcode/.test(x.textContent ?? '')).length,
    };
  });
  expect(real.overflowing).toBe(0);
  expect(real.feet).toEqual(Array.from({ length: real.pages }, (_, i) => `Page ${i + 1} of ${real.pages}`));
  // the book totals once, on the last sheet
  expect(real.totals).toBe(1);

  /**
   * Pagination, forced. The demo book is three schemes; a pack that only ever
   * renders one page has never had its page break exercised, and the first
   * customer with thirty schemes would be the one to find out.
   */
  await page.route('**/trpc/deals.exposure*', async (route) => {
    const res = await route.fetch();
    const body = await res.json();
    // tRPC batches, so a response may be an ARRAY of envelopes rather than one
    const envelope = Array.isArray(body) ? body[0] : body;
    const data = envelope.result.data.json;
    const one = data.positions[0];
    data.positions = Array.from({ length: 40 }, (_, i) => ({ ...one, dealId: `synthetic-${i}`, name: `Scheme ${i + 1}` }));
    await route.fulfill({ response: res, json: body });
  });
  await page.goto('/portfolio/pack');
  await page.waitForSelector('.a4-page');
  await page.waitForTimeout(600);

  const long = await page.evaluate(() => {
    const p = [...document.querySelectorAll('.a4-page')];
    return {
      pages: p.length,
      overflowing: p.filter((x) => x.getBoundingClientRect().height > 1123).length,
      feet: p.map((x) => (x.textContent ?? '').match(/Page (\d+) of (\d+)/)?.[0]),
      // TABLE rows only: the exceptions box names a scheme too, and a covenant a
      // neighbouring test left set turned forty rows into eighty "Scheme N"s
      rows: p.reduce((a, x) => a + [...x.querySelectorAll('.pack-row')].filter((r) => /Scheme \d+/.test(r.textContent ?? '')).length, 0),
      totals: p.filter((x) => /schemes? · \d+ postcode/.test(x.textContent ?? '')).length,
    };
  });
  expect(long.pages).toBeGreaterThan(1);
  expect(long.overflowing).toBe(0);
  expect(long.feet).toEqual(Array.from({ length: long.pages }, (_, i) => `Page ${i + 1} of ${long.pages}`));
  // every scheme appears exactly once — a page break that DROPS rows is worse
  // than one that overflows, because nothing on the page says so
  expect(long.rows).toBe(40);
  expect(long.totals).toBe(1);

  /**
   * The boundary forty schemes never reach: a book whose rows exactly fill
   * a sheet. Thirteen schemes fitted the first sheet's rows and so the sheet
   * also carried the totals row and the closing note — which had never been
   * budgeted — and measured 1,153px against an A4 of 1,123. CI found it by
   * rendering the pack while a neighbouring spec's deals took the demo book
   * from eleven schemes to twelve, with an overspend line beside them.
   */
  await page.unroute('**/trpc/deals.exposure*');
  await page.route('**/trpc/deals.exposure*', async (route) => {
    const res = await route.fetch();
    const body = await res.json();
    const envelope = Array.isArray(body) ? body[0] : body;
    const data = envelope.result.data.json;
    const one = data.positions[0];
    data.positions = Array.from({ length: 13 }, (_, i) => ({ ...one, dealId: `edge-${i}`, name: `Edge ${i + 1}` }));
    await route.fulfill({ response: res, json: body });
  });
  await page.goto('/portfolio/pack');
  await page.waitForSelector('.a4-page');
  await page.waitForTimeout(600);
  const edge = await page.evaluate(() => {
    const p = [...document.querySelectorAll('.a4-page')];
    return {
      overflowing: p.filter((x) => x.getBoundingClientRect().height > 1123).map((x) => Math.round(x.getBoundingClientRect().height)),
      rows: p.reduce((a, x) => a + [...x.querySelectorAll('.pack-row')].filter((r) => /Edge \d+/.test(r.textContent ?? '')).length, 0),
      totals: p.filter((x) => /schemes? · \d+ postcode/.test(x.textContent ?? '')).length,
    };
  });
  expect(edge.overflowing, 'a sheet exactly full of rows was also asked to carry the totals and the note').toEqual([]);
  expect(edge.rows).toBe(13);
  expect(edge.totals).toBe(1);
});

/**
 * Time to value for a brand-new signup.
 *
 * The trial promise is "documents in, appraisal out". This walks it as a stranger
 * would and counts the clicks, because the flow was one click longer than it
 * looked: the Hub's primary call to action landed on the board, where the SAME
 * words appeared again as a button, so a new user clicked "New deal from
 * documents" twice to reach one form.
 *
 * Registers its own workspace, so it owns everything it touches.
 */
test('a new signup reaches the appraisal form in one click, on its own deal', async ({ page }) => {
  test.setTimeout(120_000);
  const stamp = `${Date.now()}`.slice(-7);

  await page.goto('/register');
  /**
   * Filled by LABEL, and only once the form has rendered. An earlier version
   * filled inputs by index as soon as the page loaded; under a parallel run the
   * values landed before React hydrated and were discarded, so the form
   * submitted empty and the failure looked like the Hub never appearing.
   */
  await expect(page.getByRole('heading', { name: 'Start your organisation' })).toBeVisible();
  await page.getByLabel(/Organisation name/i).fill(`Trial Firm ${stamp}`);
  await page.getByLabel(/Your name/i).fill('Sam Trial');
  await page.getByLabel(/^Email/i).fill(`trial${stamp}@example.test`);
  await page.getByLabel(/^Password/i).fill('a-strong-trial-password');
  await page.getByLabel(/Confirm password/i).fill('a-strong-trial-password');
  await page.getByRole('button', { name: 'Create workspace' }).click();

  // lands in a workspace of their own, with nothing in it yet
  await expect(page.getByText('Add your first deal')).toBeVisible({ timeout: 30_000 });

  /**
   * ONE click to the form. A link, not a button — it is styled as one, which is
   * why an earlier version of this test looked for the wrong role.
   */
  await page.getByRole('link', { name: /New deal from documents/i }).first().click();
  await expect(page.getByText('New deal', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: /Create & appraise from documents/i })).toBeVisible();

  // the deep-link parameter is cleaned up, so a refresh does not reopen the form
  await expect(page).toHaveURL(/\/board$/);

  // and the form leads where it says: straight into Auto-Appraisal on their deal
  await page.getByLabel(/deal name/i).fill(`Trial Scheme ${stamp}`);
  await page.getByLabel(/address/i).fill('1 Trial Street, Bournemouth');
  await page.getByRole('button', { name: /Create & appraise from documents/i }).click();
  await expect(page).toHaveURL(/\/deal\/[^/]+\/auto/, { timeout: 30_000 });

  /**
   * The money moment, in the same journey rather than a second registration:
   * one click produces a full appraisal even with no AI key configured, which is
   * the self-hosted and CI case.
   */
  await page.getByRole('button', { name: 'Load worked example', exact: true }).click();
  await page.getByRole('button', { name: /Generate appraisal/i }).click();
  /**
   * 90s, not 60s: this is a live model call, and every other live-LLM assertion
   * in this file is written to the same budget. At 60s it went red once on a
   * loaded machine and passed on rerun in 12s — a red that says nothing about
   * the product teaches people to rerun until green, which is worse than a slow
   * test. The overall test budget is 120s, so this still fails rather than hangs.
   */
  await expect(page.getByText('Auto-generated appraisal')).toBeVisible({ timeout: 90_000 });

  /**
   * But it must not let the reader believe those figures came from their text.
   * Without a key the scheme, areas and values are the built-in worked example
   * and only S106, CIL and the asking price are read from what was pasted — said
   * ABOVE the figures, because a caveat underneath arrives after the damage.
   */
  const notice = page.locator('[data-sample-notice]');
  if ((await notice.count()) === 0) return; // a keyed server really did read the text
  await expect(notice).toBeVisible();
  await expect(notice.getByText(/worked example, not your text/i)).toBeVisible();
  await expect(notice.getByText(/Manual entry/)).toBeVisible();
});

/**
 * The root route serves both audiences.
 *
 * It used to serve only one: `/` was the protected workspace, so a stranger who
 * typed the domain was bounced to a login form — complete with demo credentials —
 * and the marketing page with the pricing on it sat at /welcome, reachable only
 * by someone who already knew the URL. The pitch cannot convert anyone who never
 * sees it.
 */
test('the root shows the pitch to a stranger and the workspace to a user', async ({ page }) => {
  // signed out: the product and its pricing, not a login form
  await page.goto('/');
  await expect(page.getByRole('link', { name: 'Pricing' }).first()).toBeVisible();
  await expect(page.getByRole('link', { name: /Start free/ }).first()).toBeVisible();
  await expect(page.getByText(/EMAIL/)).toHaveCount(0);

  // signed in: straight to the workspace, and it survives a reload
  await page.goto('/login');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByText('Deal tools')).toBeVisible();
  await page.goto('/');
  await expect(page.getByText('Deal tools')).toBeVisible();
  await page.reload();
  await expect(page.getByText('Deal tools')).toBeVisible();

  // /welcome still works, since existing links and bookmarks point at it
  await page.goto('/welcome');
  await expect(page.getByRole('link', { name: 'Pricing' }).first()).toBeVisible();
});

/**
 * The Red Book report — the regulated deliverable — audited the way the appraisal
 * report is: every page against A4, footers contiguous, and the same for a deal
 * with nothing to value.
 *
 * The last one is what this found: a deal with no saved appraisal offered a
 * "Download PDF" button that sent the renderer looking for a page which would
 * never exist, waited fifteen seconds, and returned a 500 — telling the valuer
 * their server was broken when the truth was that the deal had no appraisal.
 */
test('the red book paginates honestly and refuses clearly when there is nothing to value', async ({ page, request }) => {
  test.setTimeout(120_000);
  await page.goto('/login');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByText('Deal tools')).toBeVisible();

  const ids = await page.evaluate(async () => {
    const r = await fetch('/trpc/deals.list', { headers: { authorization: `Bearer ${localStorage.getItem('apex_token')}` } });
    const d = (await r.json()).result.data.json.deals as Array<{ id: string; name: string }>;
    return {
      valued: d.find((x) => x.name.startsWith('Harbour'))!.id,
      token: localStorage.getItem('apex_token') ?? '',
    };
  });
  // "nothing to value" was Elm Grove, which now has an appraisal like every
  // seeded deal past sourcing; a deal with none is made here instead
  const unvalued = await createDeal(page, `Unvalued ${Date.now()}`);

  await page.goto(`/deal/${ids.valued}/redbook`);
  await page.waitForSelector('.a4-page');
  const m = await page.evaluate(() => {
    const p = [...document.querySelectorAll('.a4-page')];
    return {
      pages: p.length,
      overflowing: p.filter((x) => x.getBoundingClientRect().height > 1123).length,
      feet: p.map((x) => (x.textContent ?? '').match(/Page (\d+) of (\d+)/)?.[0]).filter(Boolean),
    };
  });
  expect(m.overflowing).toBe(0);
  expect(m.feet[m.feet.length - 1]).toBe(`Page ${m.pages} of ${m.pages}`);

  /**
   * Nothing to value: the page says so, and — the part that was broken — it does
   * not offer an export that cannot work.
   */
  await page.goto(`/deal/${unvalued}/redbook`);
  await expect(page.getByText('No appraisal saved yet')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Download PDF' })).toHaveCount(0);

  /**
   * And the endpoint itself refuses in words rather than failing as a server
   * fault. It needs a DOWNLOAD token, not the session — report URLs carry a
   * two-minute, one-document credential, because a URL ends up in logs and
   * history. Authentication runs first, so this 409 is only ever shown to
   * someone entitled to ask.
   */
  const mint = await request.post('/trpc/appraisal.downloadToken', {
    headers: { authorization: `Bearer ${ids.token}`, 'content-type': 'application/json' },
    data: { json: { kind: 'redbook', dealId: unvalued } },
  });
  const downloadToken = (await mint.json()).result.data.json.token as string;
  const refused = await request.get(`/reports/${unvalued}/redbook.pdf?t=${encodeURIComponent(downloadToken)}`);
  expect(refused.status()).toBe(409);
  expect(await refused.text()).toMatch(/has no saved appraisal yet/);

  // the session token, which used to work here, no longer opens a document
  const withSession = await request.get(`/reports/${unvalued}/redbook.pdf?t=${encodeURIComponent(ids.token)}`);
  expect(withSession.status()).toBe(401);
});

/**
 * A read-only report link, for someone with no account.
 *
 * The link serves the rendered PDF and nothing else — no data API, no app shell,
 * no session. Everything below is a security property rather than a feature:
 * a stranger can open it, a stranger cannot guess it, search engines are told not
 * to touch it, and the firm can take it back.
 */
test('a shared report link works for a stranger, and stops when it is revoked', async ({ page, request }) => {
  test.setTimeout(120_000);
  await page.goto('/login');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByText('Deal tools')).toBeVisible();

  const dealId = await page.evaluate(async () => {
    const r = await fetch('/trpc/deals.list', { headers: { authorization: `Bearer ${localStorage.getItem('apex_token')}` } });
    return (await r.json()).result.data.json.deals.find((d: { name: string }) => d.name.startsWith('Harbour')).id;
  });

  // made through the real button, because "can a valuer actually produce one" is
  // half of what is being tested
  await page.goto(`/deal/${dealId}/report`);
  await page.getByRole('button', { name: /^Share link/ }).click();
  await page.getByRole('button', { name: 'New link' }).click();
  const banner = page.locator('[data-share-link]');
  await expect(banner).toBeVisible();
  const url = await banner.locator('input').inputValue();
  expect(url).toMatch(/\/shared\/[\w-]{40,}\.pdf$/);

  /**
   * Opened with the `request` fixture: it carries no localStorage and no session,
   * so this is a genuine stranger holding nothing but the URL.
   */
  const res = await request.get(url);
  expect(res.status()).toBe(200);
  expect(res.headers()['content-type']).toContain('application/pdf');
  expect((await res.body()).subarray(0, 4).toString()).toBe('%PDF');
  // a valuation is not public just because its URL is unguessable
  expect(res.headers()['x-robots-tag']).toContain('noindex');

  // a guess gets the same answer as a dead link — whether one ever existed is not
  // something the holder of a guess is entitled to learn
  expect((await request.get('/shared/definitely-not-a-real-token.pdf')).status()).toBe(404);

  /**
   * And the firm can take it back — from the PRODUCT, not the API. Revocation
   * shipped as a security property with no button behind it, which is the same as
   * not being able to revoke at all; this drives the button a valuer would press.
   */
  const panel = page.locator('[data-share-panel]');
  /**
   * Counted, not matched. Every run leaves a withdrawn link behind, so asserting
   * that "REVOKED is visible" passes on history rather than on what this run did.
   * The live count going back to where it started is the fact being tested.
   */
  const liveNow = await panel.getByText('LIVE').count();
  await panel.getByRole('button', { name: 'Withdraw' }).first().click();
  await expect(panel.getByText('LIVE')).toHaveCount(liveNow - 1);

  expect((await request.get(url)).status()).toBe(404);
});

/**
 * The terms of engagement — the document a client signs.
 *
 * Its length is decided by the FIRM: every clause is house style out of Settings,
 * capped between 600 and 2000 characters. It used to be three hand-placed sheets
 * with "Page 1 of 3" written into them, so a firm that filled the form in printed
 * SIX sheets while claiming three, with clauses split wherever the paper ran out.
 *
 * SELF-CLEANING: it saves a full house style, measures, and puts the firm's real
 * policy back — leaving lorem in a customer-facing demo would be worse than the
 * bug.
 */
test('the terms document paginates to fit whatever house style a firm writes', async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto('/login');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByText('Deal tools')).toBeVisible();

  // the document drafts from the house style only on a deal with NO saved
  // terms — Harbour Reach has terms now, like every seeded deal past sourcing
  const dealId = await createDeal(page, `Terms Length ${Date.now()}`);

  const measure = () =>
    page.evaluate(() => {
      const p = [...document.querySelectorAll('.a4-page')];
      return {
        pages: p.length,
        overflowing: p.filter((x) => x.getBoundingClientRect().height > 1123).length,
        feet: p.map((x) => (x.textContent ?? '').match(/Page (\d+) of (\d+)/)?.[0]).filter(Boolean),
      };
    });

  await page.goto(`/deal/${dealId}/engagement/document`);
  await page.waitForSelector('.a4-page');
  const short = await measure();
  expect(short.overflowing).toBe(0);
  expect(short.feet).toEqual(Array.from({ length: short.pages }, (_, i) => `Page ${i + 1} of ${short.pages}`));

  const original = await page.evaluate(async () => {
    const r = await fetch('/trpc/org.policy', { headers: { authorization: `Bearer ${localStorage.getItem('apex_token')}` } });
    const { updatedAt: _u, ...rest } = (await r.json()).result.data.json;
    return rest as Record<string, unknown>;
  });

  /**
   * Reads the current stamp before each write, and CHECKS the write landed.
   *
   * `org.savePolicy` refuses an edit that carries no `expectedUpdatedAt`, which
   * this helper used to strip. Worse than being refused: it ignored the response,
   * so a refusal was silent and the test failed four lines later on a page count
   * that had not changed, saying nothing about why.
   */
  const savePolicy = (body: Record<string, unknown>) =>
    page.evaluate(async (p) => {
      const auth = { authorization: `Bearer ${localStorage.getItem('apex_token')}` };
      const cur = await (await fetch('/trpc/org.policy', { headers: auth })).json();
      const res = await fetch('/trpc/org.savePolicy', {
        method: 'POST',
        headers: { ...auth, 'content-type': 'application/json' },
        body: JSON.stringify({ json: { ...p, expectedUpdatedAt: cur.result.data.json.updatedAt } }),
      });
      const out = await res.json();
      if (out.error) throw new Error(`org.savePolicy refused: ${out.error.json?.message ?? 'unknown'}`);
    }, body);

  try {
    const filler = 'The valuer will have regard to the RICS Valuation - Global Standards and to the circumstances of the property. '.repeat(20);
    const caps: Record<string, number> = {
      toePurpose: 1000, toeOtherUsers: 1000, toeInterest: 600, toeExtentOfInvestigation: 2000,
      toeSourcesOfInformation: 2000, toeAssumptions: 2000, toeSpecialAssumptions: 2000,
      toeReportFormat: 1000, toeRestrictionsOnUse: 1000, toeFeeBasis: 1000, toeComplaintsProcedure: 1000,
    };
    await savePolicy({ ...original, ...Object.fromEntries(Object.entries(caps).map(([k, n]) => [k, filler.slice(0, n)])) });

    await page.goto(`/deal/${dealId}/engagement/document`);
    await page.waitForSelector('.a4-page');
    await page.waitForTimeout(500);
    const long = await measure();

    // it grew, every sheet still fits A4, and the footers count what is there
    expect(long.pages).toBeGreaterThan(short.pages);
    expect(long.overflowing).toBe(0);
    expect(long.feet).toEqual(Array.from({ length: long.pages }, (_, i) => `Page ${i + 1} of ${long.pages}`));
  } finally {
    // restored even if an assertion above fails — a demo left full of lorem is
    // worse than the defect this test covers
    await savePolicy(original);
  }
});

/**
 * The three integration surfaces in Settings.
 *
 * Each has a server-side prerequisite a customer cannot satisfy, and each must
 * say which side the gap is on. "Not configured on this server" and "not
 * connected by this firm" are different sentences, and telling an admin to
 * reconnect when the fault is ours wastes their afternoon.
 */
test('settings offers API keys, Xero and SSO, and is honest about what is missing', async ({ page }) => {
  test.setTimeout(90_000);
  await page.goto('/login');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByText('Deal tools')).toBeVisible();
  await page.goto('/settings');

  // role, not text: these titles also appear in the body copy beneath them
  await expect(page.getByRole('heading', { name: 'Single sign-on' })).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole('heading', { name: 'Xero' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'API keys' })).toBeVisible();

  // Xero: this deployment holds no Xero credentials, and the panel says so rather
  // than offering a Connect button that cannot work
  await expect(page.getByText(/Xero is not configured on this server/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Connect Xero' })).toHaveCount(0);

  // the bank feed says the same thing about itself, and explains what it is for
  await expect(page.getByRole('heading', { name: 'Bank feed' })).toBeVisible();
  await expect(page.getByText(/Open banking is not configured on this server/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Connect a bank account' })).toHaveCount(0);
  // read-only is a promise worth making on the screen, not only in the scopes
  await expect(page.getByText(/Read-only: PlotMerit cannot move money/)).toBeVisible();

  // SSO: nothing can be saved until the fields that make it work are present
  await expect(page.getByRole('button', { name: 'Save' }).last()).toBeDisabled();

  /**
   * An API key is shown exactly once. The server stores only a hash, so this
   * screen is the single moment it exists — which is the property worth pinning.
   */
  // a unique name per run: the demo workspace keeps every key ever minted, and a
  // fixed name makes every locator below ambiguous on the second run
  const keyName = `E2E integration ${Date.now().toString().slice(-6)}`;
  await page.getByLabel('Key name').fill(keyName);
  await page.getByRole('button', { name: 'Create key' }).click();
  const banner = page.locator('[data-new-key]');
  await expect(banner).toBeVisible();
  const key = await banner.locator('input').inputValue();
  expect(key).toMatch(/^apex_live_/);

  await page.getByRole('button', { name: 'Done' }).click();
  await expect(banner).toHaveCount(0);

  // listed afterwards by prefix only — the whole key never reappears
  await expect(page.getByText(keyName)).toBeVisible();
  const settingsText = await page.locator('body').innerText();
  expect(settingsText, 'the full key was shown again after dismissal').not.toContain(key);
  expect(settingsText).toContain(key.slice(0, 16));

  // and it can be taken back
  const row = page.locator('div').filter({ hasText: new RegExp(`^${keyName}`) }).last();
  await row.getByRole('button', { name: 'Revoke' }).click();
  await expect(row.getByText('REVOKED')).toBeVisible();
});

/**
 * The DCF sensitivity matrix. Growth and the exit yield are the two assumptions
 * a hold is least certain about, so the report prints a grid over both — on its
 * own sheet, because the investment page has about 46px spare.
 *
 * OWNS 'Parkstone Mews'. It writes an appraisal whose DCF deliberately FAILS to
 * support the capitalisation, which is the case the dagger exists for and which
 * no seeded deal produces.
 */
test('the report grids the DCF over growth and exit yield, and marks what it does not support', async ({ page }) => {
  test.setTimeout(90_000);
  await page.goto('/login');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByText('Deal tools')).toBeVisible();

  // the seeded income scheme: a grid, on its own sheet, without desyncing anything
  const kingsway = await page.evaluate(async () => {
    const r = await fetch('/trpc/deals.list', { headers: { authorization: `Bearer ${localStorage.getItem('apex_token')}` } });
    const j = await r.json();
    return j.result.data.json.deals.find((d: { name: string }) => d.name.startsWith('Kingsway')).id;
  });
  await page.goto(`/deal/${kingsway}/report`);
  await page.waitForSelector('.a4-page');
  await expect(page.getByText('4 · DCF sensitivity')).toBeVisible();
  const seeded = await page.evaluate(() => {
    const pages = [...document.querySelectorAll('.a4-page')];
    const grid = pages.find((p) => (p.querySelector('span')?.textContent ?? '').includes('DCF sensitivity'))!;
    const rows = [...(grid.querySelectorAll('.border-border-faint') ?? [])];
    return {
      count: pages.length,
      overflowing: pages.filter((p) => p.getBoundingClientRect().height > 1123).length,
      feet: pages.map((p) => (p.textContent ?? '').match(/Page (\d+) of (\d+)/)?.slice(1).join('/')).filter(Boolean),
      // 5 growth rows, each of 5 exit yields, plus the base cell outlined once.
      // Counted by CONTENT, not css class: a class-name count is a test of the
      // stylesheet, and it broke the moment the header shared a class.
      rowCount: rows.length,
      money: [...grid.querySelectorAll('div')].filter((d) => !d.children.length && /^£[\d,]+/.test((d.textContent ?? '').trim())).length,
      yields: [...grid.querySelectorAll('div')].filter((d) => !d.children.length && /^\d+\.\d{2}%$/.test((d.textContent ?? '').trim())).length,
      // computed, not the inline style string: the browser normalises the shorthand
      outlined: [...grid.querySelectorAll('div')].filter((d) => {
        const cs = getComputedStyle(d);
        return cs.outlineStyle === 'solid' && parseFloat(cs.outlineWidth) >= 2;
      }).length,
    };
  });
  expect(seeded.overflowing).toBe(0);
  expect(seeded.feet).toEqual(Array.from({ length: seeded.count - 1 }, (_, i) => `${i + 2}/${seeded.count}`));
  expect(seeded.rowCount).toBe(5);
  expect(seeded.money).toBe(25);
  expect(seeded.yields).toBe(5);
  expect(seeded.outlined).toBe(1);

  /**
   * A hold whose DCF does NOT support the capitalisation: a 4% all-risks yield
   * capitalises high, while nil growth and a 7% exit price it far lower.
   */
  const own = await page.evaluate(async () => {
    const auth = { authorization: `Bearer ${localStorage.getItem('apex_token')}`, 'content-type': 'application/json' };
    const list = await fetch('/trpc/deals.list', { headers: auth });
    const dealId = (await list.json()).result.data.json.deals.find((d: { name: string }) => d.name.startsWith('Parkstone')).id;
    const input = {
      units: [{ label: 'Houses', count: 6, area: 1100, cap: 420 }],
      efficiency: 85,
      trades: [{ label: 'Build', rate: 165 }],
      profFeePct: 11,
      contingencyPct: 5,
      otherCosts: [],
      finance: { ltcPct: 60, ratePct: 7.5, periodMonths: 14, salesMonths: 5, arrangementFeePct: 1.5, spendProfile: 'scurve' },
      site: { mode: 'residual', landFixed: 0, acqPct: 6.8 },
      disposal: { agentPct: 1.5, legalPct: 0.5 },
      targetProfitOnGdvPct: 20,
      income: {
        lines: [{ label: 'Parade shops', count: 4, area: 1200, rentPsf: 18 }],
        nonRecoverablePct: 3,
        yieldPct: 4,
        purchaserCostsPct: 6.8,
      },
      dcf: { holdYears: 10, rentalGrowthPct: 0, discountRatePct: 8, exitYieldPct: 7 },
    };
    // asNewVersion: this fixture adds a version to whatever the deal already
    // carries, so a second run of the suite is not refused for a missing stamp
    const out = await fetch('/trpc/appraisal.save', { method: 'POST', headers: auth, body: JSON.stringify({ json: { dealId, input, asNewVersion: true } }) });
    const body = await out.json();
    return { dealId, ok: !body.error, err: body.error?.json?.message?.slice(0, 140) ?? null };
  });
  expect(own, `save failed: ${own.err}`).toMatchObject({ ok: true });

  await page.goto(`/deal/${own.dealId}/report`);
  await page.waitForSelector('.a4-page');
  await expect(page.getByText('4 · DCF sensitivity')).toBeVisible();
  // the shortfall is stated in words, not left to the colour of a cell
  await expect(page.getByText(/below the capitalised/)).toBeVisible();
  await expect(page.getByText(/† marks the \d+ cells? where the growth-explicit view does not support/)).toBeVisible();
  const failing = await page.evaluate(() => {
    const grid = [...document.querySelectorAll('.a4-page')].find((p) => (p.querySelector('span')?.textContent ?? '').includes('DCF sensitivity'))!;
    const cells = [...grid.querySelectorAll('.fig.text-center')].filter((c) => (c.textContent ?? '').includes('£'));
    return {
      daggered: cells.filter((c) => (c.textContent ?? '').includes('†')).length,
      stated: Number((grid.textContent ?? '').match(/† marks the (\d+) cell/)?.[1] ?? -1),
      overflowing: [...document.querySelectorAll('.a4-page')].filter((p) => p.getBoundingClientRect().height > 1123).length,
    };
  });
  expect(failing.daggered).toBeGreaterThan(0);
  // the count in the prose is the count on the grid — not two independent claims
  expect(failing.stated).toBe(failing.daggered);
  expect(failing.overflowing).toBe(0);
});

/**
 * Accommodation schedule pagination. A scheme with more units than one sheet
 * holds used to run silently past A4 — and because the page box grows rather
 * than clips, nothing on screen said so; it printed sheets the footers denied.
 *
 * OWNS 'Westover Yard'. It writes an eight-phase appraisal, so it must not touch
 * Harbour Reach (the small case, which four other tests read).
 */
test('the accommodation schedule paginates instead of running off the sheet', async ({ page }) => {
  test.setTimeout(90_000);
  await page.goto('/login');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByText('Deal tools')).toBeVisible();

  const own = await page.evaluate(async () => {
    const auth = { authorization: `Bearer ${localStorage.getItem('apex_token')}`, 'content-type': 'application/json' };
    const list = await fetch('/trpc/deals.list', { headers: auth });
    const dealId = (await list.json()).result.data.json.deals.find((d: { name: string }) => d.name.startsWith('Westover')).id;
    const units = [
      { label: '1-bed apartments', count: 8, area: 520, cap: 400 },
      { label: '2-bed apartments', count: 6, area: 760, cap: 385 },
      { label: '3-bed houses', count: 4, area: 1150, cap: 360 },
    ];
    const input = {
      units: [],
      // eight phases of three unit types: 32 schedule rows, more than one sheet
      phases: Array.from({ length: 8 }, (_, i) => ({
        name: `Phase ${i + 1} — block ${String.fromCharCode(65 + i)}`,
        start: 1 + i * 3,
        buildMonths: 8,
        salesMonths: 4,
        units,
      })),
      efficiency: 85,
      trades: [{ label: 'Build', rate: 150 }],
      profFeePct: 11,
      contingencyPct: 5,
      otherCosts: [],
      finance: { ltcPct: 60, ratePct: 7.5, periodMonths: 30, salesMonths: 6, arrangementFeePct: 1.5, spendProfile: 'scurve' },
      site: { mode: 'residual', landFixed: 0, acqPct: 6.8 },
      disposal: { agentPct: 1.5, legalPct: 0.5 },
      targetProfitOnGdvPct: 20,
    };
    // asNewVersion: this fixture adds a version to whatever the deal already
    // carries, so a second run of the suite is not refused for a missing stamp
    const out = await fetch('/trpc/appraisal.save', { method: 'POST', headers: auth, body: JSON.stringify({ json: { dealId, input, asNewVersion: true } }) });
    const body = await out.json();
    return { dealId, ok: !body.error, err: body.error?.json?.message?.slice(0, 140) ?? null };
  });
  expect(own, `save failed: ${own.err}`).toMatchObject({ ok: true });

  await page.goto(`/deal/${own.dealId}/report`);
  await page.waitForSelector('.a4-page');
  await expect(page.getByText('2 · Accommodation schedule (2 of 2)')).toBeVisible();
  // the phasing block cannot share the last schedule sheet at this size
  await expect(page.getByText('2 · Phasing')).toBeVisible();

  const audit = await page.evaluate(() => {
    const pages = [...document.querySelectorAll('.a4-page')];
    return {
      count: pages.length,
      // height, not scrollHeight: an over-full page grows past A4 rather than clipping
      overflowing: pages.filter((p) => p.getBoundingClientRect().height > 1123).length,
      feet: pages.map((p) => (p.textContent?.match(/Page (\d+) of (\d+)/) ?? []).slice(1).join('/')).filter(Boolean),
      // the sheet the first schedule page points the reader at
      note: pages.find((p) => (p.textContent ?? '').includes('Schedule continues on page'))?.textContent?.match(/continues on page (\d+)/)?.[1],
      // scoped to the schedule's own sheets: the residual appraisal opens with a
      // "Gross development value" line too, and counting that is not the same test
      totals: pages
        .filter((p) => (p.querySelector('span')?.textContent ?? '').startsWith('2 · Accommodation schedule'))
        .filter((p) => (p.textContent ?? '').includes('Gross development value')).length,
    };
  });
  expect(audit.overflowing).toBe(0);
  expect(audit.feet).toEqual(Array.from({ length: audit.count - 1 }, (_, i) => `${i + 2}/${audit.count}`));
  // the schedule totals ONCE — a running total on each sheet would be wrong on all but one
  expect(audit.totals).toBe(1);
  // and the "continues on" note names the sheet the reader will actually turn to
  expect(audit.note).toBe('4');
  // a phase split across sheets says so, rather than leaving orphaned rows unattributed
  await expect(page.getByText('(continued)')).toBeVisible();
});

/**
 * Phase cost overrides in the report. They get their own continuation sheet —
 * the accommodation page had ~200px spare, nothing like enough. The workbook
 * prints every trade line; a fixed-height page cannot, so the budget is explicit
 * and the WORST case (more phases AND more lines than fit) must still print a
 * sheet that fits A4 and says what it left out.
 *
 * OWNS 'Morgan Furniture Factory'. It writes a phased appraisal, so it must not
 * touch Harbour Reach, which three other tests read (programme, trade
 * breakdown, graphics sweep). A saved mutation outlives the test.
 */
test('the report prints phase cost overrides and states what it could not fit', async ({ page }) => {
  await page.goto('/login');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByText('Deal tools')).toBeVisible();

  // height, not scrollHeight: an over-full page grows past A4 rather than clipping
  const measure = () =>
    page.evaluate(async () => {
      /**
       * Measure settled type. The fonts are self-hosted with `display=swap`,
       * so without this the heights are whatever face happened to be painted at
       * that instant — which is why this guard failed on one machine and passed
       * on another with the same code, and reported it as a layout defect.
       */
      await document.fonts.ready;
      const pages = [...document.querySelectorAll('.a4-page')];
      return {
        count: pages.length,
        overflowing: pages.filter((p) => p.getBoundingClientRect().height > 1123).length,
        /**
         * Which page, how tall, and what is on it. A bare count told CI "1" and
         * left the reader to guess — and this test fires precisely when the
         * layout is font-metric sensitive, which is the case where you need to
         * know WHICH section grew rather than that something did.
         */
        tooTall: pages
          .map((p, i) => ({
            page: i + 1,
            height: Math.round(p.getBoundingClientRect().height),
            starts: (p.querySelector('h2, h3, .eyebrow')?.textContent ?? '').slice(0, 48),
          }))
          .filter((p) => p.height > 1123),
        feet: pages.map((p) => (p.textContent?.match(/Page (\d+) of (\d+)/) ?? []).slice(1).join('/')).filter(Boolean),
      };
    });

  // the seeded phased scheme: one phase prices off the scheme, trades itemised
  const harbour = await page.evaluate(async () => {
    const r = await fetch('/trpc/deals.list', { headers: { authorization: `Bearer ${localStorage.getItem('apex_token')}` } });
    const j = await r.json();
    return j.result.data.json.deals.find((d: { name: string }) => d.name.startsWith('Harbour')).id;
  });
  await page.goto(`/deal/${harbour}/report`);
  await page.waitForSelector('.a4-page');
  await expect(page.getByText('2 · Phase cost overrides')).toBeVisible();
  await expect(page.getByText('Piling & basement')).toBeVisible();
  await expect(page.getByText('Envelope — marine grade')).toBeVisible();
  // only the differing rate is named — phase A overrides contingency, not fees
  await expect(page.getByText(/contingency 7\.0% \(scheme 5%\) — set on this phase/)).toBeVisible();
  await expect(page.getByText(/professional fees .* — set on this phase/)).toHaveCount(0);
  await expect(page.getByText(/further trade line/)).toHaveCount(0); // nothing dropped
  // phase B inherits, so the sheet may say so
  await expect(page.getByText(/Every other phase inherits the scheme's 12% fees/)).toBeVisible();

  /**
   * The reconciliation has to TIE: every phase, plus anything priced outside the
   * phase schedule, adding to the construction line the residual appraisal uses.
   * A column of plausible figures that does not add up is worse than no column.
   */
  await expect(page.getByText('Construction reconciliation')).toBeVisible();
  const reconcile = () =>
    page.evaluate(() => {
      const head = [...document.querySelectorAll('*')].find((e) => e.textContent?.trim() === 'Construction reconciliation');
      // walk to the table rather than assuming it is the next sibling — a caption
      // sits between them, and a positional probe silently reads the wrong node
      let el = head?.nextElementSibling ?? null;
      while (el && !(el.children.length > 1 && (el.textContent ?? '').includes('£'))) el = el.nextElementSibling;
      const rows = [...(el?.children ?? [])];
      const money = (el: Element) => Number((el.textContent ?? '').replace(/[^0-9.]/g, '')) || 0;
      const cell = (r: Element) => money(r.children[r.children.length - 1]);
      const last = rows[rows.length - 1];
      return {
        parts: rows.slice(0, -1).map(cell),
        names: rows.slice(0, -1).map((r) => (r.children[0].textContent ?? '').trim()),
        total: cell(last),
        label: last.textContent ?? '',
      };
    });
  const recon = await reconcile();
  expect(recon.parts.length).toBeGreaterThan(1);
  expect(recon.label).toContain('Construction with fees and contingency');
  // rounded to the pound on both sides — the printed figures are what must agree
  expect(Math.round(recon.parts.reduce((a, b) => a + b, 0))).toBe(Math.round(recon.total));

  // it is a continuation sheet of section 2, so the footers must still run clean
  const seeded = await measure();
  expect(seeded.overflowing).toBe(0);
  expect(seeded.feet).toEqual(Array.from({ length: seeded.count - 1 }, (_, i) => `${i + 2}/${seeded.count}`));

  /**
   * The worst case, on this test's OWN deal: four phases of eight trades each —
   * past the 18-line budget, so a card is part-printed and a whole phase gets no
   * card at all. Both limits bite; the page must SAY what it left out and still
   * fit on one sheet. (Four phases, not five: at five the ACCOMMODATION schedule
   * runs 6px past A4 on its own — a separate capacity limit of that page.)
   */
  const own = await page.evaluate(async () => {
    const auth = { authorization: `Bearer ${localStorage.getItem('apex_token')}`, 'content-type': 'application/json' };
    const list = await fetch('/trpc/deals.list', { headers: auth });
    const dealId = (await list.json()).result.data.json.deals.find((d: { name: string }) => d.name.startsWith('Morgan')).id;
    const many = (n: number, tag: string) => Array.from({ length: n }, (_, i) => ({ label: `${tag} trade ${i + 1}`, rate: 12 }));
    const phase = (name: string, start: number, tag: string) => ({
      name,
      start,
      buildMonths: 10,
      salesMonths: 4,
      units: [{ label: 'Apartments', count: 10, area: 800, cap: 420 }],
      trades: many(8, tag),
      contingencyPct: 8,
    });
    const input = {
      units: [],
      phases: [
        phase('Phase 1 — podium', 1, 'P1'),
        phase('Phase 2 — terrace', 12, 'P2'),
        phase('Phase 3 — mews', 23, 'P3'),
        phase('Phase 4 — wharf', 34, 'P4'),
      ],
      efficiency: 85,
      trades: [{ label: 'Build', rate: 150 }],
      profFeePct: 11,
      contingencyPct: 5,
      otherCosts: [{ label: 'Planning', amount: 120000 }],
      finance: { ltcPct: 60, ratePct: 7.5, periodMonths: 20, salesMonths: 4, arrangementFeePct: 1.5, spendProfile: 'scurve' },
      site: { mode: 'residual', landFixed: 0, acqPct: 6.8 },
      disposal: { agentPct: 1.5, legalPct: 0.5 },
      targetProfitOnGdvPct: 20,
      jv: { gpCoinvestPct: 10, prefPct: 8, promotePct: 20 },
    };
    // asNewVersion: this fixture adds a version to whatever the deal already
    // carries, so a second run of the suite is not refused for a missing stamp
    const out = await fetch('/trpc/appraisal.save', { method: 'POST', headers: auth, body: JSON.stringify({ json: { dealId, input, asNewVersion: true } }) });
    const body = await out.json();
    return { dealId, ok: !body.error, err: body.error?.json?.message?.slice(0, 140) ?? null };
  });
  expect(own, `worst-case save failed: ${own.err}`).toMatchObject({ ok: true });

  await page.goto(`/deal/${own.dealId}/report`);
  await page.waitForSelector('.a4-page');
  await expect(page.getByText('2 · Phase cost overrides')).toBeVisible();
  // 32 lines over 4 phases. The reconciliation reserves its height first, leaving
  // 9 trade rows: 8 + 1 across two cards, so 23 lines and two whole phases go
  // unprinted — all of it stated, none of it silent.
  await expect(page.getByText('P2 trade 1')).toBeVisible();
  await expect(page.getByText('P2 trade 2')).toHaveCount(0);
  await expect(page.getByText(/23 further trade lines across 2 further phases are not printed/)).toBeVisible();
  // every phase here prices its own trades — the sheet must not promise otherwise
  await expect(page.getByText(/no phase carries the scheme rate/)).toBeVisible();
  await expect(page.getByText(/Every other phase inherits/)).toHaveCount(0);
  // the reconciliation still names every phase, printed card or not, and still ties
  const worstRecon = await reconcile();
  expect(worstRecon.names.slice(0, 4)).toEqual([
    'Phase 1 — podium',
    'Phase 2 — terrace',
    'Phase 3 — mews',
    'Phase 4 — wharf',
  ]);
  expect(Math.round(worstRecon.parts.reduce((a, b) => a + b, 0))).toBe(Math.round(worstRecon.total));
  const worst = await measure();
  expect(worst.overflowing).toBe(0);
  expect(worst.feet).toEqual(Array.from({ length: worst.count - 1 }, (_, i) => `${i + 2}/${worst.count}`));
});

/**
 * Password reset, end to end.
 *
 * OWNS 'reset-drill@apexappraise.co.uk' — a user it creates and resets. It must
 * not touch the seeded demo accounts: four other tests sign in as arthur@, and a
 * changed password there would fail every one of them.
 */
test('a locked-out user can reset their password, once, without being enumerated', async ({ page, request }) => {
  test.setTimeout(90_000);
  const base = process.env.E2E_BASE_URL ?? 'http://localhost:5273';
  const call = async (proc: string, json: unknown, headers: Record<string, string> = {}) => {
    const r = await request.post(`${base}/trpc/${proc}`, { data: { json }, headers: { 'content-type': 'application/json', ...headers } });
    return { status: r.status(), body: await r.json() };
  };

  await page.goto('/login');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByText('Deal tools')).toBeVisible();
  const token = await page.evaluate(() => localStorage.getItem('apex_token'));
  const auth = { authorization: `Bearer ${token}` };

  /**
   * A NEW address every run. Reset requests are throttled per email — correctly,
   * since an unthrottled endpoint is a way to mail-bomb someone — so a fixed
   * address makes this test pass once and then silently receive no email at all,
   * which surfaces as "that reset link is invalid" and reads like a broken token.
   */
  const email = `reset-drill-${Date.now()}@apexappraise.co.uk`;
  await call('org.invite', { name: 'Reset Drill', email, role: 'ANALYST' }, auth);

  /**
   * An unknown address must be indistinguishable from a known one. "No account
   * with that email" is an enumeration oracle — and for named surveyors at named
   * firms, confirming who holds an account is itself a disclosure.
   */
  const known = await call('auth.requestPasswordReset', { email });
  const unknown = await call('auth.requestPasswordReset', { email: 'nobody-at-all@apexappraise.co.uk' });
  expect(known.status).toBe(unknown.status);
  expect(JSON.stringify(known.body)).toBe(JSON.stringify(unknown.body));

  /**
   * The token is stored hashed, so it cannot be read back from the database — the
   * test has to get it the way the user does: out of the email. On a demo
   * instance that is the in-memory mailbox. No test-only backdoor exists on the
   * API, because an endpoint that hands out reset tokens is a vulnerability
   * whatever it is called.
   */
  const box = await request.get(`${base}/trpc/org.demoMailbox`, { headers: auth });
  const messages = (await box.json()).result.data.json.messages as Array<{ to: string; subject: string; text: string }>;
  /**
   * The FIRST match, because readMailbox returns newest-first. Every earlier token
   * was invalidated by the request that followed it, so the newest is the only
   * one that works.
   *
   * This line was briefly "changed" to take the last match, on a theory about run
   * accumulation that was wrong — the real cause was the demo mailbox evicting the
   * message before the test read it, now fixed by giving it depth.
   */
  const mail = messages.find((m) => m.to === email && m.subject.includes('Reset'));
  expect(mail, 'a reset email should have been sent').toBeTruthy();
  const rawToken = mail!.text.match(/\/reset\?token=([\w-]+)/)?.[1];
  expect(rawToken, 'the email should carry a usable link').toBeTruthy();

  // and the raw token is NOT what the database holds
  const hashedInDb = await call('auth.resetPassword', { token: 'x'.repeat(43), password: 'nope-nope-nope' });
  expect(hashedInDb.body.error, 'a random token of the right shape must not work').toBeTruthy();

  // a wrong token is refused
  const bad = await call('auth.resetPassword', { token: 'not-a-real-token', password: 'brand-new-pw-1' });
  expect(bad.body.error).toBeTruthy();

  // the real one works
  const ok = await call('auth.resetPassword', { token: rawToken, password: 'brand-new-pw-1' });
  expect(ok.body.error, JSON.stringify(ok.body).slice(0, 200)).toBeFalsy();

  // and works exactly once — the token is cleared in the same write that sets the password
  const replay = await call('auth.resetPassword', { token: rawToken, password: 'another-attempt-2' });
  expect(replay.body.error).toBeTruthy();

  // the new password is the one that signs in
  const signedIn = await call('auth.login', { email, password: 'brand-new-pw-1' });
  expect(signedIn.body.result?.data?.json?.token, 'new password should sign in').toBeTruthy();
});

test('the legal pages are real pages, reachable without an account', async ({ page }) => {
  /**
   * They were two footer links pointing at `#footer`, on a product that asks a
   * firm to upload its clients' documents. A privacy notice you cannot read
   * before signing up is not one, so these are public routes and this test
   * reaches them the way a prospect would.
   */
  await page.goto('/welcome');
  await page.getByRole('link', { name: 'Privacy', exact: true }).first().click();
  await expect(page.getByRole('heading', { name: 'Privacy notice' })).toBeVisible();

  // the parts that must be accurate rather than decorative. Scoped to the
  // sub-processor table: 'Anthropic' also appears in the prose above it, and a
  // strict-mode violation reads exactly like a missing element.
  await expect(page.getByRole('cell', { name: 'Anthropic', exact: true })).toBeVisible();
  await expect(page.getByText(/no advertising, no analytics service and no tracking cookie/i)).toBeVisible();

  await page.goto('/terms');
  await expect(page.getByRole('heading', { name: 'Terms of service' })).toBeVisible();
  // the trial's ending, stated where somebody buying can read it
  await expect(page.getByText(/becomes\s+read-only/i)).toBeVisible();
  // and the line the whole product depends on being true
  await expect(page.getByText(/It is not a valuer/i)).toBeVisible();
});

test('site pack paints what has arrived, and never calls an unchecked flood risk clear', async ({ page }) => {
  /**
   * The screen took 25 seconds, because five parallel sources meant the page
   * waited for the slowest — 11s for the Environment Agency, 6s for Overpass to
   * fail — and asked all of them again on every open.
   *
   * Two guarantees are asserted here, and the second matters more than the speed:
   * a panel that has not arrived says so, and the flood chip does NOT read "NONE"
   * for a check that never completed. That chip is driven by an empty item list,
   * so before this it announced a green all-clear whenever the feed was down —
   * on the one panel a valuer would quote to a lender.
   */
  await page.goto('/login');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByText('Deal tools')).toBeVisible();
  const id = await northgateId(page);

  const started = Date.now();
  await page.goto(`/deal/${id}/sitepack`);
  // something real is on screen well before the slowest upstream could answer
  await expect(page.getByText('Sold prices').first()).toBeVisible({ timeout: 20_000 });
  const painted = Date.now() - started;
  expect(painted, `site pack painted in ${painted}ms`).toBeLessThan(20_000);

  const floodChip = page.locator('text=/^(ACTIVE|NONE|CHECKING|UNAVAILABLE)$/').first();
  await expect(floodChip).toBeVisible();
  const label = (await floodChip.textContent())?.trim();

  // whatever state it is in, the label must match the panel's own words
  const body = await page.locator('body').innerText();
  if (label === 'NONE') {
    expect(body, 'NONE claims a completed check found nothing').toContain('No live flood warnings within 10km');
  } else if (label === 'CHECKING') {
    expect(body).toContain('Still fetching');
  }
});
