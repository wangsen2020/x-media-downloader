import { photoFrame } from '../src/lib/media-overlays.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { originalPhoto, fitScale } from '../src/lib/photo-zoom.js';
import { DEFAULT_SETTINGS } from '../src/lib/store.js';

test('only the canonical public X photo is eligible for an original image request', () => {
  const publicPhoto = 'https://pbs.twimg.com/media/PHOTO_1';
  assert.equal(originalPhoto(publicPhoto + '.jpg?name=small&secret=discard'), publicPhoto + '?format=jpg&name=orig');
  assert.equal(originalPhoto(publicPhoto + '?format=png&name=large'), publicPhoto + '?format=png&name=orig');
  for (const url of [publicPhoto + '.html', publicPhoto + '?format=svg', 'https://pbs.twimg.com/dm_img/private.jpg',
    'blob:https://x.com/private', 'https://pbs.twimg.com.other.test/media/foo.jpg',
    'https://user@pbs.twimg.com/media/foo.jpg', 'https://pbs.twimg.com/profile_images/123/a.jpg']) {
    assert.equal(originalPhoto(url), null);
  }
});

test('fit scale handles letterboxing, small photos and portrait frames', () => {
  assert.equal(DEFAULT_SETTINGS.photoZoom, true);
  assert.equal(fitScale(1200, 840, 620, 600), .5);
  assert.equal(fitScale(100, 100, 280, 350), 1);
  assert.equal(fitScale(1600, 3200, 390, 660), .2);
});

test('a stale claim expires, a live owner synchronously reclaims and late handoff disposes exactly once', () => {
  const source = readFileSync(new URL('../src/content.js', import.meta.url), 'utf8');
  const block = source.slice(source.indexOf('  const ownerAttr'), source.indexOf('  const origin = window.location.origin'));
  let owner = 'xzoom', probes = 0, cleanups = 0, scans = 0, live = false, notify;
  const ctx = vm.createContext({
    document: {
      documentElement: { getAttribute: () => owner, removeAttribute: () => { owner = null; } },
      dispatchEvent(e) {
        assert.equal(e.type, 'goodexts:xzoom:probe');
        assert.equal(owner, null);
        probes++;
        if (live) owner = 'xzoom';
      },
      querySelectorAll() { return []; },
    },
    Event, MutationObserver: class {
      constructor(fn) { notify = fn; }
      observe() {}
      disconnect() {}
    },
    window: { addEventListener() {}, removeEventListener() {} },
    mounted: new Map(), stopZoom: undefined, removeSlot() {},
    scheduleScan() { scans++; }, destroy() { cleanups++; },
  });
  vm.runInContext(block, ctx);
  assert.equal(owner, null);
  vm.runInContext('zoom = { destroy }', ctx);
  owner = 'xzoom';
  notify();
  notify();
  assert.equal(probes, 1);
  assert.equal(cleanups, 1);
  live = true;
  ctx.probeZoom();
  assert.equal(owner, 'xzoom');
  notify();
  assert.equal(probes, 2);
  owner = null;
  notify();
  assert.equal(scans, 1);
  ctx.stopZoom();
  assert.equal(cleanups, 1);
});

test('modern photo host is scoped to its dialog and separate from native transforms', () => {
  const slide = { classList: new Set(['[container-type:size]']) };
  slide.classList.contains = slide.classList.has;
  const group = { parentElement: { parentElement: slide }, closest: () => ({}) };
  const img = { closest: s => s.includes('group/photo') ? group : null };
  assert.equal(photoFrame(img), slide);
  group.closest = () => null;
  assert.equal(photoFrame(img), null);
  const legacy = {};
  assert.equal(photoFrame({ closest: () => legacy }), legacy);
});
