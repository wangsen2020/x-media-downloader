// Content script (isolated world). Bridges the page hook to the service worker
// and adds a download button to every video in the timeline.
// This file stays a classic script. Chrome has no "type" key for
// content_scripts, so a top-level import throws and the button never runs.
(function () {
  'use strict';

  let mo;
  let scanTimer = 0;
  let batchApi;
  let contextTimer;
  let invalidated = false;
  let stopZoom;
  function contextValid() {
    if (invalidated) return false;
    try {
      if (!chrome.runtime || !chrome.runtime.id) throw new Error();
      chrome.runtime.getURL('');
      return true;
    } catch (_) {
      invalidated = true;
      if (mo) mo.disconnect();
      if (typeof stopZoom === 'function') stopZoom();
      cancelAnimationFrame(scanTimer);
      clearInterval(contextTimer);
      if (batchApi && batchApi.dispose) batchApi.dispose();
      return false;
    }
  }
  if (!contextValid()) return;
  contextTimer = setInterval(contextValid, 1000);

  // This marker coordinates UI only. It never authorizes a download or message.
  const ownerAttr = 'data-goodexts-xzoom-owner';
  const standalone = () => document.documentElement?.getAttribute(ownerAttr) === 'xzoom';
  function probeZoom() {
    if (standalone()) document.documentElement.removeAttribute(ownerAttr);
    document.dispatchEvent(new Event('goodexts:xzoom:probe'));
  }
  probeZoom();
  let zoom, mountZoom, zoomLoading = false, zoomReady = false, suspended = false;
  function clearZoom() {
    zoom?.destroy();
    zoom = null;
  }
  function syncZoom(viewer) {
    const frame = viewer?.img?.closest('[data-testid="swipe-to-dismiss"]');
    if (!frame || suspended || !zoomReady || settings.photoZoom === false || standalone() ||
        frame.querySelector('[data-xzoom-viewer]')) return clearZoom();
    const src = viewer.images[0];
    if (zoom?.img === viewer.img && zoom.src === src && zoom.root.isConnected && zoom.frame === frame) {
      // XTrans may recreate its row inside the transformed image if the
      // download button is disabled. Its controls must stay at screen scale.
      const nested = zoom.root.querySelector('[data-goodexts-photo-actions]');
      if (nested) {
        photoActions(frame).append(...nested.childNodes);
        nested.remove();
      }
      return;
    }
    clearZoom();
    if (mountZoom) {
      zoom = mountZoom(frame, viewer.img, src, t);
    } else if (!zoomLoading) {
      zoomLoading = true;
      import(chrome.runtime.getURL('src/lib/photo-zoom.js')).then(mod => {
        mountZoom = mod.mountZoom;
        scheduleScan(); // Re-read the live owner, setting and image after import.
      }).catch(() => { zoomLoading = false; });
    }
  }
  const ownerObserver = new MutationObserver(() => {
    // Never re-probe here. The standalone extension may have just replied.
    if (standalone()) clearZoom();
    else scheduleScan();
  });
  function watchOwner() {
    if (!document.documentElement) return;
    ownerObserver.observe(document.documentElement, { attributes: true, attributeFilter: [ownerAttr] });
  }
  watchOwner();
  function pauseZoom() { suspended = true; clearZoom(); }
  function resumeZoom() { suspended = false; scheduleScan(); }
  window.addEventListener('pagehide', pauseZoom);
  window.addEventListener('pageshow', resumeZoom);
  stopZoom = () => {
    ownerObserver.disconnect();
    window.removeEventListener('pagehide', pauseZoom);
    window.removeEventListener('pageshow', resumeZoom);
    clearZoom();
    for (const entry of mounted.values()) removeSlot(entry.slot);
    mounted.clear();
    document.querySelectorAll('.xvd-slot[data-goodexts-download]').forEach(removeSlot);
  };

  const origin = window.location.origin;
  const chatPage = () => /^\/(?:i\/chat|messages|chat)(?:\/|$)/i.test(location.pathname);
  let downloads;
  let overlays;
  let postItems;
  let mediaKind;
  const mediaReady = Promise.all([
    import(chrome.runtime.getURL('src/lib/media.js')),
    import(chrome.runtime.getURL('src/lib/download-actions.js')),
    import(chrome.runtime.getURL('src/lib/media-overlays.js')),
  ]).then(([mod, actions, surfaces]) => {
    overlays = surfaces;
    postItems = actions.postItems;
    downloads = actions.createDownloads({
      send: message => chrome.runtime.sendMessage(message),
      toast, t, refresh: scheduleScan, review: showReviewModal,
    });
    if (!chatPage()) loadDownloaded();
    mediaKind = mod.mediaKind;
    scheduleScan();
  });
  mediaReady.catch(() => {});

  function t(key, ...subs) {
    if (!contextValid()) return '';
    try {
      if (!chrome.i18n || !chrome.i18n.getMessage) return key;
      const msg = subs.length
        ? chrome.i18n.getMessage(key, subs.map((s) => String(s)))
        : chrome.i18n.getMessage(key);
      if (msg) return msg;
    } catch (_) {
      /* ignore */
    }
    if (!contextValid()) return '';
    console.warn('[i18n] missing message:', key);
    return key;
  }

  function uiLang() {
    if (!contextValid()) return;
    try {
      return (chrome.i18n && chrome.i18n.getUILanguage && chrome.i18n.getUILanguage()) || 'en';
    } catch (_) {
      return 'en';
    }
  }

  // 1. Fallback injection of the page-context hook.
  //
  // The hook is primarily registered in manifest.json as a `world: "MAIN"`
  // content script, which the browser guarantees to run at document_start
  // BEFORE any page script. This tag is only a safety net for builds where
  // that is unavailable: a dynamically inserted external script still has to
  // be fetched, and X's bundle can issue its TweetDetail request inside that
  // window - which is exactly how a directly-opened permalink ended up with
  // no captured variants while timeline browsing worked fine.
  // injected.js guards on window.__xvdInjected, so running twice is harmless.
  try {
    const s = document.createElement('script');
    s.src = chrome.runtime.getURL('src/injected.js');
    s.async = false;
    (document.head || document.documentElement).appendChild(s);
    s.onload = () => s.remove();
  } catch (_) {
    /* ignore */
  }

  // tweetId -> record captured from the API. Photos are kept apart so a mixed
  // post cannot replace the video variants the quality menu reads.
  const mediaByTweet = new Map();
  const photosByTweet = new Map();
  // Every captured video, not just the last one per tweet. The button still
  // reads mediaByTweet; a multi-video post must not drop renditions at batch start.
  const allVideos = new Map();

  function mergePhoto(prev, rec) {
    if (!prev) return rec;
    const images = prev.images ? prev.images.slice() : [];
    for (const url of rec.images || []) {
      if (url && !images.includes(url)) images.push(url);
    }
    return {
      ...prev,
      ...rec,
      images,
      screenName: rec.screenName && rec.screenName !== 'unknown' ? rec.screenName : prev.screenName,
      text: rec.text || prev.text,
      postDate: rec.postDate || prev.postDate,
    };
  }

  // No-ops until the controller module arrives. Page messages still fill the
  // maps above, so a single-post download never waits on that fetch.
  batchApi = {
    ingest() {},
    onRateLimit() {},
  };
  let settings = {
    showTimelineButton: true,
    clickDownloadsImmediately: true,
    defaultQuality: 'highest',
  };
  const batchReady = import(chrome.runtime.getURL('src/content-batch.js')).then((mod) => {
    if (!contextValid()) return { start: () => ({ ok: false }) };
    batchApi = mod.attachBatch({
      contextValid,
      getVideos: () => allVideos,
      getPhotos: () => photosByTweet,
      getSettings: () => settings,
    });
    return batchApi;
  });
  batchReady.catch(() => {});

  window.addEventListener('message', (ev) => {
    if (!contextValid()) return;
    if (chatPage()) return;
    if (ev.source !== window || ev.origin !== origin) return;
    const data = ev.data;
    if (!data || data.__src !== 'xvd') return;
    if (data.kind === 'ratelimit') {
      batchApi.onRateLimit();
      return;
    }
    if (data.kind !== 'media') return;
    const videos = [];
    for (const rec of data.records || []) {
      if (!rec || !rec.tweetId) continue;
      if (rec.type === 'photo') {
        if (!Array.isArray(rec.images)) continue;
        photosByTweet.set(rec.tweetId, mergePhoto(photosByTweet.get(rec.tweetId), rec));
        continue;
      }
      if (rec.variants && rec.variants.length) {
        mediaByTweet.set(rec.tweetId, rec);
        // Query-stripped URL, not mediaKeyFromUrl: that helper lives in the
        // batch module, and this path must not wait for it. The queue dedupes.
        const url = rec.variants[0] && rec.variants[0].url;
        allVideos.set((url && url.split('?')[0]) || ('tweet:' + rec.tweetId), rec);
        videos.push(rec);
      }
    }
    if (videos.length) {
      try {
        chrome.runtime.sendMessage({ type: 'xvd:media', records: videos });
      } catch (_) {
        /* service worker asleep is fine, it also listens itself */
      }
    }
    batchApi.ingest(data.records);
    // A late capture might belong to a button we already drew.
    refreshButtons();
  });

  // --- settings (kept in sync) ------------------------------------------------
  let loadedIndex = false;
  function loadDownloaded() {
    if (loadedIndex) return;
    loadedIndex = true;
    chrome.storage.local.get('downloaded').then(result => downloads.setDownloaded(result.downloaded)).catch(() => {});
  }
  chrome.storage.local.get('settings').then((g) => {
    if (!contextValid()) return;
    if (g.settings) settings = { ...settings, ...g.settings };
    zoomReady = true;
    scheduleScan();
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (!contextValid()) return;
    if (area === 'local' && changes.downloaded && downloads && loadedIndex) {
      downloads.setDownloaded(changes.downloaded.newValue);
    }
    if (area === 'local' && changes.settings) {
      const wasEnabled = settings.photoZoom !== false;
      settings = { ...settings, ...(changes.settings.newValue || {}) };
      if (settings.photoZoom === false) clearZoom();
      else if (!wasEnabled) probeZoom();
      if (!settings.showTimelineButton) {
        clearZoom();
        document.querySelectorAll('.xvd-btn').forEach(b => removeSlot(b.closest('.xvd-slot')));
      }
      scheduleScan();
    }
  });

  // --- tweet helpers -------------------------------------------------------

  function statusInfoFromArticle(article) {
    const links = article.querySelectorAll('a[href*="/status/"]');
    for (const a of links) {
      const m = (a.pathname || '').match(/^\/([^/]+)\/status\/(\d+)/);
      if (m && a.querySelector('time')) return { screenName: m[1], tweetId: m[2] };
    }
    for (const a of links) {
      const m = (a.pathname || '').match(/^\/([^/]+)\/status\/(\d+)/);
      if (m) return { screenName: m[1], tweetId: m[2] };
    }
    // Fallback: a tweet detail page.
    const p = window.location.pathname.match(/^\/([^/]+)\/status\/(\d+)/);
    return p ? { screenName: p[1], tweetId: p[2] } : null;
  }

  function toast(text, kind, action, extra = null) {
    const el = document.createElement('div');
    el.className = 'xvd-toast' + (kind ? ' xvd-toast--' + kind : '');
    el.setAttribute('role', 'status');
    let timerId = 0;
    let tickId = 0;
    let focusHandler = null;
    const dismiss = () => {
      if (timerId) clearTimeout(timerId);
      if (tickId) clearInterval(tickId);
      if (focusHandler) {
        window.removeEventListener('focus', focusHandler);
        document.removeEventListener('visibilitychange', focusHandler);
      }
      el.classList.remove('xvd-toast--in');
      setTimeout(() => el.remove(), 300);
    };

    if (extra && extra.onOpen) {
      const linkBtn = document.createElement('button');
      linkBtn.type = 'button';
      linkBtn.className = 'xvd-toast__link';
      linkBtn.textContent = text;
      linkBtn.title = extra.linkTitle || t('toastDriveViewQueue');
      linkBtn.addEventListener('click', () => {
        dismiss();
        extra.onOpen();
      });
      el.appendChild(linkBtn);
    } else {
      const span = document.createElement('span');
      span.textContent = text;
      el.appendChild(span);
    }

    if (action) {
      const button = document.createElement('button');
      button.type = 'button';
      button.title = extra?.retryTitle || t('toastDownloadAgain');
      button.setAttribute('aria-label', button.title);
      button.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12 4a8 8 0 1 0 8 8h-2a6 6 0 1 1-2-4.47L13 11h8V3l-3.57 3.57A7.97 7.97 0 0 0 12 4Z"/></svg>';
      button.addEventListener('click', (event) => {
        if (!event.isTrusted) return;
        dismiss();
        action();
      }, { once: true });
      el.appendChild(button);
    }
    let timerEl = null;
    if (extra && extra.closable) {
      timerEl = document.createElement('span');
      timerEl.className = 'xvd-toast__timer';
      timerEl.textContent = '10s';
      el.appendChild(timerEl);

      const closeBtn = document.createElement('button');
      closeBtn.type = 'button';
      closeBtn.className = 'xvd-toast__close';
      closeBtn.title = t('toastClose');
      closeBtn.setAttribute('aria-label', t('toastClose'));
      closeBtn.textContent = '×';
      closeBtn.addEventListener('click', dismiss, { once: true });
      el.appendChild(closeBtn);
    }
    document.body.appendChild(el);
    requestAnimationFrame(() => el.classList.add('xvd-toast--in'));
    const ttl = (action || (extra && extra.closable)) ? 10000 : 3200;
    const startCountdown = () => {
      if (timerId) return;
      let leftSec = Math.ceil(ttl / 1000);
      if (timerEl) {
        timerEl.textContent = `${leftSec}s`;
        tickId = setInterval(() => {
          leftSec = Math.max(0, leftSec - 1);
          if (timerEl) timerEl.textContent = `${leftSec}s`;
        }, 1000);
      }
      timerId = setTimeout(dismiss, ttl);
    };
    if (extra && extra.waitFocus && (!document.hasFocus() || document.visibilityState === 'hidden')) {
      focusHandler = () => {
        if (document.visibilityState === 'visible' && document.hasFocus()) {
          window.removeEventListener('focus', focusHandler);
          document.removeEventListener('visibilitychange', focusHandler);
          focusHandler = null;
          startCountdown();
        }
      };
      window.addEventListener('focus', focusHandler);
      document.addEventListener('visibilitychange', focusHandler);
    } else {
      startCountdown();
    }
  }

  function publicItems(info, fresh, choice, targetKind) {
    const quality = targetKind === 'image' ? choice : choice || settings.defaultQuality;
    return postItems(info, fresh, mediaByTweet.get(info.tweetId), quality, targetKind);
  }

  async function requestDownload(info, choice, force = false, targetKind) {
    await mediaReady;
    if (chatPage()) return;
    const fresh = info.article ? articleMedia(info.article) : info;
    if (!fresh) return;
    if (info.img) {
      const viewer = overlays.currentPhoto();
      if (viewer?.img !== info.img || viewer.imageIndex !== info.imageIndex ||
          viewer.tweetId !== info.tweetId || viewer.images[0] !== info.images[0]) return;
    }
    const items = publicItems(info, fresh, choice, targetKind);
    const failed = items.filter(item => downloads.state(item.key) === 'failed');
    await downloads.run(!force && failed.length ? failed : items, force);
  }

  function showDriveAuthModal(onConfirm) {
    document.getElementById('xvd-drive-modal')?.remove();
    const overlay = document.createElement('div');
    overlay.id = 'xvd-drive-modal';
    overlay.className = 'xvd-modal';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');

    const card = document.createElement('div');
    card.className = 'xvd-modal__card';

    const h = document.createElement('h3');
    h.className = 'xvd-modal__title';
    h.textContent = t('driveModalTitle');

    const p = document.createElement('p');
    p.className = 'xvd-modal__desc';
    p.textContent = t('driveModalDesc');

    const actions = document.createElement('div');
    actions.className = 'xvd-modal__actions';

    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'xvd-modal__btn';
    cancelBtn.textContent = t('driveModalCancel');

    const okBtn = document.createElement('button');
    okBtn.type = 'button';
    okBtn.className = 'xvd-modal__btn xvd-modal__btn--primary';
    okBtn.textContent = t('driveModalConfirm');

    const close = () => {
      document.removeEventListener('keydown', onKey, true);
      overlay.remove();
    };
    const onKey = (e) => {
      if (e.key === 'Escape') close();
    };
    document.addEventListener('keydown', onKey, true);
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) close();
    });
    cancelBtn.addEventListener('click', close);
    okBtn.addEventListener('click', () => {
      close();
      onConfirm();
    });

    actions.appendChild(cancelBtn);
    actions.appendChild(okBtn);
    card.appendChild(h);
    card.appendChild(p);
    card.appendChild(actions);
    overlay.appendChild(card);
    document.body.appendChild(overlay);
    okBtn.focus();
  }

  function isPageDark() {
    if (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) {
      return true;
    }
    try {
      const bg = getComputedStyle(document.body).backgroundColor || '';
      const m = bg.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
      if (m) {
        const lum = 0.2126 * Number(m[1]) + 0.7152 * Number(m[2]) + 0.0722 * Number(m[3]);
        if (lum < 128) return true;
      }
    } catch (_) {
      /* ignore */
    }
    return false;
  }

  function sendReviewAction(action) {
    if (!contextValid()) return;
    try {
      chrome.runtime.sendMessage({ type: 'xvd:review-action', action });
    } catch (_) {
      /* ignore */
    }
  }

  function showReviewModal(info) {
    document.getElementById('xvd-review-modal')?.remove();
    const overlay = document.createElement('div');
    overlay.id = 'xvd-review-modal';
    overlay.className = 'xvd-review' + (isPageDark() ? ' xvd-review--dark' : '');
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-labelledby', 'xvd-review-title');
    if (String(uiLang() || '').toLowerCase().startsWith('ar')) {
      overlay.setAttribute('dir', 'rtl');
    }

    const card = document.createElement('div');
    card.className = 'xvd-review__card';

    const head = document.createElement('div');
    head.className = 'xvd-review__head';

    const stars = document.createElement('div');
    stars.className = 'xvd-review__stars';
    stars.setAttribute('aria-hidden', 'true');
    const starPath = 'M12 2.5l2.93 5.94 6.56.95-4.74 4.62 1.12 6.53L12 17.46l-5.87 3.08 1.12-6.53L2.51 9.39l6.56-.95L12 2.5z';
    for (let i = 0; i < 5; i++) {
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('viewBox', '0 0 24 24');
      svg.setAttribute('width', '18');
      svg.setAttribute('height', '18');
      const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      path.setAttribute('d', starPath);
      svg.appendChild(path);
      stars.appendChild(svg);
    }

    const headRight = document.createElement('div');
    headRight.className = 'xvd-review__head-right';

    let leftSec = 10;
    let paused = false;
    const timerEl = document.createElement('span');
    timerEl.className = 'xvd-review__timer';
    timerEl.textContent = t('reviewModalCountdown', leftSec);

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'xvd-review__close';
    closeBtn.title = t('toastClose');
    closeBtn.setAttribute('aria-label', t('toastClose'));
    closeBtn.textContent = '×';

    headRight.appendChild(timerEl);
    headRight.appendChild(closeBtn);
    head.appendChild(stars);
    head.appendChild(headRight);

    const title = document.createElement('h3');
    title.id = 'xvd-review-title';
    title.className = 'xvd-review__title';
    title.textContent = t('reviewModalTitle', (info && info.count) || 5);

    const desc = document.createElement('p');
    desc.className = 'xvd-review__desc';
    desc.textContent = t('reviewModalDesc');

    const ctaBtn = document.createElement('button');
    ctaBtn.type = 'button';
    ctaBtn.className = 'xvd-review__cta';
    ctaBtn.textContent = t('reviewModalRateBtn');

    const footer = document.createElement('div');
    footer.className = 'xvd-review__footer';

    const feedbackBtn = document.createElement('button');
    feedbackBtn.type = 'button';
    feedbackBtn.className = 'xvd-review__link';
    feedbackBtn.textContent = t('reviewModalFeedbackBtn');

    footer.appendChild(feedbackBtn);

    card.appendChild(head);
    card.appendChild(title);
    card.appendChild(desc);
    card.appendChild(ctaBtn);
    card.appendChild(footer);
    overlay.appendChild(card);

    let tickId = 0;
    let closed = false;
    const close = () => {
      if (closed) return;
      closed = true;
      clearInterval(tickId);
      document.removeEventListener('keydown', onKey, true);
      overlay.remove();
    };
    const onKey = (e) => {
      if (e.key === 'Escape') close();
    };
    document.addEventListener('keydown', onKey, true);
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) close();
    });
    closeBtn.addEventListener('click', close);
    card.addEventListener('mouseenter', () => {
      paused = true;
    });
    card.addEventListener('mouseleave', () => {
      paused = false;
    });

    ctaBtn.addEventListener('click', () => {
      close();
      sendReviewAction('reviewed');
    });
    feedbackBtn.addEventListener('click', () => {
      close();
      sendReviewAction('feedback');
    });

    tickId = setInterval(() => {
      if (paused || closed) return;
      leftSec = Math.max(0, leftSec - 1);
      timerEl.textContent = t('reviewModalCountdown', leftSec);
      if (leftSec <= 0) close();
    }, 1000);

    document.body.appendChild(overlay);
    requestAnimationFrame(() => overlay.classList.add('xvd-review--in'));
  }

  async function requestDriveUpload(info, fresh, force = false, skipAuthPrompt = false) {
    await mediaReady;
    if (info.chat || chatPage() || info.article?.closest(overlays.chatScope)) return;
    const snap = info.article ? articleMedia(info.article) : fresh;
    if (!snap) return;
    if (!skipAuthPrompt && contextValid()) {
      const auth = await new Promise((resolve) => {
        chrome.runtime.sendMessage({ type: 'xvd:gdrive-check-auth' }, (r) => {
          resolve(r || { authorized: false });
        });
      });
      if (!auth.authorized) {
        showDriveAuthModal(() => requestDriveUpload(info, snap, force, true));
        return;
      }
    }
    const kinds = snap.kind === 'mixed' ? ['video', 'image'] : [snap.kind];
    toast(t('toastPreparing'));
    try {
      if (!contextValid()) return;
      const res = await new Promise((resolve) => {
        chrome.runtime.sendMessage(
          {
            type: 'xvd:gdrive-enqueue',
            force,
            kinds,
            tweetId: info.tweetId,
            screenName: info.screenName,
            tweetUrl: `${origin}/${info.screenName}/status/${info.tweetId}`,
            text: info.text || '',
            images: snap.images || [],
            quality: settings.defaultQuality,
            record: mediaByTweet.get(info.tweetId) || null,
          },
          (r) => {
            if (!contextValid()) return resolve(null);
            const error = chrome.runtime.lastError;
            resolve(error ? { ok: false, error: error.message } : r);
          },
        );
      });
      if (!res || !res.ok) {
        toast(t('toastFailed', (res && res.error) || t('popupUnknownError')), 'error');
        return;
      }
      const openQueue = () => chrome.runtime.sendMessage({ type: 'xvd:open-uploads', tweetId: info.tweetId });
      if (res.alreadyUploaded) {
        toast(
          t('toastDriveAlready'),
          '',
          () => requestDriveUpload(info, snap, true, true),
          { closable: true, onOpen: openQueue },
        );
        return;
      }
      if (res.awaitingAuth) {
        document.querySelectorAll('.xvd-toast').forEach((el) => el.remove());
        return;
      }
      document.querySelectorAll('.xvd-toast').forEach((el) => el.remove());
      toast(
        t('toastDriveQueued', res.count),
        'ok',
        undefined,
        { closable: true, onOpen: openQueue },
      );
    } catch (e) {
      toast(t('toastFailed', (e && e.message) || t('popupUnknownError')), 'error');
    }
  }

  const tgProject = 'https://github.com/wangsen2020/tg-cloud-storage#readme';

  function cloudMenuItem(label, iconPath) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'xvd-menu__item xvd-menu__cloud';
    button.setAttribute('role', 'menuitem');
    const ns = 'http://www.w3.org/2000/svg';
    const icon = document.createElementNS(ns, 'svg');
    icon.setAttribute('viewBox', '0 0 24 24');
    icon.setAttribute('aria-hidden', 'true');
    icon.setAttribute('focusable', 'false');
    const path = document.createElementNS(ns, 'path');
    path.setAttribute('d', iconPath);
    icon.appendChild(path);
    const text = document.createElement('span');
    text.className = 'xvd-menu__label';
    text.textContent = label;
    button.append(icon, text);
    return button;
  }

  function tgInstallHint(text) {
    toast(text, '', null, {
      closable: true, linkTitle: t('menuInstallTg'),
      onOpen: () => window.open(tgProject, '_blank', 'noopener,noreferrer'),
    });
  }

  async function addTgItem(menu, anchor, point, info) {
    if (info.chat || chatPage() || info.article?.closest(overlays.chatScope)) return;
    const ping = await chrome.runtime.sendMessage({ type: 'xvd:tg-ping' }).catch(() => null);
    if (!menu.isConnected) return;
    const available = ping?.ok === true && Boolean(ping.version);
    const button = cloudMenuItem(available ? t('menuSaveTg') : t('menuInstallTg'),
      'M6 18a5 5 0 0 1-1-9.9 7 7 0 0 1 13.4-1.2A5.6 5.6 0 0 1 18 18M12 21V11m-3 3 3-3 3 3');
    button.addEventListener('click', async (event) => {
      if (!event.isTrusted || chatPage() || info.article?.closest(overlays.chatScope)) return;
      event.preventDefault();
      event.stopPropagation();
      closeMenu();
      if (!available) return tgInstallHint(t('tgInstallHint'));
      if (ping.configured === false) {
        toast(t('tgConfigure'), '', null, { closable: true });
        return;
      }
      const reply = await chrome.runtime.sendMessage({
        type: 'xvd:tg-save', targetId: ping.targetId, tweetId: info.tweetId, screenName: info.screenName,
        tweetUrl: `${origin}/${info.screenName}/status/${info.tweetId}`,
        quality: settings.defaultQuality, record: mediaByTweet.get(info.tweetId),
        poster: info.article?.querySelector('video[poster]')?.poster || '',
      }).catch(() => null);
      if (!reply || reply.unavailable) return tgInstallHint(t('tgDisconnected'));
      if (reply.error === '请先配置 TG 云盘') {
        toast(t('tgConfigure'), '', null, { closable: true });
        return;
      }
      if (!reply.ok || !reply.taskId || !['queued', 'done'].includes(reply.status)) {
        toast(t('toastFailed', reply.error || t('popupUnknownError')), 'error', null, { closable: true });
        return;
      }
      toast(reply.status === 'done' ? t('tgSaved') : t('tgAccepted'),
        'ok', null, { closable: true });
    });
    menu.appendChild(button);
    positionMenu(menu, anchor, point);
  }

  // X's action bar often sits near the bottom of the viewport, where a menu
  // anchored below the button would be clipped. Flip above when there is no
  // room, and clamp to the viewport on both axes.
  function positionMenu(menu, anchor, point) {
    const mw = menu.offsetWidth;
    const mh = menu.offsetHeight;
    const vw = document.documentElement.clientWidth;
    const vh = document.documentElement.clientHeight;
    const box = anchor.getBoundingClientRect();
    let left = point ? point.x : box.left;
    let top = point ? point.y : box.bottom + 6;
    if (top + mh > vh - 8) {
      const above = (point ? point.y : box.top) - mh - 6;
      top = above >= 8 ? above : vh - mh - 8;
    }
    // Clamp both axes last. Flipping above is only better than overflowing if
    // the result is actually on screen.
    top = Math.min(Math.max(8, top), Math.max(8, vh - mh - 8));
    left = Math.min(Math.max(8, left), Math.max(8, vw - mw - 8));
    menu.style.top = `${window.scrollY + top}px`;
    menu.style.left = `${window.scrollX + left}px`;
  }

  // `point` = viewport coords to open at (right-click); omit to anchor on the
  // button (Alt-click, keyboard menu key).
  async function openQualityMenu(anchor, info, point, includeDrive = false) {
    await mediaReady;
    const fresh = info.article ? articleMedia(info.article) : info;
    if (!fresh || (info.chat && mounted.get(info.element)?.info !== info)) return;
    closeMenu();
    const menu = document.createElement('div');
    // Only one picker exists at a time (closeMenu runs first), so it can carry
    // an id -- that is what lets content.css win without !important.
    menu.id = 'xvd-menu';
    menu.className = 'xvd-menu';
    menu.setAttribute('role', 'menu');

    const isImage = fresh.kind === 'image';
    const title = document.createElement('div');
    title.className = 'xvd-menu__title';
    const rows = [];

    if (info.chat) {
      rows.push({ label: isImage ? t('menuDownloadImage') : t('menuDownloadVideo') });
    } else if (isImage) {
      const n = fresh.images.length;
      title.textContent = n > 1 ? t('menuDownloadImages', n) : t('menuDownloadImage');
      rows.push({ label: t('menuOriginal'), choice: 'orig' });
      rows.push({ label: t('menuLarge'), choice: 'large' });
      rows.push({ label: t('menuMedium'), choice: 'medium' });
    } else {
      title.textContent = t('menuDownloadVideo');
      const rec = mediaByTweet.get(info.tweetId);
      if (rec && rec.variants && rec.variants.length) {
        // parseVariants already returns these best-first.
        for (const v of rec.variants) {
          rows.push({
            label: v.height
              ? v.height + 'p'
              : t('popupVariantBitrate', Math.round(v.bitrate / 1000)),
            badge: v.height >= 2160 ? '4K' : v.height >= 1080 ? 'HD' : '',
            choice: String(v.height || 'highest'),
          });
        }
      } else {
        // No API capture yet - the worker will resolve via syndication.
        rows.push({ label: t('menuHighest'), choice: 'highest' });
        rows.push({ label: '720p', choice: '720' });
        rows.push({ label: '480p', choice: '480' });
        rows.push({ label: '360p', choice: '360' });
      }
    }
    const videoRowCount = rows.length;
    if (fresh.kind === 'mixed') {
      rows.push({
        label: fresh.images.length > 1 ? t('menuDownloadImages', fresh.images.length) : t('menuDownloadImage'),
        choice: 'orig', kind: 'image',
      });
    }
    if (!info.chat) menu.appendChild(title);

    // Tick whichever row a plain left-click would have downloaded, so the menu
    // doubles as an answer to "what am I getting by default?".
    const def = isImage ? 'orig' : settings.defaultQuality;
    let current = rows.findIndex((r) => r.choice === def);
    if (!info.chat && current < 0 && def === 'highest') current = 0;
    if (!info.chat && current < 0 && def === 'lowest') current = videoRowCount - 1;

    rows.forEach((r, i) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'xvd-menu__item';
      b.setAttribute('role', 'menuitem');

      const label = document.createElement('span');
      label.className = 'xvd-menu__label';
      label.textContent = r.label;
      b.appendChild(label);

      if (r.badge) {
        const badge = document.createElement('span');
        badge.className = 'xvd-menu__badge';
        badge.textContent = r.badge;
        b.appendChild(badge);
      }
      if (i === current) {
        const check = document.createElement('span');
        check.className = 'xvd-menu__check';
        check.textContent = '✓';
        b.appendChild(check);
      }

      b.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        closeMenu();
        if (info.chat) {
          if (e.isTrusted) saveChat(info);
        } else requestDownload(info, r.choice, true, r.kind || (isImage ? 'image' : 'video'));
      });
      menu.appendChild(b);
    });

    if (!info.chat && includeDrive) {
      const sep = document.createElement('div');
      sep.className = 'xvd-menu__sep';
      menu.appendChild(sep);

      const driveBtn = cloudMenuItem(t('menuUploadDrive'), 'M5 19 19 5M7 5h12v12');
      driveBtn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        closeMenu();
        requestDriveUpload(info, fresh);
      });
      menu.appendChild(driveBtn);
    }

    document.body.appendChild(menu);
    positionMenu(menu, anchor, point);
    if (!info.chat && !isImage) addTgItem(menu, anchor, point, info);

    const onDocClick = (e) => {
      if (!menu.contains(e.target)) closeMenu();
    };
    const onKey = (e) => {
      if (e.key === 'Escape') closeMenu();
    };
    const onScroll = () => closeMenu();
    menuCleanup = () => {
      document.removeEventListener('click', onDocClick, true);
      document.removeEventListener('contextmenu', onDocClick, true);
      document.removeEventListener('keydown', onKey, true);
      window.removeEventListener('scroll', onScroll, true);
    };
    // Deferred, or the very event that opened the menu would close it again.
    setTimeout(() => {
      if (menu.isConnected === false) return;
      document.addEventListener('click', onDocClick, true);
      document.addEventListener('contextmenu', onDocClick, true);
      document.addEventListener('keydown', onKey, true);
      window.addEventListener('scroll', onScroll, true);
    }, 0);
  }

  let menuCleanup = null;
  function closeMenu() {
    if (menuCleanup) {
      menuCleanup();
      menuCleanup = null;
    }
    document.querySelectorAll('.xvd-menu').forEach((m) => m.remove());
  }

  const initialGlyph = new WeakMap();
  const glyphs = {
    complete: 'M3 12l2-2 5 5L20 5l2 2-12 12z',
    busy: 'M12 2a10 10 0 1 0 10 10h-3a7 7 0 1 1-7-7z',
    failed: 'M12 3a9 9 0 1 0 9 10h-3a6 6 0 1 1-2-5.5L13 11h8V3l-3 3a9 9 0 0 0-6-3z',
    partial: 'M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20v2a8 8 0 0 1 0 16z',
  };
  function paint(btn, keys) {
    const state = downloads.aggregate(keys);
    if (state === btn.dataset.xvdState && state !== 'partial') return;
    const svg = btn.querySelector('svg');
    if (!initialGlyph.has(btn)) initialGlyph.set(btn, svg.innerHTML);
    if (state !== btn.dataset.xvdState) {
      svg.innerHTML = glyphs[state] ? '<path fill="currentColor" d="' + glyphs[state] + '"/>' : initialGlyph.get(btn);
    }
    btn.dataset.xvdState = state;
    btn.setAttribute('aria-busy', String(state === 'busy'));
    const status = state === 'busy' ? t('optionsStateInProgress')
      : state === 'complete' ? t('optionsStateComplete')
      : state === 'failed' ? t('retryFailed')
      : state === 'partial' ? t('downloadPartial', keys.filter(k => downloads.state(k) === 'complete').length, keys.length)
      : '';
    const label = status ? btn.dataset.label + ' · ' + status : btn.dataset.label;
    btn.setAttribute('aria-label', label);
    btn.title = status ? label : btn.dataset.tip;
    btn.querySelector('.xvd-btn__stack').dataset.hint = label;
  }

  function makeButton(info) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'xvd-btn';
    // Icon-only: all wording lives in the tooltip, matching X's own icons.
    updateButton(btn, info.article ? articleMedia(info.article) : info);
    if (info.chat) btn.dataset.tip = btn.dataset.label;
    btn.setAttribute('aria-haspopup', 'menu');
    // Same anatomy X gives its own action buttons (bookmark / reply / like):
    // an unstyled <button>, a div carrying the colour, a positioning context,
    // an empty div that IS the hover disc, then the glyph. The disc is
    // absolutely positioned so it overflows the button, which keeps the
    // button's layout box the size of the ICON rather than the size of the
    // circle -- that is what makes the spacing in the action bar line up.
    btn.innerHTML =
      '<div class="xvd-btn__color">' +
      '<div class="xvd-btn__stack">' +
      '<div class="xvd-btn__disc"></div>' +
      '<svg viewBox="0 0 24 24" aria-hidden="true">' +
      '<path fill="currentColor" d="M12 2.25c.69 0 1.25.56 1.25 1.25v10.23l3.16-3.16a1.25 1.25 0 0 1 1.77 1.77l-5.29 5.3a1.25 1.25 0 0 1-1.78 0l-5.29-5.3a1.25 1.25 0 0 1 1.77-1.77l3.16 3.16V3.5c0-.69.56-1.25 1.25-1.25Z"/>' +
      '<path fill="currentColor" d="M3.6 19.35h16.8a1.2 1.2 0 0 1 0 2.4H3.6a1.2 1.2 0 0 1 0-2.4Z"/></svg>' +
      '</div></div>';
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (btn.getAttribute('aria-busy') === 'true') return;
      if (info.chat) {
        if (!e.isTrusted) return;
        if (e.altKey || !settings.clickDownloadsImmediately) openQualityMenu(btn, info);
        else saveChat(info);
        return;
      }
      if (btn.dataset.xvdState === 'failed' && !e.altKey) requestDownload(info);
      else if (e.altKey || !settings.clickDownloadsImmediately) openQualityMenu(btn, info);
      else requestDownload(info);
    });
    // Right-click opens the picker instead of the browser's own menu. The
    // keyboard context-menu key fires this same event with no useful
    // coordinates, so fall back to anchoring on the button in that case.
    btn.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const point = e.clientX || e.clientY ? { x: e.clientX, y: e.clientY } : null;
      openQualityMenu(btn, info, point, !info.img && !info.chat);
    });
    return btn;
  }

  // pbs.twimg.com/media/... = attached photos; .../card_img/... = the image on
  // a link-preview card. Both are downloadable; profile_images / emoji are not.
  const MEDIA_URL_RE = /pbs\.twimg\.com\/(media|card_img)\//;

  // Collect both media types, including when X mounts the video after photos.
  function articleMedia(article, id = statusInfoFromArticle(article)?.tweetId) {
    const hasVideo = !!article.querySelector(
      '[data-testid="videoPlayer"], [data-testid="videoComponent"], video, [data-testid="playButton"]',
    );
    const links = id && article.querySelectorAll('a[href*="/status/' + id + '/photo/"]');
    if (links?.length) {
      const photos = overlays.galleryPhotos(links, photosByTweet.get(id)?.images);
      const kind = mediaKind(hasVideo, photos.images);
      return kind ? { kind, hasVideo, ...photos } : null;
    }
    const imgs = [];
    for (const img of article.querySelectorAll(
      '[data-testid="tweetPhoto"] img, a[href*="/photo/"] img, [data-testid^="card."] img',
    )) {
      // Video posters can use photo URLs and tweetPhoto wrappers too.
      if (img.closest('[data-testid="videoPlayer"], [data-testid="videoComponent"], video')) continue;
      const src = img.currentSrc || img.src || '';
      if (MEDIA_URL_RE.test(src) && !imgs.includes(src)) imgs.push(src);
    }
    const kind = mediaKind(hasVideo, imgs);
    return kind ? { kind, hasVideo, images: imgs } : null;
  }

  function tweetText(article) {
    const el = article.querySelector('[data-testid="tweetText"]');
    return el ? el.textContent.trim() : '';
  }

  const positionedParents = new WeakMap();
  function removeSlot(slot) {
    if (!slot) return;
    const row = slot.parentElement;
    slot.remove();
    if (!row?.hasAttribute('data-goodexts-photo-actions') || row.childElementCount) return;
    const parent = row.parentElement;
    row.remove();
    if (positionedParents.has(parent) && parent.style.position === 'relative') {
      parent.style.position = positionedParents.get(parent);
      positionedParents.delete(parent);
    }
  }

  function photoActions(parent) {
    let row = parent.querySelector(':scope > [data-goodexts-photo-actions]');
    if (!row) {
      if (getComputedStyle(parent).position === 'static') {
        positionedParents.set(parent, parent.style.position);
        parent.style.position = 'relative';
      }
      row = document.createElement('div');
      row.dataset.goodextsPhotoActions = '';
      row.style.cssText = 'position:absolute;top:6px;right:6px;z-index:3;display:flex;flex-direction:row-reverse;direction:ltr;align-items:center;gap:6px';
      parent.appendChild(row);
    }
    return row;
  }

  function detailPhotoHost(article) {
    const id = location.pathname.match(/^\/[^/]+\/status\/(\d+)\/?$/)?.[1];
    if (!id || !article.querySelector('a[href$="/status/' + id + '"] time')) return null;
    const prefix = 'a[href$="/status/' + id + '/photo/';
    const first = article.querySelector(prefix + '1"]');
    const carousel = first?.closest('[data-testid="ScrollSnap-SwipeableList"]');
    // Keep the post action fixed while the thumbnails scroll underneath it.
    const link = article.querySelector(prefix + '2"]') || first;
    return link && photoActions(carousel || link.parentElement);
  }

  function decorate(article) {
    if (!settings.showTimelineButton || !mediaKind) return;
    const info = statusInfoFromArticle(article);
    let existing = article.querySelector(':scope .xvd-btn[data-post]');
    if (existing && existing.dataset.post !== info?.tweetId) {
      removeSlot(existing.closest('.xvd-slot'));
      existing = null;
    }
    if (!info) return;
    const media = articleMedia(article, info.tweetId);
    const host = media?.kind === 'image' && detailPhotoHost(article);
    if (!media) {
      if (existing) removeSlot(existing.closest('.xvd-slot'));
      return;
    }
    if (existing) {
      updateButton(existing, media);
      paint(existing, publicItems(info, media).map(item => item.key));
      const slot = existing.closest('.xvd-slot');
      if (slot && host && slot.parentElement !== host) {
        slot.classList.add('xvd-photo-action');
        host.appendChild(slot);
      } else if (slot && !host && slot.classList.contains('xvd-photo-action')) {
        const bar = article.querySelector('[role="group"]');
        if (bar) {
          const row = slot.parentElement;
          slot.classList.remove('xvd-photo-action');
          bar.appendChild(slot);
          if (!row.childElementCount) row.remove();
        }
      }
      return;
    }

    info.text = tweetText(article);
    info.article = article; // re-scanned at click time for freshly-loaded images
    const group = host || article.querySelector('[role="group"]');
    if (!group) return;
    // X wraps each action button in a flex-row layout div; match that so the
    // button sits in the bar the same way its neighbours do.
    const slot = document.createElement('div');
    slot.className = host ? 'xvd-slot xvd-photo-action' : 'xvd-slot';
    const button = makeButton(info);
    button.dataset.post = info.tweetId;
    slot.dataset.goodextsDownload = '';
    slot.appendChild(button);
    paint(button, publicItems(info, media).map(item => item.key));
    group.appendChild(slot);
  }

  const mounted = new Map();
  const privateKeys = new WeakMap();
  const observed = new WeakSet();
  const observeMedia = { childList: true, subtree: true, attributes: true,
    attributeFilter: ['src', 'srcset', 'controlslist', 'hidden', 'aria-hidden', 'data-view-once',
      'data-disappearing', 'data-downloadable', 'data-protected', 'data-ephemeral'] };

  function visibleMedia(el) {
    if (!el.isConnected || !el.checkVisibility({ checkOpacity: true })) return false;
    const r = el.getBoundingClientRect();
    return r.width >= 60 && r.height >= 48 && r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth;
  }

  async function saveChat(info) {
    const { element, source, key } = info;
    const valid = () => mounted.get(element)?.info === info && visibleMedia(element) &&
      overlays.chatSource(element)?.url === source.url;
    if (!valid()) return;
    const ext = source.blob ? await overlays.localBlobExtension(source).catch(() => null) : source.ext;
    if (!ext) return toast(t('optionsStateInterrupted'), 'error');
    await downloads.run([{
      valid, key, message: { type: 'xvd:chat-save', url: source.url, ext },
      saveBlob() {
        const link = document.createElement('a');
        link.href = source.url;
        link.download = 'X-media-' + Date.now() + '.' + ext;
        link.click();
      },
    }]);
  }

  function scanOverlays() {
    const keep = new Set();
    function mount(element, info) {
      const parent = (!info.chat && element.closest('[data-testid="swipe-to-dismiss"]')) || overlays.mediaParent(element);
      if (!parent) return;
      const old = mounted.get(element);
      const src = info.chat ? info.source.url : info.images[0];
      if (old && (old.src !== src || old.info.chat !== info.chat || old.info.imageIndex !== info.imageIndex ||
          old.slot.parentElement?.parentElement !== parent)) {
        removeSlot(old.slot);
        mounted.delete(element);
      }
      if (!mounted.has(element)) {
        const row = photoActions(parent);
        // X reserves the top-right corner for its post-details toggle.
        if (parent.matches('[data-testid="swipe-to-dismiss"]')) {
          row.style.right = '58px';
          row.style.top = '14px';
        }
        if (row.querySelector('[data-goodexts-download]')) return;
        const slot = document.createElement('div');
        slot.className = 'xvd-slot xvd-photo-action';
        slot.dataset.goodextsDownload = '';
        if (info.chat) {
          if (privateKeys.get(element)?.src !== src) privateKeys.set(element, { src, key: 'chat:' + crypto.randomUUID() });
          info.key = privateKeys.get(element).key;
        }
        const button = makeButton(info);
        slot.appendChild(button);
        row.appendChild(slot);
        mounted.set(element, { slot, button, info, src });
      }
      keep.add(element);
      const entry = mounted.get(element);
      paint(entry.button, info.chat ? [entry.info.key] : publicItems(info, info).map(i => i.key));
    }
    const chat = chatPage();
    const viewer = !chat && overlays.currentPhoto();
    if (settings.showTimelineButton) {
      if (viewer) mount(viewer.img, viewer);
      const roots = [document];
      for (const host of document.querySelectorAll('[data-testid="xchatEmbedRoute"]')) {
        const root = host.shadowRoot;
        if (!root) continue;
        if (!observed.has(root)) {
          observed.add(root);
          const style = document.createElement('link');
          style.rel = 'stylesheet';
          style.href = chrome.runtime.getURL('src/content.css');
          root.appendChild(style);
          mo.observe(root, observeMedia);
          root.addEventListener('scroll', scheduleScan, true);
          root.addEventListener('load', scheduleScan, true);
        }
        roots.push(root);
      }
      for (const root of roots) {
        for (const element of overlays.chatCandidates(root, chat || root !== document)) {
          if (!visibleMedia(element)) continue;
          const source = overlays.chatSource(element);
          if (source) mount(element, { element, source, chat: true, kind: source.video ? 'video' : 'image' });
        }
      }
    }
    for (const [el, entry] of mounted) {
      if (keep.has(el)) continue;
      removeSlot(entry.slot);
      mounted.delete(el);
    }
    syncZoom(viewer);
  }

  function scan() {
    if (!contextValid()) return;
    if (!downloads) return;
    if (!chatPage()) {
      loadDownloaded();
      document.querySelectorAll('article').forEach(article => {
        if (!article.closest(overlays.chatScope + ',[data-testid="xchatEmbedRoute"]')) decorate(article);
      });
    }
    scanOverlays();
    checkFirstPhoto?.();
  }

  // Only the newly created install tab may claim the tour. Never target a reply.
  let checkFirstPhoto;
  const examplePath = '/NASAWebb/status/2134003374672560427';
  if (location.pathname === examplePath) {
    chrome.runtime.sendMessage({ type: 'xvd:first-photo' }).then((welcome) => {
      if (welcome && location.pathname === examplePath) waitForFirstPhoto(welcome);
    }).catch(() => {});
  }

  function waitForFirstPhoto(welcome) {
    const controller = new AbortController();
    const { signal } = controller;
    const timeout = setTimeout(() => finish(true), 20000);
    function finish(fallback = false) {
      controller.abort();
      clearTimeout(timeout);
      checkFirstPhoto = null;
      if (fallback && location.pathname === examplePath && contextValid()) location.replace(welcome);
    }
    window.addEventListener('pagehide', () => finish(), { signal });
    document.addEventListener('keydown', e => {
      if (e.key === 'Escape') finish();
    }, { signal, capture: true });
    checkFirstPhoto = () => {
      if (location.pathname !== examplePath) return finish();
      if (!document.querySelector('[data-testid="SideNav_AccountSwitcher_Button"], [data-testid="AppTabBar_Home_Link"], [data-testid="AppTabBar_Profile_Link"]')) {
        if (document.querySelector('[data-testid="loginButton"], [data-testid="login"]')) finish(true);
        return;
      }
      const article = document.querySelector('article a[href="' + examplePath + '"] time')?.closest('article');
      const btn = article?.querySelector('.xvd-btn[data-xvd-kind="image"]');
      const photo = article?.querySelector('[data-testid="tweetPhoto"] img');
      if (!btn || !photoAnchor(btn)?.offsetWidth || !photo?.naturalWidth) return;
      finish();
      showFirstPhotoTip(btn);
    };
    document.addEventListener('load', scheduleScan, { capture: true, signal });
    scheduleScan();
  }

  function photoAnchor(btn) {
    if (btn.offsetWidth) return btn;
    return btn.closest('[data-goodexts-actions]')?.parentElement.querySelector('[data-goodexts-trigger]');
  }

  function showFirstPhotoTip(btn) {
    const tip = document.createElement('div');
    tip.className = 'xvd-first-photo';
    tip.id = 'xvd-first-photo';
    tip.setAttribute('role', 'status');
    tip.dir = 'auto';
    const copy = document.createElement('span');
    const close = document.createElement('span');
    close.setAttribute('role', 'button');
    close.tabIndex = 0;
    close.title = t('toastClose');
    close.setAttribute('aria-label', close.title);
    close.innerHTML = '<svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>';
    const arrow = document.createElement('span');
    arrow.className = 'xvd-first-arrow';
    arrow.setAttribute('aria-hidden', 'true');
    arrow.innerHTML = '<svg width="40" height="40" viewBox="0 0 40 40" fill="none" stroke-linecap="round" stroke-linejoin="round">' +
      '<path stroke="white" stroke-width="7"/><path stroke="#075fa7" stroke-width="3.5"/></svg>';
    // Draw in a downward coordinate system. CSS rotates it for the side menus.
    // Start under the bubble so the white outline never cuts across its edge.
    function pointFromEdge(offset, length, direction = 1) {
      tip.style.setProperty('--arrow', offset + 'px');
      const middle = length / 2;
      const root = Math.abs(offset - middle) <= 32 ? middle : offset < middle ? 6 : length - 6;
      const dx = Math.max(-36, Math.min(36, root - offset)) * direction;
      const shaft = Math.abs(dx) < 2 ? 'M20 -4V35'
        : `M${20 + dx} -4 C${20 + dx} 16 20 11 20 35`;
      for (const line of arrow.querySelectorAll('path')) {
        line.setAttribute('d', shaft + ' M11 26L20 35L29 26');
      }
    }
    tip.append(copy, close, arrow);
    document.body.append(tip);
    let anchor;
    const controller = new AbortController();
    const { signal } = controller;
    let frame;
    const timer = setInterval(queuePosition, 300);
    function queuePosition() {
      if (!frame) frame = requestAnimationFrame(place);
    }
    window.addEventListener('scroll', queuePosition, { capture: true, passive: true, signal });
    window.addEventListener('resize', queuePosition, { signal });
    document.addEventListener('toggle', queuePosition, { capture: true, signal });
    function dismiss() {
      controller.abort();
      clearInterval(timer);
      cancelAnimationFrame(frame);
      tip.remove();
      unmark();
    }
    function unmark() {
      anchor?.classList.remove('xvd-first-target');
      if (anchor?.getAttribute('aria-describedby') === tip.id) anchor.removeAttribute('aria-describedby');
    }
    close.onclick = dismiss;
    close.onkeydown = e => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        dismiss();
        anchor.focus({ preventScroll: true });
      }
    };
    for (const type of ['click', 'contextmenu']) btn.addEventListener(type, dismiss, { signal, capture: true });
    window.addEventListener('keydown', e => {
      if (e.key === 'Escape') dismiss();
    }, { signal, capture: true });
    window.addEventListener('pagehide', dismiss, { signal });
    const end = Date.now() + 60000;
    const first = photoAnchor(btn);
    const initial = first.getBoundingClientRect();
    if (initial.top < 90 || initial.bottom > innerHeight - 90) first.scrollIntoView({ block: 'center', behavior: 'instant' });
    let previous = '';
    function place() {
      frame = 0;
      if (!btn.isConnected || location.pathname !== examplePath || !contextValid() || Date.now() > end) return dismiss();
      const next = photoAnchor(btn);
      if (!next) return dismiss();
      if (anchor !== next) {
        unmark();
        anchor = next;
        anchor.setAttribute('aria-describedby', tip.id);
        anchor.classList.add('xvd-first-target');
        copy.textContent = anchor === btn ? t('firstPhotoHint') : t('firstPhotoMenu');
      }
      const r = anchor.getBoundingClientRect();
      if (!r.width || r.bottom < 0 || r.top > innerHeight) return dismiss();
      // The shared GoodExts menu opens vertically in the browser's top layer.
      // Point from its side so the other actions never obscure the hint.
      const menu = anchor.closest('[data-goodexts-actions]');
      if (menu) {
        const box = menu.getBoundingClientRect();
        const onLeft = box.left >= innerWidth - box.right;
        const available = (onLeft ? box.left : innerWidth - box.right) - 52;
        const key = [available, r.top, r.left, innerWidth, onLeft].join(',');
        if (key !== previous) {
          previous = key;
          tip.dataset.side = onLeft ? 'left' : 'right';
          tip.classList.remove('xvd-first-below');
          tip.style.maxWidth = Math.min(300, available) + 'px';
          tip.style.left = (onLeft ? box.left - 42 - tip.offsetWidth : box.right + 42) + 'px';
          const y = r.top + r.height / 2;
          const top = Math.max(6, Math.min(y - tip.offsetHeight / 2 - 18, innerHeight - tip.offsetHeight - 6));
          tip.style.top = top + 'px';
          pointFromEdge(y - top, tip.offsetHeight, onLeft ? -1 : 1);
        }
        return;
      }
      if (tip.dataset.side) {
        delete tip.dataset.side;
        tip.style.maxWidth = '';
        previous = '';
      }
      const center = r.left + r.width / 2;
      const preferred = anchor.closest('.xvd-photo-action')
        ? center - tip.offsetWidth - 22 : center - tip.offsetWidth / 2;
      const left = Math.max(10, Math.min(preferred, innerWidth - tip.offsetWidth - 10));
      const below = r.top < tip.offsetHeight + 110;
      const top = below ? r.bottom + 50 : r.top - tip.offsetHeight - 50;
      const key = [left, top, center, below].join(',');
      if (previous !== key) {
        previous = key;
        tip.style.left = left + 'px';
        tip.style.top = top + 'px';
        pointFromEdge(center - left, tip.offsetWidth);
        tip.classList.toggle('xvd-first-below', below);
      }
    }
    place();
  }

  function updateButton(btn, media) {
    if (!media || btn.dataset.xvdKind === media.kind) return;
    btn.dataset.xvdKind = media.kind;
    delete btn.dataset.xvdState;
    const isImage = media.kind === 'image';
    btn.title = media.kind === 'mixed' ? t('tipDownloadMixed')
      : isImage ? t('tipDownloadImage') : t('tipDownloadVideo');
    const label = media.kind === 'mixed' ? t('ariaDownloadMixed')
      : isImage ? t('menuDownloadImage') : t('menuDownloadVideo');
    btn.dataset.label = label;
    btn.dataset.tip = btn.title;
    btn.setAttribute('aria-label', label);
  }

  function refreshButtons() {
    scheduleScan();
  }

  function scheduleScan() {
    if (!contextValid()) return;
    if (scanTimer) return;
    scanTimer = requestAnimationFrame(() => {
      scanTimer = 0;
      try {
        scan();
      } catch (_) {
        /* ignore */
      }
    });
  }

  mo = new MutationObserver(scheduleScan);
  function startObserver() {
    if (!contextValid()) return;
    if (!document.body) return void requestAnimationFrame(startObserver);
    watchOwner();
    mo.observe(document.body, observeMedia);
    window.addEventListener('popstate', scheduleScan);
    window.addEventListener('resize', scheduleScan);
    window.addEventListener('scroll', () => {
      if (chatPage() || mounted.size || location.pathname.includes('/photo/')) scheduleScan();
    }, true);
    document.addEventListener('load', scheduleScan, true);
    document.addEventListener('loadedmetadata', scheduleScan, true);
    document.addEventListener('transitionend', () => {
      if (location.pathname.includes('/photo/')) scheduleScan();
    }, true);
    document.addEventListener('pointerover', e => {
      if (e.target.matches?.('[data-testid="xchatEmbedRoute"]') && !observed.has(e.target.shadowRoot)) scheduleScan();
    }, true);
    scheduleScan();
  }
  startObserver();

  // --- popup / background queries ----------------------------------------
  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!contextValid() || !msg) return;
    if (msg.type === 'xvd:download-done') {
      downloads?.finish(msg);
      return;
    }
    if (chatPage() && ['xvd:page-context', 'xvd:batch-start'].includes(msg.type)) {
      sendResponse({ current: null, captured: [], ok: false });
      return;
    }
    if (msg.type === 'xvd:batch-start') {
      // Registered now, not after the import. return true holds the channel
      // open so a popup click during that fetch still gets start()'s answer.
      batchReady.then(
        (api) => sendResponse(api.start()),
        (err) => sendResponse({ ok: false, error: String((err && err.message) || err) }),
      );
      return true;
    }
    if (msg.type === 'xvd:page-context') {
      const p = window.location.pathname.match(/^\/([^/]+)\/status\/(\d+)/);
      let current = p ? { screenName: p[1], tweetId: p[2] } : null;
      if (!current) {
        const art = document.querySelector('article');
        if (art) current = statusInfoFromArticle(art);
      }
      const rec = current && mediaByTweet.get(current.tweetId);
      sendResponse({
        current,
        record: rec || null,
        captured: [...mediaByTweet.values()].slice(-20),
      });
      return true;
    }
    if (msg.type === 'xvd:toast') {
      toast(msg.text, msg.kind);
    }
    if (msg.type === 'xvd:drive-queued-toast') {
      document.querySelectorAll('.xvd-toast').forEach((el) => el.remove());
      toast(
        t('toastDriveQueued', msg.count || 1),
        'ok',
        undefined,
        {
          closable: true,
          waitFocus: true,
          onOpen: () => chrome.runtime.sendMessage({ type: 'xvd:open-uploads', tweetId: msg.tweetId || '' }),
        },
      );
    }
  });
})();
