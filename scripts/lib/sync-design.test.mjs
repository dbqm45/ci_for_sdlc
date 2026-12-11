import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFileSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { FILES, MARKS, differences, parseDesignPin, run } from './sync-design.mjs';

// Expected behaviour: packages/web/src/design/ is a copy of di-contract design/ at the pinned commit, never edited by
// hand; `check` compares it byte for byte and names every changed, missing or extra file (scripts/sync-design.mjs).

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const COPY = join(ROOT, 'packages/web/src/design');
const quiet = () => {};

function source() {
  const dir = mkdtempSync(join(tmpdir(), 'design-src-'));
  for (const f of FILES) {
    mkdirSync(dirname(join(dir, f)), { recursive: true });
    copyFileSync(join(COPY, f), join(dir, f));
  }
  mkdirSync(join(dir, 'components'));
  writeFileSync(join(dir, 'components', 'not-copied.css'), '.dis-x {}');
  return dir;
}

describe('the design copy (scripts/sync-design.mjs)', () => {
  it('is pinned to a full commit of di-contract and holds exactly the named files', () => {
    const pin = parseDesignPin(JSON.parse(readFileSync(join(ROOT, 'scripts/design-pin.json'), 'utf8')));
    assert.equal(pin.repo, 'dbqm45/di-contract');
    assert.ok(MARKS.includes('di-definition'), "this application's own mark");
    assert.deepEqual(differences(COPY, COPY), []);
  });

  it('sync writes the named files only; check reports a changed, missing or extra file', () => {
    const src = source();
    const target = join(mkdtempSync(join(tmpdir(), 'design-copy-')), 'design');
    try {
      assert.equal(run('sync', src, 'test', target, quiet), 0);
      assert.ok(!existsSync(join(target, 'components')));
      assert.equal(run('check', src, 'test', target, quiet), 0);
      appendFileSync(join(target, 'tokens.css'), '\n/* edited */');
      rmSync(join(target, 'marks', 'di-admin.svg'));
      writeFileSync(join(target, 'extra.css'), '');
      assert.deepEqual(differences(src, target), ['missing: marks/di-admin.svg', 'differs: tokens.css', 'not in design/: extra.css']);
      assert.equal(run('check', src, 'test', target, quiet), 1);
      assert.equal(run('sync', src, 'test', target, quiet), 0);
      assert.deepEqual(differences(src, target), []);
    } finally {
      rmSync(src, { recursive: true, force: true });
    }
  });

  it('a source without the files is 2 and writes nothing', () => {
    const empty = mkdtempSync(join(tmpdir(), 'design-empty-'));
    assert.equal(run('check', empty, 'empty', join(empty, 'copy'), quiet), 2);
    const partial = source();
    rmSync(join(partial, 'icons', 'grid.svg'));
    const target = join(empty, 'partial');
    assert.equal(run('sync', partial, 'partial', target, quiet), 2);
    assert.ok(!existsSync(target));
  });

  it('refuses a pin other than repo and a full sha', () => {
    for (const bad of [{ repo: 'a/b' }, { repo: 'a/b', commit: 'abc' }, { repo: 'a b', commit: 'a'.repeat(40) }, { repo: 'a/b', commit: 'a'.repeat(40), x: 1 }]) {
      assert.throws(() => parseDesignPin(bad));
    }
  });

  it('the command line checks against a local source', () => {
    const src = source();
    try {
      const out = execFileSync('node', [join(ROOT, 'scripts/sync-design.mjs'), 'check', '--source', src], { encoding: 'utf8' });
      assert.match(out, /matches/);
    } finally {
      rmSync(src, { recursive: true, force: true });
    }
  });
});
