// Service worker (ES module).
import {
  mediaKeyFromUrl,
  parseVariants,
  pickVariant,
  labelForVariant,
  buildFilename,
  bestImageUrl,
  imageExt,
  syndicationUrl,
  parseSyndicationResponse,
} from './lib/media.js';
import {
  getSettings,
  addHistoryEntry,
  updateHistoryEntry,
  getHistory,
  getDownloaded,
  recordDownloaded,
  enqueueGDriveTasks,
  updateGDriveTasksWhere,
  getGDriveUploaded,
  recordDownloadForReview,
  setReviewStatus,
} from './lib/store.js';
import { isDriveAuthorized } from './lib/gdrive.js';
import { chatFile } from './lib/media-overlays.js';
import { t } from './lib/i18n.js';
import { welcomeUrl, uninstallUrl, CHROME_STORE_REVIEW_URL, FEEDBACK_URL } from './lib/site.js';

const SESSION_PREFIX = 'media:';
const DOWNLOAD_TAB_PREFIX = 'dl:';
const MAX_SESSION = 150;
// Chrome search triggers an asynchronous file-existence check; allow it to refresh.
const DOWNLOAD_EXISTS_REFRESH_DELAY_MS = 300;

// --- capture cache ---------------------------------------------------------

async function cacheRecords(records) {
  if (!records || !records.length) return;
  const items = {};
  for (const r of records) {
    // Photo records have no variants. Keeping them out of this cache leaves
    // the single-post video path reading only real renditions.
    if (r && r.tweetId && r.type !== 'photo' && r.variants && r.variants.length) {
      items[SESSION_PREFIX + r.tweetId] = r;
    }
  }
  if (!Object.keys(items).length) return;
  await chrome.storage.session.set(items);

  const all = await chrome.storage.session.get(null);
  const keys = Object.keys(all).filter((k) => k.startsWith(SESSION_PREFIX));
  if (keys.length > MAX_SESSION) {
    keys
      .map((k) => [k, all[k].capturedAt || 0])
      .sort((a, b) => a[1] - b[1])
      .slice(0, keys.length - MAX_SESSION)
      .forEach(([k]) => chrome.storage.session.remove(k));
  }
}

async function fromCache(tweetId) {
  const got = await chrome.storage.session.get(SESSION_PREFIX + tweetId);
  return got[SESSION_PREFIX + tweetId] || null;
}

async function fromSyndication(tweetId) {
  const res = await fetch(syndicationUrl(tweetId), {
    headers: { accept: 'application/json' },
  });
  if (!res.ok) throw new Error(t('toastErrSyndication', res.status));
  const json = await res.json();

  // This endpoint is unauthenticated, so anything the author or X restricts to
  // signed-in viewers comes back as a tombstone rather than an error. The page
  // itself plays fine for the logged-in user, which makes a generic "no media"
  // message actively misleading - say what actually happened.
  if (json && (json.tombstone || json.__typename === 'TweetTombstone')) {
    throw new Error(t('toastErrTombstone'));
  }

  const records = parseSyndicationResponse(json, tweetId);

  // video_info present but nothing survived parseVariants = HLS only. X serves
  // some uploads as m3u8 playlists with no progressive MP4, and chrome.downloads
  // cannot save a playlist as one file. That is a limit, not a failure.
  if (!records.length) {
    const details = [].concat(json?.mediaDetails || [], json?.video ? [json.video] : []);
    if (details.some((d) => (d.video_info || d).variants)) {
      throw new Error(t('toastErrHls'));
    }
  }

  await cacheRecords(records);
  return records.find((r) => r.tweetId === String(tweetId)) || records[0] || null;
}

async function resolveMedia(tweetId, hint) {
  if (hint && Array.isArray(hint.variants) && hint.variants.length) {
    await cacheRecords([hint]);
    return hint;
  }
  const cached = await fromCache(tweetId);
  if (cached && cached.variants && cached.variants.length) return cached;
  return fromSyndication(tweetId);
}

// --- download ------------------------------------------------------------

// Which tab asked for a download. Session storage survives a service-worker
// restart; the map covers the gap before that write finishes.
const downloadOrigins = new Map();

