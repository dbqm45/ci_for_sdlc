// Which container package versions the release job may delete (release.yml, "Prune old images").
//
// One push of the release job is three package versions in GHCR: the image index, which holds the tags
// (`latest`, `sha-<commit>`, `X.Y.Z` for a release), and two untagged manifests it points to, the image for the
// platform and the provenance attestation. Deleting an untagged child breaks the tagged image, so children are kept
// or deleted together with their index.

const RELEASE_TAG = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

/** A tag the pruning never deletes: a released version X.Y.Z or `latest`. */
export function isProtectedTag(tag) {
  return tag === "latest" || RELEASE_TAG.test(tag);
}

/**
 * @param {{id: number, name: string, created_at: string, tags: string[]}[]} versions all versions of the package
 * @param {(digest: string) => string[]} childrenOf digests an index points to; throws when it cannot be read,
 *   which stops the whole plan: deleting nothing is safe, deleting a child of a kept image is not
 * @param {{keepRecent?: number, now?: number, graceHours?: number}} [options]
 *   keepRecent: images tagged only `sha-*` that stay, newest first; graceHours: age below which an untagged
 *   version is left alone
 * @returns {{keep: typeof versions, delete: typeof versions}}
 */
export function planPrune(
  versions,
  childrenOf,
  { keepRecent = 3, now = Date.now(), graceHours = 1 } = {},
) {
  const newestFirst = [...versions].sort(
    (a, b) =>
      Date.parse(b.created_at) - Date.parse(a.created_at) || b.id - a.id,
  );
  const keep = [];
  const remove = [];
  let recent = 0;
  for (const x of newestFirst) {
    if (x.tags.length === 0) continue;
    if (x.tags.some(isProtectedTag)) keep.push(x);
    else if (recent < keepRecent) {
      recent += 1;
      keep.push(x);
    } else remove.push(x);
  }

  const keptChildren = new Set(keep.flatMap((x) => childrenOf(x.name)));
  const grace = graceHours * 3600_000;
  for (const x of newestFirst) {
    if (x.tags.length > 0) continue;
    if (keptChildren.has(x.name) || now - Date.parse(x.created_at) < grace)
      keep.push(x);
    else remove.push(x);
  }
  if (remove.some((x) => x.tags.some(isProtectedTag)))
    throw new Error("refusing to delete a protected tag");
  return { keep, delete: remove };
}
