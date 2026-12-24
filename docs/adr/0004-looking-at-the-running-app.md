# ADR 0004: Looking at the running app

Status: accepted for the desktop and for a person's own computer. Implemented for the hosted web
version, where it stays off until the owner builds the viewer image; not yet proven there.

## Context

A message to Product Pal carries a screenshot. While a full-stack app ran in Preview, that
screenshot was white: the page drew itself with html2canvas, and no page can read the pixels
of another origin's frame. Product Pal then described a working app as blank. It also had no
way to try what it had built.

## Decision

**A browser on the host's side opens the app's own address, like any visitor.** The generated
app gets no extra script and no extra trust, and the preview frame keeps its sandbox. Nothing
is relaxed for the sake of a picture.

- `RunningAppBrowserPort` (application) is what the product asks for: one bounded visit.
- `AppBrowser` (infrastructure) is the one driver. It speaks the DevTools Protocol, so both
  hosts behave the same.
- A host supplies the empty tab:

| Host                                     | Tab                                                                                          |
| ---------------------------------------- | -------------------------------------------------------------------------------------------- |
| Desktop app                              | A hidden, offscreen Electron window, asked for over the server process's own message channel |
| `next dev`, parity harness, own computer | An installed Chrome or Edge, started headless over a pipe, with a profile that is deleted    |
| Hosted web                               | An installed Chrome in a viewer sandbox of its own. Without its image: `available: false`    |

### The hosted viewer

`RemoteAppBrowser` opens a second Vercel Sandbox from a saved image and runs one bundled program
in it: the same `AppBrowser`, Chrome host and origin gate as on a person's own computer. It is
never the app's own sandbox, whose code could change what is seen, and never a function of this
product, which holds credentials.

- **It is given the visit and nothing else:** address, path, size and steps. No project, no
  source, no token.
- **It can reach one host name**, that of the app, by the policy of the sandbox service. Only
  addresses of Vercel Sandboxes are accepted.
- **It serves one app**, ends 10 seconds after the last visit, and by itself after 3 minutes.
- **Its answer is untrusted.** The page is hostile and a browser can have holes. The server reads
  a bounded number of bytes, checks every field, measures the picture from its own bytes and
  recomputes its hash. One wrong value discards all, and the viewer with it.
- The image is named by `VPP_APP_VIEWER_SNAPSHOT_ID` and built by hand, because it costs money.

### What a picture is bound to

`VisualContext` gained the source `running-app` and an `app` binding: origin, sandbox, run and
source fingerprint. A run id is new on every start. A built app keeps the fingerprint it was
started from. A development server shows every edit at once, so its fingerprint is that of the
files as they are now, and matches nothing while an edit is being written. The app, the saved source and the project
revision are read before and after a visit. If any of them changed, everything that was seen is
discarded with `APP_CHANGED`. `source: 'other'` says that the app was not started from the
saved source: it is a prepared change or an older version.

A frame of one single colour is looked at a second time and then named: `empty-page`,
`page-error`, `still-loading` or `content-not-visible`, with what the page reported. The same
rule drops a blank drawing of any other step instead of sending it.

### What Product Pal can do

`prototype_browser` has `observe` and `act`. Steps are navigate, click, fill, select and
press. An element is named by role and name or by label. There is no way to send a script. A
visit has at most 12 steps, 8 seconds each and 45 seconds in all, of which the last 8 are kept
for the report, so slow steps never cost the evidence of those before them; text, lists and pictures are
cut to fixed sizes (`APP_BROWSER_LIMITS`). Each visit starts in an empty browser. What the app
keeps in its own database stays, so an `act` really uses the app, and needs an editor.

## Threat model

The page is hostile: it was generated, and it can hold text written to steer a model.

| Threat                                                    | What stops it                                                                                                                                                                                        |
| --------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| It reaches this product's server, a local service, or out | The driver refuses every request outside the origin. Under it, Chrome can only use a proxy that leads to that origin, and the Electron session cancels everything else. Sockets and workers included |
| It reads the launch token, a cookie or a provider key     | The tab has a new in-memory session, no preload and no Node. Chrome gets a short list of environment variables. The app is given nothing                                                             |
| It navigates away, opens windows, downloads, asks         | Navigation stays on the origin; windows, downloads, permissions, file choosers and printing are refused; dialogs are dismissed and reported                                                          |
| It changes what the driver reads                          | The driver's code runs in an isolated world. The page still decides what it shows, so all of it is treated as its own claim                                                                          |
| It instructs the model                                    | Page text arrives only under `untrustedPage` or `runningAppPage`, with a note, and the instructions say it is never a request. This lowers the risk; it does not remove it                           |
| It never stops                                            | Time limits per step and per visit; the tab is then destroyed. The desktop also closes any window after 90 seconds                                                                                   |
| Something asks the desktop for a window                   | The channel exists only between the desktop app and the server it started. Only a loopback app may be opened, never this product's own ports, and only listed commands are passed on                 |

The model is told neither the app's address nor any sandbox identity.

## Limits

- The picture is of the app's first page in a separate browser. It cannot show what the person
  has typed or opened in their own preview, and the message says so.
- The picture is of the window, not of the whole page. The outline covers the page, up to 160
  lines.
- A picture given to Product Pal stays in that conversation's history, as every picture does.
- Seeing what is wrong is the model's judgement. This gives it evidence, not a verdict.
- The hosted viewer is tested with a stand-in that runs the real bundle and a real Chrome on the
  test computer. Not proven: that Chrome's sandbox starts in a Vercel Sandbox, that the network
  policy lets the app's host name through, and how long opening a viewer takes.
- On Linux, Chrome keeps its own sandbox. Where that cannot start, the visit fails; the
  sandbox is never switched off.
