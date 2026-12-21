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
const client = await page.context().newCDPSession(page);
await client.send('Performance.enable');
const logs = [];
page.on('console', msg => { if (['error', 'warning'].includes(msg.type())) logs.push(`[${msg.type()}] ${msg.text()}`); });
page.on('pageerror', err => logs.push(`[pageerror] ${err.stack || err.message}`));

await page.addInitScript(() => {
  window.__longTasks = [];
  try {
    new PerformanceObserver(list => {
      for (const entry of list.getEntries()) window.__longTasks.push({ duration: entry.duration, startTime: entry.startTime, name: entry.name });
    }).observe({ entryTypes: ['longtask'] });
  } catch {}
  window.__rafStats = async (ms = 4000) => {
    const frames = [];
    const start = performance.now();
    let last = start;
    await new Promise(resolve => {
      function tick(now) {
        frames.push(now - last);
        last = now;
        if (now - start < ms) requestAnimationFrame(tick);
        else resolve();
      }
      requestAnimationFrame(tick);
    });
    frames.shift();
    frames.sort((a, b) => a - b);
    const sum = frames.reduce((a, b) => a + b, 0);
    return {
      count: frames.length,
      fps: frames.length / (sum / 1000),
      avgFrameMs: sum / Math.max(1, frames.length),
      p50FrameMs: frames[Math.floor(frames.length * 0.5)] ?? 0,
      p95FrameMs: frames[Math.floor(frames.length * 0.95)] ?? 0,
      maxFrameMs: frames.at(-1) ?? 0,
    };
  };
});

async function metrics(label) {
  const cdp = await client.send('Performance.getMetrics');
  const names = ['Timestamp', 'Tasks', 'TaskDuration', 'ScriptDuration', 'LayoutDuration', 'RecalcStyleDuration', 'JSHeapUsedSize', 'JSHeapTotalSize', 'Nodes', 'JSEventListeners'];
  const picked = Object.fromEntries(cdp.metrics.filter(m => names.includes(m.name)).map(m => [m.name, m.value]));
  const browserStats = await page.evaluate(() => ({
    domNodes: document.getElementsByTagName('*').length,
    buttons: document.querySelectorAll('button').length,
    canvases: document.querySelectorAll('canvas').length,
    longTasks: window.__longTasks.length,
    longTaskMs: window.__longTasks.reduce((sum, t) => sum + t.duration, 0),
    worstLongTasks: window.__longTasks.sort((a, b) => b.duration - a.duration).slice(0, 10),
    raf: window.__lastRaf ?? null,
  }));
  const raf = await page.evaluate(() => window.__rafStats(3000));
  return { label, ...picked, ...browserStats, raf };
}

try {
  await page.goto('http://127.0.0.1:4181/', { waitUntil: 'networkidle', timeout: 60000 });
  await page.waitForSelector('canvas', { timeout: 30000 });
  await page.waitForTimeout(3000);
  const empty = await metrics('empty');

  await page.getByText('现代客厅', { exact: true }).first().click({ timeout: 10000 });
  await page.waitForTimeout(6000);
  const loaded = await metrics('living-room-idle');

  const canvas = page.locator('canvas').first();
  const box = await canvas.boundingBox();
  if (box) {
    const x = box.x + box.width * 0.55;
    const y = box.y + box.height * 0.45;
    await page.mouse.move(x, y);
    await page.mouse.down();
    for (let i = 0; i < 20; i++) {
      await page.mouse.move(x + Math.sin(i / 3) * 120, y + Math.cos(i / 4) * 70, { steps: 3 });
      await page.waitForTimeout(30);
    }
    await page.mouse.up();
  }
  await page.waitForTimeout(1000);
  const orbit = await metrics('after-orbit');

  await page.getByText('素材', { exact: true }).first().click({ timeout: 5000 });
  await page.waitForTimeout(1500);
  const assets = await metrics('assets-open');
  await page.getByPlaceholder('搜索主素材').fill('椅子');
  await page.waitForTimeout(2500);
  const search = await metrics('assets-search');

  const result = { empty, loaded, orbit, assets, search, logs: logs.slice(-80) };
  writeFileSync(`${outDir}/perf.json`, JSON.stringify(result, null, 2), 'utf8');
  writeFileSync(`${outDir}/perf-console.log`, logs.join('\n'), 'utf8');
  await page.screenshot({ path: `${outDir}/perf-final.png` });
  console.log(JSON.stringify(result, null, 2));
} finally {
  await browser.close();
}
