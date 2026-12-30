import { expect, test, type Page } from '@playwright/test';
import { firstSkippedHeading } from '../src/lib/outline';
import { unnamedSections } from '../src/lib/section-name';

/**
 * Every screen renders exactly one `h1` — measured in the browser, not read
 * from the source.
 *
 * `lib/screen-heading.test.ts` proves each route's file CAN render one. This
 * proves each route DOES, because a static presence check cannot see render
 * branches: `FundingPack.tsx` contained `<h1` for months and a populated pack
 * rendered none — the tag lived in its empty state. Walked signed in, on a
 * deal that HAS a saved appraisal, so the printed documents render their real
 * sheets rather than their refusals.
 *
 * Exactly one, not at least one: a second `h1` splits the outline in two and
 * a reader's "next heading" cannot tell which is the page.
 *
 * And below the root, no level is skipped IN DOCUMENT ORDER: each heading is
 * at most one level deeper than the one before it. Measured before this half
 * existed, with the frame's `h1` in place: eight screens rendered h1 → h3
 * with no h2 between — Settings fourteen times over, the appraisal on every
 * tab, costs, sales, engagement, the site pack, the workbench and investors.
 * Every one of those `h3`s came from `Panel`, so `lib/headings.test.ts`
 * could not see it: that sweep counts the literal `<hN` tags in a route
 * FILE, and the tag lives in `components/ui.tsx`. Panels now take a
 * `level`, and this is the proof that each caller chose the right one —
 * the predicate is `lib/outline.ts`, so its boundaries are unit-tested and
 * this spec only feeds it what the browser rendered.
 *
 * And every CARD that shows a name has that name in a heading. A screen here
 * is built from cards, and a name rendered as a styled `<span>` is invisible
 * to the outline however plainly a sighted reader sees it — thirteen were,
 * measured over this same walk, three of them the whole of a screen's outline
 * below its `h1`. `Panel`'s half is the compiler's now (its `title` is typed
 * `string`), so what this reaches that nothing else can is a card written out
 * by hand in a route, which is what three of the thirteen were.
 *
 * A card's header row is found by the layout `Panel` and the hand-built cards
 * share — a flex row that spaces the name from its controls — and NOT by
 * "the first text in the card", which reports every card whose body opens
 * with a sentence. `lib/section-name.ts` holds the judgement and says what
 * that choice gives up.
 *
 * Soft on purpose: one run names every screen that skips, rather than the
 * first.
 */

async function signIn(page: Page) {
  await page.goto('/login');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByText('Deal tools')).toBeVisible();
}