async function rememberDownloadOrigin(downloadId, origin) {
  if (downloadId == null || !origin || origin.tabId == null) return;
  const info = { tabId: origin.tabId, clientId: origin.clientId || '' };
  downloadOrigins.set(downloadId, info);
  await chrome.storage.session.set({ [DOWNLOAD_TAB_PREFIX + downloadId]: info });
}

function notifyDownloadDone(downloadId, state, error) {
  const key = DOWNLOAD_TAB_PREFIX + downloadId;
  const cached = downloadOrigins.get(downloadId);
  const lookup = cached
    ? Promise.resolve(cached)
    : chrome.storage.session.get(key).then((got) => (got && got[key]) || null);
  // Not awaited. Waiting here while still answering xvd:download can deadlock
  // the content script that is blocked on our response.
  lookup.then((origin) => {
    if (!origin || origin.tabId == null || !chrome.tabs || !chrome.tabs.sendMessage) return null;
    return chrome.tabs.sendMessage(origin.tabId, {
      type: 'xvd:download-done',
      downloadId,
      state,
      error: error || '',
      clientId: origin.clientId || '',
    });
  }).catch(() => {}).then(() => {
    downloadOrigins.delete(downloadId);
    return chrome.storage.session.remove(key);
  }).catch(() => {});
}

async function refreshedDownload(id) {
  // Chrome's first lookup schedules the filesystem check.
  await chrome.downloads.search({ id });
  await new Promise((resolve) => setTimeout(resolve, DOWNLOAD_EXISTS_REFRESH_DELAY_MS));
  const [item] = await chrome.downloads.search({ id });
  return item;
}

async function savedFileLocation({ downloadId, reveal }) {
  if (!Number.isSafeInteger(downloadId) || downloadId < 0) return { ok: false };
  const item = await refreshedDownload(downloadId);
  if (!item || item.byExtensionId !== chrome.runtime.id || item.state !== 'complete') return { ok: false };
  if (item.exists === false) return { ok: false, missing: true, filename: item.filename };
  if (reveal) await chrome.downloads.show(downloadId);
  return { ok: true, filename: item.filename };
}

async function duplicateResponse(url, force) {
  if (force) return null;
  const key = mediaKeyFromUrl(url);
  const saved = key && (await getDownloaded())[key];
  if (!saved) return null;
  const item = saved.downloadId != null ? await refreshedDownload(saved.downloadId) : null;
  if (item?.exists === false) return null;
  return { ok: false, duplicate: true, at: saved.at, filename: item?.filename || saved.filename,
    downloadId: saved.downloadId };
}

// A small file can finish before its download id is attached to history.
async function attachDownload(entry, downloadId) {
  await updateHistoryEntry({ key: entry.key }, { downloadId });
  const [item] = await chrome.downloads.search({ id: downloadId });
  if (item && (item.state === 'complete' || item.state === 'interrupted')) {
    await updateDownload({ id: downloadId, state: { current: item.state } });
  }
}

// Private media bypasses the public media cache, history, review and upload paths.
// The page owns blob: URLs. Match a single browser download to the initiating tab.
const pendingBlobs = new Map();
chrome.downloads.onCreated?.addListener((item) => {
  const pending = pendingBlobs.get(item.url);
  if (pending) pending(item.id);
});

async function downloadChatMedia(msg, sender) {
  if (!sender.tab || !msg.clientId?.startsWith('chat:') ||
      !/^(?:jpg|png|webp|gif|mp4|webm|avif)$/.test(msg.ext)) return { ok: false };
  const page = new URL(sender.url);
  if (!['https://x.com', 'https://twitter.com', 'https://mobile.x.com', 'https://pro.x.com'].includes(page.origin)) return { ok: false };
  const file = chatFile(msg.url, /^(mp4|webm)$/.test(msg.ext), page.origin);
  if (!file || (!file.blob && file.ext !== msg.ext)) return { ok: false };
  const source = new URL(msg.url);
  const origin = { tabId: sender.tab.id, clientId: msg.clientId };
  if (file.blob) {
    if (pendingBlobs.has(msg.url)) return { ok: false };
    const timer = setTimeout(() => {
      pendingBlobs.delete(msg.url);
      chrome.tabs.sendMessage(origin.tabId, {
        type: 'xvd:download-done', clientId: origin.clientId, state: 'interrupted',
      }).catch(() => {});
    }, 30000);
    pendingBlobs.set(msg.url, (id) => {
      clearTimeout(timer);
      pendingBlobs.delete(msg.url);
      trackPrivateDownload(id, origin);
    });
    return { ok: true, useAnchor: true };
  }
  const id = await chrome.downloads.download({
    url: source.href, filename: `X-media-${Date.now()}.${msg.ext}`,
    saveAs: !!(await getSettings()).askWhereToSave, conflictAction: 'uniquify',
  });
  await trackPrivateDownload(id, origin);
  return { ok: true, downloadId: id };
}

