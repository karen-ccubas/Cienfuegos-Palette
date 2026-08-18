/**
 * WebExtension API access.
 *
 * Deliberately not `webextension-polyfill`: that package is archived, and
 * Chrome now ships `browser` natively. Chrome shipped it once in 136 and rolled
 * it back — defining `browser` stopped the polyfill wrapping before
 * promise-returning listeners were ready — which is reason enough to own three
 * lines rather than a dependency's lifecycle.
 */

/** @type {typeof chrome} */
export const api =
  typeof globalThis.browser !== 'undefined' ? globalThis.browser : globalThis.chrome;

/**
 * Whether this runtime resolves extension APIs as promises.
 *
 * Probed once rather than sniffed from a version. `getPlatformInfo` stands in
 * for the whole surface, which is an assumption — but every API this module
 * touches follows the same convention on both engines, and `call` handles
 * either shape regardless, so a wrong answer costs nothing.
 */
const RETURNS_PROMISES = (() => {
  try {
    const probe = api.runtime.getPlatformInfo();
    if (typeof probe?.then !== 'function') return false;
    // Settle it. An unhandled rejection at module load would surface in the
    // console of an extension whose whole pitch is that it does nothing odd.
    probe.catch(() => {});
    return true;
  } catch {
    return false;
  }
})();

/**
 * Call an extension API as a promise, whichever convention the engine uses.
 *
 * Callback-style runtimes get `runtime.lastError` surfaced as a rejection, so
 * callers have one error channel instead of two.
 *
 * @template T
 * @param {(...args: any[]) => any} fn
 * @param {object} thisArg
 * @param {...any} args
 * @returns {Promise<T>}
 */
function call(fn, thisArg, ...args) {
  if (RETURNS_PROMISES) {
    return Promise.resolve(fn.apply(thisArg, args));
  }

  return new Promise((resolve, reject) => {
    fn.apply(thisArg, [
      ...args,
      (/** @type {T} */ result) => {
        const err = api.runtime.lastError;
        if (err) {
          reject(new Error(err.message));
        } else {
          resolve(result);
        }
      },
    ]);
  });
}

/**
 * Capture the visible area of the active tab as a data URL.
 *
 * This is the whole permission story of the product. `captureVisibleTab`
 * against the active window is what `activeTab` grants after the user invokes
 * the extension — no host permissions, no content script, no page access of
 * any kind beyond the single frame the user asked us to read.
 *
 * @returns {Promise<string>} a PNG data URL
 */
export function captureVisible() {
  // Pass ONLY the options object. `windowId` is optional, but passing an
  // explicit `undefined` in its place is not the same as omitting it: Firefox
  // type-checks extension API parameters strictly and rejects `undefined` where
  // a windowId is expected, which fails the capture on every page. Chrome
  // tolerates it, so this reads as working until you test the other browser.
  return call(api.tabs.captureVisibleTab, api.tabs, { format: 'png' });
}

/**
 * Whether the current page can be captured at all.
 *
 * Browser-internal pages (`chrome://`, `about:`, the extension gallery, other
 * extensions' pages) are off limits to every extension by browser policy, with
 * no workaround and no permission that unlocks them. The UI treats this as a
 * first-class state rather than an error, so this predicate exists to drive
 * that state before a capture is attempted.
 *
 * @param {string | undefined} url
 * @returns {boolean}
 */
export function isCapturable(url) {
  if (!url) return false;

  const blocked = [
    'chrome://',
    'chrome-extension://',
    'about:',
    'moz-extension://',
    'edge://',
    'brave://',
    'view-source:',
    'devtools://',
  ];

  if (blocked.some((prefix) => url.startsWith(prefix))) return false;

  // Both stores block extension script access to their own listings.
  if (url.startsWith('https://chromewebstore.google.com/')) return false;
  if (url.startsWith('https://chrome.google.com/webstore')) return false;
  if (url.startsWith('https://addons.mozilla.org/')) return false;

  return true;
}

/**
 * The active tab in the current window.
 *
 * @returns {Promise<chrome.tabs.Tab | undefined>}
 */
export async function activeTab() {
  const tabs = await call(api.tabs.query, api.tabs, {
    active: true,
    currentWindow: true,
  });
  return Array.isArray(tabs) ? tabs[0] : undefined;
}

