import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  getReviewState,
  recordDownloadForReview,
  setReviewStatus,
  REVIEW_FIRST_THRESHOLD,
  REVIEW_REPEAT_STEP,
} from '../src/lib/store.js';
import { CHROME_STORE_REVIEW_URL, FEEDBACK_URL } from '../src/lib/site.js';

let local;

function makeStorage(data) {
  return {
    async get(key) {
      return structuredClone(key == null ? data : { [key]: data[key] });
    },
    async set(values) {
      Object.assign(data, structuredClone(values));
    },
    async remove(key) {
      delete data[key];
    },
  };
}

beforeEach(() => {
  local = {};
  globalThis.chrome = {
    storage: { local: makeStorage(local), session: makeStorage({}) },
  };
});

test('review prompt triggers at 5th, 20th, and 35th download, and stops after 3 shows', async () => {
  for (let i = 1; i < REVIEW_FIRST_THRESHOLD; i++) {
    const r = await recordDownloadForReview();
    assert.equal(r.shouldShow, false);
    assert.equal(r.count, i);
  }

  const first = await recordDownloadForReview();
  assert.equal(first.shouldShow, true);
  assert.equal(first.count, 5);
  assert.equal((await getReviewState()).shownCount, 1);

  for (let i = 6; i < REVIEW_FIRST_THRESHOLD + REVIEW_REPEAT_STEP; i++) {
    const r = await recordDownloadForReview();
    assert.equal(r.shouldShow, false);
  }

  const second = await recordDownloadForReview();
  assert.equal(second.shouldShow, true);
  assert.equal(second.count, 20);
  assert.equal((await getReviewState()).shownCount, 2);

  for (let i = 21; i < REVIEW_FIRST_THRESHOLD + REVIEW_REPEAT_STEP * 2; i++) {
    const r = await recordDownloadForReview();
    assert.equal(r.shouldShow, false);
  }

  const third = await recordDownloadForReview();
  assert.equal(third.shouldShow, true);
  assert.equal(third.count, 35);
  assert.equal((await getReviewState()).shownCount, 3);

  for (let i = 0; i < 30; i++) {
    const r = await recordDownloadForReview();
    assert.equal(r.shouldShow, false);
  }
});

test('setReviewStatus reviewed or dismissed permanently stops future prompts', async () => {
  for (let i = 0; i < 4; i++) await recordDownloadForReview();
  await setReviewStatus('reviewed');
  const fifth = await recordDownloadForReview();
  assert.equal(fifth.shouldShow, false);
  assert.equal((await getReviewState()).status, 'reviewed');

  local = {};
  globalThis.chrome.storage.local = makeStorage(local);
  await setReviewStatus('dismissed');
  for (let i = 0; i < 10; i++) {
    const r = await recordDownloadForReview();
    assert.equal(r.shouldShow, false);
  }
  assert.equal((await getReviewState()).status, 'dismissed');
});

test('background returns reviewPrompt on 5th single download, skips batch, and handles review actions', async () => {
  const session = {};
  const createdUrls = [];
  let messageListener;
  let nextId = 1;

  globalThis.chrome = {
    storage: { local: makeStorage(local), session: makeStorage(session) },
    downloads: {
      async download() { return nextId++; },
      async search() { return []; },
      onChanged: { addListener() {} },
    },
    runtime: {
      onMessage: { addListener(fn) { messageListener = fn; } },
      onInstalled: { addListener() {} },
      getURL(path) { return 'chrome-extension://test/' + path; },
      getManifest() { return { version: '1.7.0' }; },
      async setUninstallURL() {},
    },
    i18n: {
      getUILanguage() { return 'en'; },
      getMessage(key) { return key; },
    },
    tabs: {
      sendMessage() { return Promise.resolve(); },
      async create(opts) { createdUrls.push(opts.url); return opts; },
      async query() { return []; },
    },
    action: {
      setBadgeText() {},
      setBadgeBackgroundColor() {},
    },
  };

  await import('../src/background.js?review-test=' + Date.now());
  const send = (req) => new Promise((resolve) => messageListener(req, { tab: { id: 1 } }, resolve));

  const makeVideoReq = (tweetId, batchId = '') => ({
    type: 'xvd:download',
    force: true,
    tweetId,
    screenName: 'NASA',
    batchId,
    record: {
      tweetId,
      screenName: 'NASA',
      variants: [{ url: `https://video.twimg.com/ext_tw_video/${tweetId}/vid/720x720/a.mp4`, height: 720 }],
    },
  });

  // Batch downloads must not increment or trigger reviewPrompt
  for (let i = 1; i <= 6; i++) {
    const batchRes = await send(makeVideoReq(`b${i}`, 'batch-1'));
    assert.equal(batchRes.ok, true);
    assert.equal(batchRes.reviewPrompt, undefined);
  }
  assert.equal((await getReviewState()).downloads, 0);

  // Single-post downloads 1..4 do not trigger
  for (let i = 1; i <= 4; i++) {
    const res = await send(makeVideoReq(`s${i}`));
    assert.equal(res.ok, true);
    assert.equal(res.reviewPrompt, undefined);
  }

  // 5th single-post download triggers reviewPrompt
  const fifth = await send(makeVideoReq('s5'));
  assert.equal(fifth.ok, true);
  assert.deepEqual(fifth.reviewPrompt, { count: 5 });

  // Action: reviewed -> opens Chrome Web Store reviews and marks status='reviewed'
  const actReviewed = await send({ type: 'xvd:review-action', action: 'reviewed' });
  assert.equal(actReviewed.ok, true);
  assert.equal(createdUrls[0], CHROME_STORE_REVIEW_URL);
  assert.equal((await getReviewState()).status, 'reviewed');

  // Action: feedback -> opens GitHub issues and marks status='dismissed'
  const actFeedback = await send({ type: 'xvd:review-action', action: 'feedback' });
  assert.equal(actFeedback.ok, true);
  assert.equal(createdUrls[1], FEEDBACK_URL);
  assert.equal((await getReviewState()).status, 'dismissed');
});