async function trackPrivateDownload(id, origin) {
  await rememberDownloadOrigin(id, origin).catch(() => {});
  const [item] = await chrome.downloads.search({ id }).catch(() => []);
  if (item && ['complete', 'interrupted'].includes(item.state)) notifyDownloadDone(id, item.state);
}

async function resolveVideoFile(req) {
  const settings = await getSettings();
  const record = await resolveMedia(req.tweetId, req.record);
  if (!record) throw new Error(t('toastErrNoVideo'));

  const variants =
    record.variants && record.variants.length
      ? record.variants
      : parseVariants(record.video_info || {});
  if (!variants.length) throw new Error(t('toastErrNoMp4'));

  const quality = req.quality || settings.defaultQuality;
  const chosen = pickVariant(variants, quality) || variants[0];
  const label = labelForVariant(chosen);
  const realName = (n) => (n && n !== 'unknown' ? n : null);
  const screenName = realName(record.screenName) || realName(req.screenName) || 'unknown';
  const tweetUrl =
    req.tweetUrl || `https://x.com/${screenName}/status/${req.tweetId}`;

  const filename = buildFilename(
    settings.filenameTemplate,
    {
      user: screenName,
      id: req.tweetId,
      height: chosen.height,
      bitrate: chosen.bitrate,
      quality: label,
      index: 0,
      count: 1,
      date: Date.now(),
      postDate: record.postDate || 0,
      text: record.text || '',
    },
    settings.subfolder,
  );

  return { settings, record, chosen, label, screenName, tweetUrl, filename };
}

const TG_STORE_ID = 'okalilfakkdecbfnginggkbgnobdkgbe';
const TG_LOCAL_ID = 'acmhmlgenhbhnfojlfonnhjiaknnlefb';

async function sendToTgCloud(targetId, message) {
  let timer;
  try {
    return await Promise.race([
      chrome.runtime.sendMessage(targetId, message),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('timeout')), 5000);
      }),
    ]);
  } catch {
    return { ok: false, unavailable: true };
  } finally {
    clearTimeout(timer);
  }
}

async function findTgCloud() {
  for (const targetId of [TG_STORE_ID, TG_LOCAL_ID]) {
    const reply = await sendToTgCloud(targetId, { type: 'tgcloud:ping' });
    if (reply?.ok === true && reply.version) return { ...reply, targetId };
  }
  return { ok: false, unavailable: true };
}

async function saveToTgCloud(req) {
  if (req.targetId !== TG_STORE_ID && req.targetId !== TG_LOCAL_ID) {
    return { ok: false, unavailable: true };
  }
  const { record, chosen, label, tweetUrl, filename } = await resolveVideoFile(req);
  const url = new URL(chosen.url);
  if (url.origin !== 'https://video.twimg.com' || !/\.mp4$/i.test(url.pathname)) {
    throw new Error(t('toastErrNoMp4'));
  }
  const mediaId = mediaKeyFromUrl(chosen.url) || url.pathname;
  return sendToTgCloud(req.targetId, {
    type: 'tgcloud:save-video', url: chosen.url, poster: record.poster || req.poster || '',
    filename: filename.split('/').pop(), tweetUrl, quality: label,
    requestId: `xdown:${req.tweetId}:${mediaId}:${label}`,
  });
}

