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
const page = await browser.newPage({ viewport: { width: 1680, height: 1000 } });
const logs = [];
page.on('console', msg => { if (['error', 'warning'].includes(msg.type())) logs.push(`[${msg.type()}] ${msg.text()}`); });
page.on('pageerror', err => logs.push(`[pageerror] ${err.stack || err.message}`));

try {
  await page.goto('http://127.0.0.1:4181/', { waitUntil: 'networkidle', timeout: 60000 });
  await page.waitForSelector('canvas', { timeout: 30000 });
  await page.getByText('素材', { exact: true }).first().click();
  await page.waitForTimeout(500);
  await page.getByPlaceholder('搜索主素材').fill('餐椅');
  await page.waitForTimeout(700);
  await page.locator('button.assetMain').first().click({ timeout: 10000 });
  await page.waitForTimeout(4000);

  const state = await page.evaluate(() => ({
    canvasCount: document.querySelectorAll('canvas').length,
    errorText: [...document.querySelectorAll('body *')].map(el => el.textContent || '').find(text => text.includes('本地模型必须是 assets/')) ?? '',
    bodyText: document.body.innerText.slice(0, 5000),
  }));
  await page.screenshot({ path: `${outDir}/06-add-asset.png` });
  writeFileSync(`${outDir}/add-asset.json`, JSON.stringify(state, null, 2), 'utf8');
  writeFileSync(`${outDir}/add-asset-console.log`, logs.join('\n'), 'utf8');
  console.log(JSON.stringify({ ok: !state.errorText, ...state, logLines: logs.length }, null, 2));
} finally {
  await browser.close();
}
