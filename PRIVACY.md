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
2. **Your download history** — for each file downloaded from a post: the
   account handle, the post URL, the media type and quality, the file size,
   the filename, and the time. This exists so the options page can show you
   what you have saved and let you re-download or reveal a file later.

3. **Install date** — the local calendar date of first install, used in the
   uninstall feedback page address. Updates do not fill in an unknown date.

A short-lived cache of post video URLs for the current browsing session is kept in
`chrome.storage.session`, which Chrome clears when the browser closes.

You can delete download history from the extension's options page ("Clear all")
and clear the downloaded-media index separately. These actions preserve the
install date. Removing the extension deletes its local storage.

## X Chat attachments

XDown checks visible attachment elements for a supported file and indicators
that saving is restricted. When you choose to save, it uses the existing
browser object URL or asks Chrome to download the displayed file from X.
It does not collect chat text or add chat files, URLs, previews or participants
to its own history, duplicate index, batch queue or cloud services. Completion
tracking uses temporary tab, request and download IDs. Chrome can keep its own
download records, including the source address and local file path.

## What the extension does not do

- It does **not** sell user data.
- It does **not** contain analytics, telemetry, tracking pixels, or crash
  reporting.
- It does **not** have a backend server, and it sends nothing to the author.
- It does **not** collect X credentials, cookies or chat text.
- It does **not** execute remote code. All JavaScript is contained in the
  published package.

## Network requests

When photo zoom is enabled, opening a public post in X's photo viewer can
request the original image directly from `pbs.twimg.com`. The request uses
the public image identifier and format, without credentials or a referrer.
It does not add a download history entry. The zoom layer skips chat attachments.
XDown and XZoom use a page attribute and an event with no payload to avoid
activating two zoom layers. No photo or account details are exchanged.

Local video and image downloads use the following endpoints:

- **`ton.twitter.com` / `ton.x.com`** — direct X Chat attachment files selected for local saving.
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

On first install, the extension opens a public NASA Webb photo post on X in a new tab.
The hint checks for signed-in controls locally and never starts a download on its own.
If those controls or the sample are unavailable, the product welcome page is the fallback.
When uninstalled, Chrome opens a feedback page whose address contains only the
extension version, browser language, and install date (when known), alongside
fixed attribution parameters identifying the extension and navigation source.
Neither product website address contains account handles, user IDs, or download history.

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
