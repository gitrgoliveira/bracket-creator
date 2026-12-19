// The organiser's update notice, and the warning that takes its place when the
// release the server runs was withdrawn (admin_update_notice.jsx), reached by
// keyboard and by role on the operator's tablet and on a phone.
//
// The render test (update_notice.render.test.jsx) checks the words, the links
// and what is remembered in jsdom, which has no layout and no Tab order. This
// journey checks what only a browser has: where Tab goes, whether a focused
// control shows its outline in full view, and how large it is for a thumb.
//
// The page's GET /api/update is answered here. The server asks for releases only
// when its build carries a release version, and `make e2e` builds whatever is
// checked out, so the server's own answer would depend on the checkout.
// Everything else is the real server.
import { test, expect } from '../fixtures/test.mjs';
import { PUBLIC_DEVICE } from '../fixtures/devices.mjs';
import { rendered } from '../fixtures/pace.mjs';
import { ensureCoarse, tapSize } from '../fixtures/pointer.mjs';
import { enterTournament } from '../fixtures/setup.mjs';
import { journeyShots } from '../fixtures/shots.mjs';

const CUP = { name: 'Update Cup' };
const RELEASE_PAGE = 'https://github.com/gitrgoliveira/bracket-creator/releases/tag/v2.8.1';
const REASON = 'It can leave pool winners out of the knockout.';

// internal/update Status, as the server sends it.
const NEWER = {
  running: 'v2.8.0', checkEnabled: true, checkedAt: '2026-12-18T09:00:00Z',
  latest: 'v2.8.1', releaseURL: RELEASE_PAGE, newer: true, withdrawn: false, withdrawnReason: '',
};

// One row per answer: the box by role and name, the two controls inside it, and
// whether the box is back once the page is loaded again after it was closed.
const ANSWERS = [
  {
    kind: 'notice',
    answer: NEWER,
    region: 'Update available',
    words: ['Bracket Creator 2.8.1 is available.', 'This tournament’s server runs 2.8.0.'],
    link: 'What’s new (opens in a new tab)',
    button: 'Dismiss the notice about 2.8.1',
    backAfterReload: false,
  },
  {
    kind: 'warning',
    answer: { ...NEWER, withdrawn: true, withdrawnReason: REASON },
    region: 'This version was withdrawn',
    words: ['This version (2.8.0) was withdrawn.', REASON, 'Install 2.8.1.'],
    link: 'Open 2.8.1 release (opens in a new tab)',
    button: 'Hide for now, until the page is loaded again',
    backAfterReload: true,
  },
];

// More Tabs than the Dashboard's top bar and header hold: past this the notice
// cannot be called reachable from the top of the page.
const MAX_TABS = 30;

const regionNamed = (page, name) => page.getByRole('region', { name, exact: true });

// Open the Dashboard with a full page load, once the page has its update answer.
async function loadDashboard(page) {
  const answered = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/update');
  await page.goto('/admin');
  await answered;
  await expect(page.getByRole('heading', { level: 1, name: CUP.name })).toBeVisible();
  await rendered(page);
}

// Press Tab from the top of a page just loaded until `target` has the focus.
async function tabTo(page, target) {
  const passed = [];
  for (let n = 0; n < MAX_TABS; n += 1) {
    await page.keyboard.press('Tab');
    if (await target.evaluate((el) => el === document.activeElement)) return;
    passed.push(await page.evaluate(() => {
      const el = document.activeElement;
      return el.getAttribute('aria-label') || el.textContent.trim().slice(0, 40) || el.tagName;
    }));
  }
  throw new Error(`Tab did not reach the control in ${MAX_TABS} presses; it went to: ${passed.join(' | ')}`);
}