test('every screen has one h1, on a deal with a saved appraisal', async ({ page }) => {
  // ~25 navigations. Per-action timeouts in playwright.config.ts name the one
  // that hangs; this is the budget for the sum.
  test.setTimeout(120_000);
  await signIn(page);

  await page.goto('/board');
  await page.waitForLoadState('networkidle');
  const deals = await page.locator('a[href^="/deal/"]').evaluateAll((as) =>
    as.map((a) => [a.getAttribute('href') ?? '', (a.textContent ?? '').trim()] as const),
  );
  // the seeded golden fixture carries an appraisal, a Red Book and terms
  const deal = (deals.find(([, name]) => /Northgate/i.test(name)) ?? deals[deals.length - 1])?.[0];
  expect(deal, 'the pipeline lists at least one deal').toBeTruthy();

  await page.goto(deal!);
  await page.waitForLoadState('networkidle');
  const tabs = [...new Set(await page.locator(`a[href^="${deal}/"]`).evaluateAll((as) => as.map((a) => a.getAttribute('href') ?? '')))];

  const routes = [
    '/',
    '/board',
    deal!,
    ...tabs,
    `${deal}/engagement/document`,
    '/portfolio/pack',
    '/calendar',
    '/benchmarking',
    '/integrations',
    '/settings',
    '/investors',
    '/whats-new',
    '/docs/api',
    '/privacy',
    '/terms',
  ];

  for (const route of routes) {
    await test.step(route.replace(deal!, '/deal/…'), async () => {
      await page.goto(route);
      await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => {});
      const h1 = page.locator('h1');
      await expect(h1, `${route} renders no h1 — its outline has no root`).toHaveCount(1);
      await expect(h1).not.toBeEmpty();

      const headings = await page.locator('h1, h2, h3, h4, h5, h6').evaluateAll((els) =>
        els.map((el) => ({ level: Number(el.tagName[1]), text: (el.textContent ?? '').trim().slice(0, 40) })),
      );
      const skip = firstSkippedHeading(headings.map((h) => h.level));
      expect
        .soft(
          skip,
          `${route} skips a heading level: h${skip?.from} "${headings[(skip?.index ?? 1) - 1]?.text}" is followed by h${skip?.to} "${headings[skip?.index ?? 0]?.text}" — outline ${headings.map((h) => `h${h.level}`).join(' ')}`,
        )
        .toBeNull();

      const cards = await page.locator('section.bg-surface').evaluateAll((sections) =>
        sections.flatMap((section) => {
          const row = section.firstElementChild;
          if (!row || !row.classList.contains('justify-between')) return [];
          const head = row.firstElementChild;
          if (!head) return [];
          return [{
            text: (head.textContent ?? '').trim().slice(0, 60),
            heading: head.matches('h1, h2, h3, h4, h5, h6') || !!head.querySelector('h1, h2, h3, h4, h5, h6'),
            control: head.matches('input, select, textarea') || !!head.querySelector('input, select, textarea'),
          }];
        }),
      );
      const unnamed = unnamedSections(cards).map((c) => `"${c.text}"`);
      expect
        .soft(unnamed, `${route} shows ${unnamed.length} section name(s) that no heading carries: ${unnamed.join(', ')}`)
        .toEqual([]);
    });
  }
});

/**
 * The two CLIENT-facing screens, in the state a client meets when something is
 * wrong — which is the state neither half of this rule could see.
 *
 * The walk above signs in as the FIRM and never opens either portal, so every
 * assertion it makes is about the populated branch. `lib/screen-heading.test.ts`
 * cannot see a branch at all: `BuyerPortal.tsx` and `InvestorPortal.tsx` each
 * contain an `<h1`, and each put it in the statement rather than in the refusal.
 * Measured in the browser on 30 December: `/portal/buyer`, opened by a member of
 * the firm, rendered `heads: []` — not one heading of any level on the whole
 * page, where the same screen opened by the buyer it belongs to renders
 * h1 → h2 → h2 → h2. Neither portal is in `FRAME_HEADING`, so nothing supplied
 * one either. These are the screens read by people who do not work at the firm,
 * with nobody to ask how the page is laid out, and this is the page they reach
 * on the day their purchase or their statement will not load.
 *
 * Two states, reached two different ways, because they are two different
 * defects. FORBIDDEN is real and needs no stub — a member of the firm is not a
 * buyer, so signing in normally and opening the buyer portal IS that state. The
 * failure branch is reached by refusing the query, the way `load-failure.spec.ts`
 * reaches every other screen's.
 */
async function refuseQueries(page: Page) {
  await page.route('**/trpc/**', async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    const ops = (new URL(route.request().url()).pathname.split('/trpc/')[1] ?? '').split(',').length;
    const one = { error: { json: { message: 'boom', code: -32603, data: { code: 'INTERNAL_SERVER_ERROR', httpStatus: 500 } } } };
    await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify(Array.from({ length: Math.max(1, ops) }, () => one)) });
  });
}

