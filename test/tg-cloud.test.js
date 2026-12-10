import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_SETTINGS } from '../src/lib/store.js';

test('TG bridge selects the requested MP4, preserves its identity on retry and reports the receiver status', async () => {
  let receive;
  let result = { ok: true, version: '0.4.0', configured: true };
  const sent = [];
  const session = {};
  globalThis.chrome = {
    runtime: {
      onMessage: { addListener(fn) { receive = fn; } },
      onInstalled: { addListener() {} },
      async sendMessage(id, message) {
        assert.equal(id, 'acmhmlgenhbhnfojlfonnhjiaknnlefb');
        sent.push(message);
        if (result instanceof Error) throw result;
        return result;
      },
    },
    downloads: { onChanged: { addListener() {} } },
    storage: {
      local: { async get() { return { settings: { ...DEFAULT_SETTINGS, filenameTemplate: '{user}_{quality}' } }; } },
      session: {
        async set(values) { Object.assign(session, values); },
        async get() { return session; },
      },
    },
  };
  await import('../src/background.js');
  const send = (msg) => new Promise((resolve) => receive(msg, {}, resolve));
  assert.deepEqual(await send({ type: 'xvd:tg-ping' }), result);
  assert.deepEqual(sent.pop(), { type: 'tgcloud:ping' });
  const variants = [1080, 720].map((height) => ({
    height, url: `https://video.twimg.com/amplify_video/42/vid/${height}.mp4?tag=1`,
  }));
  const req = {
    type: 'xvd:tg-save', quality: '720', tweetId: '123', screenName: 'NASA',
    record: { tweetId: '123', variants, poster: 'https://pbs.twimg.com/media/test.jpg' },
  };
  result = { ok: true, taskId: 'a', status: 'queued' };
  assert.deepEqual(await send(req), result);
  const first = sent.pop();
  assert.deepEqual(first, {
    type: 'tgcloud:save-video', url: variants[1].url, quality: '720p', filename: 'NASA_720p.mp4',
    poster: req.record.poster, tweetUrl: 'https://x.com/NASA/status/123', requestId: 'xdown:123:v:42:720p',
  });
  variants[1].url = variants[1].url.replace('tag=1', 'tag=2');
  result = { ...result, status: 'done' };
  assert.deepEqual(await send(req), result);
  assert.equal(sent.pop().requestId, first.requestId);
  result = { ok: false, error: '请先配置 TG 云盘' };
  assert.deepEqual(await send({ ...req, quality: 'highest' }), result);
  assert.notEqual(sent.pop().requestId, first.requestId);
  result = new Error('Receiving end does not exist');
  assert.deepEqual(await send(req), { ok: false, unavailable: true });
});
