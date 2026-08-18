# Architecture

## The shape of it

There is no background script, no service worker, and no content script. The
entire extension is a popup, a settings page, and two library modules.

```
toolbar click
  └─ popup/popup.html
       ├─ lib/browser.js   ← extension APIs, settings
       ├─ lib/color.js     ← conversions (pure)
       └─ popup.js
            1. activeTab() ......... is this page readable at all?
            2. captureVisible() .... one PNG data URL of the visible frame
            3. drawImage → canvas .. in the popup's own document
            4. getImageData ........ pixel values, read locally
            5. clipboard.writeText . the value leaves as text, by user action
```

Nothing runs when the popup is closed. Nothing is injected into any page.
Nothing crosses the network at any point.

## Why there is no background script

The obvious MV3 design puts a service worker behind the action. This one does
not need one, and removing it removed a whole class of problems:

- Chrome runs MV3 background as a **service worker**; Firefox does not implement
  extension service workers and uses an **event page**. Supporting both means a
  dual-key `background` field and two lifecycle models.
- Service-worker termination and state loss is the most common source of MV3
  bugs.

The only thing a background script was needed for was first-run onboarding via
`runtime.onInstalled`. Replacing that with a `seenOnboarding` flag in
`storage.local`, checked when the popup opens, eliminated the background context
entirely. The onboarding shows on first open instead of first install, which is
arguably better — the user sees it when they are actually looking.

## Why the capture approach, not a content script

Every widely-used colour picker injects a content script to read pixels, which
requires host permissions for every site the user might use it on. That is why
they all carry "read and change your data on all websites".

`tabs.captureVisibleTab` under `activeTab` reads the rendered frame *after* a
user gesture, for one tab, with no host permission and no injection. The image
is decoded into a canvas inside the popup's own document, where `getImageData`
is a same-origin read.

The tradeoffs, stated honestly:

| | Content script | Capture (this) |
|---|---|---|
| Host permissions | `<all_urls>` | none |
| Works on restricted pages | no | no (same browser rule) |
| Live hover over the real page | yes | no — you navigate a still frame |
| Reads beyond the viewport | yes | no — visible area only |
| Reads through cross-origin iframes | no | yes, it is a rendered image |

The lost capability is live hover. The compensation is the loupe: the captured
frame is displayed in the panel and navigated with pointer or arrow keys, with
the reading previewed before it commits.

## Cross-browser

One codebase, one manifest, one build that emits two packages.

**API namespace.** `lib/browser.js` prefers `globalThis.browser` and falls back
to `globalThis.chrome`. It is deliberately *not* `webextension-polyfill`: that
package is archived and unmaintained, and Chrome now ships `browser` natively.
Chrome shipped it once in 136 and rolled it back — defining `browser` stopped
the polyfill from wrapping while promise-returning listeners were not ready —
which is a good argument for owning three lines rather than a dependency's
lifecycle.

**Promise detection.** Rather than sniffing versions, the module calls
`runtime.getPlatformInfo()` once at load and checks whether the return value is
a thenable. Callback-style runtimes get a wrapper that surfaces
`runtime.lastError` as a rejection, so callers have one error channel.

**Manifest variants.** `build/build.mjs` holds the base manifest as source and
merges a Firefox-only overlay: `browser_specific_settings.gecko` with the
add-on id, `strict_min_version: "140.0"`, and
`data_collection_permissions: { required: ["none"] }` — mandatory for all new
Firefox extensions since 2025-11-03.

**The 140 floor is load-bearing.** `tabs.captureVisibleTab` required the
`<all_urls>` permission in Firefox 125 and earlier. Because this extension holds
no host permissions by design, anything below 126 would install and then fail
every capture forever. `data_collection_permissions` independently needs 140, so
140 it is. An earlier draft shipped 121 and would have published a permanently
broken add-on to every Firefox user in that range.

**Content Security Policy.** `extension_pages` declares `connect-src 'none'`
alongside `object-src 'none'`, `base-uri 'none'` and `form-action 'none'`. This
is not hardening for its own sake: it is the browser-enforced version of the
no-network claim. The text scanners below are defence in depth and can be
out-thought; the CSP cannot, and a reviewer can read it directly.

**EyeDropper.** Chrome 95+ exposes the native screen picker; Firefox does not
implement it. It is feature-detected via `hasNativeEyeDropper()` and the control
is simply absent on Firefox. It is an enhancement, never a dependency — the
capture path is the whole product on both browsers.

## No build step, deliberately

No bundler, no minifier, no TypeScript emit. Types are JSDoc annotations for
editor tooling only — **no type checker is currently configured.** `npm run
check` runs `node --check` on each module, which catches syntax errors and
nothing more. If you want real checking, add TypeScript as a dev dependency and
a `typecheck` script; until then this document does not claim one exists.

This is a submission decision, not a preference. Mozilla requires source-code
submission for any add-on built with "tools that generate a single file from
other files" or "any other custom tool that takes files, applies pre-processing,
and generates file(s)" — which obligates a build reproducible byte-for-byte on
Mozilla's pinned environment (Ubuntu 24.04, Node 24.14.0, npm 11.9.0). Shipping
unbuilt means that requirement never fires.

