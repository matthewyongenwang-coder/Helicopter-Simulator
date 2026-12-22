import { chromium } from 'playwright';

/** Playwright's own Chromium if it is installed, otherwise the Chrome on this machine. */
export async function launch(extra = []) {
  const o = { headless: true, args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist', ...extra] };
  return chromium.launch(o).catch(() => chromium.launch({ ...o, channel: 'chrome' }));
}
