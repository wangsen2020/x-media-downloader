import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { createDownloads, postItems } from '../src/lib/download-actions.js';
import { chatFile, chatSource, galleryPhotos, localBlobExtension, photoSource } from '../src/lib/media-overlays.js';

const origin = 'https://x.com';
const photo = n => 'https://pbs.twimg.com/media/photo' + n + '?format=jpg&name=small';
const gallery = postItems({ tweetId: '123', screenName: 'sample' }, {
  kind: 'image', images: [photo(1), photo(2), photo(3), photo(1).replace('small', 'large')],
});
const keys = gallery.map(item => item.key);

function slide(index, src, { blocked, video, bg } = {}) {
  return {
    pathname: '/sample/status/123/photo/' + index,
    closest: () => blocked,
    querySelector: selector => {
      if (selector === 'img') return src && { src };
      if (selector.startsWith('video,')) return video;
      if (selector.startsWith('[style')) return bg && { style: { backgroundImage: 'url("' + bg + '")' } };
    },
    style: {},
  };
}

test('photo resolution uses only public X images, including srcset and same-tile CSS', () => {
  assert.equal(photoSource({ currentSrc: 'blob:https://x.com/123', srcset: photo(1) + ' 2x' }), photo(1));
  assert.equal(photoSource(null, slide(1, null, { bg: photo(2) })), photo(2));
  for (const src of ['https://pbs.twimg.com.evil.example/media/a', 'https://pbs.twimg.com/dm_img/a.jpg',
    'https://pbs.twimg.com/media/a?format=svg', 'data:image/png;base64,abc', [photo(1)]]) {
    assert.equal(photoSource({ src }), null);
  }
});

test('a nine-photo carousel keeps native order, fills matching gaps and excludes unavailable slots', () => {
  const originals = Array.from({ length: 9 }, (_, i) => 'https://pbs.twimg.com/media/photo' + (i + 1) + '.jpg');
  const links = originals.map((_, i) => slide(i + 1, i % 2 ? null : photo(i + 1))).reverse();
  const full = galleryPhotos(links, originals);
  assert.equal(full.images.length, 9);
  assert.equal(full.images[7], originals[7]);
  assert.equal(full.images[8], photo(9));
  assert.deepEqual(galleryPhotos(originals.map((_, i) => slide(i + 1)), originals).images, originals);
  const partial = [slide(9, photo(9)), slide(8, null, { blocked: true }), slide(7, null, { video: true }),
    slide(6), slide(5, photo(5)), slide(5)];
  const available = galleryPhotos(partial, originals);
  assert.deepEqual(available.images, [photo(5), originals[5], photo(9)]);
  const items = postItems({ tweetId: '123' }, { kind: 'image', ...available });
  assert.deepEqual(items.map(({ message }) => [message.imageIndex, message.imageCount]), [[4, 9], [5, 9], [8, 9]]);
  for (const mismatch of [null, [...originals].reverse(), originals.slice(1), originals.with(5, 'https://other.example/img')]) {
    assert.deepEqual(galleryPhotos(partial, mismatch).images, [photo(5), photo(9)]);
  }
});

function setup(send) {
  const toasts = [];
  const downloads = createDownloads({
    send, refresh() {}, review() {}, t: (...args) => args.join(':'), toast: (...args) => toasts.push(args),
  });
  return { downloads, toasts };
}

test('gallery keeps media identity across sizes, reposts and downloaded index clears', () => {
  const { downloads } = setup();
  const index = { 'i:photo2': { at: 1 } };
  downloads.setDownloaded(new Proxy(index, { ownKeys() { throw Error('index scan'); } }));
  assert.deepEqual(keys, ['i:photo1', 'i:photo2', 'i:photo3']);
  assert.equal(downloads.aggregate(keys), 'partial');
  const repost = postItems({ tweetId: '987' }, { kind: 'image', images: [photo(2).replace('small', 'orig')] });
  assert.equal(downloads.state(repost[0].key), 'complete');
  downloads.setDownloaded({});
  assert.equal(downloads.aggregate(keys), 'idle');
});

test('saved marks open their own locations without resaving or scanning unrelated history', async () => {
  const sent = [];
  let files;
  const downloads = createDownloads({
    send: async msg => {
      sent.push(msg);
      downloads.finish({ ...msg, state: 'complete' });
      return { ok: true, downloadId: 15, filename: 'new.jpg' };
    },
    showSaved(list) { files = list; }, refresh() {}, review() {}, t: k => k, toast: assert.fail,
  });
  const index = Object.fromEntries(keys.map((k, i) => [k, { downloadId: i, filename: i + '.jpg' }]));
  downloads.setDownloaded(new Proxy(index, { ownKeys() { throw Error('index scan'); } }));
  await downloads.run(gallery);
  assert.equal(sent.length, 0);
  assert.deepEqual(files.map(f => f.downloadId), [0, 1, 2]);
  await downloads.run([gallery[1]]);
  assert.equal(files.length, 1);
  assert.equal(files[0].filename, '1.jpg');
  await files[0].retry();
  assert.deepEqual(sent.map(m => [m.imageIndex, m.force]), [[1, true]]);
  await downloads.run([gallery[1]]);
  assert.equal(files[0].downloadId, 15);
  downloads.setDownloaded({});
  await downloads.run([gallery[1]]);
  assert.equal(sent.length, 2);
});

