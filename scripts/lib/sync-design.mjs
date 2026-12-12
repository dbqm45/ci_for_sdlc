// Pure-ish helpers of scripts/sync-design.mjs: the pinned copy of the suite's look (dbqm45/di-contract design/) in
// packages/web/src/design/, never edited here. Tested without network (scripts/lib/sync-design.test.mjs).
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';

// The marks of the suite's applications: the file name is the client id in the suite's identity service.
export const MARKS = ['di-admin', 'di-channels', 'di-decision', 'di-definition', 'di-quality', 'di-release', 'di-release-control', 'sprintdeck'];
// The icons of the shared classes: the five states of dis-pill, the menu button on a phone and the app switcher's grid.
export const ICONS = ['ok', 'progress', 'waiting', 'problem', 'neutral', 'menu', 'grid'];
// Inter, served by this application (font-src 'self'); the @font-face rules are in packages/web/src/styles.css.
export const FONTS = ['inter-latin.woff2', 'inter-latin-ext.woff2', 'OFL.txt'];
export const FILES = [
  'tokens.css',
  'components.css',
  ...MARKS.map((m) => `marks/${m}.svg`),
  ...ICONS.map((i) => `icons/${i}.svg`),
  ...FONTS.map((f) => `fonts/${f}`),
];

/** Validates the pin; throws naming the problem. */
export function parseDesignPin(pin) {
  if (!pin || typeof pin !== 'object' || Object.keys(pin).sort().join() !== 'commit,repo') throw new Error('the pin has exactly two keys: repo and commit');
  if (!/^[\w.-]+\/[\w.-]+$/.test(String(pin.repo))) throw new Error('repo is owner/name');
  if (!/^[0-9a-f]{40}$/.test(String(pin.commit))) throw new Error('commit is a full 40-character sha');
  return { repo: String(pin.repo), commit: String(pin.commit) };
}

function filesIn(root) {
  if (!existsSync(root)) return [];
  const out = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else out.push(relative(root, full).split(sep).join('/'));
    }
  };
  walk(root);
  return out.sort();
}

/** Every difference between the source design/ and the copy; empty when consistent. */
export function differences(source, target) {
  const have = new Set(filesIn(target));
  const out = FILES.filter((f) => !existsSync(join(source, f))).map((f) => `not pinned: design/${f}`);
  const wanted = FILES.filter((f) => existsSync(join(source, f)));
  out.push(...wanted.filter((f) => !have.has(f)).map((f) => `missing: ${f}`));
  out.push(...wanted.filter((f) => have.has(f) && !readFileSync(join(source, f)).equals(readFileSync(join(target, f)))).map((f) => `differs: ${f}`));
  out.push(...[...have].filter((f) => !FILES.includes(f)).map((f) => `not in design/: ${f}`));
  return out;
}

/** sync or check `target` against `source`; returns the exit code (0 fine, 1 differs, 2 bad source). */
export function run(cmd, source, label, target, log = console.log) {
  if (!existsSync(join(source, 'tokens.css'))) {
    log(`✗ ${label}: no tokens.css there`);
    return 2;
  }
  if (cmd === 'sync') {
    const absent = FILES.filter((f) => !existsSync(join(source, f)));
    if (absent.length) {
      log(`✗ ${label} does not have: ${absent.join(', ')}`);
      return 2;
    }
    rmSync(target, { recursive: true, force: true });
    for (const f of FILES) {
      mkdirSync(dirname(join(target, f)), { recursive: true });
      copyFileSync(join(source, f), join(target, f));
    }
    log(`✓ the design copy written from ${label}`);
    return 0;
  }
  const diff = differences(source, target);
  if (diff.length) {
    log(`✗ the design copy differs from ${label}:`);
    for (const d of diff) log(`  ${d}`);
    return 1;
  }
  log(`✓ the design copy matches ${label}`);
  return 0;
}
