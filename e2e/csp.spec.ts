import { expect, test, type Page } from '@playwright/test';
import { heading1, resetWorkspace } from './support/helpers';

// Q4 of the suite's look: the server's Content-Security-Policy has `style-src 'self'` with no exception. Every page,
// its tabs, the context graph and impact analysis run under the real header; any violation fails the test.

const PAGES: [string, string][] = [
  ['/#/overview', 'Project health'],
  ['/#/backlog', 'Backlog'],
  ['/#/item/PAY-123', 'PAY-123 — Save payment method'],
  ['/#/item/CHK-201', 'CHK-201 — Place order'],
  ['/#/item/CHK-200', 'CHK-200 — Checkout Experience'],
  ['/#/decisions', 'Decision debt'],
  ['/#/drift', 'Continuous drift detection'],
  ['/#/impact', 'Impact analysis'],
  ['/#/settings', 'Settings'],
  ['/#/audit', 'Audit log'],
];

test.beforeEach(async ({ request }) => {
  await resetWorkspace(request);
});

async function watchCsp(page: Page): Promise<string[]> {
  const violations: string[] = [];
  await page.exposeFunction('reportCspViolation', (v: string) => violations.push(v));
  await page.addInitScript(() =>
    document.addEventListener('securitypolicyviolation', (e) =>
      (window as unknown as { reportCspViolation: (v: string) => void }).reportCspViolation(`${location.hash} ${e.violatedDirective} ${e.blockedURI} ${e.sample}`),
    ),
  );
  return violations;
}

test("CSP-01: every page runs under style-src 'self' without a violation", async ({ page }) => {
  const violations = await watchCsp(page);
  const response = await page.goto('/');
  expect(response?.headers()['content-security-policy']).toContain("style-src 'self';");

  for (const [url, title] of PAGES) {
    await page.goto(url);
    await expect(heading1(page, title)).toBeVisible();
  }
  await page.goto('/#/item/PAY-123');
  for (const tab of [/^Challenge this feature/, 'States & journeys', /^Claims/, /^Drift/, /^Context \(\d+\)$/]) await page.getByRole('button', { name: tab }).click();
  await expect(page.getByRole('group', { name: 'Context graph' })).toBeVisible();
  await page.getByRole('button', { name: /Enlarge/ }).click();
  await expect(page.getByRole('dialog', { name: 'Context graph (enlarged)' })).toBeVisible();
  await page.goto('/#/impact');
  await page.getByRole('button', { name: 'Change payment timeout from 30s to 60s' }).click();
  await expect(page.getByText('PAY-123').first()).toBeVisible();

  expect(violations).toEqual([]);
});
