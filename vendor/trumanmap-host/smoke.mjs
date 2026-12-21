import fsp from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire('E:/H3-Canvas/vendor/director-desk/package.json');
const { chromium } = require('playwright-core');
const outDir = 'E:/H3-Canvas/.tmp/trumanmap-vue-smoke';
const executablePath = process.env.CHROME_PATH || 'C:/Program Files (x86)/Microsoft/Edge Beta/Application/msedge.exe';

const logs = [];
const browser = await chromium.launch({
  executablePath,
  headless: true,
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
});

try {
  const page = await browser.newPage({ viewport: { width: 1680, height: 1000 }, deviceScaleFactor: 1 });
  page.on('console', msg => logs.push(`[console.${msg.type()}] ${msg.text()}`));
  page.on('pageerror', err => logs.push(`[pageerror] ${err.stack || err.message}`));
  page.on('requestfailed', req => logs.push(`[requestfailed] ${req.url()} :: ${req.failure()?.errorText}`));

  await page.goto('http://127.0.0.1:4181/', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(15000);
  await page.screenshot({ path: path.join(outDir, 'truman-island.png'), fullPage: false });

  const body = await page.locator('body').innerText({ timeout: 5000 }).catch(err => `BODY_READ_FAILED: ${err.message}`);
  const canvasCount = await page.locator('canvas').count();
  const title = await page.title();
  await fsp.writeFile(path.join(outDir, 'dom.txt'), `title=${title}\ncanvasCount=${canvasCount}\n\n${body}`, 'utf8');
  await fsp.writeFile(path.join(outDir, 'console.log'), logs.join('\n'), 'utf8');

  console.log(JSON.stringify({ ok: true, title, canvasCount, logLines: logs.length, outDir }, null, 2));
} finally {
  await browser.close();
}
