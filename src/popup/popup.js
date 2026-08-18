/**
 * The instrument panel.
 *
 * Flow: open → take a reading (one capture of the visible frame) → move the
 * loupe → commit. The capture never leaves this popup, is never written to
 * storage, and is discarded when the popup closes.
 */

import { FORMATS, formatAll, inkFor, parseHex } from '../lib/color.js';
import {
  activeTab,
  captureVisible,
  isCapturable,
  readSettings,
  recordSwatch,
  writeSettings,
} from '../lib/browser.js';

const el = (id) => /** @type {HTMLElement} */ (document.getElementById(id));

const ui = {
  panel: el('panel'),
  field: el('field'),
  fieldNote: el('field-note'),
  notations: el('notations'),
  stage: el('stage'),
  canvas: /** @type {HTMLCanvasElement} */ (el('canvas')),
  loupe: el('loupe'),
  takeHost: el('take-host'),
  tip: el('take-tip'),
  onboarding: el('onboarding'),
  take: /** @type {HTMLButtonElement} */ (el('take')),
  copyHint: el('copy-hint'),
  feedback: el('feedback'),
  history: el('history'),
  swatches: el('swatches'),
};

/** Magnification of the loupe, in screen pixels per captured pixel. */
const ZOOM = 8;

/**
 * The notation rows, resolved once.
 *
 * renderReading runs on every pointermove. Re-querying four rows and their
 * value cells on each one is eight DOM lookups per frame for elements that
 * never change.
 *
 * @type {Map<import('../lib/color.js').Format, { row: Element, value: Element }>}
 */
const rows = new Map(
  FORMATS.flatMap((name) => {
    const row = ui.notations.querySelector(`[data-format="${name}"]`);
    const value = row?.querySelector('dd');
    return row && value ? [[name, { row, value }]] : [];
  }),
);

const state = {
  /** @type {import('../lib/color.js').Format} */
  format: 'hex',
  /** @type {{ r: number, g: number, b: number } | null} */
  reading: null,
  /** @type {ImageData | null} */
  pixels: null,
  /** Crosshair position in captured-image coordinates. */
  cursor: { x: 0, y: 0 },
  committed: false,
};

/* -- Rendering ---------------------------------------------------------- */

function renderReading() {
  const rgb = state.reading;

  if (!rgb) {
    ui.field.style.removeProperty('background-color');
    ui.field.removeAttribute('data-ink');
    ui.field.setAttribute('aria-label', 'No reading taken');
    ui.fieldNote.textContent = 'no reading';
    ui.notations.hidden = true;
    ui.copyHint.hidden = true;
    return;
  }

  const values = formatAll(rgb);

  ui.field.style.backgroundColor = values.hex;
  ui.field.setAttribute('data-ink', inkFor(rgb));
  ui.field.setAttribute('aria-label', `Reading: ${values[state.format]}`);
  ui.fieldNote.textContent = state.committed ? 'reading' : 'preview';

  ui.notations.hidden = false;
  ui.copyHint.hidden = false;

  for (const [name, { row, value }] of rows) {
    row.setAttribute('data-active', String(name === state.format));
    value.textContent = values[name];
  }
}

/**
 * @param {{ hex: string, t: number }[]} swatches
 */
function renderHistory(swatches) {
  ui.swatches.replaceChildren();

  if (!swatches.length) {
    ui.history.hidden = true;
    return;
  }

  ui.history.hidden = false;

  for (const swatch of swatches) {
    const li = document.createElement('li');
    const button = document.createElement('button');

    button.type = 'button';
    button.className = 'swatch';
    button.style.backgroundColor = swatch.hex;
    button.title = swatch.hex;
    button.setAttribute('aria-label', `Reuse ${swatch.hex}`);

    button.addEventListener('click', () => {
      const rgb = parseHex(swatch.hex);
      if (!rgb) return;
      state.reading = rgb;
      state.committed = true;
      renderReading();
      void copyActive();
    });

    li.append(button);
    ui.swatches.append(li);
  }
}

/**
 * @param {string} message
 */
function say(message) {
  ui.feedback.textContent = message;
  if (!message) return;
  window.setTimeout(() => {
    if (ui.feedback.textContent === message) ui.feedback.textContent = '';
  }, 2000);
}

/* -- Clipboard ---------------------------------------------------------- */

async function copyActive() {
  if (!state.reading) return;
  const value = formatAll(state.reading)[state.format];

  try {
    await navigator.clipboard.writeText(value);
    say('copied');
  } catch {
    // Clipboard can be refused when the popup loses focus. Say so plainly
    // rather than pretending the copy happened.
    say('copy blocked');
  }
}

/* -- Capture ------------------------------------------------------------ */

