// Refuses a release cut when a package that changesets ignores, and that is therefore versioned by
// hand, carries a version npm does not have yet while its CHANGELOG.md still lists entries under
// `## [Unreleased]` (getloopscale/loopzero#91). Run from the repository root.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

// The lines under `## [Unreleased]` that say something: blank lines and `###` category headings
// alone do not count, so a section kept with empty categories is still empty.
export function unreleasedEntries(changelog) {
  const lines = changelog.split(/\r?\n/);
  const start = lines.findIndex((line) => /^## \[Unreleased\]/i.test(line));
  if (start === -1) return [];
  const entries = [];
  for (const line of lines.slice(start + 1)) {
    if (/^## /.test(line)) break;
    if (line.trim() === "" || /^###\s/.test(line)) continue;
    entries.push(line);
  }
  return entries;
}

function ignoredNames(root) {
  const config = join(root, ".changeset", "config.json");
  if (!existsSync(config)) return [];
  const ignore = JSON.parse(readFileSync(config, "utf8")).ignore ?? [];
  return Array.isArray(ignore) ? ignore : [];
}

function manifestsByName(root) {
  const files = execFileSync("git", ["ls-files", "-z", "--", "package.json", "*/package.json"], {
    cwd: root,
    encoding: "utf8",
  })
    .split("\0")
    .filter((file) => file && !file.includes("node_modules/"));
  const byName = new Map();
  for (const file of files) {
    const manifest = JSON.parse(readFileSync(join(root, file), "utf8"));
    if (manifest.name) byName.set(manifest.name, { file, manifest });
  }
  return byName;
}

// True when the registry serves name@version. `npm view` prints nothing and exits 0 for a version
// that does not exist, and fails with E404 for a package that does not exist; anything else is an
// error, because guessing "unpublished" on a network failure would block a cut for the wrong reason.
function isPublished(name, version) {
  const run = spawnSync("npm", ["view", `${name}@${version}`, "version"], { encoding: "utf8" });
  if (run.status === 0) return run.stdout.trim() !== "";
  if (/E404/.test(run.stderr)) return false;
  throw new Error(`npm view ${name}@${version} failed: ${run.stderr.trim() || `exit ${run.status}`}`);
}

function globToRegExp(pattern) {
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*");
  return new RegExp(`^${escaped}$`);
}

export function check(root) {
  const patterns = ignoredNames(root).map(globToRegExp);
  if (patterns.length === 0) return [];
  const problems = [];
  for (const [name, { file, manifest }] of manifestsByName(root)) {
    if (!patterns.some((pattern) => pattern.test(name))) continue;
    if (manifest.private === true || !manifest.version) continue;
    const changelogPath = join(root, dirname(file), "CHANGELOG.md");
    if (!existsSync(changelogPath)) continue;
    const entries = unreleasedEntries(readFileSync(changelogPath, "utf8"));
    if (entries.length === 0) continue;
    if (isPublished(name, manifest.version)) continue;
    problems.push(
      `${name}@${manifest.version} is not on npm yet and ${join(dirname(file), "CHANGELOG.md")} still lists ${entries.length} line(s) under [Unreleased]. ` +
        `changesets ignores ${name}, so nothing will move them: put them under a ## [${manifest.version}] section on workspace, then cut again.`,
    );
  }
  return problems;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const problems = check(process.cwd());
  for (const problem of problems) console.log(`::error::${problem}`);
  if (problems.length > 0) process.exit(1);
  console.log("ok      no unpublished hand-versioned package keeps notes under [Unreleased]");
}