async function startDownload(req, origin) {
  const { settings, record, chosen, label, screenName, tweetUrl, filename } = await resolveVideoFile(req);
  const duplicate = await duplicateResponse(chosen.url, req.force);
  if (duplicate) return duplicate;
  const entry = await addHistoryEntry({
    tweetId: req.tweetId,
    screenName,
    tweetUrl,
    type: record.type || 'video',
    quality: label,
    height: chosen.height || 0,
    bitrate: chosen.bitrate || 0,
    poster: record.poster || '',
    filename,
    url: chosen.url,
    state: 'in_progress',
    batchId: req.batchId || '',
  });

  let downloadId;
  try {
    downloadId = await chrome.downloads.download({
      url: chosen.url,
      filename,
      // A save dialog per file would stall the batch queue on the user.
      saveAs: !!settings.askWhereToSave && !req.batchId,
      conflictAction: 'uniquify',
    });
  } catch (e) {
    await updateHistoryEntry(
      { key: entry.key },
      { state: 'interrupted', error: String(e.message || e) },
    );
    throw e;
  }

  await rememberDownloadOrigin(downloadId, origin).catch(() => {});
  await attachDownload(entry, downloadId);
  const review = !req.batchId ? await recordDownloadForReview().catch(() => null) : null;
  const res = { ok: true, filename, label, downloadId, key: entry.key };
  if (review && review.shouldShow) res.reviewPrompt = { count: review.count };
  return res;
}

const SIZE_MAP = { orig: 'orig', large: 'large', medium: 'medium', small: 'small' };

async function startImageDownload(req, origin) {
  const settings = await getSettings();
  const realName = (n) => (n && n !== 'unknown' ? n : null);
  const screenName = realName(req.screenName) || 'unknown';
  const urls = (req.images || [])
    .filter(Boolean)
    .map((u) => {
      const best = bestImageUrl(u);
      const size = SIZE_MAP[req.size] || 'orig';
      return size === 'orig' ? best : best.replace(/([?&]name=)[^&]+/, `$1${size}`);
    });
  const uniq = [...new Set(urls)];
  if (!uniq.length) throw new Error(t('toastErrNoImages'));

  // Check the whole photo set before starting, so retrying cannot copy a partial set.
  for (const url of uniq) {
    const duplicate = await duplicateResponse(url, req.force);
    if (duplicate) return duplicate;
  }

  const tweetUrl =
    req.tweetUrl || `https://x.com/${screenName}/status/${req.tweetId}`;
  let started = 0;
  let firstName = '';
  const downloadIds = [];

  for (let i = 0; i < uniq.length; i++) {
    const url = uniq[i];
    const ext = imageExt(url);
    const filename = buildFilename(
      settings.filenameTemplate,
      {
        user: screenName,
        id: req.tweetId || mediaKeyFromUrl(url)?.slice(2),
        quality: 'img',
        index: req.imageIndex ?? i,
        count: req.imageCount || uniq.length,
        date: Date.now(),
        postDate: req.postDate || 0,
        text: req.text || '',
        ext,
      },
      settings.subfolder,
    );
    if (!firstName) firstName = filename;

    const entry = await addHistoryEntry({
      tweetId: req.tweetId,
      screenName,
      tweetUrl,
      type: 'image',
      quality: req.size || 'orig',
      poster: url,
      filename,
      url,
      state: 'in_progress',
      batchId: req.batchId || '',
    });
    try {
      const downloadId = await chrome.downloads.download({
        url,
        filename,
        saveAs: !!settings.askWhereToSave && !req.batchId && !req.skipDialog && i === 0,
        conflictAction: 'uniquify',
      });
      await rememberDownloadOrigin(downloadId, origin).catch(() => {});
      await attachDownload(entry, downloadId);
      downloadIds.push(downloadId);
      started++;
    } catch (e) {
      await updateHistoryEntry(
        { key: entry.key },
        { state: 'interrupted', error: String(e.message || e) },
      );
    }
  }

  if (!started) throw new Error(t('toastErrImagesFailed'));
  const review = !req.batchId && !req.imageIndex ? await recordDownloadForReview().catch(() => null) : null;
  const folder = firstName.includes('/')
    ? firstName.slice(0, firstName.lastIndexOf('/'))
    : t('optionsFolderDownloads');
  const res = {
    ok: true,
    count: started,
    filename: firstName,
    folder,
    label: t('toastImageLabel', started),
    downloadId: downloadIds[0],
    downloadIds,
  };
  if (review && review.shouldShow) res.reviewPrompt = { count: review.count };
  return res;
}

