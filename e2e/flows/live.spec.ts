import { expect, test, type Page } from '@playwright/test';
import { startFakeSilo, stopFakeServers, type FakeOptions } from '../fakeSilo.ts';
import { distIndexUrl } from '../paths.ts';

test.afterAll(stopFakeServers);

const key = (page: Page, id: string) => page.locator('[data-focus-key="' + id + '"]');

async function open(page: Page, options: FakeOptions = { live: 'allowed' }) {
  const { origin, seen } = await startFakeSilo({ playerTracks: true, ...options });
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
  return { calls, seen };
}

for (const access of ['missing', 'denied'] as const) {
  test('Live TV stays hidden when the capability is ' + access, async ({ page }) => {
    const { calls } = await open(page, { live: access === 'missing' ? undefined : access });
    await expect(page.getByTestId('hero-title')).toHaveText('Second Title');
    await expect(key(page, 'shell-tab-live')).toHaveCount(0);
    expect(calls()).toEqual(['GET capabilities']);
  });
}

for (const width of [1920, 1280]) {
  test(
    'Live TV guide tunes a scheduled library file and Back docks it at the same program at ' +
      width +
      ' px',
    async ({ page }) => {
      await page.setViewportSize({ width, height: (width * 9) / 16 });
      const { calls, seen } = await open(page);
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
      await expect(key(page, 'live-toggle')).toBeFocused();
      const start = seen.find((call) => call.path === '/api/v2/playback/start');
      expect(JSON.parse(start?.body ?? '{}')).toMatchObject({
        protocol_version: 3,
        origin: 'tv',
        progress_persistence: 'client',
        file_id: 'file-m2',
        start_position: expect.any(Number),
      });
      expect(JSON.parse(start!.body).start_position).toBeGreaterThanOrEqual(600);
      expect(calls().filter((call) => call === 'POST channels/1/tune')).toHaveLength(1);
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('live-player')).toHaveAttribute('data-docked', 'true');
      await expect(program).toBeFocused();
      const dock = await page.getByTestId('live-player').boundingBox();
      const stop = await key(page, 'live-guide-stop').boundingBox();
      expect(stop!.x + stop!.width).toBeLessThanOrEqual(dock!.x);
      await page.keyboard.press('ArrowUp');
      await page.keyboard.press('ArrowRight');
      await page.keyboard.press('Enter');
      await expect(page.locator('.live-guide-on-now').first()).toContainText('The Last Crossing');
      for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowRight');
      await expect(key(page, 'live-guide-stop')).toBeFocused();
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('live-player')).toHaveCount(0);
      await expect(key(page, 'live-now')).toBeFocused();
      for (let n = 1; n <= 7; n++) {
        await page.keyboard.press('ArrowDown');
        await expect(key(page, 'live:' + n + ':0')).toBeFocused();
        await expect(key(page, 'live:' + n + ':0')).toBeInViewport({ ratio: 0.99 });
      }
      await expect
        .poll(() =>
          seen.some(
            (item) => item.path === '/api/v2/playback/e2e-session' && item.method === 'DELETE',
          ),
        )
        .toBe(true);
    },
  );
}

test('Live TV from a Home row opens a live session, plays its HLS URL and stops on exit', async ({
  page,
}) => {
  const { calls, seen } = await open(page, { live: 'allowed', titleArt: true });
  const card = page.getByRole('button', { name: /City News.*Morning Edition/ });
  await expect(card).toBeVisible();
  await page.keyboard.press('ArrowDown');
  await expect(card).toBeFocused();
  await expect(page.getByTestId('live-hero')).toContainText('Morning Edition');
  await page.keyboard.press('Enter');
  await expect(key(page, 'live-toggle')).toBeFocused();
  await expect.poll(calls).toContain('GET media/master.m3u8');
  await expect.poll(calls).toContain('POST sessions/air/heartbeat');
  expect(seen.find(({ path }) => path === '/api/v2/tv/media/master.m3u8')).toMatchObject({
    authorization: undefined,
    profileId: undefined,
    search: '',
  });
  expect(calls()).toContain('POST channels/2/session');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('live-player')).toHaveAttribute('data-docked', 'true');
  await expect(key(page, 'live-now')).toHaveAttribute('aria-pressed', 'true');
  await expect(key(page, 'shell-tab-live')).toBeFocused();
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('live-player')).toHaveCount(0);
  await expect.poll(calls).toContain('DELETE sessions/air');
});