/* -------------------------------------------------------------------------
 * Settings
 *
 * `storage.local` only. `storage.sync` is forbidden in this product: it would
 * transmit user data off the device and falsify the central claim that nothing
 * leaves the browser. That is a product invariant, not a preference, and the
 * build verifies it.
 * ---------------------------------------------------------------------- */

/** Current shape of the stored record. Bump when the shape changes. */
const SCHEMA = 1;

/**
 * @typedef {object} Swatch
 * @property {string} hex   canonical `#rrggbb`
 * @property {number} t     epoch milliseconds, integer
 */

/**
 * @typedef {object} Settings
 * @property {number} schema
 * @property {Swatch[]} swatches
 * @property {import('./color.js').Format} format
 * @property {boolean} seenOnboarding
 */

/** @type {Settings} */
const DEFAULTS = {
  schema: SCHEMA,
  swatches: [],
  format: 'hex',
  seenOnboarding: false,
};

/** How many swatches the history keeps before dropping the oldest. */
export const HISTORY_LIMIT = 24;

/** Canonical `#rrggbb`, lowercase. Anything else is not a swatch. */
const HEX = /^#[0-9a-f]{6}$/;

/** The notations the readout can display. Kept in step with color.js FORMATS. */
const VALID_FORMATS = ['hex', 'rgb', 'hsl', 'oklch'];

/**
 * Coerce whatever is in storage into a well-formed record.
 *
 * Nothing can write malformed data here today — no content script, no
 * messaging, no sync. This guards the case that outlives that: a schema change,
 * a partial write, or hand-edited storage should fall back to defaults rather
 * than put an unexpected string on the panel. Fields are read individually, so
 * a `__proto__` key in stored JSON never reaches a prototype.
 *
 * @param {unknown} stored
 * @returns {Settings}
 */
function sanitise(stored) {
  const raw = /** @type {Record<string, unknown>} */ (
    stored && typeof stored === 'object' ? stored : {}
  );

  const swatches = Array.isArray(raw.swatches)
    ? raw.swatches
        .filter(
          (s) =>
            s &&
            typeof s === 'object' &&
            typeof (/** @type {any} */ (s).hex) === 'string' &&
            HEX.test(/** @type {any} */ (s).hex) &&
            Number.isFinite(/** @type {any} */ (s).t),
        )
        .slice(0, HISTORY_LIMIT)
        .map((s) => ({
          hex: /** @type {any} */ (s).hex,
          t: /** @type {any} */ (s).t,
        }))
    : [];

  const format = VALID_FORMATS.includes(/** @type {any} */ (raw.format))
    ? /** @type {import('./color.js').Format} */ (raw.format)
    : DEFAULTS.format;

  return {
    schema: SCHEMA,
    swatches,
    format,
    seenOnboarding: raw.seenOnboarding === true,
  };
}

/**
 * Read settings, filling in any absent or malformed field from defaults.
 *
 * @returns {Promise<Settings>}
 */
export async function readSettings() {
  return sanitise(await call(api.storage.local.get, api.storage.local, DEFAULTS));
}

/**
 * Merge a partial update into stored settings.
 *
 * @param {Partial<Settings>} patch
 * @returns {Promise<Settings>}
 */
export async function writeSettings(patch) {
  const next = { ...(await readSettings()), ...patch, schema: SCHEMA };
  await call(api.storage.local.set, api.storage.local, next);
  return next;
}

/**
 * Record a colour in history, most recent first.
 *
 * Re-picking a colour already in history moves it to the front rather than
 * duplicating it: the list is a working set, not a log.
 *
 * @param {string} hex canonical `#rrggbb`
 * @returns {Promise<Settings>}
 */
export async function recordSwatch(hex) {
  const { swatches } = await readSettings();
  const without = swatches.filter((s) => s.hex !== hex);
  const next = [{ hex, t: Date.now() }, ...without].slice(0, HISTORY_LIMIT);
  return writeSettings({ swatches: next });
}

/**
 * Remove every stored swatch.
 *
 * @returns {Promise<Settings>}
 */
export function clearSwatches() {
  return writeSettings({ swatches: [] });
}
