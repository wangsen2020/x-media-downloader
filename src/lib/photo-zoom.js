// Uses the same MIT-licensed Panzoom 4.6.2 as XZoom, scoped to a disposable
// layer. Never transform the native image or install document-level gestures.
import Panzoom from './panzoom.js';

export function originalPhoto(src) {
  try {
    const url = new URL(src);
    if (url.origin !== 'https://pbs.twimg.com' || url.username || url.password) return null;
    const match = url.pathname.match(/^\/media\/([\w-]+)(?:\.(jpe?g|png|webp|avif|gif))?(?::\w+)?$/i);
    if (!match) return null;
    const format = url.searchParams.get('format') || match[2];
    if (format && !/^(jpe?g|png|webp|avif|gif)$/i.test(format)) return null;
    const original = new URL('/media/' + match[1], url.origin);
    if (format) original.searchParams.set('format', format);
    original.searchParams.set('name', 'orig');
    return original.href;
  } catch { return null; }
}

export const fitScale = (w, h, width, height) => Math.min(1, Math.max(1, width - 20) / w, Math.max(1, height - 20) / h);

const paths = {
  out: 'M5 12h14', in: 'M5 12h14M12 5v14',
  fit: 'M8 3H3v5m13-5h5v5M3 16v5h5m13-5v5h-5',
  retry: 'M20 4v6h-6M20 10a8 8 0 1 0 0 5',
};

