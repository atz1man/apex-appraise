import superjson from 'superjson';
import { expect, test, type Page } from '@playwright/test';

/**
 * Putting an investor on the record, from the screen.
 *
 * The LP portal, the cashflow list, the capital-call panel and the invitation
 * under Settings → Portal access all existed. Nothing could create the investor
 * they are about, so on a real workspace the picker was empty. This drives the
 * register from the browser and then checks the one thing that matters: the
 * person it created is somebody the Portal access panel can now invite.
 *
 * The API test proves the procedures. This proves the SCREEN sends what the
 * procedures need and nothing it was merely holding — a details save with one
 * changed field must carry that field alone.
 */

const signIn = async (page: Page) => {
  await page.goto('/login');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByText('Deal tools')).toBeVisible();
};

const NAME = `Playwright Capital LP ${Date.now().toString(36)}`;

/**
 * This spec needs ROOM in the LP base, because the shares are shares of one base
 * and the demo's add to exactly 100 (@apex/types/investor-share). Its claim is the
 * scaling — a £1,000,000 holding reading £250k at 25% — so the 25 is load-bearing
 * and cannot become whatever is left.
 *
 * It takes the room from the SPONSOR, which is what a firm would do, and exercises
 * the reduction path at the same time — the half a guard like this breaks. The
 * restore is in `afterEach`, never at the end of the body: two workers share one
 * seeded workspace, and the run that leaks is by definition the run that FAILED,
 * which is the one where trailing statements never execute. Nothing else reads the
 * sponsor's share (the second test in this file reads Meridian's), so the window
 * this opens is narrow as well as closed.
 */
const SPONSOR = 'Brookfield Developments';
const SPONSOR_SHARE = 27;
const ROOM = 25;

const setSponsorShare = async (page: Page, request: import('@playwright/test').APIRequestContext, sharePct: number) => {
  const token = await page.evaluate(() => localStorage.getItem('apex_token'));
  if (!token) return;
  const list = await request.get('/trpc/investors.list', { headers: { authorization: `Bearer ${token}` } });
  if (list.status() !== 200) return;
  const rows = superjson.deserialize<Array<{ id: string; name: string; sharePct: number }>>((await list.json()).result.data);
  const sponsor = rows.find((r) => r.name === SPONSOR);
  if (!sponsor || sponsor.sharePct === sharePct) return;
  await request.post('/trpc/investors.update', {
    headers: { authorization: `Bearer ${token}` },
    data: superjson.serialize({ id: sponsor.id, patch: { sharePct } }),
  });
};

test.afterEach(async ({ page, request }) => {
  await setSponsorShare(page, request, SPONSOR_SHARE);
});

