import { expect, test, type Page } from '@playwright/test';

/**
 * A bar drawn for a number is drawn AT that number.
 *
 * This product states a lot of figures as a fill inside a track — a share of a
 * reconciled opinion, a weight on a valuation approach, a cost package against
 * its budget, an onboarding step count, a storage quota. Every one is a `style`
 * attribute naming a percentage, and every track clips, which is what makes the
 * failure mode silent: a fill computed at 300% is not a bar running off the
 * page, it is a bar that looks exactly like 100%.
 *
 * TWO have been found by hand, in two different files, and that is why this is a
 * sweep rather than a third fix. `lib/reconciliation.ts` records the first: the
 * workbench printed "Sales comparison 300%" over a fill 584px wider than its
 * track, because every approach's share was divided by the sum of the
 * CONTRIBUTING weights including the approaches left out of it. The second was
 * the Red Book's own approach weights, where the figure beside the bar was the
 * conclusion restated. Neither was visible to anything: the track clips, so
 * `target-size` sees no overflow and `contrast` sees a correctly coloured
 * rectangle, and the arithmetic is each route's own.
 *
 * WHAT THIS CHECKS, on every route, signed in: for each element whose inline
 * style names a width in per cent, the width it DECLARES and the width it is
 * drawn at as a fraction of its track must agree, and neither may exceed the
 * track. Comparing the two is the point — a declared 300% that draws at 300%
 * inside a 174px track is the defect, and reading either number alone misses it.
 *
 * THE TRACK IS THE NEAREST CLIPPING ANCESTOR, not the parent, because a fill is
 * sometimes wrapped and it is the clipping element that decides what a reader
 * can see. That refinement is DEFENSIVE and nothing here discriminates it: in
 * this tree today every fill's own parent is the element that clips, so a
 * version taking `parentElement` passes every case below. Recorded rather than
 * dressed up as proven.
 *
 * The 2-point tolerance is for subpixel layout only. A bar whose number and
 * drawing disagree by more than that is disagreeing about the figure, not about
 * rounding.
 *
 * NOT PROVEN, and said rather than implied: that the declared percentage is the
 * RIGHT percentage. This compares a drawing with its own number; whether that
 * number is the share it claims to be is the route's arithmetic, which is what
 * `lib/reconciliation.test.ts` is for. What this catches is the half no unit
 * test can see — a figure that was computed correctly and then drawn as
 * something else.
 *
 * MEASURED, and the measuring is the part that had to be fixed twice before it
 * could be trusted (this repo's own standing lesson, met again):
 *   - A 400ms settle after the skeletons clear reported `/benchmarking` as
 *     having NO bars. It has three. A walk that sees nothing passes silently,
 *     so the settle is 1500ms and the route-by-route counts are asserted.
 *     The first version of this comment blamed that on the probe's filter — a
 *     60px height ceiling that looked like it would drop Benchmarking's
 *     quartile ranges. Driven as a mutant, the filter passes: the settle alone
 *     explains it. Attributing a measurement's blindness to the wrong cause is
 *     the mistake cycle 7 of this work had to retract, so it is corrected here
 *     rather than left reading plausibly.
 * Driven against the whole tree with the original 300% defect planted back into
 * `Workbench.tsx`, it names that bar, its route and the panel's own text.
 * Driven against the tree as it stands: none misdrawn.
 *
 * THE FLOORS ARE CALIBRATED AGAINST A FRESH SEED, which is the third thing the
 * measuring got wrong. They were first set from this machine's dev database,
 * where years of e2e runs had grown the workspace to 62 deals and the field app
 * drew 49 bars; a freshly seeded workspace has 11 and draws 17, so a floor of 20
 * would have passed here and failed in CI on the very run it was written in.
 * The counts are printed in the failure message, because a floor nobody can see
 * the actual number beside is a floor somebody will "fix" by lowering it.
 */

const signIn = async (page: Page) => {
  await page.goto('/login');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByText('Deal tools')).toBeVisible();
};

interface Bar {
  declared: number;
  drawn: number;
  trackW: number;
  clips: boolean;
  text: string;
}

