import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire('E:/H3-Canvas/vendor/director-desk/package.json');
const { chromium } = require('playwright-core');
const outDir = 'E:/H3-Canvas/.tmp/trumanmap-vue-smoke';
mkdirSync(outDir, { recursive: true });

const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.CHROME_PATH,
  args: ['--use-angle=d3d11', '--enable-webgl', '--ignore-gpu-blocklist'],
});
const page = await browser.newPage({ viewport: { width: 1680, height: 1000 }, deviceScaleFactor: 1 });
const logs = [];
page.on('console', msg => {
  if (msg.type() === 'error' || msg.type() === 'warning') logs.push(`[${msg.type()}] ${msg.text()}`);
});
page.on('pageerror', err => logs.push(`[pageerror] ${err.stack || err.message}`));

try {
  await page.goto('http://127.0.0.1:4181/', { waitUntil: 'networkidle', timeout: 60000 });
  await page.waitForSelector('canvas', { timeout: 30000 });
  await page.getByText('现代客厅', { exact: true }).first().click({ timeout: 10000 });
  await page.waitForTimeout(3500);
  await page.getByText('演绎', { exact: true }).first().click({ timeout: 10000 });
  await page.waitForTimeout(2500);
  await page.screenshot({ path: `${outDir}/05-performance.png` });

  const state = await page.evaluate(() => ({
    canvasCount: document.querySelectorAll('canvas').length,
    text: document.body.innerText.slice(0, 16000),
    buttons: [...document.querySelectorAll('button')].map(el => el.innerText || el.getAttribute('aria-label') || el.title).filter(Boolean).slice(-180),
  }));
  writeFileSync(`${outDir}/performance.json`, JSON.stringify(state, null, 2), 'utf8');
  writeFileSync(`${outDir}/performance-console.log`, logs.join('\n'), 'utf8');
  console.log(JSON.stringify({ ok: true, ...state, logLines: logs.length }, null, 2));
} finally {
  await browser.close();
}
