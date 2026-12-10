# Privacy Policy — X Media Downloader

**Last updated: 11 December 2026**

## Short version

X Media Downloader has no backend. Local downloads and optional cloud saves use the destinations described below.
Settings and download history stay in your own browser profile on your own
computer. Product website navigation is described below.

## What the extension stores locally

The following are written to `chrome.storage.local`, which lives on your machine
and is readable only by this extension:

1. **Your settings** — preferred video quality, destination subfolder,
   filename template, whether to show Chrome's "Save As" dialog, and whether
   to show the download button inside the page.
2. **Your download history** — for each file you chose to download: the
   account handle, the post URL, the media type and quality, the file size,
   the filename, and the time. This exists so the options page can show you
   what you have saved and let you re-download or reveal a file later.

3. **Install date** — the local calendar date of first install, used in the
   uninstall feedback page address. Updates do not fill in an unknown date.

A short-lived cache of media URLs for the current browsing session is kept in
`chrome.storage.session`, which Chrome clears when the browser closes.

You can delete download history from the extension's options page ("Clear all")
and clear the downloaded-media index separately. These actions preserve the
install date. Removing the extension deletes its local storage.

## What the extension does not do

- It does **not** sell user data.
- It does **not** contain analytics, telemetry, tracking pixels, or crash
  reporting.
- It does **not** have a backend server, and it sends nothing to the author.
- It does **not** read, store, or transmit your X credentials, cookies,
  direct messages, or the contents of your timeline.
- It does **not** execute remote code. All JavaScript is contained in the
  published package.

## Network requests

Local video and image downloads use the following endpoints:

- **`video.twimg.com` / `pbs.twimg.com`** — X's own media servers, to fetch
  the video or image file you asked to save. This is performed by Chrome's
  downloads API.
- **`cdn.syndication.twimg.com`** — X's public endpoint for embedded posts,
  used only as a fallback to look up the available video renditions for a
  single post when the page's own response was not observed. Only the post ID
  is sent.

The extension itself has no backend and sends no settings, download history,
or user identifiers to the author.

## Optional cloud saves

Opening the video menu checks whether the TG Cloud Drive companion extension is available. Choosing **Save to TG Cloud Drive** sends that extension the selected MP4 URL, cover URL, filename, post URL, quality and a stable request ID. The companion handles the transfer to the Telegram destination you configured there. XDown does not receive your Telegram bot token. The installation help links to the companion project.

Choosing **Upload to Google Drive** uses your authorized Google Drive connection to upload the selected media.

## Product website pages

On first install, the extension opens a welcome page on the product website.
When uninstalled, Chrome opens a feedback page whose address contains only the
extension version, browser language, and install date (when known), alongside
fixed attribution parameters identifying the extension and navigation source.
Neither address contains account handles, user IDs, or download history.

Opening these pages is browser navigation, not an extension backend request.
Anything on the feedback page is submitted only if you choose to submit it.
Website visits and voluntary submissions are covered by the
[website privacy policy](https://xdown.goodexts.com/privacy-policy).

## Permissions and why they exist

| Permission | Why |
| --- | --- |
| `downloads` | To save the file you selected, and to report its progress and completion into the local history. |
| `storage` | To keep your settings and your local download history. |
| Host access to `x.com` / `twitter.com` | So the content script can run on the page, find posts containing media, and add the download button. |
| Host access to `cdn.syndication.twimg.com` | The fallback described above for resolving a post's video renditions. |

## Children

The extension is a general-purpose utility and is not directed at children.

## Changes

Any change to this policy will be committed to this repository, so the full
history is publicly auditable.

## Contact

Open an issue at
<https://github.com/wangsen2020/x-media-downloader/issues>.

## Source

This extension is open source under the MIT licence. Every claim above can be
verified by reading the code:
<https://github.com/wangsen2020/x-media-downloader>
