# Permission justifications

Text to paste into the Chrome Web Store and Firefox AMO review fields.

Every permission in the manifest is used in shipped code. There are no
speculative, future-use, or copy-pasted permissions. The build fails if the
permission set grows beyond what is listed here — see the `verify` function in
`build/build.mjs`.

---

## `activeTab`

**Store field text:**

> The extension captures a single image of the visible area of the tab the user
> invokes it on, so the user can sample a colour from a pixel in that image.
> `activeTab` grants this access only after the user explicitly clicks the
> extension's toolbar button, and only for that one tab. The extension holds no
> standing access to any site.

**Where it is used:** `src/lib/browser.js` → `captureVisible()`, calling
`tabs.captureVisibleTab`. Invoked from `src/popup/popup.js` → `takeReading()`,
which runs only from a click on the "Take a reading" button.

**Why a narrower permission will not work:** there is no narrower permission.
`activeTab` is the minimum grant that permits reading the rendered tab, and it
is scoped to a single user gesture on a single tab.

**Why we did not request host permissions:** competing colour pickers request
`<all_urls>` because they inject a content script into every page to read
pixels. This extension injects nothing, so it needs no host access. Declining
that access is the product's central design decision, not an oversight.

---

## `storage`

**Store field text:**

> The extension stores the user's recent colour readings, their preferred
> notation, and whether the first-run introduction has been dismissed. All of it
> is written to local extension storage on the user's own device. Nothing is
> transmitted anywhere.

**Where it is used:** `src/lib/browser.js` → `readSettings()`,
`writeSettings()`, `recordSwatch()`, `clearSwatches()`, all against
`storage.local`.

**Why not `storage.sync`:** synchronised storage would transmit the user's data
off their device to the browser vendor's servers. That would falsify the
extension's central claim and its name. `storage.sync` is banned in this
codebase and the build fails if it appears.

---

## Permissions deliberately NOT requested

Reviewers sometimes ask why an extension of this type lacks permissions its
competitors hold. The answers:

| Not requested | Why it is not needed |
|---|---|
| `<all_urls>` / host permissions | Nothing is injected into any page, so no host access is required. |
| `scripting` | No script is ever injected. The capture is read in the popup's own context. |
| `tabs` | `activeTab` already supplies the active tab's URL after invocation, which is all that is needed to decide whether capture is possible. |
| `downloads` | Values go to the clipboard. Nothing is written to disk. |
| `clipboardWrite` | Not required: `navigator.clipboard.writeText` works from the popup's own document without it. |
| `offscreen` | No background document exists. |
| `alarms`, `idle`, `notifications` | No background behaviour of any kind. |

There is **no background script and no service worker.** The extension does
nothing at all when its popup is closed.

---

## Single-purpose statement

For the Chrome Web Store's single-purpose requirement:

> The extension has one purpose: to let the user read the colour of a pixel on
> the page they are looking at, and copy that value. Every feature — the loupe,
> the notation switch, the saved readings — serves that one purpose. There is no
> unrelated bundled functionality.

---

## Data-use certification

Both stores require an affirmative statement about data handling. The truthful
answers for this extension:

- Does it collect personally identifiable information? **No.**
- Health information? **No.**
- Financial information? **No.**
- Authentication information? **No.**
- Personal communications? **No.**
- Location? **No.**
- Web history? **No.** The extension never records which pages were visited.
  A captured frame exists in memory only while the popup is open.
- User activity (clicks, keystrokes, mouse position)? **No.**
- Website content? **This needs care.** The extension reads one rendered image
  of a page at the user's explicit request, in order to sample a pixel from it.
  That image is held in memory, never stored, and never transmitted. If a store
  form requires a yes/no on "website content", answer **yes** and use the
  clarification below, because a rendered capture is website content even though
  nothing is retained.

**Clarification text:**

> The extension reads one image of the visible tab area when the user clicks its
> button, solely to let the user sample a colour from it. The image is held in
> memory for the lifetime of the popup, is never written to storage, and is never
> transmitted. No page text, URL, form data, or browsing history is read,
> retained, or sent anywhere.

- Is data sold or transferred to third parties? **No.**
- Is data used or transferred for purposes unrelated to the single purpose?
  **No.**
- Is data used or transferred to determine creditworthiness or for lending?
  **No.**

The Limited Use requirement tightened on 1 August 2026 from "necessary" to
"strictly necessary" for the disclosed single purpose. Reading one frame the
user explicitly asked to sample meets that bar; nothing else is read at all.

---

## Publisher details

Settled and applied throughout the legal set:

- Publisher: Karen Contreras Cubas
- Contact: karenc.cubas@gmail.com
- Published: 17 August 2026
- Firefox add-on id: `{002e9113-2788-4950-9256-f1d83b032d4d}` — permanent for the
  life of the add-on; never regenerate it.

One item still outstanding: a hosted privacy-policy URL. Chrome requires a URL,
not pasted text. Upload `legal/privacy-policy.html` — it is self-contained and
loads nothing from any other origin — and record the address.
