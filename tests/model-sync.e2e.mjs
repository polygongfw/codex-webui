import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { launchOptions } from './browser-runtime.mjs';

const base = process.env.CODEX_WEBUI_TEST_URL || 'http://127.0.0.1:8899';
const browser = await chromium.launch(launchOptions());

try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, locale: 'zh-CN', colorScheme: 'dark' });
  const errors = [];
  const turnStarts = [];
  const models = [
    { model: 'openai/gpt-5.6-sol', displayName: 'GPT-GPT-5.6 Sol (OpenAI 官方)', isDefault: true, defaultReasoningEffort: 'medium', supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'medium' }, { reasoningEffort: 'high' }] },
    { model: 'openxlab/deepseek-v4.1-flash', displayName: 'DeepSeek V4.1 Flash (OpenXLab)', defaultReasoningEffort: 'high', supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'high' }, { reasoningEffort: 'max' }] },
    { model: 'tme/deepseek-v4.1-flash', displayName: 'DeepSeek-V4.1-Flash (TME)', defaultReasoningEffort: 'medium', supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'medium' }, { reasoningEffort: 'high' }, { reasoningEffort: 'max' }] },
    { model: 'tme/glm-5.3', displayName: 'GLM-5.3 (TME)', defaultReasoningEffort: 'none', supportedReasoningEfforts: [] },
  ];
  const threads = [
    { id: 'th-ds', name: 'DS thread', cwd: '/tmp/proj', model: 'tme/deepseek-v4.1-flash', reasoningEffort: 'max', updatedAt: 200, recencyAt: 200, status: { type: 'idle' } },
    { id: 'th-glm', name: 'GLM thread', cwd: '/tmp/proj', model: 'tme/glm-5.3', reasoningEffort: 'none', updatedAt: 150, recencyAt: 150, status: { type: 'idle' } },
    { id: 'th-gone', name: 'Removed model thread', cwd: '/tmp/proj', model: 'old/removed-model', reasoningEffort: 'high', updatedAt: 100, recencyAt: 100, status: { type: 'idle' } },
  ];

  await page.route('**/api/config*', route => route.fulfill({ json: { home: '/tmp', defaultCwd: '/tmp/proj', reviewRoot: '/tmp/proj', projectless: false, defaultModel: 'openxlab/deepseek-v4.1-flash', defaultEffort: 'max' } }));
  await page.routeWebSocket('**/ws', socket => {
    socket.onMessage(raw => {
      const { id, method, params = {} } = JSON.parse(raw);
      const reply = result => socket.send(JSON.stringify({ type: 'rpc/result', id, result }));
      if (method === 'model/list') return reply({ data: models, nextCursor: null });
      if (method === 'thread/list') return reply({ data: threads, nextCursor: null });
      if (method === 'thread/read') {
        const found = threads.find(t => t.id === params.threadId);
        return reply({ thread: { ...found, turns: [] } });
      }
      if (method === 'thread/turns/list') return reply({ data: [], nextCursor: null });
      if (method === 'turn/start') { turnStarts.push(params); return reply({ turn: { id: 't-new' } }); }
      reply({ data: [] });
    });
    socket.send(JSON.stringify({ type: 'bridge/status', status: 'connected' }));
  });

  await page.goto(base, { waitUntil: 'networkidle' });
  await page.waitForFunction(() => globalThis.__codexWebuiDebug?.state?.models?.length === 4);

  // 1. New chat uses config.toml defaults (openxlab/deepseek-v4.1-flash + max), NOT isDefault gpt-5.6-sol
  assert.equal(await page.evaluate(() => globalThis.__codexWebuiDebug.state.selectedModel), 'openxlab/deepseek-v4.1-flash');
  assert.equal(await page.locator('#effortLabel').textContent(), '最大');

  // 2. Opening existing thread syncs real model/effort WITHOUT polluting localStorage
  await page.evaluate(() => globalThis.__codexWebuiDebug.openThread('th-ds'));
  await page.waitForFunction(() => globalThis.__codexWebuiDebug.state.active?.id === 'th-ds');
  assert.equal(await page.evaluate(() => globalThis.__codexWebuiDebug.state.selectedModel), 'tme/deepseek-v4.1-flash');
  assert.equal(await page.locator('#modelLabel').textContent(), 'DeepSeek-V4.1-Flash (TME)');
  assert.equal(await page.locator('#effortLabel').textContent(), '最大');
  assert.equal(await page.evaluate(() => localStorage.getItem('codex-webui-model')), null);

  // 3. Model with empty supportedReasoningEfforts shows NO fake "Medium" effort and omits effort in turn/start
  await page.evaluate(() => globalThis.__codexWebuiDebug.openThread('th-glm'));
  await page.waitForFunction(() => globalThis.__codexWebuiDebug.state.active?.id === 'th-glm');
  assert.equal(await page.evaluate(() => globalThis.__codexWebuiDebug.state.selectedModel), 'tme/glm-5.3');
  assert.equal(await page.locator('#effortLabel').textContent(), '');
  await page.click('#modelButton');
  assert.equal(await page.locator('#modelMenu .model-effort-row').count(), 0);
  assert.match(await page.locator('#modelMenu .model-menu-note').textContent(), /不支持调整思考强度/);
  await page.keyboard.press('Escape');

  await page.fill('#prompt', 'hello glm');
  await page.locator('#composer').evaluate(form => form.requestSubmit());
  await page.waitForFunction(() => document.querySelector('#prompt').value === '');
  await page.waitForTimeout(100);
  assert.equal(turnStarts.at(-1).model, 'tme/glm-5.3');
  assert.equal('effort' in turnStarts.at(-1), false, 'Should omit effort when model has no selectable efforts');

  // 4. Removed model stays visible & flagged in submenu
  await page.evaluate(() => globalThis.__codexWebuiDebug.openThread('th-gone'));
  await page.waitForFunction(() => globalThis.__codexWebuiDebug.state.active?.id === 'th-gone');
  assert.equal(await page.evaluate(() => globalThis.__codexWebuiDebug.state.selectedModel), 'old/removed-model');
  await page.click('#modelButton');
  await page.click('#modelSubmenuButton');
  assert.match(await page.locator('#modelMenu').textContent(), /不在当前模型列表中/);
  // Verify GPT-GPT- deduplicated in menu
  assert.equal((await page.locator('#modelMenu').textContent()).includes('GPT-GPT-'), false);
  // Search filters cleanly
  await page.fill('#modelSearch', 'openxlab');
  assert.equal(await page.locator('#modelMenu .model-option').count(), 1);
  await page.locator('#modelSearch').focus();
  await page.keyboard.press('Escape'); // clears search first
  assert.equal(await page.locator('#modelSearch').inputValue(), '');
  assert.equal(await page.locator('#modelMenu').isVisible(), true);
  await page.keyboard.press('Escape'); // closes menu
  assert.equal(await page.locator('#modelMenu').isHidden(), true);

  // 5. Dirty manual pick survives thread/list poll; thread/settings/updated updates clean thread
  await page.evaluate(() => globalThis.__codexWebuiDebug.openThread('th-ds'));
  await page.waitForFunction(() => globalThis.__codexWebuiDebug.state.active?.id === 'th-ds');
  await page.click('#modelButton');
  await page.click('#modelSubmenuButton');
  await page.click('#modelMenu .model-option[data-model="openai/gpt-5.6-sol"]');
  assert.equal(await page.evaluate(() => globalThis.__codexWebuiDebug.state.selectedModel), 'openai/gpt-5.6-sol');
  assert.equal(await page.evaluate(() => globalThis.__codexWebuiDebug.state.modelDirtyForThread), true);
  // Stale thread/settings/updated must NOT overwrite uncommitted local pick
  await page.evaluate(() => globalThis.__codexWebuiDebug.notify('thread/settings/updated', { threadId: 'th-ds', threadSettings: { model: 'tme/deepseek-v4.1-flash', effort: 'low' } }));
  assert.equal(await page.evaluate(() => globalThis.__codexWebuiDebug.state.selectedModel), 'openai/gpt-5.6-sol');
  // Returning to new chat uses saved localStorage model without keeping dirty flag
  await page.click('#toggleSidebar');
  await page.click('#newTask');
  assert.equal(await page.evaluate(() => globalThis.__codexWebuiDebug.state.modelDirtyForThread), false);

  // 6. Clean thread reacts to thread/settings/updated and model/rerouted
  await page.evaluate(() => globalThis.__codexWebuiDebug.openThread('th-ds'));
  await page.waitForFunction(() => globalThis.__codexWebuiDebug.state.active?.id === 'th-ds');
  await page.evaluate(() => globalThis.__codexWebuiDebug.notify('thread/settings/updated', { threadId: 'th-ds', threadSettings: { model: 'openxlab/deepseek-v4.1-flash', effort: 'high' } }));
  assert.equal(await page.evaluate(() => globalThis.__codexWebuiDebug.state.selectedModel), 'openxlab/deepseek-v4.1-flash');
  assert.equal(await page.locator('#effortLabel').textContent(), '高');
  await page.evaluate(() => globalThis.__codexWebuiDebug.notify('model/rerouted', { threadId: 'th-ds', fromModel: 'openxlab/deepseek-v4.1-flash', toModel: 'tme/deepseek-v4.1-flash' }));
  assert.equal(await page.evaluate(() => globalThis.__codexWebuiDebug.state.selectedModel), 'tme/deepseek-v4.1-flash');

  // 7. Mention chip removal also removes @token from textarea
  await page.route('**/api/files/search?*', route => route.fulfill({ json: { items: [{ kind: 'file', path: 'package.json' }] } }));
  await page.fill('#prompt', '@pack');
  await page.locator('#composerAutocomplete [data-autocomplete-id="file:package.json"]').waitFor();
  await page.click('#composerAutocomplete [data-autocomplete-id="file:package.json"]');
  assert.equal(await page.locator('#prompt').inputValue(), '@package.json ');
  await page.click('#composerContextTray .composer-context-chip button');
  assert.equal(await page.locator('#prompt').inputValue(), '');
  assert.equal(await page.locator('#composerContextTray').isHidden(), true);

  assert.deepEqual(errors, []);
  console.log('model-sync: passed');
} finally {
  await browser.close();
}
