import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isProtectedTag, planPrune } from "./prune-images.mjs";

// Expected behaviour (release.yml, "Prune old images"): an image tagged with a released version X.Y.Z or `latest` is
// never deleted, and neither are the untagged manifests its index points to (the image for the platform and the
// provenance attestation: deleting them breaks the tagged image). Of the images tagged only `sha-*`, the newest
// `keepRecent` stay. Untagged versions that no kept index points to are deleted once they are older than the grace
// period, so a push in progress is not cut in half.

const NOW = Date.parse("2026-12-24T12:00:00Z");
const at = (h) => new Date(NOW - h * 3600_000).toISOString();
let nextId = 1;
const v = (name, hoursAgo, tags = []) => ({
  id: nextId++,
  name,
  created_at: at(hoursAgo),
  tags,
});

/** One push of the release job: the index with its tags plus two untagged children. */
function push(prefix, hoursAgo, tags) {
  const index = v(`sha256:${prefix}-index`, hoursAgo, tags);
  const image = v(`sha256:${prefix}-image`, hoursAgo);
  const att = v(`sha256:${prefix}-att`, hoursAgo);
  return {
    index,
    image,
    att,
    all: [index, image, att],
    children: [image.name, att.name],
  };
}

function childrenOf(pushes) {
  const map = new Map(pushes.map((p) => [p.index.name, p.children]));
  return (digest) => {
    if (!map.has(digest)) throw new Error(`no manifest ${digest}`);
    return map.get(digest);
  };
}

const ids = (versions) => versions.map((x) => x.id).sort((a, b) => a - b);

describe("isProtectedTag", () => {
  it("protects X.Y.Z and latest only", () => {
    for (const t of ["0.1.93", "1.0.0", "10.20.30", "latest"])
      assert.equal(isProtectedTag(t), true, t);
    for (const t of ["sha-abc", "1.0", "v1.0.0", "1.0.0-rc.1", "latest2", ""])
      assert.equal(isProtectedTag(t), false, t);
  });
});

describe("planPrune", () => {
  it("keeps every released version and latest, whatever their age and number", () => {
    const pushes = Array.from({ length: 12 }, (_, i) =>
      push(`r${i}`, 200 - i, [`0.1.${80 + i}`, `sha-r${i}`]),
    );
    pushes.push(push("head", 1, ["latest", "sha-head", "0.3.0"]));
    const plan = planPrune(
      pushes.flatMap((p) => p.all),
      childrenOf(pushes),
      { keepRecent: 2, now: NOW },
    );
    assert.deepEqual(plan.delete, []);
  });

  it("deletes old sha-only images with their children and keeps the newest ones", () => {
    const old1 = push("o1", 50, ["sha-o1"]);
    const old2 = push("o2", 40, ["sha-o2"]);
    const recent = push("n1", 30, ["sha-n1"]);
    const release = push("rel", 20, ["0.2.0", "sha-rel"]);
    const head = push("head", 10, ["latest", "sha-head"]);
    const pushes = [old1, old2, recent, release, head];
    const plan = planPrune(
      pushes.flatMap((p) => p.all),
      childrenOf(pushes),
      { keepRecent: 2, now: NOW },
    );
    // sha-only images: head (latest, protected), n1 and o2 the newest two, o1 deleted.
    assert.deepEqual(ids(plan.delete), ids(old1.all));
  });

  it("never deletes the children of a kept index, even when they are old and untagged", () => {
    const prod = push("prod", 500, ["0.1.93", "sha-prod"]);
    const plan = planPrune(prod.all, childrenOf([prod]), {
      keepRecent: 0,
      now: NOW,
    });
    assert.deepEqual(plan.delete, []);
  });

  it("deletes orphaned untagged versions past the grace period only", () => {
    const head = push("head", 5, ["latest", "sha-head"]);
    const oldOrphan = v("sha256:orphan-old", 3);
    const newOrphan = v("sha256:orphan-new", 0.5);
    const plan = planPrune(
      [...head.all, oldOrphan, newOrphan],
      childrenOf([head]),
      {
        keepRecent: 1,
        now: NOW,
        graceHours: 1,
      },
    );
    assert.deepEqual(ids(plan.delete), [oldOrphan.id]);
  });

  it("deletes no untagged version when the children of a kept index cannot be read", () => {
    const head = push("head", 5, ["latest", "sha-head"]);
    const oldSha = push("o", 50, ["sha-o"]);
    const orphan = v("sha256:orphan", 30);
    const broken = () => {
      throw new Error("registry down");
    };
    assert.throws(
      () =>
        planPrune([...head.all, ...oldSha.all, orphan], broken, {
          keepRecent: 0,
          now: NOW,
        }),
      /registry down/,
    );
  });

  it("keeps a version that holds a protected tag together with sha tags", () => {
    const p = push("mix", 100, ["sha-mix", "0.1.0"]);
    const plan = planPrune(p.all, childrenOf([p]), { keepRecent: 0, now: NOW });
    assert.deepEqual(plan.delete, []);
    assert.deepEqual(ids(plan.keep), ids(p.all));
  });

  it("reports what stays", () => {
    const rel = push("rel", 20, ["0.2.0", "sha-rel"]);
    const old = push("o", 50, ["sha-o"]);
    const plan = planPrune([...rel.all, ...old.all], childrenOf([rel, old]), {
      keepRecent: 0,
      now: NOW,
    });
    assert.equal(plan.keep.length, 3);
    assert.equal(plan.delete.length, 3);
  });
});
