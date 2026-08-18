/**
 * Build both store artifacts.
 *
 * There is no bundler, no minifier, and no transpiler here, and that is a
 * deliberate submission decision rather than a shortcut. Firefox AMO requires
 * source-code submission for any add-on built with "tools that generate a
 * single file from other files" or "any other custom tool that takes files,
 * applies pre-processing, and generates file(s)" — which obligates a
 * byte-reproducible build on Mozilla's own pinned environment. Shipping the
 * sources verbatim means that requirement never fires, and Chrome's review is
 * faster for the same reason.
 *
 * This script therefore only ever: copies files, swaps in a per-browser
 * manifest, and zips. The shipped JavaScript is the JavaScript in `src/`.
 *
 * It also enforces the product's invariants (see `verify`). Those checks are
 * the reason the store listing's claims can be made at all: "never opens a
 * connection" is a representation to consumers, not marketing copy, so it is
 * tested rather than asserted.
 *
 * Zip containers are written by hand with `node:zlib`. A dependency-free build
 * is part of the same audit story as the generated icons.
 */

import { deflateRawSync } from 'node:zlib';
import {
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { makeIcons } from './make-icons.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const SRC = join(ROOT, 'src');
const DIST = join(ROOT, 'dist');

/**
 * Firefox-only manifest additions.
 *
 * `gecko.id` is mandatory for MV3 signing — AMO no longer assigns one — and is
 * separately required for storage to behave. `data_collection_permissions` has
 * been mandatory for all new extensions since 3 November 2025; an add-on that
 * collects nothing must say so explicitly, because silence is not compliance.
 */
const GECKO = {
  browser_specific_settings: {
    gecko: {
      // Permanent for the life of the add-on. AMO accepts either an email-like
      // string or a UUID; a UUID is used because it needs no domain to be
      // legitimately unique, and the publisher owns no domain to anchor an
      // address to. Generated once, on 2026-08-17. DO NOT REGENERATE — changing
      // it makes AMO treat this as a different add-on, orphaning every install.
      id: '{002e9113-2788-4950-9256-f1d83b032d4d}',
      // 140.0, not 121.0. Two independent floors, and the higher wins:
      //   - `tabs.captureVisibleTab` required `<all_urls>` in Firefox 125 and
      //     earlier. On 121-125 this extension would install and every capture
      //     would fail forever, because activeTab alone was not accepted.
      //   - `data_collection_permissions` needs 140.
      strict_min_version: '140.0',
      data_collection_permissions: {
        required: ['none'],
      },
    },
    // Android needs its own floor. `data_collection_permissions` did not exist
    // in Firefox for Android until 142, so declaring the desktop minimum of 140
    // here would promise support on Android builds that cannot honour the
    // declaration — which `web-ext lint` flags.
    gecko_android: {
      strict_min_version: '142.0',
    },
  },
};

/* -- File walking -------------------------------------------------------- */

/**
 * @param {string} dir
 * @returns {string[]} absolute file paths
 */
function walk(dir) {
  /** @type {string[]} */
  const out = [];

  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      out.push(...walk(full));
    } else {
      out.push(full);
    }
  }

  return out;
}

/* -- Zip ----------------------------------------------------------------- */

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

/**
 * @param {Buffer} buf
 * @returns {number}
 */
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

/**
 * Write a ZIP archive from a set of in-memory entries.
 *
 * Timestamps are fixed rather than taken from the clock, so two builds of the
 * same sources produce identical bytes. That makes the artifact diffable, which
 * matters when a reviewer wants to confirm a submitted zip matches the repo.
 *
 * @param {{ name: string, data: Buffer }[]} entries
 * @returns {Buffer}
 */