/**
 * Every percentage-width fill on the page, with the width it is drawn at as a
 * fraction of the element that clips it.
 */
const BARS = () => {
  const out: Array<{ declared: number; drawn: number; trackW: number; clips: boolean; text: string }> = [];
  for (const el of Array.from(document.querySelectorAll('[style*="width"]'))) {
    const m = (el.getAttribute('style') || '').match(/width:\s*([\d.]+)%/);
    if (!m) continue;
    let track: Element | null = el.parentElement;
    let clips = false;
    for (let a: Element | null = el.parentElement, i = 0; a && i < 3; a = a.parentElement, i++) {
      const cs = getComputedStyle(a);
      if (cs.overflow !== 'visible' || cs.overflowX !== 'visible') {
        track = a;
        clips = true;
        break;
      }
    }
    if (!track) continue;
    const r = el.getBoundingClientRect();
    const tr = track.getBoundingClientRect();
    if (tr.width < 4) continue;
    /**
     * A percentage width resolves against the track's CONTENT box, so that is
     * what the drawn fraction has to be measured against. Comparing it with the
     * border box reports every bar in a PADDED track as misdrawn by exactly the
     * padding — see the comment above on what that cost.
     */
    const cs2 = getComputedStyle(track);
    const content =
      track.clientWidth - (parseFloat(cs2.paddingLeft) || 0) - (parseFloat(cs2.paddingRight) || 0);
    const basis = content > 4 ? content : tr.width;
    let card: Element = track;
    for (let i = 0; i < 5 && card.parentElement; i++) card = card.parentElement;
    out.push({
      declared: Number(m[1]),
      drawn: Number(((r.width / basis) * 100).toFixed(1)),
      trackW: Math.round(basis),
      clips,
      text: ((card as HTMLElement).innerText || '').replace(/\n/g, ' | ').slice(0, 130),
    });
  }
  return out;
};

/** what is wrong with this bar, or null */
const misdrawn = (b: Bar): string | null => {
  if (b.declared > 100.5) {
    return `declares ${b.declared}% of a ${b.trackW}px track${b.clips ? ', which clips it to look like 100%' : ''}`;
  }
  if (Math.abs(b.declared - b.drawn) > 2) {
    return `declares ${b.declared}% but is drawn at ${b.drawn}% of its ${b.trackW}px track`;
  }
  return null;
};

