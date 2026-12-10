import { defineConfig, devices } from '@playwright/test';
import { BASE } from './vite.config.ts';

/**
 * Its own port and server, so the tests never land on a dev or preview server left running.
 * `E2E_PORT` picks another, as for two checkouts tested at the same time.
 */
const PORT = Number(process.env.E2E_PORT) || 5180;
const url = `http://localhost:${PORT}${BASE}`;
const DESKTOP = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };

export default defineConfig({
  testDir: 'tests/e2e',
  fullyParallel: true,
  // Two browsers at a time leave a machine room for what else it runs. A test may take twice as
  // long on a busy machine as on a quiet one, and waits up to a minute for a result.
  workers: 2,
  timeout: 60_000,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: url,
    trace: 'retain-on-failure',
  },
  // Every test in the three engines browsers are built on, at the size of a laptop, and in the two
  // that phones run, at the size of one. Firefox has no phone mode.
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'], viewport: DESKTOP } },
    { name: 'mobile', use: { ...devices['Pixel 7'], viewport: PHONE } },
    {
      name: 'desktop-firefox',
      use: {
        ...devices['Desktop Firefox'],
        viewport: DESKTOP,
        // Lets a test read the clipboard, as Chromium does once it is given leave to.
        launchOptions: {
          firefoxUserPrefs: {
            'dom.events.asyncClipboard.readText': true,
            'dom.events.testing.asyncClipboard': true,
          },
        },
      },
    },
    { name: 'desktop-webkit', use: { ...devices['Desktop Safari'], viewport: DESKTOP } },
    { name: 'mobile-webkit', use: { ...devices['iPhone 13'], viewport: PHONE } },
  ],
  // Builds first, so the tests always see the current code.
  webServer: {
    command: `npm run build && npx vite preview --port ${PORT} --strictPort --bypass-lock`,
    url,
    reuseExistingServer: false,
    timeout: 120_000,
  },
});
