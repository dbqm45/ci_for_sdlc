import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page, type Request } from '@playwright/test';
import { heading1, resetWorkspace } from './support/helpers';

// The organization switcher (docs/plan-wielodostepnosc.md, step 8). The e2e server runs in token mode, so the person
// and their organizations come from a stubbed GET /api/auth/me; the server side of the switch (POST
// /api/session/organization, 409 for a tab of the previous organization) has its own tests in packages/server.

const ACME = { id: 'org-acme', name: 'Acme', alias: 'acme', role: 'owner' };
const BETA = { id: 'org-beta', name: 'Beta Corp', alias: 'beta', role: 'viewer' };

/** Stubs the person and the switch; returns the switch requests seen. */
async function signedIn(page: Page, organizations: (typeof ACME)[]) {
  let current = organizations[0]!;
  const switches: Request[] = [];
  await page.route('**/api/auth/me', (route) =>
    route.fulfill({
      json: {
        mode: 'accounts',
        user: { id: 'u1', name: 'Olga Owner', email: '', role: current.role },
        org: { id: current.id, name: current.name },
        organizations,
        home: 'default',
      },
    }),
  );
  await page.route('**/api/session/organization', async (route) => {
    switches.push(route.request());
    const want = (route.request().postDataJSON() as { organization: string }).organization;
    current = organizations.find((o) => o.id === want) ?? current;
    await route.fulfill({ json: current });
  });
  return switches;
}

const switcher = (page: Page) => page.getByRole('banner').locator('.org-switcher summary');

test.beforeEach(async ({ request }) => {
  await resetWorkspace(request);
});

test('ORG-E2E-01: one organization, no switcher', async ({ page }) => {
  await signedIn(page, [ACME]);
  await page.goto('/#/overview');
  await expect(heading1(page, 'Project health')).toBeVisible();
  await expect(switcher(page)).toHaveCount(0);
});

test('ORG-E2E-02: two organizations, switched from the keyboard; the app loads again from the start', async ({ page }) => {
  const switches = await signedIn(page, [ACME, BETA]);
  await page.goto('/#/backlog');
  await expect(heading1(page, 'Backlog')).toBeVisible();
  await expect(switcher(page)).toContainText('Acme');
  // Nothing of the previous organization stays in memory: the page loads again.
  await page.evaluate(() => ((window as unknown as { before: boolean }).before = true));

  await switcher(page).focus();
  await page.keyboard.press('Enter');
  const menu = page.getByRole('group', { name: 'Your organizations' });
  await expect(menu.getByText('Acme (acme)')).toHaveAttribute('aria-current', 'true');
  await expect(menu.getByRole('button', { name: /Beta Corp \(beta\).*Viewer/ })).toBeVisible();
  await page.keyboard.press('Tab');
  await expect(menu.getByRole('button', { name: /Beta Corp/ })).toBeFocused();
  await page.keyboard.press('Enter');

  await expect(switcher(page)).toContainText('Beta Corp');
  expect(switches.map((r) => r.postDataJSON())).toEqual([{ organization: 'org-beta' }]);
  expect(await page.evaluate(() => (window as unknown as { before?: boolean }).before)).toBeUndefined();
  await expect(heading1(page, 'Project health')).toBeVisible();
});

test('ORG-E2E-03: Escape closes the list and gives focus back', async ({ page }) => {
  await signedIn(page, [ACME, BETA]);
  await page.goto('/#/overview');
  await switcher(page).focus();
  await page.keyboard.press('Enter');
  const menu = page.getByRole('group', { name: 'Your organizations' });
  await expect(menu).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await expect(switcher(page)).toBeFocused();
});

test('ORG-E2E-04: a change says which organization the page shows', async ({ page }) => {
  await signedIn(page, [ACME, BETA]);
  await page.goto('/#/overview');
  await expect(heading1(page, 'Project health')).toBeVisible();
  const change = page.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith('/api/analyze'));
  await page.getByRole('button', { name: 'Analyze now' }).click();
  expect((await change).headers()['x-ci-organization']).toBe('org-acme');
});

test('ORG-E2E-05: axe finds nothing in the open switcher', async ({ page }) => {
  await signedIn(page, [ACME, BETA]);
  await page.goto('/#/overview');
  await switcher(page).click();
  await expect(page.getByRole('group', { name: 'Your organizations' })).toBeVisible();
  const { violations } = await new AxeBuilder({ page }).include('.org-switcher').withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  expect(violations).toEqual([]);
});