// --- download progress -> history ---------------------------------------

async function updateDownload(delta) {
  const patch = {};
  if (delta.state) {
    if (delta.state.current === 'complete') patch.state = 'complete';
    else if (delta.state.current === 'interrupted') patch.state = 'interrupted';
  }
  if (delta.error) patch.error = delta.error.current || '';
  if (delta.filename && delta.filename.current) patch.filename = delta.filename.current;
  if (!Object.keys(patch).length) return;
  if (downloadOrigins.get(delta.id)?.clientId.startsWith('chat:')) {
    if (patch.state) notifyDownloadDone(delta.id, patch.state);
    return;
  }

  let updated = await updateHistoryEntry({ downloadId: delta.id }, patch);

  if (updated && patch.state === 'complete') {
    try {
      const [item] = await chrome.downloads.search({ id: delta.id });
      if (item) {
        updated = await updateHistoryEntry(
          { downloadId: delta.id },
          { bytes: item.fileSize || item.totalBytes || 0, filename: item.filename || updated.filename },
        ) || updated;
      }
    } catch (_) {
      /* ignore */
    }
    const key = mediaKeyFromUrl(updated.url);
    if (key) {
      await recordDownloaded(key, {
        at: Date.now(), filename: updated.filename,
        downloadId: delta.id, quality: updated.quality,
      });
    }
  }
  if (patch.state === 'complete' || patch.state === 'interrupted') {
    notifyDownloadDone(delta.id, patch.state, patch.error || '');
  }
}

chrome.downloads.onChanged.addListener((delta) => {
  return updateDownload(delta).catch((e) => console.warn('Download history update failed:', e));
});

