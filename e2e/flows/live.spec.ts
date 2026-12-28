import { expect, test, type Page } from '@playwright/test';
import { startFakeSilo, stopFakeServers, type FakeOptions } from '../fakeSilo.ts';
import { distIndexUrl } from '../paths.ts';

test.afterAll(stopFakeServers);

const key = (page: Page, id: string) => page.locator('[data-focus-key="' + id + '"]');

async function open(page: Page, options: FakeOptions = { live: 'allowed' }) {
  const { origin, seen } = await startFakeSilo(options);
  const prefix = '/api/v2/tv/';
  const calls = () =>
    seen
      .filter(({ path }) => path.startsWith(prefix))
      .map(({ method, path }) => method + ' ' + path.slice(prefix.length));
  await page.goto(distIndexUrl + '?server=' + origin);
  await expect(page.getByLabel('Serveradresse')).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(key(page, 'shell-tab-home')).toBeFocused({ timeout: 10_000 });
  await expect.poll(calls).toContain('GET capabilities');
  return { calls };
}

for (const access of ['missing', 'denied'] as const) {
  test('Live TV stays hidden when the capability is ' + access, async ({ page }) => {
    const { calls } = await open(page, { live: access === 'missing' ? undefined : access });
    await expect(page.getByTestId('hero-title')).toHaveText('Second Title');
    await expect(key(page, 'shell-tab-live')).toHaveCount(0);
    expect(calls()).toEqual(['GET capabilities']);
  });
}

test('Live TV opens the timed guide, reads a program, and returns focus without tuning', async ({
  page,
}) => {
  const { calls } = await open(page);
  await expect(key(page, 'shell-tab-live')).toBeVisible();
  for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowRight');
  await expect(key(page, 'shell-tab-live')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(key(page, 'live:1:0')).toBeVisible();
  await page.keyboard.press('ArrowDown');
  await expect(key(page, 'live-full')).toBeFocused();
  await page.keyboard.press('ArrowDown');
  const program = key(page, 'live:1:0');
  await expect(program).toBeFocused();
  await expect(program).toContainText('Northern Lights');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(program).toBeFocused();
  expect(calls()).toContain('GET guide');
  expect(calls().every((call) => call.startsWith('GET '))).toBe(true);
});
