import test from 'node:test';
import assert from 'node:assert/strict';
import { clearHistory, clearDownloaded } from '../src/lib/store.js';

test('only first install opens a photo and only its top frame can claim the hint once', async () => {
  const data = {};
  const tabs = [];
  const urls = [];
  let onInstalled;
  let onMessage;
  const session = {};
  let fail = false;
  globalThis.chrome = {
    storage: { session: {
      async get(key) { return { [key]: session[key] }; },
      async set(values) { Object.assign(session, values); },
      async remove(key) { delete session[key]; },
    }, local: {
      async get(key) { return { [key]: data[key] }; },
      async set(values) { Object.assign(data, values); },
    } },
    i18n: { getUILanguage: () => 'pt-PT' },
    runtime: {
      getManifest: () => ({ version: '1.5.4' }),
      async setUninstallURL(url) {
        if (fail) throw new Error('registration failed');
        urls.push(url);
      },
      onInstalled: { addListener(fn) { onInstalled = fn; } },
      onMessage: { addListener(fn) { onMessage = fn; } },
    },
    downloads: { onChanged: { addListener() {} } },
    tabs: { async create(options) {
      assert.ok(data.installedDate, 'install date is saved before opening welcome');
      tabs.push(options.url);
      return { id: 1 };
    }, async update(id, options) {
      tabs[id - 1] = options.url;
    } },
  };
  await import('../src/background.js?site-lifecycle');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(urls.length, 1);
  assert.equal(new URL(urls[0]).searchParams.has('installed'), false);
  await onInstalled({ reason: 'update' });
  await onInstalled({ reason: 'chrome_update' });
  assert.equal(data.installedDate, undefined);
  assert.equal(tabs.length, 0);
  assert.equal(urls.length, 2);
  const now = new Date();
  const pad = n => String(n).padStart(2, '0');
  const today = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  await onInstalled({ reason: 'install' });
  assert.equal(data.installedDate, today);
  assert.equal(tabs[0], 'https://x.com/NASAWebb/status/2134003374672560427');
  function claim(id, frameId = 0) {
    return new Promise(resolve => {
      if (!onMessage({ type: 'xvd:first-photo' }, { frameId, tab: { id }, url: tabs[0] }, resolve)) resolve(null);
    });
  }
  assert.equal(await claim(2), null);
  assert.equal(await claim(1, 5), null);
  assert.equal(new URL(await claim(1)).pathname, '/pt-br/welcome');
  assert.equal(await claim(1), null);
  assert.equal(new URL(urls.at(-1)).searchParams.get('installed'), today);
  data.installedDate = '2026-01-02';
  await onInstalled({ reason: 'install' });
  await clearHistory();
  await clearDownloaded();
  await onInstalled({ reason: 'update' });
  assert.equal(data.installedDate, '2026-01-02');
  assert.equal(tabs.length, 1);
  assert.equal(new URL(urls.at(-1)).searchParams.get('installed'), '2026-01-02');
  fail = true;
  await onInstalled({ reason: 'update' });
  await import('../src/background.js?site-startup-failure');
  await new Promise(resolve => setImmediate(resolve));
});
