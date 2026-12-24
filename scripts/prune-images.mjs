#!/usr/bin/env node
// Deletes old container images of this repository from GHCR, never a released version X.Y.Z or `latest`
// (scripts/lib/prune-images.mjs says what stays). Run by release.yml after the push, logged in to ghcr.io:
//   GH_TOKEN=… OWNER=dbqm45 OWNER_TYPE=User PACKAGE=ci_for_sdlc node scripts/prune-images.mjs [--keep-recent 3] [--dry-run]
import { execFileSync } from "node:child_process";
import { planPrune } from "./lib/prune-images.mjs";

const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const keepAt = args.indexOf("--keep-recent");
const keepRecent = keepAt >= 0 ? Number(args[keepAt + 1]) : 3;
const { GH_TOKEN, OWNER, PACKAGE } = process.env;
const scope = process.env.OWNER_TYPE === "Organization" ? "orgs" : "users";
if (
  !GH_TOKEN ||
  !OWNER ||
  !PACKAGE ||
  !Number.isInteger(keepRecent) ||
  keepRecent < 0
) {
  console.error("✗ needs GH_TOKEN, OWNER, PACKAGE and --keep-recent N ≥ 0");
  process.exit(1);
}
const base = `https://api.github.com/${scope}/${OWNER}/packages/container/${PACKAGE}/versions`;
const headers = {
  Authorization: `Bearer ${GH_TOKEN}`,
  Accept: "application/vnd.github+json",
};

async function listVersions() {
  const all = [];
  for (let page = 1; ; page++) {
    const res = await fetch(`${base}?per_page=100&page=${page}`, { headers });
    if (!res.ok) throw new Error(`listing versions failed: HTTP ${res.status}`);
    const batch = await res.json();
    all.push(
      ...batch.map((x) => ({
        id: x.id,
        name: x.name,
        created_at: x.created_at,
        tags: x.metadata?.container?.tags ?? [],
      })),
    );
    if (batch.length < 100) return all;
  }
}

const image = `ghcr.io/${OWNER}/${PACKAGE}`.toLowerCase();
function childrenOf(digest) {
  const raw = execFileSync(
    "docker",
    ["buildx", "imagetools", "inspect", "--raw", `${image}@${digest}`],
    {
      encoding: "utf8",
    },
  );
  return (JSON.parse(raw).manifests ?? []).map((m) => m.digest);
}

const versions = await listVersions();
const plan = planPrune(versions, childrenOf, { keepRecent });
const label = (x) =>
  `${x.name.slice(0, 19)} ${x.created_at} ${x.tags.join(",") || "(untagged)"}`;
console.log(
  `${versions.length} versions, ${plan.keep.length} kept, ${plan.delete.length} to delete`,
);
for (const x of plan.keep.filter((k) => k.tags.length))
  console.log(`  keep   ${label(x)}`);
for (const x of plan.delete) {
  console.log(`  delete ${label(x)}`);
  if (dryRun) continue;
  const res = await fetch(`${base}/${x.id}`, { method: "DELETE", headers });
  if (!res.ok) throw new Error(`deleting ${x.name} failed: HTTP ${res.status}`);
}