// --- messaging ---------------------------------------------------------

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || !msg.type) return;

  if (msg.type === 'xvd:chat-save') {
    downloadChatMedia(msg, sender).then(sendResponse, () => sendResponse({ ok: false }));
    return true;
  }

  if (msg.type === 'xvd:first-photo') {
    if (sender.frameId !== 0 || sender.url !== FIRST_PHOTO || !sender.tab) return;
    claimFirstPhoto(sender.tab.id).then(sendResponse, () => sendResponse(null));
    return true;
  }

  if (msg.type === 'xvd:tg-ping' || msg.type === 'xvd:tg-save') {
    const run = msg.type === 'xvd:tg-ping' ? findTgCloud() : saveToTgCloud(msg);
    run.then(sendResponse).catch((error) => sendResponse({ ok: false, error: error.message }));
    return true;
  }

  if (msg.type === 'xvd:media') {
    cacheRecords(msg.records);
    return; // no response
  }

  if (msg.type === 'xvd:get-media') {
    resolveMedia(msg.tweetId, msg.record)
      .then((rec) => sendResponse({ ok: !!rec, record: rec || null }))
      .catch((e) => sendResponse({ ok: false, error: String(e.message || e) }));
    return true;
  }

  if (msg.type === 'xvd:download') {
    const origin = { tabId: sender.tab && sender.tab.id, clientId: msg.clientId || '' };
    const run = msg.kind === 'image' ? startImageDownload(msg, origin) : startDownload(msg, origin);
    run
      .then((r) => sendResponse(r))
      .catch((e) => sendResponse({ ok: false, error: String(e.message || e) }));
    return true;
  }

  if (msg.type === 'xvd:redownload') {
    getHistory()
      .then((list) => {
        const rec = list.find((r) => r.key === msg.key);
        if (!rec) throw new Error(t('toastErrHistoryGone'));
        if (rec.type === 'image') {
          return startImageDownload({
            force: true,
            tweetId: rec.tweetId,
            screenName: rec.screenName,
            tweetUrl: rec.tweetUrl,
            text: '',
            images: [rec.url],
            size: rec.quality || 'orig',
          });
        }
        return startDownload({
          force: true,
          tweetId: rec.tweetId,
          screenName: rec.screenName,
          tweetUrl: rec.tweetUrl,
          quality: msg.quality || String(rec.height || 'highest'),
        });
      })
      .then((r) => sendResponse(r))
      .catch((e) => sendResponse({ ok: false, error: String(e.message || e) }));
    return true;
  }

  if (msg.type === 'xvd:file-location') {
    savedFileLocation(msg).then(sendResponse, () => sendResponse({ ok: false }));
    return true;
  }

  if (msg.type === 'xvd:show-file') {
    if (typeof msg.downloadId === 'number') chrome.downloads.show(msg.downloadId);
    sendResponse({ ok: true });
    return true;
  }

  if (msg.type === 'xvd:open-options') {
    chrome.runtime.openOptionsPage();
    sendResponse({ ok: true });
    return true;
  }

  if (msg.type === 'xvd:open-batch') {
    // openOptionsPage() cannot carry a hash, and the history filter is the hash.
    const id = encodeURIComponent(String(msg.batchId || ''));
    chrome.tabs.create({ url: chrome.runtime.getURL('src/options/options.html') + '#batch=' + id });
    sendResponse({ ok: true });
    return true;
  }

  if (msg.type === 'xvd:open-uploads') {
    openOrFocusUploadsTab(true, { tweetId: msg.tweetId, taskId: msg.taskId })
      .then(() => sendResponse({ ok: true }))
      .catch((e) => sendResponse({ ok: false, error: String(e.message || e) }));
    return true;
  }

  if (msg.type === 'xvd:gdrive-check-auth') {
    isDriveAuthorized()
      .then((authorized) => sendResponse({ ok: true, authorized: !!authorized }))
      .catch(() => sendResponse({ ok: true, authorized: false }));
    return true;
  }

  if (msg.type === 'xvd:gdrive-enqueue') {
    enqueueDriveUpload(msg, sender.tab?.id)
      .then((r) => sendResponse(r))
      .catch((e) => sendResponse({ ok: false, error: String(e.message || e) }));
    return true;
  }

  if (msg.type === 'xvd:gdrive-auth-done') {
    completeDriveAuth()
      .then(() => sendResponse({ ok: true }))
      .catch((e) => sendResponse({ ok: false, error: String(e.message || e) }));
    return true;
  }

  if (msg.type === 'xvd:badge') {
    const tabId = sender.tab && sender.tab.id;
    if (tabId != null) {
      const text = String(msg.text || '').slice(0, 4);
      chrome.action.setBadgeText({ text, tabId });
      if (text) chrome.action.setBadgeBackgroundColor({ color: '#1d9bf0', tabId });
    }
    sendResponse({ ok: true });
    return true;
  }

  if (msg.type === 'xvd:review-action') {
    const action = msg.action;
    (async () => {
      if (action === 'reviewed') {
        await setReviewStatus('reviewed');
        await chrome.tabs.create({ url: CHROME_STORE_REVIEW_URL });
      } else if (action === 'feedback') {
        await setReviewStatus('dismissed');
        await chrome.tabs.create({ url: FEEDBACK_URL });
      } else {
        await setReviewStatus('dismissed');
      }
      sendResponse({ ok: true });
    })().catch((e) => sendResponse({ ok: false, error: String(e.message || e) }));
    return true;
  }
});

// --- product website ---------------------------------------------------

function siteDetails() {
  return {
    uiLang: chrome.i18n.getUILanguage(),
    version: chrome.runtime.getManifest().version,
  };
}

async function setUninstallUrl() {
  try {
    const { installedDate } = await chrome.storage.local.get('installedDate');
    await chrome.runtime.setUninstallURL(uninstallUrl({ ...siteDetails(), installed: installedDate }));
  } catch (_) {
    /* A website URL failure must not interrupt the worker. */
  }
}

// Refresh on every worker start, including browser restarts.
setUninstallUrl();

const FIRST_PHOTO = 'https://x.com/NASAWebb/status/2134003374672560427';