// A control the keyboard is on: it has the browser's keyboard focus, draws an
// outline, and is wholly in view with nothing (the sticky top bar) over it.
async function expectFocusShown(control, what) {
  await expect(control, `${what} has the focus`).toBeFocused();
  await expect(control, `${what} is wholly inside the viewport`).toBeInViewport({ ratio: 1 });
  const seen = await control.evaluate((el) => {
    const style = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    // Just inside the corners (they are rounded) and the middle.
    const points = [
      [r.left + 6, r.top + 6], [r.right - 6, r.top + 6],
      [r.left + 6, r.bottom - 6], [r.right - 6, r.bottom - 6],
      [r.left + r.width / 2, r.top + r.height / 2],
    ];
    return {
      keyboard: el.matches(':focus-visible'),
      outline: style.outlineStyle,
      outlineWidth: parseFloat(style.outlineWidth),
      covered: points.filter(([x, y]) => !el.contains(document.elementFromPoint(x, y))).length,
    };
  });
  expect(seen.keyboard, `${what} matches :focus-visible`).toBe(true);
  expect(seen.outline, `${what} draws an outline`).not.toBe('none');
  expect(seen.outlineWidth, `${what}'s outline is 2px or more`).toBeGreaterThanOrEqual(2);
  expect(seen.covered, `${what} has something drawn over it`).toBe(0);
}

async function expectThumbSized(control, what) {
  const size = await tapSize(control);
  expect(size?.meets44, `${what} is ${size?.w}x${size?.h}, the floor is 44x44`).toBe(true);
}

// The page is no wider than the device. Measured against the device's own width:
// a mobile page that overflows grows window.innerWidth with it, which would hide
// the overflow.
async function expectNoSidewaysScroll(page) {
  const width = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(width, 'the page scrolls sideways').toBeLessThanOrEqual(page.viewportSize().width);
}

// The whole walk for one answer, on the Dashboard of a signed-in organiser.
async function walk(page, shot, device, { kind, answer, region, words, link, button, backAfterReload }) {
  await page.route((url) => url.pathname === '/api/update', (route) => route.fulfill({ json: answer }));
  await enterTournament(page, CUP);
  await loadDashboard(page);

  const box = regionNamed(page, region);
  const open = box.getByRole('link', { name: link, exact: true });
  const close = box.getByRole('button', { name: button, exact: true });

  await test.step('found by role and name', async () => {
    await expect(box).toBeVisible();
    for (const said of words) await expect(box).toContainText(said);
    await expect(open).toBeVisible();
    await expect(open).toHaveAttribute('href', RELEASE_PAGE);
    await expect(close).toBeVisible();
    for (const other of ANSWERS.filter((a) => a.region !== region)) {
      await expect(regionNamed(page, other.region), 'only one of the two shows').toHaveCount(0);
    }
  });

  await test.step('sized for a thumb, and no sideways scroll', async () => {
    await expectThumbSized(open, 'the link');
    await expectThumbSized(close, 'the button');
    await expectNoSidewaysScroll(page);
  });

  await test.step('Tab from the top of the page reaches the link, then the button', async () => {
    await tabTo(page, open);
    await expectFocusShown(open, 'the link');
    await page.keyboard.press('Tab');
    await expectFocusShown(close, 'the button');
    await shot(page, `${device}-${kind}`);
  });

  await test.step('Enter on the button closes the box', async () => {
    await page.keyboard.press('Enter');
    await expect(box).toHaveCount(0);
  });

  await test.step(backAfterReload ? 'the warning is back after a reload' : 'the dismissed notice stays away after a reload', async () => {
    await loadDashboard(page);
    await expect(box).toHaveCount(backAfterReload ? 1 : 0);
  });
}

test.describe('update notice', () => {
  let shot;
  test.beforeAll(() => { shot = journeyShots('update-notice'); });

  for (const row of ANSWERS) {
    test(`the ${row.kind} on the tablet, by keyboard and by role`, async ({ page }) => {
      await walk(page, shot, 'tablet', row);
    });

    test(`the ${row.kind} on a phone, by keyboard and by role`, async ({ browser, baseURL }) => {
      const ctx = await browser.newContext({ ...PUBLIC_DEVICE, baseURL });
      try {
        const phone = await ctx.newPage();
        await ensureCoarse(phone);
        await walk(phone, shot, 'phone', row);
      } finally {
        await ctx.close();
      }
    });
  }
});
