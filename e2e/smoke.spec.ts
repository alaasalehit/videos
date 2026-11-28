import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import { SAMPLE } from './global-setup';

function credentials() {
  if (process.env.E2E_EMAIL && process.env.E2E_PASSWORD) {
    return { email: process.env.E2E_EMAIL, password: process.env.E2E_PASSWORD };
  }
  const env = Object.fromEntries(
    readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '.env'), 'utf8')
      .split('\n')
      .filter((l) => l.includes('=') && !l.startsWith('#'))
      .map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]),
  );
  return { email: env.OWNER_EMAIL!, password: env.OWNER_PASSWORD! };
}

async function login(page: Page) {
  const { email, password } = credentials();
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/videos$/);
}

const card = (page: Page, title: string) =>
  page.getByTestId('video-card').filter({ has: page.getByRole('heading', { name: title }) });

async function waitReady(page: Page, title: string) {
  await expect(card(page, title)).toBeVisible();
  await expect(card(page, title).locator('img')).toBeVisible({ timeout: 180_000 });
  await expect(card(page, title).getByText(/failed/i)).toHaveCount(0);
}

async function deleteVideo(page: Page, title: string) {
  page.once('dialog', (d) => void d.accept());
  await card(page, title).getByRole('button', { name: 'Delete' }).click();
  await expect(card(page, title)).toHaveCount(0);
}

test('upload a clip, process it, share it and watch it', async ({ page, browser }) => {
  await login(page);
  const title = `e2e-${Date.now()}`;

  // upload through the library's "Upload file" button (chunked, resumable client)
  await page.locator('input[type=file]').setInputFiles({
    name: `${title}.webm`,
    mimeType: 'video/webm',
    buffer: readFileSync(SAMPLE),
  });
  await waitReady(page, title);
  await expect(card(page, title)).toContainText('0:06');

  // make it unlisted and find its share link
  await card(page, title).getByLabel('Visibility').selectOption('unlisted');
  await expect(card(page, title).getByLabel('Visibility')).toHaveValue('unlisted');
  const href = await card(page, title).locator('a[href^="/v/"]').getAttribute('href');
  expect(href).toMatch(/^\/v\/[A-Za-z0-9]{12}$/);

  // open the watch page as an anonymous viewer
  const viewer = await browser.newContext();
  const vp = await viewer.newPage();
  const master = vp.waitForResponse((r) => r.url().includes('/master.m3u8?t='));
  await vp.goto(href!);
  await expect(vp.getByRole('heading', { name: title })).toBeVisible();
  const video = vp.locator('video');
  await expect(video).toBeVisible();
  await expect(video).toHaveAttribute('controlslist', /nodownload/);
  await expect(vp.locator('meta[name=robots]')).toHaveAttribute('content', /noindex/);

  const res = await master;
  expect(res.status()).toBe(200);
  expect(res.headers()['cache-control']).toBe('private, no-store');
  const playlist = await res.text();
  expect(playlist).toContain('#EXT-X-STREAM-INF');

  // follow the signed URLs down to a media segment (Playwright's Chromium has no
  // H.264 decoder, so we check delivery rather than decoding)
  const base = new URL(res.url());
  const variantUri = playlist.split('\n').find((l) => l && !l.startsWith('#'))!;
  const variantUrl = new URL(variantUri, base);
  const variant = await (await vp.request.get(variantUrl.toString())).text();
  const segUri = variant.split('\n').find((l) => l && !l.startsWith('#'))!;
  const seg = await vp.request.get(new URL(segUri, variantUrl).toString());
  expect(seg.status()).toBe(200);
  expect((await seg.body()).length).toBeGreaterThan(1000);

  // tokens are bound to the video: stripping the token must fail
  const unsigned = await vp.request.get(`${base.origin}${base.pathname}`);
  expect(unsigned.status()).toBe(403);
  await viewer.close();

  // view counted once for that viewer
  await page.reload();
  await expect(card(page, title)).toContainText('1 view');

  // private again -> anonymous viewers get "not available"
  await card(page, title).getByLabel('Visibility').selectOption('private');
  const anon = await (await browser.newContext()).newPage();
  await anon.goto(href!);
  await expect(anon.getByText('Video not available')).toBeVisible();

  await deleteVideo(page, title);
});

test('record with the fake camera and save', async ({ page }) => {
  await login(page);
  await page.goto('/record');
  await expect(page.getByTestId('stage').locator('canvas')).toBeVisible();
  await expect(page.getByText(/camera \d+ fps/)).toBeVisible();

  // background blur loads the self-hosted MediaPipe model under the strict CSP
  await page.getByRole('button', { name: 'Effects' }).click();
  await page.getByRole('button', { name: 'blur', exact: true }).click();
  await expect(page.getByText('Loading background model')).toHaveCount(0, { timeout: 60_000 });
  await expect(page.getByText('not available in this browser')).toHaveCount(0);

  await page.getByRole('button', { name: /Start recording/ }).click();
  await expect(page.getByRole('button', { name: 'Stop' })).toBeVisible({ timeout: 10_000 });
  await page.waitForTimeout(3000);
  await page.getByRole('button', { name: 'Stop' }).click();
  await expect(page.getByRole('button', { name: 'Re-record' })).toBeVisible();

  const title = `e2e-rec-${Date.now()}`;
  await page.getByLabel('Title').fill(title);
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page).toHaveURL(/\/videos$/, { timeout: 60_000 });
  await waitReady(page, title);
  await deleteVideo(page, title);
});