async function takeReading() {
  if (isUnavailable()) return;

  ui.take.disabled = true;
  say('reading');

  try {
    const dataUrl = await captureVisible();
    const image = new Image();

    await new Promise((resolve, reject) => {
      image.onload = () => resolve(undefined);
      image.onerror = () => reject(new Error('The captured frame could not be read.'));
      image.src = dataUrl;
    });

    // A zero-dimension capture yields an empty pixel buffer, and every sample
    // from it is undefined — which formats as "#NaNNaNNaN": a value that looks
    // like a reading and is not one. Refuse it here instead.
    if (!image.naturalWidth || !image.naturalHeight) {
      throw new Error('The captured frame was empty. Try again.');
    }

    const ctx = ui.canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('This browser did not provide a 2D canvas context.');

    ui.canvas.width = image.naturalWidth;
    ui.canvas.height = image.naturalHeight;
    ctx.drawImage(image, 0, 0);

    state.pixels = ctx.getImageData(0, 0, ui.canvas.width, ui.canvas.height);
    state.cursor = {
      x: Math.floor(ui.canvas.width / 2),
      y: Math.floor(ui.canvas.height / 2),
    };
    state.committed = false;

    setAvailable();
    ui.stage.hidden = false;
    ui.take.textContent = 'Take another';
    ui.canvas.focus();

    sampleAt(state.cursor.x, state.cursor.y);
    say('');
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);

    // Off-limits pages are permanent: mark the control unavailable and explain
    // on hover. Anything else is transient, so the control stays live and the
    // real error goes to the status line where it can be read and reported.
    const offLimits =
      /cannot be scripted|not allowed|permission|<all_urls>|activeTab|denied|restricted/i.test(
        message,
      );

    if (offLimits) {
      setUnavailable('Website cannot be read');
      say('');
    } else {
      say(message.slice(0, 80));
    }
  } finally {
    ui.take.disabled = false;
  }
}

/**
 * Read one pixel and preview it, without committing.
 *
 * @param {number} x
 * @param {number} y
 */
function sampleAt(x, y) {
  if (!state.pixels) return;

  const cx = Math.max(0, Math.min(ui.canvas.width - 1, Math.round(x)));
  const cy = Math.max(0, Math.min(ui.canvas.height - 1, Math.round(y)));

  state.cursor = { x: cx, y: cy };

  const i = (cy * state.pixels.width + cx) * 4;
  state.reading = {
    r: state.pixels.data[i],
    g: state.pixels.data[i + 1],
    b: state.pixels.data[i + 2],
  };
  state.committed = false;

  positionLoupe(cx, cy);
  renderReading();
}

/**
 * @param {number} cx captured-image x
 * @param {number} cy captured-image y
 */
function positionLoupe(cx, cy) {
  const rect = ui.canvas.getBoundingClientRect();
  const stageRect = ui.stage.getBoundingClientRect();

  const scale = rect.width / ui.canvas.width;
  const screenX = (cx + 0.5) * scale + (rect.left - stageRect.left);
  const screenY = (cy + 0.5) * scale + (rect.top - stageRect.top);

  const size = ui.loupe.width;
  const half = size / 2;

  // Draw only the region under the crosshair, magnified. The source window is
  // size/ZOOM pixels square — about 9 — regardless of how large the capture is.
  const ctx = ui.loupe.getContext('2d');
  if (ctx) {
    const span = Math.max(1, Math.round(size / ZOOM));
    const sx = cx - (span - 1) / 2;
    const sy = cy - (span - 1) / 2;

    ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, 0, size, size);
    ctx.drawImage(ui.canvas, sx, sy, span, span, 0, 0, size, size);
  }

  // Keep the loupe inside the stage: at the top edge it flips below the
  // crosshair rather than being clipped off the panel.
  const above = screenY - half - size;
  const top = above < 0 ? screenY + half : above;

  ui.loupe.style.left = `${Math.max(0, Math.min(stageRect.width - size, screenX - half))}px`;
  ui.loupe.style.top = `${top}px`;
  ui.loupe.setAttribute('data-visible', 'true');
}

async function commitReading() {
  if (!state.reading) return;

  state.committed = true;
  renderReading();

  // Copy FIRST, before any await on storage. Clipboard writes are tied to the
  // user gesture that triggered them, and putting a storage round-trip in front
  // of the write is how that association gets lost. Storage can wait; the
  // clipboard cannot.
  await copyActive();

  const { hex } = formatAll(state.reading);
  const settings = await recordSwatch(hex);
  renderHistory(settings.swatches);

  // The first-run note retires itself once the user has actually done the
  // thing it describes. It never needed a button to dismiss it.
  if (!ui.onboarding.hidden) {
    ui.onboarding.hidden = true;
    await writeSettings({ seenOnboarding: true });
  }
}

/* -- Blocked state ------------------------------------------------------ */

