// Runs check.mjs against a throwaway repository with a fake `npm` on PATH: `node --test actions/`.
// The case it exists for is getloopscale/loopzero#91: loopclaw, ignored by changesets, shipped
// 0.6.5 with its own fixes still under [Unreleased].
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { unreleasedEntries } from "./check.mjs";

const SCRIPT = new URL("./check.mjs", import.meta.url).pathname;

// FAKE_PUBLISHED lists the name@version pairs the registry serves; FAKE_NPM_FAIL makes every call
// fail the way a network error does.
const FAKE_NPM = `#!/usr/bin/env bash
if [ -n "\${FAKE_NPM_FAIL:-}" ]; then echo "npm error code ECONNRESET" >&2; exit 1; fi
if [ "$1" = view ]; then
  for published in \${FAKE_PUBLISHED:-}; do
    if [ "$2" = "$published" ]; then printf '%s\\n' "\${2##*@}"; exit 0; fi
  done
  exit 0
fi
echo "unexpected npm call: $*" >&2
exit 2
`;

const WITH_ENTRIES = "# Changelog\n\n## [Unreleased]\n\n### Fixed\n\n- The daemon restarts after a crash.\n\n## [0.6.4]\n\n- Older fix.\n";
const EMPTY = "# Changelog\n\n## [Unreleased]\n\n### Fixed\n\n## [0.6.5]\n\n- The daemon restarts after a crash.\n";

function run({ changelog, ignore = ["loopclaw"], env = {} }) {
  const dir = mkdtempSync(join(tmpdir(), "hand-versioned-"));
  const bin = join(dir, "bin");
  const repo = join(dir, "repo");
  mkdirSync(bin);
  mkdirSync(join(repo, ".changeset"), { recursive: true });
  mkdirSync(join(repo, "apps", "loopclaw"), { recursive: true });
  writeFileSync(join(bin, "npm"), FAKE_NPM);
  chmodSync(join(bin, "npm"), 0o755);
  writeFileSync(join(repo, "package.json"), JSON.stringify({ name: "root", private: true }));
  writeFileSync(join(repo, ".changeset", "config.json"), JSON.stringify({ ignore }));
  writeFileSync(join(repo, "apps", "loopclaw", "package.json"), JSON.stringify({ name: "loopclaw", version: "0.6.5" }));
  writeFileSync(join(repo, "apps", "loopclaw", "CHANGELOG.md"), changelog);
  execFileSync("git", ["init", "-q"], { cwd: repo });
  execFileSync("git", ["add", "-A"], { cwd: repo });
  const result = spawnSync("node", [SCRIPT], {
    cwd: repo,
    encoding: "utf8",
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, ...env },
  });
  return { status: result.status, output: result.stdout + result.stderr };
}

test("refuses an unpublished ignored package whose notes are still under [Unreleased]", () => {
  const result = run({ changelog: WITH_ENTRIES });
  assert.equal(result.status, 1);
  assert.match(result.output, /::error::loopclaw@0\.6\.5 is not on npm yet/);
  assert.match(result.output, /apps\/loopclaw\/CHANGELOG\.md/);
  assert.match(result.output, /under a ## \[0\.6\.5\] section/);
});

test("passes when the notes already sit in the version section", () => {
  const result = run({ changelog: EMPTY });
  assert.equal(result.status, 0, result.output);
});

test("passes when the version is already on npm, whatever [Unreleased] holds", () => {
  const result = run({ changelog: WITH_ENTRIES, env: { FAKE_PUBLISHED: "loopclaw@0.6.5" } });
  assert.equal(result.status, 0, result.output);
});

test("ignores a package changesets versions itself", () => {
  const result = run({ changelog: WITH_ENTRIES, ignore: [] });
  assert.equal(result.status, 0, result.output);
});

test("matches an ignore glob", () => {
  const result = run({ changelog: WITH_ENTRIES, ignore: ["loop*"] });
  assert.equal(result.status, 1);
  assert.match(result.output, /loopclaw@0\.6\.5/);
});

test("fails loudly when npm cannot answer, instead of guessing", () => {
  const result = run({ changelog: WITH_ENTRIES, env: { FAKE_NPM_FAIL: "1" } });
  assert.notEqual(result.status, 0);
  assert.match(result.output, /npm view loopclaw@0\.6\.5 failed: npm error code ECONNRESET/);
});

test("counts entries, not empty category headings", () => {
  assert.deepEqual(unreleasedEntries(EMPTY), []);
  assert.deepEqual(unreleasedEntries(WITH_ENTRIES), ["- The daemon restarts after a crash."]);
  assert.deepEqual(unreleasedEntries("# Changelog\n\n## [1.0.0]\n\n- x\n"), []);
});