test('an investor added here can be invited under Portal access, and is removed cleanly', async ({ page, request }) => {
  await signIn(page);
  await page.goto('/investors');
  await expect(page.getByRole('heading', { name: 'Investors' })).toBeVisible();

  // the base is full, so the form offers no room and says so rather than taking a
  // figure the server would refuse
  await page.getByRole('button', { name: 'Add investor' }).click();
  await expect(page.getByTestId('share-room')).toContainText('fully allocated');
  await expect(page.getByRole('button', { name: 'Add to register' })).toBeDisabled();
  await page.keyboard.press('Escape');

  // make room the way a firm would, from the sponsor's own co-investment
  await setSponsorShare(page, request, SPONSOR_SHARE - ROOM);
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Investors' })).toBeVisible();

  // create
  await page.getByRole('button', { name: 'Add investor' }).click();
  await expect(page.getByTestId('share-room')).toContainText(`${ROOM}% of the LP base is unallocated`);
  await page.getByLabel('Investor name').fill(NAME);
  await page.getByLabel('Contact first name').fill('Pat');
  await page.getByLabel('Share of the LP base').fill(String(ROOM));
  await page.getByRole('button', { name: 'Add to register' }).click();
  await expect(page.getByText(`${NAME} added to the register`)).toBeVisible();

  // a holding, so there is something for a portal to show
  await page.getByLabel('Deal for new holding').selectOption({ index: 1 });
  await page.getByLabel('Committed for new holding').fill('1000000');
  await page.getByRole('button', { name: 'Add holding' }).click();
  await expect(page.getByText('Holding saved')).toBeVisible();
  await expect(page.getByText('IRR not recorded')).toBeVisible();

  // edit ONE detail and watch what the request carries
  await page.getByRole('button', { name: 'Edit details' }).click();
  await page.getByLabel('Contact first name').fill('Patricia');
  const [req] = await Promise.all([
    page.waitForRequest((r) => r.url().includes('investors.update')),
    page.getByRole('button', { name: 'Save', exact: true }).click(),
  ]);
  const body = JSON.parse(req.postData() ?? '{}') as Record<string, { json?: { patch?: Record<string, unknown> } }>;
  const patch = body['0']?.json?.patch ?? {};
  expect(Object.keys(patch), 'the details form posted fields it was only holding').toEqual(['contactFirst']);
  await expect(page.getByText('Investor updated')).toBeVisible();

  // the register row reads the scaled figure the LP would read: £1m × 25%
  await page.keyboard.press('Escape');
  const row = page.getByRole('row', { name: new RegExp(NAME) });
  await expect(row).toContainText('£250k');
  await expect(row).toContainText('25%');

  // and the Portal access picker under Settings now offers them
  await page.goto('/settings');
  const picker = page.getByLabel('Investor', { exact: true });
  await expect(picker).toBeVisible();
  await expect(picker.locator('option', { hasText: NAME })).toHaveCount(1);

  // tidy: no money has moved, so removal is allowed and the holding goes with them
  await page.goto('/investors');
  await page.getByRole('button', { name: `Open ${NAME}` }).click();
  await page.getByRole('button', { name: 'Remove from register…' }).click();
  await page.getByRole('button', { name: 'Remove investor' }).click();
  await expect(page.getByText(`${NAME} removed from the register`)).toBeVisible();
  await expect(page.getByRole('row', { name: new RegExp(NAME) })).toHaveCount(0);
});

test('a distribution and a capital call reach the portal with the LP’s sign and share', async ({ page }) => {
  await signIn(page);
  await page.goto('/investors');
  // the seeded LP that investor@demo.co.uk signs in as
  await page.getByRole('button', { name: 'Open Meridian Capital LP' }).click();
  await expect(page.getByText('Distributions & capital calls')).toBeVisible();

  const label = `Playwright call ${Date.now().toString(36)}`;
  await page.getByLabel('Line kind').selectOption('call');
  await page.getByLabel('Line label').fill(label);
  await page.getByLabel('Line amount').fill('200000');
  const due = new Date(Date.now() + 45 * 86_400_000).toISOString().slice(0, 10);
  await page.getByLabel('Line date').fill(due);
  await page.getByRole('button', { name: 'Issue call' }).click();
  await expect(page.getByText('Capital call issued')).toBeVisible();
  const line = page.locator('div', { hasText: label }).filter({ has: page.getByText('CALL') }).first();
  await expect(line).toContainText('£200k');

  /*
    Withdraw it again so the demo LP is not left with a demand this test
    invented — and ANSWER the prompt, which is new.

    A capital call is a financial record and used to come off the statement on
    one click. It is gated now, and Playwright dismisses a dialog by default, so
    a spec that means to remove something has to say so. This is the only place
    in the suite that accepts one: everywhere else the default IS the assertion
    (see `e2e/destructive.spec.ts`).
  */
  page.once('dialog', (d) => d.accept());
  await page.getByRole('button', { name: `Remove line ${label}` }).click();
  await expect(page.getByText('Line removed')).toBeVisible();
  await expect(page.getByText(label)).toHaveCount(0);
});
