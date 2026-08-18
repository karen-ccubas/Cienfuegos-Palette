# CIENFUEGOS Palette

A colour picker that reads any pixel on the page you are looking at, and asks
for no access to any website.

Manifest V3. Chrome and Firefox from one codebase. No dependencies, no build
step, no network.

---

## Quick start

```bash
npm run build
```

Produces `dist/chrome.zip` and `dist/firefox.zip`. No `npm install` first —
there are no dependencies.

To run it locally, load `src/` unpacked:

- **Chrome** — `chrome://extensions` → Developer mode → Load unpacked → `src/`
- **Firefox** — `npx web-ext run --source-dir=src`

## What it does

Click the toolbar button, take a reading, move the loupe to the pixel you want,
press Enter. The value lands on your clipboard in hex, rgb, hsl, or oklch.

## Why it exists

Every widely-used colour picker requests permission to read and change your data
on all sites, because they inject a script into every page to read pixels. They
then still fail on many pages — "not allowed on this page" is the dominant
complaint in the category.

This one captures a single frame of the tab you invoked it on, after you click,
and reads the pixel from that. No host permissions. No content scripts. No
network. The permission set is the product, and the build fails if it grows.

This is **not a novel idea**, and the project record says so plainly. Colour
pickers are a crowded category. It competes on permission footprint and craft.
See [GATE-1.md](GATE-1.md) for how that conclusion was reached, including the
idea that was killed on verified prior art to get here.

## Layout

```
src/
  manifest.json          base manifest; Firefox overlay lives in build/build.mjs
  lib/color.js           sRGB → HSL / OKLab / OKLCh, pure functions
  lib/browser.js         extension API shim, settings, capture
  popup/                 the instrument panel
  options/               settings and the capability statement
  legal/privacy.html     the policy, shipped inside the extension
  icons/                 generated from the logo, never hand-edited
assets/
  logo.png               prepared source art (not shipped)
build/
  png.mjs                stdlib-only PNG decode / trim / resample / encode
  make-icons.mjs         derives the four icon sizes from the logo
  prepare-logo.py        one-off: JPEG to alpha-keyed PNG (needs Pillow)
  build.mjs              manifest merge, invariant checks, zip
legal/                   policy, terms, licence, permission justifications
store/                   listing copy and asset specs for both stores
docs/                    this file and the architecture notes
```

## Commands

| Command | Does |
|---|---|
| `npm run build` | both store artifacts, with invariant checks |
| `npm run icons` | regenerate icons only |
| `npm run check` | syntax-check every module |

## The invariants

The build refuses to package if any of these break:

- any network API in shipped code
- any remote `src`/`href`/`@import` in shipped markup
- `storage.sync` anywhere
- any permission beyond `activeTab` and `storage`
- `host_permissions` or `content_scripts` present at all

These are not style rules. Each one is a claim made to users and to store
reviewers, so it is tested rather than trusted. The extension's own name is a
claim about the last three.

## Documentation

- [ARCHITECTURE.md](ARCHITECTURE.md) — how it works and why it is shaped this way

## Verifying the claims

Nothing here has to be taken on trust:

- **No site access** — read `src/manifest.json`. There is no `host_permissions`
  key and no `content_scripts` key. Your browser will tell you the same thing on
  its own extension details page.
- **No network** — the CSP declares `connect-src 'none'`, which the browser
  enforces. `npm run build` additionally fails if any network API appears in the
  source.
- **Nothing synced** — only `storage.local` is used, and the build fails if
  `storage.sync` appears anywhere.
- **No build step** — the JavaScript in the package is the JavaScript in `src/`,
  byte for byte. There is no bundler, minifier, or transpiler to hide behind.

## Licence

Apache-2.0. See [../legal/LICENSE](../legal/LICENSE). The patent grant and its
retaliation clause are the reason for choosing it over MIT.