function zip(entries) {
  /** @type {Buffer[]} */
  const chunks = [];
  /** @type {Buffer[]} */
  const central = [];

  let offset = 0;

  // MS-DOS time/date for 1980-01-01 00:00:00, the epoch of the ZIP format.
  const DOS_TIME = 0;
  const DOS_DATE = 33;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const deflated = deflateRawSync(entry.data, { level: 9 });
    const crc = crc32(entry.data);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4); // version needed
    local.writeUInt16LE(0, 6); // flags
    local.writeUInt16LE(8, 8); // deflate
    local.writeUInt16LE(DOS_TIME, 10);
    local.writeUInt16LE(DOS_DATE, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(deflated.length, 18);
    local.writeUInt32LE(entry.data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);

    chunks.push(local, nameBuf, deflated);

    const dir = Buffer.alloc(46);
    dir.writeUInt32LE(0x02014b50, 0);
    dir.writeUInt16LE(20, 4); // version made by
    dir.writeUInt16LE(20, 6); // version needed
    dir.writeUInt16LE(0, 8);
    dir.writeUInt16LE(8, 10);
    dir.writeUInt16LE(DOS_TIME, 12);
    dir.writeUInt16LE(DOS_DATE, 14);
    dir.writeUInt32LE(crc, 16);
    dir.writeUInt32LE(deflated.length, 20);
    dir.writeUInt32LE(entry.data.length, 24);
    dir.writeUInt16LE(nameBuf.length, 28);
    dir.writeUInt16LE(0, 30); // extra
    dir.writeUInt16LE(0, 32); // comment
    dir.writeUInt16LE(0, 34); // disk
    dir.writeUInt16LE(0, 36); // internal attrs
    dir.writeUInt32LE(0, 38); // external attrs
    dir.writeUInt32LE(offset, 42);

    central.push(dir, nameBuf);

    offset += local.length + nameBuf.length + deflated.length;
  }

  const centralBuf = Buffer.concat(central);

  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);

  return Buffer.concat([...chunks, centralBuf, end]);
}

/* -- Invariants ---------------------------------------------------------- */

/**
 * Remove comments and string bodies from source before scanning it.
 *
 * Without this the checks below fire on their own documentation — the first
 * run of this build flagged `lib/browser.js` for "using" storage.sync, in a
 * comment that exists to say storage.sync is forbidden. Loosening the pattern
 * would have been the wrong fix: a check that cannot match the real call is
 * not a check. So the scanner reads code only.
 *
 * String bodies are preserved, because a dynamic import of a remote URL is a
 * real finding. A bare URL *literal* is not: `isCapturable` compares against
 * store URLs to decide whether a page can be read at all, and comparing a
 * string is not opening a connection. The checks below therefore look for the
 * network APIs themselves, not for the shape of a URL.
 *
 * @param {string} source
 * @returns {string}
 */
function stripComments(source) {
  let out = '';
  let i = 0;

  /** @type {'code' | 'line' | 'block' | 'single' | 'double' | 'tick' | 'regex'} */
  let mode = 'code';

  /**
   * Last significant character emitted, used to tell a regex literal from a
   * division operator.
   *
   * Without this the stripper fails OPEN: a regex containing a slash-star, such
   * as /a\/*b/, reads as the start of a block comment, and everything up to the
   * next star-slash is deleted — taking any real network call in that range
   * with it. That was demonstrated against this build, not theorised: a literal
   * fetch() to an external host shipped while the build printed
   * "invariants: no network".
   */
  let prev = '';

  /** True when a `/` in this position begins a regex rather than divides. */
  const regexCanStart = () => prev === '' || '(,=:[!&|?{};+-*%~^<>'.includes(prev);

  while (i < source.length) {
    const c = source[i];
    const next = source[i + 1];

    if (mode === 'code') {
      if (c === '/' && next === '/') {
        mode = 'line';
        i += 2;
        continue;
      }
      // `/*` is unambiguous: a regex literal cannot open with a quantifier, so
      // this is always a block comment and never a regex. Checking it first is
      // what keeps a file-leading /** doc comment from being read as a regex.
      if (c === '/' && next === '*') {
        mode = 'block';
        i += 2;
        continue;
      }
      if (c === '/' && regexCanStart()) {
        mode = 'regex';
        out += c;
        i += 1;
        continue;
      }

      if (c === "'") mode = 'single';
      else if (c === '"') mode = 'double';
      else if (c === '`') mode = 'tick';

      out += c;
      if (!/\s/.test(c)) prev = c;
      i += 1;
      continue;
    }

    if (mode === 'regex') {
      if (c === '\\') {
        out += source.slice(i, i + 2);
        i += 2;
        continue;
      }
      // A character class may contain an unescaped slash; skip to its end.
      if (c === '[') {
        let j = i + 1;
        while (j < source.length && source[j] !== ']') {
          if (source[j] === '\\') j += 1;
          j += 1;
        }
        out += source.slice(i, j + 1);
        i = j + 1;
        continue;
      }
      out += c;
      if (c === '/') {
        mode = 'code';
        prev = '/';
      }
      i += 1;
      continue;
    }

    if (mode === 'line') {
      if (c === '\n') {
        mode = 'code';
        out += c;
      }
      i += 1;
      continue;
    }

    if (mode === 'block') {
      if (c === '*' && next === '/') {
        mode = 'code';
        i += 2;
      } else {
        // Preserve newlines so line-based reporting stays meaningful.
        if (c === '\n') out += c;
        i += 1;
      }
      continue;
    }

    // Inside a string literal.
    if (c === '\\') {
      out += source.slice(i, i + 2);
      i += 2;
      continue;
    }

    out += c;

    if (
      (mode === 'single' && c === "'") ||
      (mode === 'double' && c === '"') ||
      (mode === 'tick' && c === '`')
    ) {
      mode = 'code';
    }

    i += 1;
  }

  return out;
}

