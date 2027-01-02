import { mediaKeyFromUrl } from './media.js';
export { showSavedFiles } from './saved-files.js';

export function postItems(info, media, video, choice, targetKind) {
  const base = {
    type: 'xvd:download', tweetId: info.tweetId, screenName: info.screenName,
    tweetUrl: info.tweetId ? `https://x.com/${info.screenName}/status/${info.tweetId}` : '', text: info.text || '',
  };
  const items = [];
  if (targetKind !== 'image' && media.kind !== 'image') {
    const key = mediaKeyFromUrl(video?.variants?.[0]?.url) || 'tweet:' + info.tweetId;
    items.push({ key, message: { ...base, kind: 'video', record: video || null, quality: choice } });
  }
  if (targetKind !== 'video' && media.kind !== 'video') {
    const seen = new Set();
    media.images.forEach((url, index) => {
      const key = mediaKeyFromUrl(url) || url;
      if (seen.has(key)) return;
      seen.add(key);
      items.push({ key, message: {
        ...base, kind: 'image', tweetUrl: base.tweetUrl || url, images: [url], size: targetKind === 'image' ? choice || 'orig' : 'orig',
        imageIndex: media.imageIndex ?? media.imageIndexes?.[index] ?? index,
        imageCount: media.imageCount || media.images.length,
      } });
    });
  }
  return items;
}

// One client ID per file. A tiny file may finish before sendMessage resolves.
export function createDownloads({ send, toast, t, refresh, review, showSaved }) {
  const active = new Map();
  const pending = new Map();
  const outcomes = new Map();
  let downloaded = {};

  function setDownloaded(index) {
    const previous = downloaded;
    downloaded = index || {};
    for (const [key, { state }] of outcomes) {
      if (key.startsWith('chat:')) continue;
      if (state === 'complete' || (downloaded[key] && downloaded[key].at !== previous[key]?.at)) outcomes.delete(key);
    }
    refresh();
  }

  function state(key) {
    if (active.has(key)) return 'busy';
    return outcomes.get(key)?.state || (downloaded[key] ? 'complete' : 'idle');
  }

  function aggregate(keys) {
    const states = keys.map(state);
    if (states.includes('busy')) return 'busy';
    if (states.includes('failed')) return 'failed';
    if (states.includes('complete')) return states.includes('idle') ? 'partial' : 'complete';
    return 'idle';
  }

  function finish(event) {
    pending.get(event.clientId)?.(event.state);
  }

  async function start(item, force, started) {
    const clientId = (item.valid ? 'chat:' : '') + crypto.randomUUID();
    const done = new Promise(resolve => pending.set(clientId, resolve));
    active.set(item.key, clientId);
    refresh();
    let timer;
    try {
      const reply = await send({ ...item.message, clientId, force });
      if (reply?.duplicate) return { item, duplicate: true, saved: reply };
      if (!reply?.ok) {
        const image = item.message.kind === 'image';
        throw new Error(image
          ? (reply?.error ? t('toastNoImageError', reply.error) : t('toastNoImage'))
          : (reply?.error ? t('toastNoVideoError', reply.error) : t('toastNoVideo')));
      }
      started(reply);
      if (reply.useAnchor && item.valid()) item.saveBlob();
      timer = setTimeout(() => finish({ clientId, state: 'unknown' }), 30 * 60 * 1000);
      const status = await done;
      if (status === 'unknown') return { item, unknown: true };
      if (status !== 'complete') throw new Error(t('optionsStateInterrupted'));
      return { item, saved: item.message.type === 'xvd:download' ? reply : null };
    } catch (error) {
      return { item, error: item.saveBlob || item.message.type === 'xvd:chat-save'
        ? t('optionsStateInterrupted') : error.message };
    } finally {
      clearTimeout(timer);
      pending.delete(clientId);
      active.delete(item.key);
    }
  }

  function locations(items) {
    const files = items.map(item => {
      const latest = outcomes.get(item.key)?.saved;
      const indexed = downloaded[item.key];
      // The completion index contains the path after Save As or auto-renaming.
      const saved = indexed && (!latest || latest.downloadId === indexed.downloadId)
        ? indexed : latest || {};
      return { filename: saved.filename, downloadId: saved.downloadId, retry: () => run([item], true) };
    });
    showSaved(files, { send, t, retryAll: () => run(items, true) });
  }

  async function run(items, force = false) {
    const jobs = items.filter(item => !active.has(item.key) && (!item.valid || item.valid()));
    if (!jobs.length) return;
    if (!force && jobs.every(item => item.message.type === 'xvd:download' && state(item.key) === 'complete')) {
      locations(jobs);
      return;
    }
    let reviewed = false;
    const started = [];
    const progress = setTimeout(() => {
      const running = started.filter(({ item }) => active.has(item.key));
      if (!running.length) return;
      const photos = running.filter(({ item }) => item.message.kind === 'image');
      if (photos.length > 1 && photos.length === running.length) {
        toast(t('toastDownloadingImages', photos.length, photos[0].reply.folder || t('optionsFolderDownloads')));
      } else {
        const { reply } = running[0];
        toast(t('toastDownloading', reply.label || '', reply.filename || t('toastFileFallback')));
      }
    }, 600);
    const firstPhoto = jobs.find(i => i.message.kind === 'image');
    const results = await Promise.all(jobs.map(async item => {
      if (item.message.kind === 'image') item.message.skipDialog = item !== firstPhoto;
      const result = await start(item, force, reply => {
        if (item.message.type !== 'xvd:download') return;
        started.push({ item, reply });
        if (!reviewed && reply.reviewPrompt) {
          reviewed = true;
          review(reply.reviewPrompt);
        }
      });
      if (result.unknown) outcomes.delete(item.key);
      else outcomes.set(item.key, { state: result.error ? 'failed' : 'complete', saved: result.saved });
      if (outcomes.size > 512) outcomes.delete(outcomes.keys().next().value);
      refresh();
      return result;
    }));
    clearTimeout(progress);
    const failed = results.filter(r => r.error);
    const duplicates = results.filter(r => r.duplicate);
    const complete = results.filter(r => !r.error && !r.unknown).length;
    if (results.some(r => r.unknown)) {
      toast(t('downloadUnknown'), 'error', null, { closable: true });
    } else if (failed.length) {
      const text = results.length > 1
        ? t('downloadPartial', complete, results.length) : t('toastFailed', failed[0].error);
      toast(text, 'error', () => run(failed.map(r => r.item).filter(i => state(i.key) === 'failed'), true),
        { closable: true, retryTitle: t('retryFailed') });
    } else if (duplicates.length) {
      locations(duplicates.map(r => r.item));
    }
  }

  return { run, finish, aggregate, state, setDownloaded };
}