async function claimFirstPhoto(tabId) {
  const { firstPhoto } = await chrome.storage.session.get('firstPhoto');
  if (firstPhoto?.tabId !== tabId) return null;
  await chrome.storage.session.remove('firstPhoto');
  return firstPhoto.expires > Date.now() ? welcomeUrl(siteDetails()) : null;
}

async function openFirstPhoto() {
  // Reserve the tab before navigation so even a cached document can claim it.
  const { id } = await chrome.tabs.create({ url: 'about:blank' });
  try {
    await chrome.storage.session.set({ firstPhoto: { tabId: id, expires: Date.now() + 60000 } });
    await chrome.tabs.update(id, { url: FIRST_PHOTO });
  } catch {
    await chrome.tabs.update(id, { url: welcomeUrl(siteDetails()) });
  }
}

chrome.runtime.onInstalled.addListener(async (details) => {
  if (details.reason === 'install') {
    try {
      const { installedDate } = await chrome.storage.local.get('installedDate');
      if (!installedDate) {
        const now = new Date();
        const pad = (n) => String(n).padStart(2, '0');
        const date = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
        await chrome.storage.local.set({ installedDate: date });
        await openFirstPhoto();
      }
    } catch (e) {
      console.warn('Install welcome page failed:', e);
    }
  }
  if (details.reason === 'install' || details.reason === 'update') await setUninstallUrl();
});

// --- Google Drive upload queue helpers ----------------------------------

function mimeForImageExt(ext) {
  if (ext === 'png') return 'image/png';
  if (ext === 'webp') return 'image/webp';
  return 'image/jpeg';
}

function baseFilenameOnly(template, vars) {
  const full = buildFilename(template, vars, '');
  const idx = full.lastIndexOf('/');
  return idx >= 0 ? full.slice(idx + 1) : full;
}

async function openOrFocusUploadsTab(active, focus = {}) {
  const baseUrl = chrome.runtime.getURL('src/options/options.html');
  const suffix = focus.taskId
    ? `&focus=${encodeURIComponent(String(focus.taskId))}`
    : focus.tweetId
      ? `&tweet=${encodeURIComponent(String(focus.tweetId))}`
      : '';
  const targetUrl = `${baseUrl}#uploads${suffix}`;
  const tabs = await chrome.tabs.query({ url: `${baseUrl}*` });
  if (tabs && tabs.length) {
    const tab = tabs[0];
    if (active) {
      await chrome.tabs.update(tab.id, { url: targetUrl, active: true });
      if (tab.windowId != null) await chrome.windows.update(tab.windowId, { focused: true }).catch(() => {});
    } else if (!String(tab.url || '').includes('#uploads')) {
      await chrome.tabs.update(tab.id, { url: targetUrl });
    }
    chrome.runtime.sendMessage({ type: 'xvd:gdrive-queue-updated' }).catch(() => {});
    return tab;
  }
  return chrome.tabs.create({ url: targetUrl, active: !!active });
}

let lastDriveAuthSource = null;

