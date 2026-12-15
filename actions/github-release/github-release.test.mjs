// Runs github-release.sh against a throwaway git repository with a fake `npm` and a fake `gh` on
// PATH, so every branch is exercised without a registry or GitHub: `node --test actions/`.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const SCRIPT = new URL("./github-release.sh", import.meta.url).pathname;

// `npm view <name>@<version> version` prints FAKE_LIVE: the version when it is installable, nothing
// while it waits on npm for approval.
const FAKE_NPM = `#!/usr/bin/env bash
if [ "$1" = view ]; then printf '%s' "\${FAKE_LIVE:-}"; exit 0; fi
echo "unexpected npm call: $*" >&2
exit 2
`;

// `gh release view` finds the tags listed in FAKE_RELEASES, answers "release not found" for the
// others, or fails as an outage when FAKE_GH_DOWN is set. `gh release create` logs its arguments
// and copies the notes file next to the log.
const FAKE_GH = `#!/usr/bin/env bash
if [ "$1 $2" = "release view" ]; then
  if [ -n "\${FAKE_GH_DOWN:-}" ]; then echo "HTTP 502: Bad Gateway" >&2; exit 1; fi
  for t in \${FAKE_RELEASES:-}; do [ "$t" = "$3" ] && { echo "tag: $3"; exit 0; }; done
  echo "release not found" >&2; exit 1
fi
if [ "$1 $2" = "release create" ]; then
  echo "$*" >> "$FAKE_LOG"
  while [ $# -gt 0 ]; do
    if [ "$1" = --notes-file ]; then cp "$2" "$FAKE_LOG.notes"; fi
    shift
  done
  exit 0
fi
echo "unexpected gh call: $*" >&2
exit 2
`;

function git(dir, ...args) {
  return execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();
}

/** A repository whose package moved from 0.6.0 to 0.7.0, then got an unrelated commit. */
function repository({ changelog } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "github-release-"));
  const bin = join(dir, "bin");
  const pkg = join(dir, "repo", "packages", "claw");
  execFileSync("mkdir", ["-p", bin, pkg]);
  writeFileSync(join(bin, "npm"), FAKE_NPM);
  writeFileSync(join(bin, "gh"), FAKE_GH);
  chmodSync(join(bin, "npm"), 0o755);
  chmodSync(join(bin, "gh"), 0o755);
  const repo = join(dir, "repo");
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.email", "fixture@example.com");
  git(repo, "config", "user.name", "Fixture");
  const manifest = (version) =>
    JSON.stringify({ name: "loopclaw", version }, null, 2) + "\n";
  writeFileSync(join(pkg, "package.json"), manifest("0.6.0"));
  git(repo, "add", ".");
  git(repo, "commit", "-q", "-m", "first");
  writeFileSync(join(pkg, "package.json"), manifest("0.7.0"));
  if (changelog !== undefined) writeFileSync(join(pkg, "CHANGELOG.md"), changelog);
  git(repo, "add", ".");
  git(repo, "commit", "-q", "-m", "version packages");
  const versionCommit = git(repo, "rev-parse", "HEAD");
  writeFileSync(join(repo, "README.md"), "later\n");
  git(repo, "add", ".");
  git(repo, "commit", "-q", "-m", "later");
  return { dir, bin, pkg, versionCommit, log: join(dir, "gh.log") };
}

function run(r, env = {}) {
  return spawnSync("bash", [SCRIPT], {
    cwd: r.pkg,
    encoding: "utf8",
    env: { ...process.env, PATH: `${r.bin}:${process.env.PATH}`, FAKE_LOG: r.log, ...env },
  });
}

const CHANGELOG = `# loopclaw

## 0.7.0

### Minor Changes

- a1b2c3d: The daemon now restarts a crashed agent.

## 0.6.0

- Older change.
`;

test("publishes the release of a version that is live on npm, on the commit that set it, with its changelog section", () => {
  const r = repository({ changelog: CHANGELOG });

  const result = run(r, { FAKE_LIVE: "0.7.0" });

  assert.equal(result.status, 0, result.stderr);
  const call = readFileSync(r.log, "utf8");
  assert.match(call, /release create loopclaw@0\.7\.0 /);
  assert.match(call, new RegExp(`--target ${r.versionCommit}`));
  assert.match(call, /--title loopclaw@0\.7\.0/);
  const notes = readFileSync(`${r.log}.notes`, "utf8");
  assert.match(notes, /The daemon now restarts a crashed agent\./);
  assert.doesNotMatch(notes, /Older change/);
  assert.doesNotMatch(notes, /## 0\.7\.0/);
});

test("waits while the version is staged on npm and not yet approved", () => {
  const r = repository({ changelog: CHANGELOG });

  const result = run(r, { FAKE_LIVE: "" });

  assert.equal(result.status, 0, result.stderr);
  assert.equal(existsSync(r.log), false);
  assert.match(result.stdout, /not installable yet/);
});

test("leaves a version alone when its release already exists", () => {
  const r = repository({ changelog: CHANGELOG });

  const result = run(r, { FAKE_LIVE: "0.7.0", FAKE_RELEASES: "loopclaw@0.7.0" });

  assert.equal(result.status, 0, result.stderr);
  assert.equal(existsSync(r.log), false);
});

test("fails instead of publishing when GitHub cannot say whether the release exists", () => {
  const r = repository({ changelog: CHANGELOG });

  const result = run(r, { FAKE_LIVE: "0.7.0", FAKE_GH_DOWN: "1" });

  assert.notEqual(result.status, 0);
  assert.equal(existsSync(r.log), false);
  assert.match(result.stdout + result.stderr, /502/);
});

test("publishes with a pointer to npm and a warning when the changelog has no section for the version", () => {
  const r = repository({ changelog: "# loopclaw\n\n## 0.6.0\n\n- Older change.\n" });

  const result = run(r, { FAKE_LIVE: "0.7.0" });

  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /::warning::/);
  const notes = readFileSync(`${r.log}.notes`, "utf8");
  assert.match(notes, /https:\/\/www\.npmjs\.com\/package\/loopclaw\/v\/0\.7\.0/);
});

test("skips a private package", () => {
  const r = repository({ changelog: CHANGELOG });
  writeFileSync(
    join(r.pkg, "package.json"),
    JSON.stringify({ name: "loopclaw", version: "0.7.0", private: true }),
  );

  const result = run(r, { FAKE_LIVE: "0.7.0" });

  assert.equal(result.status, 0, result.stderr);
  assert.equal(existsSync(r.log), false);
});