/**
 * Mark the primary action unavailable, with the reason on hover and focus.
 *
 * This replaced a full "this page cannot be read" panel. The state belongs on
 * the control it affects, not in a paragraph competing for the top of the panel
 * — and a panel that appears wrongly is far more alarming than a greyed button
 * that explains itself when you reach for it.
 *
 * `aria-disabled` rather than `disabled`: the control stays focusable so a
 * keyboard user can reach it and hear why, and the host keeps receiving hover.
 *
 * @param {string} reason short, shown in the tooltip
 */
function setUnavailable(reason) {
  ui.tip.textContent = reason;
  ui.take.setAttribute('aria-disabled', 'true');
  ui.take.setAttribute('aria-describedby', 'take-tip');
  ui.stage.hidden = true;
}

/** Return the primary action to normal. */
function setAvailable() {
  ui.take.removeAttribute('aria-disabled');
  ui.take.removeAttribute('aria-describedby');
  ui.tip.hidden = true;
}

/** @returns {boolean} */
function isUnavailable() {
  return ui.take.getAttribute('aria-disabled') === 'true';
}

/*
  The native EyeDropper screen picker is deliberately NOT offered.

  Opening it from an extension popup dismisses that popup, which destroys the
  document the pending promise belongs to — so the picked colour has nowhere to
  return to and the control fails silently. A button that appears to work and
  does nothing is worse than an absent one.

  It also sat badly with Chrome's single-purpose rule: sampling anywhere on
  screen, including outside the browser, is a broader purpose than reading a
  colour from the page you are on.

  The capture path is the whole product on both browsers, which is what the
  listings claim.
*/

/* -- Wiring ------------------------------------------------------------- */

ui.canvas.addEventListener('pointermove', (event) => {
  const rect = ui.canvas.getBoundingClientRect();
  const scale = ui.canvas.width / rect.width;
  sampleAt((event.clientX - rect.left) * scale, (event.clientY - rect.top) * scale);
});

ui.canvas.addEventListener('pointerleave', () => {
  ui.loupe.setAttribute('data-visible', 'false');
});

ui.canvas.addEventListener('click', () => {
  void commitReading();
});

ui.canvas.addEventListener('keydown', (event) => {
  const step = event.shiftKey ? 10 : 1;
  const { x, y } = state.cursor;

  switch (event.key) {
    case 'ArrowLeft':
      sampleAt(x - step, y);
      break;
    case 'ArrowRight':
      sampleAt(x + step, y);
      break;
    case 'ArrowUp':
      sampleAt(x, y - step);
      break;
    case 'ArrowDown':
      sampleAt(x, y + step);
      break;
    case 'Enter':
    case ' ':
      void commitReading();
      break;
    default:
      return;
  }

  event.preventDefault();
});

ui.notations.addEventListener('click', (event) => {
  const target = /** @type {HTMLElement} */ (event.target);
  const row = target.closest('[data-format]');
  if (!row) return;

  const next = /** @type {import('../lib/color.js').Format} */ (
    row.getAttribute('data-format')
  );

  state.format = next;
  renderReading();
  void writeSettings({ format: next });
});

ui.take.addEventListener('click', () => {
  void takeReading();
});

/*
  Enter copies, from anywhere in the panel.

  The canvas has its own Enter handling (it commits the pixel under the
  crosshair), so this only steps in when focus is elsewhere — and never when a
  button has focus, where Enter must keep meaning "press this button".
*/
document.addEventListener('keydown', (event) => {
  if (event.key !== 'Enter') return;
  if (!state.reading) return;

  const target = /** @type {HTMLElement | null} */ (event.target);
  if (target === ui.canvas) return;
  if (target?.closest('button, a, input, select, textarea')) return;

  event.preventDefault();
  void copyActive();
});

/*
  The tooltip is driven by the host, because a control marked unavailable still
  needs to explain itself. Focus is covered as well as hover, so the reason is
  reachable without a mouse.
*/
const showTip = () => {
  if (isUnavailable()) ui.tip.hidden = false;
};

const hideTip = () => {
  ui.tip.hidden = true;
};

ui.takeHost.addEventListener('pointerenter', showTip);
ui.takeHost.addEventListener('pointerleave', hideTip);
ui.take.addEventListener('focus', showTip);
ui.take.addEventListener('blur', hideTip);


/* -- Start -------------------------------------------------------------- */

async function start() {
  const settings = await readSettings();

  state.format = settings.format;
  renderReading();
  renderHistory(settings.swatches);

  if (!settings.seenOnboarding) ui.onboarding.hidden = false;

  // Advisory only. `tab.url` is not reliably populated without the broader
  // `tabs` permission, and activeTab's grant timing differs between browsers —
  // so an absent URL must never be treated as "blocked". When we can see the
  // URL and it is one no extension may read, say so up front; otherwise stay
  // quiet and let the capture attempt produce the real answer.
  const tab = await activeTab();

  if (tab?.url && !isCapturable(tab.url)) {
    setUnavailable('Website cannot be read');
  }
}

void start();
