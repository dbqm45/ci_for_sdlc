import { expect, test } from '@playwright/test';

/**
 * ORG-TOKENS-E2E (docs/plan-wielodostepnosc.md, step 6): the Owner creates a read token in Settings, sees it once,
 * a machine reads with it, and once revoked it is refused.
 */
test('ORG-TOKENS-E2E-01: create a read token, use it, revoke it', async ({ page, request }) => {
  await page.goto('/');
  await page.getByRole('button', { name: /Olga Operator/ }).click();
  await expect(page.getByRole('region', { name: 'Local walkthrough' })).toBeVisible();
  await page.getByRole('link', { name: 'Settings' }).first().click();

  const card = page.locator('.card', { has: page.getByRole('heading', { name: 'Organization tokens' }) });
  await card.getByRole('textbox', { name: 'Name' }).fill('Report bot');
  await card.getByRole('button', { name: 'Create token' }).click();
  const shown = card.getByRole('textbox', { name: 'New token' });
  await expect(shown).toHaveValue(/^dit_/);
  const secret = await shown.inputValue();
  await expect(card.getByRole('cell', { name: /Report bot/ })).toBeVisible();

  const auth = { Authorization: `Bearer ${secret}` };
  expect((await request.get('/api/workspaces', { headers: auth })).status()).toBe(200);

  page.once('dialog', (d) => void d.accept());
  await card.getByRole('button', { name: 'Revoke' }).click();
  await expect(card.getByRole('cell', { name: /Report bot/ })).toHaveCount(0);
  expect((await request.get('/api/workspaces', { headers: auth })).status()).toBe(401);
});