/**
 * Enforce the promises the product's name and listing make.
 *
 * A failure here fails the build. These are not lint preferences: each one
 * corresponds to a claim made to users and to store reviewers.
 *
 * @param {{ name: string, data: Buffer }[]} entries
 * @param {Record<string, unknown>} manifest
 */
function verify(entries, manifest) {
  /** Always fatal: a claim in the listing would be false. */
  /** @type {string[]} */
  const problems = [];

  /** Fatal for a release, waived by --draft so local testing still builds. */
  /** @type {string[]} */
  const release = [];

  const code = entries
    .filter((e) => /\.(js|mjs)$/.test(e.name))
    .map((e) => ({ name: e.name, text: stripComments(e.data.toString('utf8')) }));

  // HTML is scanned raw: it has no comment syntax we need to respect here, and
  // a remote <script src> or <link href> is exactly what must not appear.
  const markup = entries
    .filter((e) => /\.html$/.test(e.name))
    .map((e) => ({ name: e.name, text: e.data.toString('utf8') }));

  // 1. No network. The claim is "never opens a connection".
  const network = [
    /\bfetch\s*\(/,
    /XMLHttpRequest/,
    /\bWebSocket\b/,
    /\bEventSource\b/,
    /navigator\s*\.\s*sendBeacon/,
    /import\s*\(\s*['"]https?:/,
    /\bnavigator\s*\.\s*serviceWorker/,
    /\bRTCPeerConnection\b/,
  ];

  for (const entry of code) {
    for (const pattern of network) {
      if (pattern.test(entry.text)) {
        problems.push(`${entry.name}: matches network pattern ${pattern}`);
      }
    }
  }

  // Markup may not pull anything from a remote origin.
  const remoteMarkup = [
    /src\s*=\s*['"]https?:/i,
    /href\s*=\s*['"]https?:\/\//i,
    /@import\s+url\(\s*['"]?https?:/i,
  ];

  for (const entry of markup) {
    for (const pattern of remoteMarkup) {
      if (pattern.test(entry.text)) {
        problems.push(`${entry.name}: matches remote-resource pattern ${pattern}`);
      }
    }
  }

  // 2. Stylesheets ship too, and were previously never read at all. An
  //    @import in a CSS file opens a connection on every popup open, and the
  //    HTML-only @import rule could never have caught it because @import
  //    cannot appear in HTML.
  const styles = entries
    .filter((e) => /\.css$/.test(e.name))
    .map((e) => ({ name: e.name, text: e.data.toString('utf8') }));

  const remoteStyles = [
    /@import\s+(url\()?\s*['"]?https?:/i,
    /url\(\s*['"]?https?:/i,
    /url\(\s*['"]?\/\//i,
  ];

  for (const entry of styles) {
    for (const pattern of remoteStyles) {
      if (pattern.test(entry.text)) {
        problems.push(`${entry.name}: matches remote-resource pattern ${pattern}`);
      }
    }
  }

  // 3. storage.sync would transmit user data off the device and falsify the
  //    central claim. storage.local only.
  for (const entry of code) {
    if (/storage\s*\.\s*sync/.test(entry.text)) {
      problems.push(`${entry.name}: uses storage.sync`);
    }
  }

  // 4. The permission set IS the product. Both store listings state that this
  //    extension holds no site access, and the privacy policy says nothing
  //    leaves the device — so the moment this grows, published claims become
  //    false. The check is what keeps those claims honest.
  //
  //    Checking three keys was not enough: `optional_host_permissions` passed
  //    cleanly, and that string is displayed to users in BOTH stores, which
  //    would falsify the product name directly without ever failing the build.
  const allowed = ['activeTab', 'storage'];

  for (const key of ['permissions', 'optional_permissions']) {
    const declared = /** @type {string[]} */ (manifest[key] ?? []);
    const extra = declared.filter((p) => !allowed.includes(p));
    if (extra.length) {
      problems.push(`manifest: unexpected ${key} — ${extra.join(', ')}`);
    }
  }

  const forbiddenKeys = [
    'host_permissions',
    'optional_host_permissions',
    'content_scripts',
    'externally_connectable',
    'web_accessible_resources',
    'declarative_net_request',
    'devtools_page',
    'chrome_url_overrides',
    'sandbox',
  ];

  for (const key of forbiddenKeys) {
    if (key in manifest) {
      problems.push(`manifest: ${key} present; this product declares none`);
    }
  }

  // 5. The Content Security Policy is the browser-enforced backstop. The text
  //    scanners above are defence in depth and can be out-thought; `connect-src
  //    'none'` cannot. A reviewer can also read it directly in the manifest.
  const csp = /** @type {{ extension_pages?: string }} */ (
    manifest.content_security_policy ?? {}
  ).extension_pages;

  if (!csp) {
    problems.push('manifest: content_security_policy.extension_pages missing');
  } else {
    if (!/connect-src\s+'none'/.test(csp)) {
      problems.push("manifest: CSP does not declare connect-src 'none'");
    }
    if (!/object-src\s+'none'/.test(csp)) {
      problems.push("manifest: CSP does not declare object-src 'none'");
    }
    if (/unsafe-inline|unsafe-eval|https?:/.test(csp)) {
      problems.push('manifest: CSP relaxes script or connection restrictions');
    }
  }

  // 6. Unreplaced placeholders must never reach a store. The privacy policy
  //    ships inside the package, and shipping it with "[REPLACE: your contact
  //    email address]" in place of a real one is a straightforward rejection.
  //
  //    These two checks are release blockers rather than hard errors, so a
  //    local build for testing still works: `node build/build.mjs --draft`.
  //    A release build has no such escape.
  for (const entry of entries) {
    if (!/\.(js|mjs|html|json|css|md)$/.test(entry.name)) continue;
    const text = entry.data.toString('utf8');
    const hit = text.match(/\[REPLACE:[^\]]*\]/);
    if (hit) {
      release.push(`${entry.name}: ships an unreplaced placeholder ${hit[0]}`);
    }
  }

  // 7. The Firefox add-on id is permanent for the life of the add-on. The
  //    placeholder is well-formed enough that AMO would likely accept it, which
  //    is precisely what makes it dangerous: it would bind this add-on's
  //    identity to a domain nobody can ever own.
  const geckoId = /** @type {any} */ (manifest).browser_specific_settings?.gecko?.id;

  if (typeof geckoId === 'string' && /REPLACE|example$/i.test(geckoId)) {
    release.push(
      `manifest: gecko.id is still the placeholder "${geckoId}" — this is ` +
        'permanent once submitted and cannot be changed later',
    );
  }

  const draft = process.argv.includes('--draft');

  if (problems.length) {
    console.error('\nInvariant check failed:\n');
    for (const problem of problems) console.error(`  - ${problem}`);
    console.error(
      '\nThese are product claims, not style rules. Fix the code or change the\n' +
        'claims in the listing, the privacy policy, and the product name.\n',
    );
    process.exit(1);
  }

  if (release.length) {
    if (draft) {
      console.warn('\nRelease blockers (waived by --draft, NOT shippable):\n');
      for (const item of release) console.warn(`  ! ${item}`);
      console.warn('');
    } else {
      console.error('\nRelease blocked:\n');
      for (const item of release) console.error(`  - ${item}`);
      console.error(
        '\nResolve these before submitting to either store. To build anyway for\n' +
          'local testing only, run: node build/build.mjs --draft\n',
      );
      process.exit(1);
    }
  }
}

/* -- Build --------------------------------------------------------------- */

function build() {
  makeIcons();

  rmSync(DIST, { recursive: true, force: true });
  mkdirSync(DIST, { recursive: true });

  const files = walk(SRC);
  const baseManifest = JSON.parse(readFileSync(join(SRC, 'manifest.json'), 'utf8'));

  /** @type {Record<string, Record<string, unknown>>} */
  const targets = {
    chrome: baseManifest,
    firefox: { ...baseManifest, ...GECKO },
  };

  for (const [target, manifest] of Object.entries(targets)) {
    /** @type {{ name: string, data: Buffer }[]} */
    const entries = [];

    for (const file of files) {
      const name = relative(SRC, file).split(sep).join('/');

      if (name === 'manifest.json') {
        entries.push({
          name,
          data: Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, 'utf8'),
        });
        continue;
      }

      entries.push({ name, data: readFileSync(file) });
    }

    entries.sort((a, b) => (a.name < b.name ? -1 : 1));

    verify(entries, manifest);

    const archive = zip(entries);
    writeFileSync(join(DIST, `${target}.zip`), archive);

    console.log(
      `${target}.zip  ${entries.length} files  ${(archive.length / 1024).toFixed(1)} kB`,
    );
  }

  console.log('\ninvariants: no network, no storage.sync, activeTab + storage only');
}

build();
