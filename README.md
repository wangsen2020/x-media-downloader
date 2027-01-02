![X Media Downloader](docs/hero.svg)

[![Website](https://img.shields.io/badge/Website-xdown.goodexts.com-1d9bf0?style=flat-square&labelColor=0b1116)](https://xdown.goodexts.com) [![Chrome Web Store](https://img.shields.io/badge/Chrome%20Web%20Store-Install-1d9bf0?style=flat-square&labelColor=0b1116&logo=googlechrome&logoColor=white)](https://chromewebstore.google.com/detail/x-twitter-video-downloade/honcfokhpcchcffjhaahkcjiifkidolm) [![Manifest V3](https://img.shields.io/badge/Manifest-V3-1d9bf0?style=flat-square&labelColor=0b1116)](https://developer.chrome.com/docs/extensions/develop/migrate/what-is-mv3) [![MIT License](https://img.shields.io/badge/License-MIT-1d9bf0?style=flat-square&labelColor=0b1116)](LICENSE) [![Chrome](https://img.shields.io/badge/Chrome-116%2B-1d9bf0?style=flat-square&labelColor=0b1116)](https://www.google.com/chrome/) [![Edge](https://img.shields.io/badge/Edge-116%2B-1d9bf0?style=flat-square&labelColor=0b1116)](https://www.microsoft.com/edge)

# X Media Downloader

**XDown 1.10.3** · [Chrome Web Store](https://chromewebstore.google.com/detail/honcfokhpcchcffjhaahkcjiifkidolm) · [Release notes](CHANGELOG.md) · [Previous ZIP (1.10.0)](https://github.com/wangsen2020/x-media-downloader/releases/download/1.10.0/x-media-downloader-1.10.0.zip)

A rewritten, open‑source Chrome/Edge extension (Manifest V3) for downloading
videos, GIFs **and images** from **X / Twitter**.

### Save the videos your phone can't

In the X mobile app many videos have no Download or Save option at all — you
can watch them, but you can't keep them. Open the same post on your computer
and this extension puts a download icon right next to Like and Bookmark. If the
video plays in your browser, one click saves it as a normal MP4, in the highest
quality X serves. Right‑click the icon to pick another resolution.

It was also built to fix three things that the older “x‑downloader” style extensions
get wrong:

| Problem in the old extension | What this one does |
| --- | --- |
| **No download history** | Post downloads are recorded on the options page — thumbnail, account, quality, size, date, state — with search, re‑download, “show file”, export/import JSON. |
| **No control over where files go** | A configurable **subfolder** inside your Downloads folder, plus an optional **“Ask where to save every time”** mode that opens Chrome’s Save‑As dialog so you can pick any location. |
| **Always downloads the wrong quality** | A **default quality** setting (Highest / 1080p / 720p / 480p / 360p / Lowest, “closest below” your target) and a per‑download quality picker in the popup and the timeline button. |
| **Saves the same file twice** | XDown recognizes the same media across reposts. Click the checkmark to see its saved path and reveal the file in its folder. |
| **Everything in one heap** | Files go into one folder per account by default: `Downloads/X Media Downloader/<user>/`. |
| **Manual cloud backup** | Right-click a post's download button → **Upload to Google Drive** to stream videos, GIFs, and photos directly to `X Media Downloader/@user` using least-privilege `drive.file` access, 4 MB resumable chunks, and 3-layer deduplication (`mediaKey` + `name` + `sha256Checksum`). |
| **Website Card videos** | Extracts 1080p/720p MP4 variants embedded inside X Website Cards (`unified_card`) as well as standard tweets, GIFs, and multi-photo posts. |

**Save to TG Cloud Drive (1.8.1).** Right-click the download icon on a video post and choose **Save to TG Cloud Drive**. XDown sends the MP4 at your preferred quality and its cover to your configured [TG Cloud Drive extension](https://github.com/wangsen2020/tg-cloud-storage). The drive handles storage in your Telegram channel. A queue confirmation means the drive accepted the task. If the connection drops, check the drive before retrying.

Local downloads are free and work without a TG Cloud Drive account.

### → [Install from the Chrome Web Store](https://chromewebstore.google.com/detail/x-twitter-video-downloade/honcfokhpcchcffjhaahkcjiifkidolm)

**Website, guides & support:** [xdown.goodexts.com](https://xdown.goodexts.com) — e.g. [how to download X videos](https://xdown.goodexts.com/blog/how-to-download-x-twitter-videos), [getting the 1080p version](https://xdown.goodexts.com/blog/download-x-videos-in-1080p).

<img src="docs/promo-quality.webp" alt="Pick any rendition X served, up to 2160p" width="420">


**Languages:** English, 简体中文, 繁體中文, 日本語, 한국어, Español (España),
Español (Latinoamérica), Português (Brasil), العربية. The whole interface (popup,
history page, the icon's tooltip, menus and notices on X) follows your
browser's language automatically, and falls back to English otherwise. Arabic
gets a right‑to‑left popup and history page.

---

## Features

![Feature overview](docs/features.svg)

---

## Install

### From the Chrome Web Store (recommended)

**[⬇ X (Twitter) Video Downloader — Chrome Web Store](https://chromewebstore.google.com/detail/x-twitter-video-downloade/honcfokhpcchcffjhaahkcjiifkidolm)**

One click, automatic updates. Works in Chrome, Edge and any other Chromium
browser that can install from the Web Store.
Store updates arrive after review. Existing installations keep their settings
and history. Only a new install opens the example photo.

### From source (unpacked)

For development, or if you would rather run the code you can read. There is no
build step — you load the folder directly. Takes about a minute.

![Install in four steps](docs/install-steps.svg)

1. **Get the code.** Clone it, or download the ZIP from the green **Code**
   button above and unzip it somewhere permanent (don't delete the folder
   afterwards — Chrome loads the extension from it every launch).

   ```bash
   git clone https://github.com/wangsen2020/x-media-downloader.git
   ```

2. **Open the extensions page.** Type `chrome://extensions` in the address bar
   and press Enter. On Edge it's `edge://extensions`.

3. **Turn on Developer mode.** The toggle is in the top‑right corner of that
   page (在中文界面里是右上角的 **“开发者模式”**). Three buttons appear.

4. **Load unpacked.** Click **Load unpacked** (**“加载未打包的扩展程序”**) and
   pick the repository folder — the one that directly contains `manifest.json`.

5. **Try a photo.** On first install, XDown opens a public NASA Webb post on X. If signed in, follow the arrow to the download icon in the upper-right corner of the photo. Press Esc or close the hint to skip.
   Open the puzzle‑piece menu in the toolbar and pin **X Media Downloader** so
   its icon is always visible.

> Chrome 116+ / Edge 116+ (needs `chrome.storage.session` and MV3
> service‑worker modules).

### Updating

```bash
git pull
```

Then go back to `chrome://extensions` and click the **↻ reload** icon on the
X Media Downloader card.

## Usage

<img src="docs/promo-simple.webp" alt="The download icon sits in the post's action bar, next to Share" width="420">

- **From the timeline:** a separate **⬇** download icon appears in the action bar of
  every post that has a video **or image(s)**. Click it to grab the video at
  your default quality, or all images at original resolution. **Alt‑click**
  (or disable *“downloads immediately”* in settings) to open a menu — video
  renditions, or image sizes (Original / Large / Medium).
- **Posts with a video and photos:** one click saves both. The right‑click
  menu lists the video qualities plus an entry for the photos.
- **Photo posts and expanded photos** — The upper-right arrow saves all available
  photos in post order, including those outside the visible part of a carousel.
  Open a photo first to save only that image. If a thumbnail is missing, XDown
  checks the tile's background and the photo data X already sent for that post.
  With XTrans installed, its translation control appears on the left on hover or focus.
- **Photo zoom** — In X's native post photo viewer, use the wheel or + and −
  to zoom up to 800%. Drag to inspect details. Double-click to switch between
  fit and 1:1, or press 0 while the viewer controls have focus to reset.
  XDown requests the original from X and keeps the preview usable if that fails.
  Use the retry icon to request the original again. Turn off photo zoom in Settings
  to use the native viewer. Zoom is separate from the download button and does
  not run on chat attachments, videos, avatars or inline photos.
- **Using XZoom as well** — The standalone [XZoom](https://github.com/wangsen2020/xzoom)
  extension takes priority on the same page. With XZoom 1.0.2, only one zoom bar
  and one current-photo download action appear. If XZoom releases the viewer,
  XDown resumes zoom when its own setting is enabled.
- **Download status** — A spinning icon means a download is pending. A check
  marks saved media, including media shared again in another post. A half-filled
  circle means some files were saved. If a file fails, click the retry icon
  to repeat only the failed downloads.
- **X Chat** — Use the arrow on an individual attachment or in the expanded
  viewer. Save only media you have permission to keep. XDown uses the file X
  already displays, including supported local blobs. It skips recognized
  view-once and restricted attachments and does not reconstruct streams.
  Chat saves use generic filenames, stay out of XDown history and have no cloud
  actions. Browser download history and browser save preferences still apply.
- **Finding a download** — Click the checkmark on a post or expanded photo to
  see the saved filenames and folders. Click a path to reveal that file.
  If Chrome can no longer locate it, the dialog shows the last known location
  when available. Use the retry icon to download a single file again, or use
  the right-click menu to choose a quality.
- **A whole profile:** open someone's **Media** tab (`x.com/<user>/media`),
  click the toolbar icon and choose **Download all media from @user**. A small
  panel at the top of the page shows progress, with pause and stop icons. See
  [Batch download](#batch-download) below.
- **From the popup:** open a tweet that has a video, click the toolbar icon,
  choose a quality, hit **Download video**. The popup also shows your last few
  downloads.
- **History & settings:** right‑click the toolbar icon → *Options*, or use the
  gear in the popup.

## Settings

| Setting | Notes |
| --- | --- |
| **Default video quality** | `Highest`, a target height (`1080/720/480/360`, resolved as the best rendition that does not exceed it), or `Lowest`. |
| **Filename template** | Default `{user}_{text}_{datetime}_{id}` — author + first words of the tweet + the tweet's post time + its id, so names are descriptive **and** collision-proof. Tokens: `{user} {text} {datetime} {date} {time} {id} {quality} {height} {bitrate} {index}`. `.mp4` is appended automatically; `/` nests folders. |
| **Subfolder** | A relative folder inside your browser’s Downloads directory. Default `X Media Downloader/{user}` (one folder per account); takes the same tokens as the filename. Blank = straight into Downloads. |
| **Ask where to save every time** | Opens the native Save‑As dialog for every download. Overrides the subfolder. |
| **Show a Download button in the timeline** | Toggle the injected button. |
| **Timeline button downloads immediately** | Off = the button opens a quality menu instead. |
| **Keep at most** | History is trimmed to this many entries (oldest dropped). |

### Batch download

<img src="docs/promo-batch.webp" alt="Open a profile's Videos tab, click Download all, files land in a folder per account" width="420">

Batch download is built to look like a person scrolling, not a scraper:

- It **never calls X's API itself**. It only reads the responses X already
  sends while the page scrolls, the same way the single‑post button works.
- The page scrolls one screen every **2–4 seconds**, with a 10–20 second pause
  every ~20 screens. Collection stops at the end of the tab or at **500 files**
  per run; run it again to continue (already downloaded files are skipped).
- At most **3 downloads** run at once, 300–800 ms apart. A failed file is
  retried twice (after 5 s and 15 s).
- If X answers **429 / rate limited**, scrolling stops immediately and waits
  for you to resume. It does not retry on its own.
- Nothing opens by itself. When it finishes, the panel offers **View in
  history** (filtered to that batch) and **Open folder**.

### Why can’t I just pick an absolute path?

Browser extensions are sandboxed: the `chrome.downloads` API can only write
**inside the browser’s Downloads folder** (a relative subfolder is allowed) or
prompt you with the Save‑As dialog. There is no API to set an arbitrary
`D:\Videos\...` target silently. This extension gives you both supported
options; pick “Ask where to save every time” if you need per‑file control, or
change Chrome’s Downloads location in `chrome://settings/downloads`.

## How it works

```
injected.js   (page context)  – hooks fetch() / XHR, reads X's own GraphQL
                                responses, extracts video_info.variants
      │  window.postMessage
      ▼
content.js    (content script) – caches media per tweet, injects the timeline
                                button, relays to the worker
      │  chrome.runtime.sendMessage
      ▼
background.js  (service worker) – resolves media (live capture → session cache →
                                cdn.syndication.twimg.com fallback), picks the
                                variant for the requested quality, builds the
                                filename, calls chrome.downloads.download,
                                tracks progress into history
      │
      ▼
options / popup (chrome.storage.local) – settings + history UI
```

The syndication fallback (`cdn.syndication.twimg.com/tweet-result`) is the same
public endpoint embedded tweets use, so single‑tweet pages work even if the API
response was never seen. Only progressive **MP4** renditions are offered
(HLS/`m3u8` playlists can’t be saved as a single file by the downloads API).

**Images** are read straight from the tweet’s `<img>` elements — both attached
photos (`pbs.twimg.com/media/…`) and link‑preview card thumbnails
(`…/card_img/…`). The `name=` size parameter is rewritten to `orig` so you get
full resolution, and the real extension (`jpg` / `png`) is kept. Multi‑image
posts download every picture, numbered `_1`…`_4`.

## Privacy

- Choosing TG Cloud Drive shares the video URL, cover URL, filename, post URL, quality and a stable task identifier with the companion extension.
- No analytics. Local download requests go only to X / Twitter’s own domains and the
  public Twitter syndication CDN to resolve a video.
- First install opens the sample post with a localized welcome page as fallback. Uninstall opens a feedback
  page with only version, browser language, install date (when known), and fixed
  attribution parameters. Feedback is voluntary and covered by the
  [website privacy policy](https://xdown.goodexts.com/privacy-policy).
- History and settings live in `chrome.storage.local` on your machine and never
  leave it. Export is a manual button.
- Permissions: `downloads` (save files), `storage` (settings/history),
  host access to `x.com` / `twitter.com` and `cdn.syndication.twimg.com`.

## Development

Plain JS, no build step. Edit files, then hit **Reload** on the extensions page.

```
src/
  injected.js      page hook
  content.js       content script + timeline UI (classic script, no imports)
  content-batch.js Media-tab batch controller (loaded with dynamic import)
  content.css
  background.js     service worker
  lib/media.js      variant parsing, quality pick, filename builder, syndication
  lib/store.js      settings, history and downloaded-index persistence
  lib/batch.js      batch pacing / rate-limit / queue policy (pure)
  lib/i18n.js       chrome.i18n helpers for popup and options
  popup/            toolbar popup
  options/          history + settings page
_locales/          12 locale catalogs; every locale has the same keys as en
icons/             generated PNGs (see tools/genicons.mjs)
tools/poster/      localized store/README poster renderer (see its README)
tools/store-listing/ store descriptions + default screenshots per language
test/              node --test unit tests
```

```bash
npm run lint
npm test
```

### Package a zip

```bash
npm run zip
```

Produces `x-media-downloader-<version>.zip` suitable for uploading to the
Chrome Web Store / Edge Add‑ons dashboard. The published listing lives
[here](https://chromewebstore.google.com/detail/x-twitter-video-downloade/honcfokhpcchcffjhaahkcjiifkidolm).

## Legal

For personal use. Respect the rights of content owners and
[X’s Terms of Service](https://twitter.com/en/tos). Don’t redistribute
downloaded media without permission. This project is not affiliated with X Corp.

## More extensions

X Media Downloader is part of [GoodExts](https://goodexts.com), a set of small, focused browser extensions:

- [X Article to PDF](https://xexport.goodexts.com) — export X Articles and threads as searchable PDF, Markdown or HTML
- [X Blocker](https://xblocker.goodexts.com) — one-click block and keyword / regex batch blocking for spam accounts on X

## License

MIT — see [LICENSE](LICENSE).

Photo zoom uses the unminified ES module from [Panzoom 4.6.2](https://github.com/timmywil/panzoom)
under its [MIT license](src/lib/panzoom-LICENSE.txt).
