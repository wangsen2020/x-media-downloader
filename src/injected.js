// Runs in the PAGE context (not the content-script sandbox).
// Hooks fetch + XHR so we can read X's own API responses and harvest any
// video_info.variants they contain. Nothing is sent anywhere except a
// window.postMessage back to our content script.
(function () {
  'use strict';
  if (window.__xvdInjected) return;
  window.__xvdInjected = true;

  const TAG = 'xvd';
  function privateRequest(url) {
    return /^\/(?:i\/chat|messages|chat)(?:\/|$)/i.test(window.location.pathname) ||
      /\/(?:dm(?:s|_events)?|messages|chat|xchat)(?:[/?_.]|$)|\/graphql\/[^/]+\/\w*(?:Dm|Chat|DirectMessage|EncryptedConversation)/i.test(url);
  }
  const API_HINT = /\/(graphql|2\/timeline|1\.1\/(statuses|guide|search)|i\/api)\//i;

  function post(records) {
    if (!records || !records.length) return;
    try {
      window.postMessage({ __src: TAG, kind: 'media', records }, window.location.origin);
    } catch (_) {
      /* ignore */
    }
  }

  // Mirrored from src/lib/batch.js; parity is checked in batch.test.js.
  function isMediaTimelineOperation(url) {
    try {
      const path = new URL(url, 'https://x.com').pathname;
      const match = /^\/i\/api\/graphql\/[^/]+\/([^/]+)\/?$/.exec(path);
      if (!match) return false;
      const operation = match[1];
      return operation.endsWith('Timeline') ||
        (operation.startsWith('User') && /Tweets|Media/.test(operation));
    } catch (_) {
      return false;
    }
  }

  function postRateLimit() {
    try {
      window.postMessage({ __src: TAG, kind: 'ratelimit' }, window.location.origin);
    } catch (_) {
      /* ignore */
    }
  }

  // Same decision as isRateLimited() in src/lib/batch.js. This file runs in the
  // page world, which cannot import an extension module.
  function isRateLimited(status, body) {
    if (Number(status) === 429) return true;
    const errors = body && body.errors;
    return Array.isArray(errors) && errors.some((e) => e && e.code === 88);
  }

  function rememberPhoto(photos, curId, curScreen, curText, curCreated, media) {
    const id =
      curId ||
      media.source_status_id_str ||
      (media.expanded_url && (media.expanded_url.match(/status\/(\d+)/) || [])[1]);
    if (!id || !media.media_url_https) return;
    const tweetId = String(id);
    let rec = photos.get(tweetId);
    if (!rec) {
      rec = {
        tweetId,
        screenName: curScreen || 'unknown',
        type: 'photo',
        images: [],
        text: (curText || '').trim(),
        postDate: curCreated || 0,
        capturedAt: Date.now(),
        source: 'api',
      };
      photos.set(tweetId, rec);
    }
    if (curScreen && rec.screenName === 'unknown') rec.screenName = curScreen;
    if (!rec.text && curText) rec.text = String(curText).trim();
    if (!rec.postDate && curCreated) rec.postDate = curCreated;
    if (!rec.images.includes(media.media_url_https)) rec.images.push(media.media_url_https);
  }

  function heightFromUrl(url = '') {
    const m = url.match(/\/(\d+)x(\d+)\//);
    return m ? Number(m[2]) : 0;
  }

  function variantsOf(videoInfo) {
    return (videoInfo.variants || [])
      .filter((v) => v && v.url && v.content_type === 'video/mp4')
      .map((v) => ({ url: v.url, bitrate: Number(v.bitrate) || 0, height: heightFromUrl(v.url) }))
      .sort((a, b) => b.bitrate - a.bitrate || b.height - a.height);
  }

  // Walk an arbitrary JSON tree, collecting tweet-like nodes that carry media.
  function scan(root) {
    const out = [];
    const seenTweets = new Set();
    const photos = new Map();
    const stack = [{ node: root, tweetId: null, screen: null, text: null, created: 0 }];
    let budget = 60000;

    while (stack.length && budget-- > 0) {
      const { node, tweetId, screen, text, created } = stack.pop();
      if (!node || typeof node !== 'object') continue;

      let curId = tweetId;
      let curScreen = screen;
      let curText = text;
      let curCreated = created;

      // Recognise a legacy tweet object.
      const legacy = node.legacy && typeof node.legacy === 'object' ? node.legacy : node;
      if (legacy) {
        if (legacy.id_str && /^\d+$/.test(legacy.id_str)) curId = legacy.id_str;
        else if (legacy.conversation_id_str) curId = curId || legacy.conversation_id_str;
        if (typeof legacy.full_text === 'string') curText = legacy.full_text;
        if (typeof legacy.created_at === 'string') {
          const t = Date.parse(legacy.created_at);
          if (t) curCreated = t;
        }
      }
      if (node.rest_id && /^\d+$/.test(node.rest_id)) curId = node.rest_id || curId;

      // X moved screen_name from user.legacy to user.core; accept either.
      const user =
        (node.core && node.core.user_results && node.core.user_results.result) ||
        (node.user_results && node.user_results.result) ||
        node.user;
      const screenName =
        user && ((user.core && user.core.screen_name) || (user.legacy && user.legacy.screen_name));
      if (screenName) curScreen = screenName;

      // Media containers.
      const mediaLists = [];
      if (legacy && legacy.extended_entities && Array.isArray(legacy.extended_entities.media))
        mediaLists.push(legacy.extended_entities.media);
      if (legacy && legacy.entities && Array.isArray(legacy.entities.media))
        mediaLists.push(legacy.entities.media);
      const ucRaw =
        (node.key === 'unified_card' && node.value && typeof node.value.string_value === 'string' && node.value.string_value) ||
        (node.unified_card && typeof node.unified_card.string_value === 'string' && node.unified_card.string_value);
      if (ucRaw) {
        try {
          const uc = JSON.parse(ucRaw);
          if (uc && uc.media_entities && typeof uc.media_entities === 'object') {
            mediaLists.push(Object.values(uc.media_entities));
          }
        } catch (_) {}
      }

      for (const list of mediaLists) {
        for (const media of list) {
          if (!media) continue;
          // Photos stay out of the video records below. A post can carry both,
          // and the content script keeps them in separate maps.
          if (media.type === 'photo' && media.media_url_https) {
            rememberPhoto(photos, curId, curScreen, curText, curCreated, media);
          }
          if (!media.video_info || !media.video_info.variants) continue;
          const variants = variantsOf(media.video_info);
          if (!variants.length) continue;
          // File the record under the post that shows the video (curId) - that is
          // the id the button asks for. A post re-using someone else's video
          // carries source_status_id_str pointing at the original; keying on that
          // made the button miss and fall through to the public API.
          const id =
            curId ||
            media.source_status_id_str ||
            (media.expanded_url && (media.expanded_url.match(/status\/(\d+)/) || [])[1]);
          if (!id) continue;
          const dedupe = id + ':' + variants[0].url;
          if (seenTweets.has(dedupe)) continue;
          seenTweets.add(dedupe);
          out.push({
            tweetId: String(id),
            screenName: curScreen || 'unknown',
            type: media.type === 'animated_gif' ? 'gif' : 'video',
            poster: media.media_url_https || '',
            text: (curText || '').trim(),
            postDate: curCreated || 0,
            durationMs: media.video_info.duration_millis || 0,
            variants,
            capturedAt: Date.now(),
            source: 'api',
          });
        }
      }

      for (const k in node) {
        const v = node[k];
        if (v && typeof v === 'object') {
          stack.push({
            node: v,
            tweetId: curId,
            screen: curScreen,
            text: curText,
            created: curCreated,
          });
        }
      }
    }
    for (const rec of photos.values()) out.push(rec);
    return out;
  }

  function handleText(url, text, status) {
    if (privateRequest(url)) return;
    const graphql = isMediaTimelineOperation(url);
    // 429 is decisive even when the body is empty or not JSON.
    if (graphql && status === 429) postRateLimit();
    if (!text) return;
    const hasMedia = text.indexOf('video_info') !== -1 || text.indexOf('media_url_https') !== -1;
    const maybeLimit = graphql && status !== 429 && /"code"\s*:\s*88\b/.test(text);
    if (!hasMedia && !maybeLimit) return;
    if (!API_HINT.test(url) && text.indexOf('video_info') === -1 && text.indexOf('media_url_https') === -1) return;
    let json;
    try {
      json = JSON.parse(text);
    } catch (_) {
      return;
    }
    if (maybeLimit && isRateLimited(0, json)) postRateLimit();
    if (!hasMedia) return;
    try {
      post(scan(json));
    } catch (_) {
      /* ignore */
    }
  }

  // --- fetch ---------------------------------------------------------------
  const origFetch = window.fetch;
  window.fetch = function (...args) {
    if (privateRequest(args[0]?.url || args[0])) return origFetch.apply(this, args);
    return origFetch.apply(this, args).then((res) => {
      try {
        const url = (res && res.url) || (typeof args[0] === 'string' ? args[0] : (args[0] && args[0].url)) || '';
        if (!privateRequest(url) && res && res.clone && (API_HINT.test(url) || url.indexOf('graphql') !== -1)) {
          const status = res.status;
          res
            .clone()
            .text()
            .then((t) => handleText(url, t, status))
            .catch(() => {});
        }
      } catch (_) {
        /* ignore */
      }
      return res;
    });
  };

  // --- XHR ---------------------------------------------------------------
  const origOpen = XMLHttpRequest.prototype.open;
  const origSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (method, url) {
    this.__xvdUrl = url;
    return origOpen.apply(this, arguments);
  };
  XMLHttpRequest.prototype.send = function () {
    if (privateRequest(this.__xvdUrl)) return origSend.apply(this, arguments);
    this.addEventListener('load', () => {
      try {
        const url = this.__xvdUrl || this.responseURL || '';
        if (privateRequest(url)) return;
        const status = this.status;
        const type = this.responseType;
        if (type === '' || type === 'text') handleText(url, this.responseText, status);
        else if (type === 'json' && this.response) handleText(url, JSON.stringify(this.response), status);
      } catch (_) {
        /* ignore */
      }
    });
    return origSend.apply(this, arguments);
  };
})();