export function mountZoom(frame, img, src, t) {
  const original = originalPhoto(src);
  if (!original || frame.clientWidth < 180 || frame.clientHeight < 120) return;
  const controller = new AbortController();
  const { signal } = controller;
  const on = (el, type, fn, options) => el.addEventListener(type, fn, { ...options, signal });
  const root = document.createElement('div');
  root.dataset.xvdZoom = '';
  root.innerHTML = '<div class="xvd-zoom-stage" role="group" tabindex="0"><div class="xvd-zoom-surface"></div></div>' +
    '<div class="xvd-zoom-bar" role="group" dir="ltr"></div>';
  const stage = root.firstElementChild;
  const surface = stage.firstElementChild;
  const bar = root.lastElementChild;
  stage.setAttribute('aria-label', t('zoomViewer'));
  bar.setAttribute('aria-label', t('optionsPhotoZoom'));
  const originalPosition = frame.style.position;
  const positioned = getComputedStyle(frame).position === 'static';
  if (positioned) frame.style.position = 'relative';
  frame.appendChild(root);

  const output = document.createElement('output');
  output.setAttribute('aria-live', 'off');
  function button(action, text, run) {
    const b = document.createElement('button');
    b.type = 'button';
    b.dataset.xvdZoomAction = action;
    b.setAttribute('aria-label', text);
    if (paths[action]) {
      b.innerHTML = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="' + paths[action] + '"/></svg>';
    } else b.textContent = '1:1';
    on(b, 'click', run);
    return b;
  }
  // X sometimes queues an entire 4096px carousel before the current slide.
  // Do not make the original request wait behind a stalled native preview.
  let width = img.naturalWidth || img.clientWidth || frame.clientWidth;
  let height = img.naturalHeight || img.clientHeight || frame.clientHeight;
  const minimum = () => fitScale(width, height, stage.clientWidth, stage.clientHeight);
  let fit = minimum();
  const pan = Panzoom(surface, {
    canvas: true, cursor: 'grab', noBind: true, minScale: fit, startScale: fit,
    maxScale: 8, panOnlyWhenZoomed: true, step: .25, animate: false,
  });
  const reset = () => pan.reset({ animate: false });
  function actualSize() {
    pan.zoom(1, { animate: false });
    pan.pan(0, 0, { force: true });
  }
  const minus = button('out', t('zoomOut'), () => pan.zoomOut());
  const plus = button('in', t('zoomIn'), () => pan.zoomIn());
  const fitButton = button('fit', t('zoomFit'), reset);
  const actual = button('actual', t('zoomActual'), actualSize);
  const retry = button('retry', t('zoomRetry'), loadOriginal);
  retry.hidden = true;
  bar.append(minus, output, plus, fitButton, actual, retry);
  function updateMeter() {
    const scale = pan.getScale();
    const offset = pan.getPan();
    if (scale <= fit + .0001 && (offset.x || offset.y)) pan.pan(0, 0, { force: true });
    const percent = Math.round(scale * 100) + '%';
    if (output.textContent !== percent) output.textContent = percent;
    minus.disabled = scale <= fit + .0001;
    plus.disabled = scale >= 8 - .0001;
  }
  function resize() {
    if (signal.aborted || !stage.clientWidth || !stage.clientHeight) return;
    const previous = fit;
    const scale = pan.getScale();
    const offset = pan.getPan();
    fit = minimum();
    pan.setOptions({ startScale: fit, minScale: fit });
    if (Math.abs(scale - previous) < .001) reset();
    else {
      pan.zoom(Math.min(8, scale * fit / previous), { force: true, animate: false });
      pan.pan(offset.x * previous / fit, offset.y * previous / fit, { force: true });
    }
    updateMeter();
  }
  function display(photo) {
    width = photo.naturalWidth || img.naturalWidth;
    height = photo.naturalHeight || img.naturalHeight;
    photo.draggable = false;
    photo.alt = img.alt;
    photo.style.width = width + 'px';
    photo.style.height = height + 'px';
    surface.replaceChildren(photo);
    root.dataset.ready = '';
    resize();
  }
  const preview = new Image();
  preview.referrerPolicy = 'no-referrer';
  on(preview, 'load', () => {
    if (!surface.firstChild) display(preview);
  });
  preview.src = src;
  if (preview.complete && preview.naturalWidth) display(preview);
  on(surface, 'panzoomchange', updateMeter);
  const observer = new ResizeObserver(resize);
  observer.observe(stage);

  // Each request is a regular image load with an anonymous CORS policy. Keep
  // a real pbs image under the pointer so XTrans can still identify the photo.
  let pending, timeout;
  function cancelRequest() {
    clearTimeout(timeout);
    if (!pending) return;
    pending.onload = pending.onerror = null;
    pending.removeAttribute('src');
    pending = null;
  }
  function loadOriginal() {
    cancelRequest();
    retry.hidden = true;
    const photo = new Image();
    pending = photo;
    photo.crossOrigin = 'anonymous';
    photo.referrerPolicy = 'no-referrer';
    photo.onload = () => {
      if (pending !== photo || signal.aborted) return;
      clearTimeout(timeout);
      pending = null;
      photo.onload = photo.onerror = null;
      display(photo);
    };
    photo.onerror = () => {
      if (pending !== photo || signal.aborted) return;
      cancelRequest();
      retry.hidden = false;
    };
    timeout = setTimeout(photo.onerror, 20000);
    photo.src = original;
  }
  if (src !== original || !img.naturalWidth) loadOriginal();

  on(root, 'click', event => event.stopPropagation());
  // Do not start X's carousel drag or click-to-zoom behind the viewer.
  for (const type of ['pointerdown', 'mousedown', 'touchstart', 'dblclick']) {
    on(root, type, event => event.stopPropagation());
  }
  on(stage, 'wheel', event => {
    if (event.ctrlKey || event.metaKey || event.altKey || !event.deltaY) return;
    event.preventDefault();
    event.stopPropagation();
    const change = event.deltaY < 0 ? pan.zoomIn : pan.zoomOut;
    change({ step: .25 / 3, animate: false });
  }, { passive: false });
  on(stage, 'dblclick', event => {
    event.preventDefault();
    event.stopPropagation();
    if (Math.abs(pan.getScale() - fit) < .001) actualSize();
    else reset();
  });
  on(root, 'keydown', event => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const action = ({ '+': plus, '=': plus, '-': minus, '0': fitButton })[event.key];
    if (!action) return;
    event.preventDefault();
    event.stopPropagation();
    action.click();
  });
  const pointers = new Set();
  on(stage, 'pointerdown', event => {
    if (event.button !== 0) return;
    stage.focus({ preventScroll: true });
    pointers.add(event.pointerId);
    stage.setPointerCapture(event.pointerId);
    pan.handleDown(event);
    stage.style.cursor = 'grabbing';
  });
  on(stage, 'pointermove', event => {
    if (pointers.has(event.pointerId)) {
      event.stopPropagation();
      pan.handleMove(event);
    }
  });
  function release(event) {
    if (!pointers.delete(event.pointerId)) return;
    event.stopPropagation();
    pan.handleUp(event);
    if (stage.hasPointerCapture(event.pointerId)) stage.releasePointerCapture(event.pointerId);
    if (!pointers.size) stage.style.cursor = 'grab';
  }
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) on(stage, type, release);

  return { img, src, frame, root, destroy() {
    controller.abort();
    cancelRequest();
    observer.disconnect();
    pan.destroy();
    root.remove();
    if (positioned && frame.style.position === 'relative') frame.style.position = originalPosition;
  } };
}
