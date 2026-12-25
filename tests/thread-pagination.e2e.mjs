import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { launchOptions } from './browser-runtime.mjs';

const base = process.env.CODEX_WEBUI_TEST_URL || 'http://127.0.0.1:8899';
const browser = await chromium.launch(launchOptions());

try {
  // 1. Multi-page pagination, per-project Show more / Show all, poll retention, fallback, and retry
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, locale: 'zh-CN', colorScheme: 'dark' });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));

  const makeThread = (i, cwd, name, recencyAt) => ({ id: `t-${i}`, cwd, name, recencyAt, updatedAt: recencyAt, status: { type: 'idle' } });
  const all = [
    ...Array.from({ length: 120 }, (_, i) => makeThread(i, i % 2 === 0 ? 'D:\\alpha\\app' : 'd:/alpha/app/', `Alpha chat ${i}`, 10000 - i)),
    ...Array.from({ length: 100 }, (_, i) => makeThread(120 + i, 'D:\\beta\\service', `Beta chat ${i}`, 9000 - i)),
    ...Array.from({ length: 40 }, (_, i) => makeThread(220 + i, 'D:\\gamma\\tools', `Gamma chat ${i}`, 8000 - i)),
  ];
  let failPage2Once = true;
  let rejectStateDbOnce = true;
  const listCalls = [];

  await page.routeWebSocket('**/ws', socket => {
    socket.onMessage(raw => {
      const { id, method, params = {} } = JSON.parse(raw);
      const reply = result => socket.send(JSON.stringify({ type: 'rpc/result', id, result }));
      const fail = error => socket.send(JSON.stringify({ type: 'rpc/error', id, error }));
      if (method === 'thread/list') {
        listCalls.push(params);
        if (rejectStateDbOnce && params.useStateDbOnly) {
          rejectStateDbOnce = false;
          return fail('unknown field `useStateDbOnly`');
        }
        const start = params.cursor ? Number(params.cursor) : 0;
        if (start === 100 && failPage2Once) {
          failPage2Once = false;
          return fail('transient page 2 failure');
        }
        const limit = params.limit || 100;
        const slice = all.slice(start, start + limit);
        const nextCursor = start + limit < all.length ? String(start + limit) : null;
        return reply({ data: slice, nextCursor });
      }
      if (method === 'model/list') return reply({ data: [] });
      reply({ data: [] });
    });
    socket.send(JSON.stringify({ type: 'bridge/status', status: 'connected' }));
  });

  await page.goto(base, { waitUntil: 'networkidle' });
  await page.waitForFunction(() => globalThis.__codexWebuiDebug?.threadListState?.loadError === true, { timeout: 10000 });
  assert.equal(await page.evaluate(() => globalThis.__codexWebuiDebug.state.threads.length), 100);
  assert(listCalls.some(c => c.useStateDbOnly === true) && listCalls.some(c => !c.useStateDbOnly), 'Expected fallback when useStateDbOnly is rejected');

  await page.click('#toggleSidebar');
  await page.locator('[data-more-action="global"]').waitFor();
  assert.equal(await page.locator('[data-more-action="global"]').textContent(), '重试加载对话');

  await page.click('[data-more-action="global"]');
  await page.waitForFunction(() => globalThis.__codexWebuiDebug.threadListState.fullyLoaded === true, { timeout: 10000 });
  assert.equal(await page.evaluate(() => globalThis.__codexWebuiDebug.state.threads.length), 260);
  assert.equal(await page.locator('[data-more-action="global"]').count(), 0);

  // Verify Windows case/separator normalization unified Alpha into one group with count 120 and basename "app"
  const groups = await page.locator('.sidebar-project-group').evaluateAll(nodes => nodes.map(g => ({
    name: g.querySelector('.sidebar-project-name')?.textContent?.trim(),
    count: Number(g.querySelector('.sidebar-project-count')?.textContent?.trim()),
    rendered: g.querySelectorAll('.thread-item').length,
  })));
  assert.deepEqual(groups, [
    { name: 'app', count: 120, rendered: 20 },
    { name: 'service', count: 100, rendered: 20 },
    { name: 'tools', count: 40, rendered: 20 },
  ]);
  const alphaGroup = page.locator('.sidebar-project-group').filter({ has: page.locator('.sidebar-project-name', { hasText: 'app' }) });
  await alphaGroup.locator('.sidebar-project-row').click();
  assert.equal(await alphaGroup.locator('.thread-item').count(), 20);
  assert.match(await alphaGroup.locator('.sidebar-project-more-btn').textContent(), /100/);
  await alphaGroup.locator('.sidebar-project-more-btn').click();
  assert.equal(await alphaGroup.locator('.thread-item').count(), 70);
  assert.equal(await alphaGroup.locator('.sidebar-project-all-btn').count(), 0);
  await alphaGroup.locator('.sidebar-project-more-btn').click();
  assert.equal(await alphaGroup.locator('.thread-item').count(), 120);

  // Scroll down inside sidebar, then search an older Gamma chat -> must scroll to top and match
  await page.evaluate(() => { document.querySelector('.sidebar-scroll').scrollTop = 900; });
  await page.click('#sidebarSearchButton');
  await page.fill('#threadSearch', 'Gamma chat 39');
  await page.waitForFunction(() => document.querySelectorAll('.sidebar .thread-item').length === 1);
  assert.equal(await page.evaluate(() => document.querySelector('.sidebar-scroll').scrollTop), 0);
  await page.click('#sidebarSearchClose');

  // Verify refreshThreadList() page-1 merge keeps all 260 threads
  await page.evaluate(async () => {
    const api = globalThis.__codexWebuiDebug;
    await api.loadInitial();
  });
  await page.waitForFunction(() => globalThis.__codexWebuiDebug.state.threads.length === 260);
  assert.deepEqual(errors, []);
  console.log('thread-pagination: passed');
} finally {
  await browser.close();
}