test('no bar is drawn at a width its own number contradicts', async ({ page }) => {
  test.setTimeout(240_000);

  /**
   * THE FIXTURE, first: a walk that found nothing would pass this test whether
   * or not it could see anything, which is the failure every sweep in this
   * repository is written against. Two bars in one clipped track — one honest,
   * one carrying the exact defect `lib/reconciliation.ts` records.
   */
  await page.setContent(`<div style="width:300px">
    <div style="overflow:hidden;height:5px"><div style="width:45%;height:100%;background:#000"></div></div>
    <div style="overflow:hidden;height:5px"><div style="width:300%;height:100%;background:#000"></div></div>
    <div style="overflow:hidden;height:5px;padding:0 24px"><div style="width:70%;height:100%;background:#000"></div></div>
    <p>Sales comparison 300%</p>
  </div>`);
  const fixture = await page.evaluate(BARS);
  expect(fixture, 'the probe cannot see a bar at all').toHaveLength(3);
  expect(misdrawn(fixture[0]!), 'an honest bar was reported as misdrawn').toBeNull();
  expect(misdrawn(fixture[1]!), 'the planted 300% bar was not reported').toContain('300%');
  /**
   * The third is the one this fixture was extended for: an honest fill inside a
   * PADDED track. A percentage width resolves against the content box, so
   * comparing it with the border box reports it as short by exactly the padding
   * — measured on main, where this sweep failed naming eleven site-pack bars
   * that are drawn correctly (55% read as 47.1% of a 237px track, 70% as 59.9%,
   * 100% as 90.5% of a 507px one; each ratio constant within its own track,
   * which is the signature of a fixed inset rather than of bad arithmetic).
   */
  expect(misdrawn(fixture[2]!), 'an honest bar in a padded track was reported as misdrawn').toBeNull();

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

  const routes = [
    '/',
    '/board',
    deal!,
    ...tabs,
    '/portfolio/pack',
    '/calendar',
    '/benchmarking',
    '/integrations',
    '/settings',
    '/investors',
    '/field',
    '/whats-new',
  ];

  const faults: string[] = [];
  const counts: Record<string, number> = {};
  let measured = 0;
  for (const route of routes) {
    await page.goto(route);
    for (let i = 0; i < 30; i++) {
      if (!(await page.locator('.skeleton').count())) break;
      await page.waitForTimeout(400);
    }
    // the skeletons clearing is not the figures arriving: measured, a shorter
    // settle reported Benchmarking as having no bars when it has three
    await page.waitForTimeout(1_500);
    const bars = await page.evaluate(BARS);
    counts[route] = bars.length;
    measured += bars.length;
    for (const bar of bars) {
      const fault = misdrawn(bar);
      if (fault) faults.push(`${route.replace(deal!, '/deal/…')}: a bar ${fault} — "${bar.text}"`);
    }
  }

  /**
   * The walk has to have seen something, PER ROUTE and not only in total. A
   * global floor does not protect the settle: 49 of these bars are on /field,
   * which loads fast, so dropping the wait back to the 400ms that reported
   * Benchmarking as empty still clears any total worth asserting — measured, it
   * does, and that mutant survived until these two lines existed. Floors rather
   * than equalities, because a seed that grows a cost package adds a bar and
   * that is not a regression.
   */
  expect(counts['/benchmarking'], 'no quartile bars on Benchmarking — the walk did not wait for them').toBeGreaterThanOrEqual(3);
  expect(counts['/field'] ?? 0, 'no bars in the field app, which is built out of them').toBeGreaterThanOrEqual(10);
  expect(measured, `the walk found almost no bars, so it has not checked what it claims to: ${JSON.stringify(counts)}`).toBeGreaterThan(40);
  expect(faults, `bars drawn at a width their own figure contradicts:\n${faults.join('\n')}`).toEqual([]);

  /**
   * AND THE STATE NO SEEDED DEAL IS IN. The walk above is breadth, and breadth
   * alone did not catch the defect this sweep was written for: planting the
   * original `weights[a.wKey] / wSum` back into `Workbench.tsx` passes every
   * assertion above, because the golden deal carries a value against every
   * approach and the shares come out honest whichever denominator is used. The
   * defect needs PARTIAL evidence — a value entered for one approach and not the
   * others — which is a state nothing persists (`approachValues` is component
   * state, so no seed can put a deal in it) and which a walk over saved data can
   * never reach. So it is typed in, which is how a valuer reaches it too.
   */
  await page.goto(`${deal}/workbench`);
  for (let i = 0; i < 30; i++) {
    if (!(await page.locator('.skeleton').count())) break;
    await page.waitForTimeout(400);
  }
  const valueBoxes = page.getByLabel('Value (£)');
  await expect(valueBoxes.first(), 'the workbench shows no approach to value').toBeVisible();
  const boxes = await valueBoxes.count();
  expect(boxes, 'the workbench should offer a value per approach').toBeGreaterThan(1);
  // clear every approach, then value exactly one: the weights of the others are
  // still on the page while their values no longer enter the denominator
  for (let i = 0; i < boxes; i++) await valueBoxes.nth(i).fill('0');
  await valueBoxes.nth(boxes - 1).fill('2500000');
  await page.waitForTimeout(400);

  const partial = await page.evaluate(BARS);
  const partialFaults = partial.map((b) => misdrawn(b)).filter((f): f is string => f !== null);
  expect(
    partialFaults,
    `with one approach valued and the rest not, a share bar misreports its own figure:\n${partialFaults.join('\n')}`,
  ).toEqual([]);
  // and the shares a reader sees are still shares: the one applied approach
  // carries the whole of it, and the others say so rather than printing a weight
  const shares = await page
    .getByText(/^(\d+%|—)$/)
    .evaluateAll((els) => els.map((e) => (e.textContent ?? '').trim()));
  expect(shares.filter((x) => x !== '—'), 'the one applied approach does not carry the whole share').toContain('100%');
});