test('waits for terminal events, ignores repeated clicks and retries only the interrupted file', async () => {
  const requests = [];
  const { downloads, toasts } = setup(async msg => {
    requests.push(msg);
    if (msg.imageIndex === 0) return { duplicate: true, at: 10 };
    if (msg.imageIndex === 1) downloads.finish({ ...msg, state: 'complete' });
    return { ok: true };
  });
  const run = downloads.run(gallery);
  await downloads.run(gallery);
  assert.equal(requests.length, 3);
  assert.equal(downloads.aggregate(keys), 'busy');
  downloads.finish({ ...requests[2], state: 'interrupted' });
  await run;
  assert.equal(downloads.aggregate(keys), 'failed');
  assert.equal(toasts[0][0], 'downloadPartial:2:3');
  const retry = toasts[0][2]();
  assert.deepEqual(requests.map(m => m.imageIndex), [0, 1, 2, 2]);
  assert.equal(requests[3].force, true);
  assert.equal(requests[3].skipDialog, false);
  downloads.finish({ ...requests[3], state: 'complete' });
  await retry;
  assert.equal(downloads.aggregate(keys), 'complete');
  await toasts[0][2]();
  assert.equal(requests.length, 4);
});

test('private media accepts only local blob or X file sources, rejects streams and protective markers', async () => {
  const blob = 'blob:https://x.com/fixture';
  assert.ok(chatFile(blob, true, origin).blob);
  assert.equal(chatFile(photo(1), false, origin).ext, 'jpg');
  assert.equal(chatFile('https://ton.twitter.com/1.1/ton/data/dm/123/a.gif', false, origin).ext, 'gif');
  assert.equal(chatFile('https://video.twimg.com/tweet_video/a.mp4', true, origin).ext, 'mp4');
  for (const url of ['blob:https://other.test/a', 'https://video.twimg.com/v.m3u8',
    'https://other.test/dm.mp4', 'http://video.twimg.com/x.mp4', 'https://pbs.twimg.com/profile_images/a.jpg']) {
    assert.equal(chatFile(url, true, origin), null);
  }
  assert.equal(chatSource({ closest: () => true }), null);
  assert.equal(chatSource({ closest: () => null, getRootNode: () => ({}), mediaKeys: {} }), null);
  for (const type of ['image/gif', 'text/html']) {
    const url = URL.createObjectURL(new Blob(['fixture'], { type }));
    try { assert.equal(await localBlobExtension({ url }), type === 'image/gif' ? 'gif' : null); }
    finally { URL.revokeObjectURL(url); }
  }
});

test('private errors with signed URLs are redacted and detached targets cannot retry', async () => {
  let valid = true;
  let calls = 0;
  const { downloads, toasts } = setup(async () => { calls++; throw Error('secret'); });
  await downloads.run([{ key: 'chat:temp', valid: () => valid, message: { type: 'xvd:chat-save' } }]);
  assert.doesNotMatch(toasts[0][0], /secret/);
  valid = false;
  await toasts[0][2]();
  assert.equal(calls, 1);
});

test('page hook never opens chat fetch or XHR bodies even with a public timeline open', async () => {
  let reads = 0;
  class XHR {
    open() {}
    send() { this.loaded?.(); }
    addEventListener(_, fn) { this.loaded = fn; }
    get responseText() { reads++; return ''; }
    responseType = '';
  }
  const window = { location: { pathname: '/i/chat/fixture' },
    fetch: async url => ({ url, clone() { reads++; return { text: async () => '' }; } }) };
  vm.runInNewContext(readFileSync(new URL('../src/injected.js', import.meta.url), 'utf8'), { window, XMLHttpRequest: XHR });
  for (const [path, url] of [['/i/chat/fixture','/i/api/graphql/id/TweetDetail'],
    ['/messages/fixture','/i/api/1.1/statuses/show'], ['/home','/i/api/1.1/dm/inbox'],
    ['/home','/i/api/graphql/id/GetDmConversation']]) {
    window.location.pathname = path;
    await window.fetch(url);
    const xhr = new XHR();
    xhr.open('GET', url);
    xhr.send();
  }
  assert.equal(reads, 0);
  await window.fetch('/i/api/graphql/id/TweetDetail');
  assert.equal(reads, 1);
});