async function enqueueDriveUpload(req, sourceTabId = null) {
  const settings = await getSettings();
  const realName = (n) => (n && n !== 'unknown' ? n : null);
  let screenName = realName(req.screenName) || 'unknown';
  const tweetUrl = req.tweetUrl || `https://x.com/${screenName}/status/${req.tweetId}`;
  const uploadedMap = await getGDriveUploaded();
  const hasPerm = await isDriveAuthorized();
  const initialStatus = hasPerm ? 'queued' : 'awaiting_auth';
  const tasks = [];
  let skippedDup = 0;

  const kinds = Array.isArray(req.kinds) && req.kinds.length ? req.kinds : ['video'];

  if (kinds.includes('video')) {
    const record = await resolveMedia(req.tweetId, req.record);
    if (record) {
      const variants = record.variants?.length ? record.variants : parseVariants(record.video_info || {});
      const chosen = pickVariant(variants, req.quality || settings.defaultQuality) || variants[0];
      if (chosen) {
        screenName = realName(record.screenName) || screenName;
        const mKey = mediaKeyFromUrl(chosen.url);
        if (hasPerm && !req.force && mKey && uploadedMap[mKey]) {
          skippedDup++;
        } else {
          const label = labelForVariant(chosen);
          tasks.push({
            tweetId: req.tweetId,
            screenName,
            tweetUrl,
            mediaKind: record.type || 'video',
            mediaKey: mKey || '',
            mediaUrl: chosen.url,
            poster: record.poster || '',
            filename: baseFilenameOnly(settings.filenameTemplate, {
              user: screenName,
              id: req.tweetId,
              height: chosen.height,
              bitrate: chosen.bitrate,
              quality: label,
              index: 0,
              count: 1,
              date: Date.now(),
              postDate: record.postDate || 0,
              text: record.text || '',
            }),
            mimeType: 'video/mp4',
            quality: label,
            status: initialStatus,
          });
        }
      }
    }
  }

  if (kinds.includes('image') && Array.isArray(req.images) && req.images.length) {
    const uniq = [...new Set(req.images.filter(Boolean).map((u) => bestImageUrl(u)))];
    for (let i = 0; i < uniq.length; i++) {
      const url = uniq[i];
      const mKey = mediaKeyFromUrl(url);
      if (hasPerm && !req.force && mKey && uploadedMap[mKey]) {
        skippedDup++;
        continue;
      }
      const ext = imageExt(url);
      tasks.push({
        tweetId: req.tweetId,
        screenName,
        tweetUrl,
        mediaKind: 'image',
        mediaKey: mKey || '',
        mediaUrl: url,
        poster: url,
        filename: baseFilenameOnly(settings.filenameTemplate, {
          user: screenName,
          id: req.tweetId,
          quality: 'img',
          index: i,
          count: uniq.length,
          date: Date.now(),
          postDate: req.postDate || 0,
          text: req.text || '',
          ext,
        }),
        mimeType: mimeForImageExt(ext),
        quality: 'orig',
        status: initialStatus,
      });
    }
  }

  if (!tasks.length) {
    if (skippedDup > 0) return { ok: true, alreadyUploaded: true, count: 0, awaitingAuth: !hasPerm };
    throw new Error(t('toastErrNoVideo'));
  }

  await enqueueGDriveTasks(tasks);
  if (!hasPerm) {
    lastDriveAuthSource = { tabId: sourceTabId, tweetId: req.tweetId || '' };
    await openDriveAuthPopup(sourceTabId);
  } else {
    await openOrFocusUploadsTab(false);
  }
  return { ok: true, count: tasks.length, awaitingAuth: !hasPerm };
}

async function openDriveAuthPopup(sourceTabId = null) {
  const url = chrome.runtime.getURL('src/options/auth.html');
  const width = 440;
  const height = 320;
  let win = null;
  if (sourceTabId != null) {
    const tab = await chrome.tabs.get(sourceTabId).catch(() => null);
    if (tab && tab.windowId != null) {
      win = await chrome.windows.get(tab.windowId).catch(() => null);
    }
  }
  if (!win) {
    win = await chrome.windows.getLastFocused().catch(() => null);
  }
  const pos =
    win && typeof win.left === 'number' && typeof win.top === 'number' && win.width && win.height
      ? {
          left: Math.round(win.left + (win.width - width) / 2),
          top: Math.round(win.top + (win.height - height) / 2),
        }
      : {};

  const tabs = await chrome.tabs.query({ url });
  if (tabs && tabs.length) {
    const t = tabs[0];
    if (t.windowId != null) {
      await chrome.windows.update(t.windowId, { focused: true, ...pos }).catch(() => {});
    }
    return;
  }
  await chrome.windows.create({
    url,
    type: 'popup',
    width,
    height,
    ...pos,
    focused: true,
  });
}

async function completeDriveAuth() {
  const count = await updateGDriveTasksWhere((r) => r.status === 'awaiting_auth', { status: 'queued', error: '' });
  await openOrFocusUploadsTab(false);
  const src = lastDriveAuthSource;
  lastDriveAuthSource = null;
  if (count > 0 && src && src.tabId != null) {
    chrome.tabs.sendMessage(src.tabId, {
      type: 'xvd:drive-queued-toast',
      count,
      tweetId: src.tweetId || '',
    }).catch(() => {});
  }
}
