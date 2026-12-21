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
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 1 });
const logs = [];
page.on('console', msg => logs.push(`[${msg.type()}] ${msg.text()}`));
page.on('pageerror', err => logs.push(`[pageerror] ${err.stack || err.message}`));
await page.goto('http://127.0.0.1:4181/', { waitUntil: 'networkidle', timeout: 60000 });
await page.waitForSelector('canvas', { timeout: 30000 });
await page.waitForTimeout(2000);
await page.screenshot({ path: `${outDir}/01-loaded.png` });

const clickByText = async (text) => {
  const locator = page.getByText(text, { exact: true }).first();
  await locator.waitFor({ timeout: 10000 });
  await locator.click({ timeout: 10000 });
  await page.waitForTimeout(4000);
};

try {
  await clickByText('现代客厅');
  await page.screenshot({ path: `${outDir}/02-living-room.png` });
} catch (error) {
  logs.push(`[interaction-error living] ${error.stack || error}`);
}

try {
  await page.getByText('素材', { exact: true }).first().click({ timeout: 5000 });
  await page.waitForTimeout(1000);
  await page.screenshot({ path: `${outDir}/03-assets.png` });
} catch (error) {
  logs.push(`[interaction-error assets] ${error.stack || error}`);
}

const state = await page.evaluate(() => ({
  canvasCount: document.querySelectorAll('canvas').length,
  text: document.body.innerText.slice(0, 12000),
  buttons: [...document.querySelectorAll('button')].slice(0, 120).map(el => el.innerText || el.getAttribute('aria-label') || el.title).filter(Boolean),
}));
writeFileSync(`${outDir}/interaction.json`, JSON.stringify(state, null, 2), 'utf8');
writeFileSync(`${outDir}/interaction-console.log`, logs.join('\n'), 'utf8');
await page.screenshot({ path: `${outDir}/04-final.png` });
await browser.close();
console.log(JSON.stringify({ ok: true, ...state, logLines: logs.length }, null, 2));
