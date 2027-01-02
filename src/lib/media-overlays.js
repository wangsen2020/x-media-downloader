import { mediaKeyFromUrl } from './media.js';

const protectedMedia = [
  '[data-view-once]:not([data-view-once="false"])', '[data-disappearing]:not([data-disappearing="false"])',
  '[data-downloadable="false"]', '[data-protected]:not([data-protected="false"])',
  '[data-ephemeral]:not([data-ephemeral="false"])',
  '[data-testid*="view-once" i]', '[data-testid*="viewOnce" i]', '[data-testid*="disappearing" i]',
  '[data-testid*="ephemeral" i]', '[data-testid*="protected" i]',
  '[controlslist~="nodownload" i]', '[aria-hidden="true"]', '[hidden]',
  '[data-testid*="avatar" i]', '[data-testid*="composer" i]', '[contenteditable="true"]',
].join(',');

export function chatSource(media) {
  if (media.closest(protectedMedia) || media.getRootNode()?.host?.closest(protectedMedia) ||
      media.mediaKeys || media.srcObject || media.error) return null;
  const video = media.tagName === 'VIDEO';
  if (!video && media.complete && !media.naturalWidth) return null;
  const src = media.currentSrc || media.src;
  return chatFile(src, video, location.origin);
}

export function chatFile(src, video, origin) {
  if (!src) return null;
  let url;
  try { url = new URL(src); } catch { return null; }
  if (url.protocol === 'blob:') {
    return url.origin === origin ? { url: src, video, blob: true } : null;
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return null;
  const host = url.hostname;
  const path = url.pathname;
  const attachment = ['ton.twitter.com', 'ton.x.com'].includes(host) && /^\/1\.1\/ton\/data\/dm\//.test(path);
  if (!attachment && !(video ? host === 'video.twimg.com'
    : host === 'pbs.twimg.com' && /^\/(?:media|dm_img|dm_gif)\//.test(path))) return null;
  const ext = (path.match(/\.(\w+)$/)?.[1] || url.searchParams.get('format') || '').toLowerCase();
  if (video ? !/^(mp4|webm)$/.test(ext) : !/^(jpe?g|png|webp|gif|avif)$/.test(ext)) return null;
  return { url: src, ext: ext === 'jpeg' ? 'jpg' : ext, video };
}

export function mediaParent(media) {
  let parent = media.closest('a[href*="/photo/"]')?.parentElement ||
    media.closest('[data-testid="tweetPhoto"]') || media.parentElement;
  if (parent?.matches('a,button')) parent = parent.parentElement;
  return parent;
}

// A chat is only identified by its surface. Never inspect message text or send
// a URL through the tweet resolver, even when a DM contains a public post.
export const chatScope = '[data-testid^="message-"],[data-testid="messageEntry"],[data-testid="DMConversation"],[data-testid="dmAttachment"],[data-message-id]';
export function chatCandidates(root, chatPage) {
  const viewer = '[role="dialog"],[data-testid="media-viewer"]';
  const containers = chatPage ? chatScope + ',' + viewer : chatScope;
  if (!root.querySelector(containers)) return [];
  return root.querySelectorAll(`:is(${containers}) :is(img,video)`);
}

// A native X photo can be a transparent IMG over a CSS background. Only
// consider the image's own container, never a nearby post or a video poster.
export function publicPhotoURL(value) {
  if (typeof value !== 'string' || !/^https:\/\/pbs\.twimg\.com\/media\/[\w-]+(?:\.(?:jpe?g|png|webp|gif|avif))?(?::\w+)?(?:\?[^\s"']*)?$/i.test(value)) return null;
  const format = new URL(value).searchParams.get('format');
  return !format || /^(?:jpe?g|png|webp|gif|avif)$/i.test(format) ? value : null;
}

const excludedPost = '[data-testid="quoteTweet"],[data-testid="quotedTweet"],[data-quoted-tweet],[class~="group/quote"],[class~="group/quoted-tweet"]';

export function ownsMedia(article, node) {
  return node.closest('article') === article && !node.closest(excludedPost);
}

export function postImage(article, img) {
  if (!ownsMedia(article, img) || img.closest(protectedMedia) ||
      img.closest('video,[data-testid="videoPlayer"],[data-testid="videoComponent"],[data-testid="playButton"],[class~="group/video"]')) return null;
  const src = img.currentSrc || img.src;
  const standard = img.closest('[data-testid="tweetPhoto"],a[href*="/photo/"],[data-testid^="card."]');
  if (standard && /^https:\/\/pbs\.twimg\.com\/card_img\//i.test(src)) return src;
  if (!standard && !img.closest('[class~="group/article-card"]')) {
    const link = img.closest('a[href]');
    if (!link || !/^https?:$/.test(link.protocol) || /(^|\.)(x|twitter)\.com$/i.test(link.hostname) ||
        !img.closest('.x-image-shimmer') || link.querySelector('video,[data-testid="playButton"]')) return null;
  }
  return publicPhotoURL(src);
}

function backgroundPhoto(container) {
  if (!container) return null;
  const bg = container.querySelector('[style*="background-image"]')?.style.backgroundImage || container.style.backgroundImage;
  return publicPhotoURL(bg?.match(/^url\(["']?([^"')]+)["']?\)$/)?.[1]);
}

export function photoSource(img, container) {
  return publicPhotoURL(img?.currentSrc) || publicPhotoURL(img?.src) ||
    img?.srcset?.split(',').map(s => publicPhotoURL(s.trim().split(/\s+/)[0])).find(Boolean) ||
    backgroundPhoto(container);
}

// Fill missing thumbnails from X's own captured record only when the known
// positions agree. Keep X's order even for a horizontally scrolled gallery.
export function galleryPhotos(links, captured = []) {
  const slots = new Map();
  for (const link of links) {
    const index = Number(link.pathname.match(/\/photo\/(\d+)\/?$/)?.[1]);
    if (!Number.isSafeInteger(index) || index < 1 || link.closest(protectedMedia) ||
        link.querySelector('video,[data-testid="videoPlayer"],[data-testid="videoComponent"]')) continue;
    const container = link.querySelector('[data-testid="tweetPhoto"]') || link;
    if (container.closest(protectedMedia)) continue;
    const source = photoSource(container.querySelector('img'), container);
    if (source || !slots.has(index)) slots.set(index, source);
  }
  // Only fill eligible photo links. Never reintroduce a protected or video
  // slot, even if a captured record also contains that position.
  const ordered = [...slots].sort(([a], [b]) => a - b);
  const fill = Array.isArray(captured) && ordered.some(([, url]) => !url) &&
    ordered.every(([i, url]) => {
      const source = publicPhotoURL(captured[i - 1]);
      return source && (!url || mediaKeyFromUrl(url) === mediaKeyFromUrl(source));
    });
  const images = [];
  const imageIndexes = [];
  for (const [i, url] of ordered) {
    if (!url && !fill) continue;
    images.push(url || captured[i - 1]);
    imageIndexes.push(i - 1);
  }
  return { images, imageIndexes, imageCount: ordered.at(-1)?.[0] || 0 };
}

export function photoFrame(img) {
  const legacy = img.closest('[data-testid="swipe-to-dismiss"]');
  if (legacy) return legacy;
  // Modern X transforms group/photo itself. Mount beside it in the slide's
  // sizing container, outside native zoom handlers and above the action bar.
  const group = img.closest('[class~="group/photo"]');
  if (!group?.closest('[role="dialog"]')) return null;
  const box = group.parentElement;
  const slide = box?.parentElement;
  return slide?.classList.contains('[container-type:size]') ? slide : box;
}

export function currentPhoto() {
  const match = location.pathname.match(/^\/([^/]+)\/status\/(\d+)\/photo\/([1-9]\d*)\/?$/);
  if (!match) return null;
  const [, screenName, tweetId, index] = match;
  const candidates = document.querySelectorAll(
    '[role="dialog"] img, [data-testid="swipe-to-dismiss"] img, [data-testid="photoViewer"] img',
  );
  let best = null;
  let area = 0;
  for (const img of candidates) {
    if (img.closest('article, video, [data-testid="videoPlayer"], [data-xvd-zoom], [data-xzoom-viewer],' + chatScope) ||
        img.closest(protectedMedia)) continue;
    const url = photoSource(img, img.parentElement);
    if (!url) continue;
    const r = img.getBoundingClientRect();
    const width = Math.min(r.right, innerWidth) - Math.max(0, r.left);
    const height = Math.min(r.bottom, innerHeight) - Math.max(0, r.top);
    if (width < 1 || height < 1 || width * height <= area) continue;
    const frame = photoFrame(img);
    const handledByZoom = document.documentElement.getAttribute('data-goodexts-xzoom-owner') === 'xzoom' &&
      frame?.querySelector(':scope > [data-xzoom-viewer]') && img.style.visibility === 'hidden';
    const nativeBackground = frame && getComputedStyle(img).opacity === '0' &&
      mediaKeyFromUrl(backgroundPhoto(img.parentElement)) === mediaKeyFromUrl(url);
    const visible = handledByZoom ? frame : nativeBackground ? img.parentElement : img;
    if (!visible.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue;
    const slide = frame?.closest('li');
    const slides = slide?.parentElement?.children;
    if (slides?.length > 1 && slides.length >= Number(index) && slides[Number(index) - 1] !== slide) continue;
    area = width * height;
    best = { img, frame, screenName, tweetId, kind: 'image', images: [url], imageIndex: Number(index) - 1,
      imageCount: Math.max(slides?.length || 1, Number(index)) };
  }
  return best;
}

// Fetch only an already rendered, same-origin object URL. A MediaSource
// stream cannot be opened as a file and is never reconstructed.
export async function localBlobExtension(source) {
  const res = await fetch(source.url);
  const type = res.headers.get('Content-Type')?.split(';')[0].toLowerCase();
  await res.body?.cancel();
  const ext = type?.split('/')[1];
  if (source.video ? !/^video\/(mp4|webm)$/.test(type) : !/^image\/(jpeg|png|gif|webp|avif)$/.test(type)) return null;
  return ext === 'jpeg' ? 'jpg' : ext;
}
