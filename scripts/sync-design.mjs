#!/usr/bin/env node
// packages/web/src/design/: a pinned copy of the suite's look (dbqm45/di-contract design/), never edited here.
//
// The whole web application's look (Q1 of the suite redesign): the tokens that packages/web/src/styles.css maps its
// variables onto, the shared dis-* classes, Inter, the state icons and the marks of the suite's applications (also used
// by the app switcher, packages/web/src/components/SuiteSwitcher.tsx). design/ has no version of its own, so the pin
// (scripts/design-pin.json) names a commit of di-contract's main.
//
//   node scripts/sync-design.mjs sync  [--source DIR]   # copy the files from design/ of the pinned commit
//   node scripts/sync-design.mjs check [--source DIR]   # compare; exit 1 with the differences (CI runs this)
//
// --source DIR: a local design/ directory instead of fetching the commit (tests, offline work). Updating: change
// "commit" in the pin, run sync, run the tests, open a PR. Exit code: 0 consistent or written, 1 differs, 2 bad pin or
// the commit could not be fetched. Node and git only.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseDesignPin, run } from './lib/sync-design.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const TARGET = join(ROOT, 'packages/web/src/design');

function main(argv) {
  const cmd = argv[0];
  if (cmd !== 'sync' && cmd !== 'check') {
    console.log('usage: node scripts/sync-design.mjs sync|check [--source DIR]');
    return 2;
  }
  const at = argv.indexOf('--source');
  if (at !== -1) return run(cmd, resolve(argv[at + 1] || ''), argv[at + 1] || '', TARGET);
  let pin;
  try {
    pin = parseDesignPin(JSON.parse(readFileSync(join(ROOT, 'scripts/design-pin.json'), 'utf8')));
  } catch (err) {
    console.log(`✗ scripts/design-pin.json: ${err.message}`);
    return 2;
  }
  const tmp = mkdtempSync(join(tmpdir(), 'design-'));
  try {
    const git = (...args) => execFileSync('git', args, { stdio: ['ignore', 'ignore', 'pipe'] });
    git('init', '-q', tmp);
    git('-C', tmp, 'fetch', '-q', '--depth', '1', `https://github.com/${pin.repo}.git`, pin.commit);
    git('-C', tmp, 'checkout', '-q', 'FETCH_HEAD');
    return run(cmd, join(tmp, 'design'), `commit ${pin.commit.slice(0, 12)} of ${pin.repo}`, TARGET);
  } catch (err) {
    console.log(`✗ could not fetch ${pin.repo}@${pin.commit.slice(0, 12)}: ${String(err.stderr || err.message).trim()}`);
    return 2;
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

process.exit(main(process.argv.slice(2)));
