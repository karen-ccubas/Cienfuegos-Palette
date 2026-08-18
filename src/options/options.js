/**
 * Settings.
 *
 * Two controls and a statement of capability. The statement is the point: this
 * is the one surface with room to say plainly what the extension can and cannot
 * reach, and those sentences must stay true to the manifest. The build enforces
 * the manifest side; keeping this copy honest is a review item, noted in
 * docs/SUBMISSION-CHECKLIST.md.
 */

import { FORMATS } from '../lib/color.js';
import {
  HISTORY_LIMIT,
  clearSwatches,
  readSettings,
  writeSettings,
} from '../lib/browser.js';

const el = (id) => /** @type {HTMLElement} */ (document.getElementById(id));

const ui = {
  formats: el('formats'),
  historyCount: el('history-count'),
  clear: /** @type {HTMLButtonElement} */ (el('clear')),
  feedback: el('feedback'),
};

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

/**
 * @param {number} count
 */
function renderCount(count) {
  ui.historyCount.textContent = count
    ? `${count} of ${HISTORY_LIMIT} saved on this device.`
    : 'No readings saved.';
  ui.clear.disabled = count === 0;
}

/**
 * @param {import('../lib/color.js').Format} active
 */
function renderFormats(active) {
  ui.formats.replaceChildren();

  for (const name of FORMATS) {
    const button = document.createElement('button');

    button.type = 'button';
    button.className = 'choice';
    button.textContent = name;
    button.setAttribute('role', 'radio');
    button.setAttribute('aria-checked', String(name === active));

    button.addEventListener('click', async () => {
      await writeSettings({ format: name });
      renderFormats(name);
      say('saved');
    });

    ui.formats.append(button);
  }
}

ui.clear.addEventListener('click', async () => {
  const settings = await clearSwatches();
  renderCount(settings.swatches.length);
  say('cleared');
});

async function start() {
  const settings = await readSettings();
  renderFormats(settings.format);
  renderCount(settings.swatches.length);
}

void start();
