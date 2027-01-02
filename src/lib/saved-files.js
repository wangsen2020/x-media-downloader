// Keep local paths out of the host page's readable DOM. Nothing here is
// persisted, and the page cannot trigger file actions with synthetic clicks.
const css = `
:host { all: initial; }
dialog {
  --blue:#0069ad; --muted:#536471; --line:#e1e8ec; --tint:#edf7ff;
  width:min(440px,calc(100vw - 24px)); max-height:80dvh; box-sizing:border-box;
  padding:0; border:0; border-radius:16px; color:#0f1419; background:white;
  font:13px/1.5 system-ui,sans-serif; box-shadow:0 10px 40px #0003;
  overscroll-behavior:contain; text-align:start;
}
dialog.dark { --blue:#65c2ff; --muted:#b0bec8; --line:#35414b; --tint:#1b3346; color:#eff3f4; background:#15202b; }
dialog::backdrop { background:rgb(0 0 0 / 45%); }
header, section, button, footer { display:flex; align-items:center; }
header { padding:10px 15px; font-weight:700; font-size:15px; }
header, footer { justify-content:space-between; }
section, footer { border-top:1px solid var(--line); padding:10px 15px; }
button {
  color:inherit; font:inherit; cursor:pointer; background:none; padding:0;
  border:0; border-radius:8px; text-align:start; position:relative;
}
button:enabled:hover { background:var(--tint); color:var(--blue); }
button:focus-visible { outline:2px solid var(--blue); outline-offset:2px; }
button:disabled { cursor:default; }
svg { width:18px; height:18px; flex:none; }
.icon { flex:none; width:30px; height:30px; justify-content:center; color:var(--muted); margin-inline-start:10px; }
.icon:is(:hover,:focus-visible)::after {
  content:attr(aria-label); position:absolute; inset-inline-end:0; bottom:calc(100% + 5px);
  padding:5px 10px; background:#273744; color:white; border-radius:6px;
  font:12px/1.4 system-ui,sans-serif; width:max-content; max-width:200px; z-index:1; pointer-events:none;
}
header .icon::after { bottom:auto!important; top:calc(100% + 5px); }
.file { display:block; flex:1; min-width:0; padding:5px; overflow-wrap:anywhere; }
bdi { display:block; font-weight:600; }
.folder { font-weight:400; color:var(--muted); font-size:12px; }
.action { display:flex; align-items:center; margin-top:5px; color:var(--blue); font-size:12px; font-weight:600; }
.action svg, footer svg { margin-inline-end:5px; }
:disabled .action { color:var(--muted); font-weight:400; }
footer { justify-content:flex-end; }
footer button { color:var(--blue); font-weight:600; padding:5px 10px; }
`;

const paths = {
  close: 'M6 6l12 12M6 18 18 6',
  folder: 'M3 18V6a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v2M3 19l3-8h16l-3 9H4z',
  retry: 'M3 4v6h6M3 10a9 9 0 1 1 1 7',
};

export function showSavedFiles(files, { send, t, retryAll }) {
  const host = document.createElement('div');
  const root = host.attachShadow({ mode: 'closed' });
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(css);
  root.adoptedStyleSheets = [sheet];
  function add(parent, tag, cls = '', text = '') {
    const node = document.createElement(tag);
    node.className = cls;
    node.textContent = text;
    parent.append(node);
    return node;
  }
  function icon(parent, name) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    svg.innerHTML = '<path fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" d="' + paths[name] + '"/>';
    parent.prepend(svg);
  }
  const dialog = add(root, 'dialog');
  dialog.dir = t('@@bidi_dir') === 'rtl' ? 'rtl' : 'ltr';
  const rgb = getComputedStyle(document.body).backgroundColor.match(/\d+/g);
  if (rgb && rgb.slice(0, 3).every(c => +c < 110)) dialog.className = 'dark';
  const header = add(dialog, 'header');
  add(header, 'span', '', t('savedLocation') + (files.length > 1 ? ' · ' + files.length : '')).id = 'label';
  dialog.setAttribute('aria-labelledby', 'label');
  const close = () => {
    if (dialog.open) dialog.close();
    host.remove();
    window.removeEventListener('pagehide', close);
    window.removeEventListener('popstate', close);
  };
  function control(parent, name, label, action, withText = false) {
    const button = add(parent, 'button', withText ? '' : 'icon', withText ? label : '');
    icon(button, name);
    button.setAttribute('aria-label', label);
    button.addEventListener('click', e => {
      if (!e.isTrusted) return;
      close();
      action?.();
    });
    return button;
  }
  control(header, 'close', t('toastClose')).autofocus = true;
  for (const file of files) {
    const row = add(dialog, 'section');
    const button = add(row, 'button', 'file');
    const name = add(button, 'bdi');
    const folder = add(button, 'bdi', 'folder');
    name.dir = folder.dir = 'ltr';
    const action = add(button, 'span', 'action');
    action.setAttribute('aria-live', 'polite');
    function setPath(path) {
      const separator = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
      name.textContent = path.slice(separator + 1) || t('toastFileFallback');
      folder.textContent = path.slice(0, separator + 1);
    }
    setPath(file.filename || '');
    async function locate(reveal) {
      button.disabled = true;
      action.textContent = t('checkingLocation');
      let result;
      if (Number.isSafeInteger(file.downloadId)) {
        try { result = await send({ type: 'xvd:file-location', downloadId: file.downloadId, reveal }); }
        catch { /* The last recorded path is still useful. */ }
      }
      if (result?.filename) setPath(result.filename);
      if (!result?.ok) {
        action.textContent = result?.missing ? t('savedMissing') : t('savedUnavailable');
        return;
      }
      button.disabled = false;
      action.textContent = t('revealSaved');
      icon(action, 'folder');
    }
    button.addEventListener('click', e => { if (e.isTrusted) locate(true); });
    control(row, 'retry', t('toastDownloadAgain'), file.retry);
    locate(false);
  }
  if (files.length > 1) control(add(dialog, 'footer'), 'retry', t('redownloadAll'), retryAll, true);
  dialog.addEventListener('close', close);
  dialog.addEventListener('click', e => {
    e.stopPropagation();
    if (e.target !== dialog) return;
    const r = dialog.getBoundingClientRect();
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) close();
  });
  dialog.addEventListener('keydown', e => e.stopPropagation());
  document.body.append(host);
  window.addEventListener('pagehide', close);
  window.addEventListener('popstate', close);
  dialog.showModal();
  return close;
}