It also serves the product: the code a suspicious user audits is the code that
runs.

The icons are derived at build time rather than committed at each size.
`build/png.mjs` decodes, trims and resamples with a stdlib-only PNG codec, and
`build/make-icons.mjs` fits the artwork's content box to each square. One source
of truth: replace the logo, rebuild, and every size follows.

The source artwork *is* a binary the repository asks you to trust — unavoidable
for a logo. What is verifiable is the output: every shipped icon is re-encoded
from scratch and carries only `IHDR`, `IDAT` and `IEND`, so no text chunk, colour
profile, timestamp or provenance metadata reaches the package. The source art
itself is not shipped; only `src/` is packaged.

`build/build.mjs` writes the ZIP containers by hand with `node:zlib`, with fixed
1980 timestamps so two builds of identical sources produce identical bytes.

## The invariant checker

`verify()` in `build/build.mjs` fails the build on:

1. **Network APIs** in shipped JS — `fetch`, `XMLHttpRequest`, `WebSocket`,
   `EventSource`, `sendBeacon`, remote dynamic `import`, `RTCPeerConnection`,
   `navigator.serviceWorker`.
2. **Remote resources** in shipped HTML — `src=`/`href=` on an http(s) origin.
3. **Remote resources in shipped CSS** — `@import` or any `url()` on an http(s)
   or protocol-relative origin.
4. **`storage.sync`** anywhere.
5. **Permissions** outside `activeTab` + `storage`, in either `permissions` or
   `optional_permissions`, and the presence of any of `host_permissions`,
   `optional_host_permissions`, `content_scripts`, `externally_connectable`,
   `web_accessible_resources`, `declarative_net_request`, `devtools_page`,
   `chrome_url_overrides`, `sandbox`.
6. **A missing or weakened CSP** — `connect-src 'none'` and `object-src 'none'`
   must both be present, and `unsafe-inline`, `unsafe-eval` or an http(s) source
   must not be.

Two further checks are *release* blockers, waived by `--draft` so local test
builds still work: unreplaced `[REPLACE: …]` placeholders in any shipped file,
and a `gecko.id` still set to the placeholder.

These are not lint rules. Each corresponds to a claim made to users and to store
reviewers — the extension's name is itself a claim about item 5 — so they are
tested rather than trusted.

The scanner strips comments and string-aware, regex-aware, and reads code only.
It took three corrections to get there, each found by something failing rather
than by inspection:

- It first flagged `lib/browser.js` for "using" `storage.sync` in a comment
  saying storage.sync is forbidden.
- Then it flagged a URL *string* used for prefix comparison in `isCapturable`.
- Then a security review demonstrated — by running the real build — that a regex
  literal containing `\/*` flipped the stripper into block-comment mode, causing
  it to **delete** everything to the next `*/`. A literal `fetch()` to an
  external host shipped in `dist/chrome.zip` while the build printed
  `invariants: no network`. The stripper now tracks regex literals, and `/*` is
  matched before any regex test because a regex cannot open with a quantifier.

Each time the fix was to sharpen the scanner rather than loosen the rule. The
third one is also why the CSP exists: a text scanner that has been defeated once
should not be the only thing standing behind a claim.

## Storage

`storage.local` only. Shape:

```js
{
  schema: 1,
  swatches: [ { hex: "#3a5f7d", t: 1755300000000 } ],  // t = epoch ms
  format: "hex" | "rgb" | "hsl" | "oklch",
  seenOnboarding: true
}
```

Capped at 24 swatches, most recent first. Re-picking an existing colour moves it
to the front rather than duplicating it — the list is a working set, not a log.

`storage.sync` is forbidden and build-enforced: it would transmit user data off
the device and falsify the product's central claim.

## Colour

`lib/color.js` is pure functions, testable in plain Node. sRGB → HSL is
textbook; sRGB → OKLCh goes through the sRGB transfer function (with the
piecewise linear segment near black, which matters for dark UI colours), then
Ottosson's LMS matrices, cube roots, and the final rotation.

Two details that prevent plausible-looking wrong answers:

- Hue is forced to 0 below a chroma threshold, so greys render as a stable
  `oklch(60% 0 0)` instead of an artefact of `atan2` on floating-point noise.
- `inkFor()` picks label ink against the sampled colour using the WCAG luminance
  at which black and white contrast equally (0.179), because the measurement
  field is the one surface whose colour is not ours to choose.

## Accessibility

- Every action reachable by keyboard. The canvas takes focus; arrows move one
  pixel, Shift ten, Enter commits.
- Colour is never conveyed by swatch alone — the numeric value is always present
  as text, because part of this audience uses the tool precisely *because* they
  cannot judge the colour by eye.
- Contrast measured in the built page: body 10.58:1, etched legend 5.96:1,
  action label 16.03:1 — all above WCAG AA.
- `prefers-reduced-motion` collapses every transition and the one authored
  animation.
- Light and dark both defined at `:root`, dark under a media query, so the page
  never inherits a host theme it did not choose.