test('a client-facing portal keeps its outline when it cannot show anything', async ({ page }) => {
  test.setTimeout(60_000);
  await signIn(page);

  // FORBIDDEN: a member of the firm holds no reserved plot, so this is the
  // real refusal, rendered by the real server.
  await page.goto('/portal/buyer');
  await expect(page.getByText('This portal is for buyers')).toBeVisible();
  await expect(
    page.locator('h1'),
    'the buyer portal renders no h1 when the viewer holds no plot — a client reaching it by screen reader finds no outline at all',
  ).toHaveCount(1);

  // and it does not tell the reader to contact a role this product never names:
  // `lib/client-contact.test.ts` removed the invented "Sarah Reeve · Sales
  // progressor" card, and nothing in the schema stores a progressor.
  await expect(page.getByText(/sales progressor/i)).toHaveCount(0);

  // The failure branch of each portal, refused rather than forbidden.
  await refuseQueries(page);
  for (const route of ['/portal/buyer', '/portal/investor']) {
    await test.step(route, async () => {
      await page.goto(route);
      await expect(
        page.locator('h1'),
        `${route} renders no h1 when its query fails`,
      ).toHaveCount(1, { timeout: 15_000 });
      await expect(page.locator('h1')).not.toBeEmpty();
    });
  }
});

/**
 * Every screen keeps its outline when its queries FAIL.
 *
 * The walk at the top of this file opens each route with a healthy server, and
 * `lib/screen-heading.test.ts` cannot see a render branch at all. Between them
 * they prove each route renders one `h1` when its data ARRIVES and say nothing
 * about the page a valuer meets when it does not. The portal case above found
 * that gap on the two CLIENT-facing screens; this asks it of the firm's own.
 *
 * It counts only once the screen has STOPPED loading, and the selector for that
 * is the point. `Skeleton` renders `class="skeleton"` — a hand-written shimmer
 * in `index.css`, not a Tailwind animation — so a poll looking for
 * `animate-pulse`/`animate-spin` reports "not busy" on a page showing nothing
 * but skeletons. An earlier version of this case did exactly that and named
 * three screens as having no heading; they were mid-skeleton, and the real
 * defect was the selector. `load-failure.spec.ts`'s own helper carried the same
 * blind spot, where it was masked because `failed` had to be true as well.
 */
async function settled(page: Page): Promise<boolean> {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const busy = await page.evaluate(() =>
      [...document.querySelectorAll('.skeleton, [class*=animate-pulse], [class*=animate-spin]')]
        .filter((el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; }).length);
    if (busy === 0) return true;
    await page.waitForTimeout(250);
  }
  return false;
}

test('every screen keeps one h1 when its queries fail', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);

  await page.goto('/board');
  await page.waitForLoadState('networkidle');
  const deals = await page.locator('a[href^="/deal/"]').evaluateAll((as) =>
    as.map((a) => [a.getAttribute('href') ?? '', (a.textContent ?? '').trim()] as const),
  );
  const deal = (deals.find(([, name]) => /Northgate/i.test(name)) ?? deals[deals.length - 1])?.[0];
  expect(deal, 'the pipeline lists at least one deal').toBeTruthy();
  await page.goto(deal!);
  await page.waitForLoadState('networkidle');
  const tabs = [...new Set(await page.locator(`a[href^="${deal}/"]`).evaluateAll((as) => as.map((a) => a.getAttribute('href') ?? '')))];

  // every GET answered 500 — one error per operation, so a batch is not short an entry
  await page.route('**/trpc/**', async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    const ops = (new URL(route.request().url()).pathname.split('/trpc/')[1] ?? '').split(',').length;
    const one = { error: { json: { message: 'boom', code: -32603, data: { code: 'INTERNAL_SERVER_ERROR', httpStatus: 500 } } } };
    await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify(Array.from({ length: Math.max(1, ops) }, () => one)) });
  });

  const routes = ['/', '/board', deal!, ...tabs, '/portfolio/pack', '/calendar', '/benchmarking', '/integrations', '/settings', '/investors', '/field'];
  for (const route of routes) {
    await test.step(route.replace(deal!, '/deal/…'), async () => {
      await page.goto(route);
      const stopped = await settled(page);
      const count = await page.locator('h1').count();
      // soft, so one run names every screen that loses its outline rather than the first
      expect
        .soft(stopped, `${route} never stopped loading with its queries refused — a panel whose query has already failed is shimmering for ever`)
        .toBe(true);
      expect
        .soft(count, `${route} renders ${count} h1 with its queries refused — a valuer meeting this page has no outline`)
        .toBe(1);
    });
  }
});
