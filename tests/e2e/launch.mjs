import { chromium } from 'playwright';

/** Playwright's own Chromium if it is installed, otherwise the Chrome on this machine. */
export async function launch(extra = []) {
  // On macOS, simultaneous page loads can crash headless Chrome's Graphite
  // compositor. Keep WebGL on Metal and rasterize 2D canvases on the CPU.
  const args = ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist'];
  if (process.platform === 'darwin') args.push('--disable-accelerated-2d-canvas');
  const o = { headless: true, args: [...args, ...extra] };
  return chromium.launch(o).catch(() => chromium.launch({ ...o, channel: 'chrome' }));
}
