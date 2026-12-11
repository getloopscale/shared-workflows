// Runs stage-package.sh against a throwaway package with a fake `npm` on PATH, so every branch is
// exercised without a registry: `node --test actions/`.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const SCRIPT = new URL("./stage-package.sh", import.meta.url).pathname;

// The fake answers `npm view` from FAKE_PUBLISHED / FAKE_CURRENT, packs an empty file, and logs
// every `npm stage publish` call, ending it as FAKE_STAGE says: ok, e409 or fail.
const FAKE_NPM = `#!/usr/bin/env bash
if [ "$1" = view ]; then
  case "$3" in
    version) printf '%s' "\${FAKE_PUBLISHED:-}" ;;
    dist-tags.*) printf '%s' "\${FAKE_CURRENT:-}" ;;
  esac
  exit 0
fi
if [ "$1" = pack ]; then touch "$3/pkg.tgz"; echo pkg.tgz; exit 0; fi
if [ "$1" = stage ] && [ "$2" = publish ]; then
  echo "$*" >> "$FAKE_LOG"
  case "\${FAKE_STAGE:-ok}" in
    ok) echo "+ staged"; exit 0 ;;
    e409) echo "npm error 409 Conflict - Cannot publish over previously staged version"; exit 1 ;;
    *) echo "npm error 403 Forbidden - staged publishing is not allowed for this trusted publisher"; exit 1 ;;
  esac
fi
echo "unexpected npm call: $*" >&2
exit 2
`;

function stage(manifest, env = {}) {
  const dir = mkdtempSync(join(tmpdir(), "stage-package-"));
  const bin = join(dir, "bin");
  execFileSync("mkdir", ["-p", bin, join(dir, "pkg")]);
  writeFileSync(join(bin, "npm"), FAKE_NPM);
  chmodSync(join(bin, "npm"), 0o755);
  writeFileSync(join(dir, "pkg", "package.json"), JSON.stringify(manifest));
  execFileSync("git", ["init", "-q"], { cwd: join(dir, "pkg") });
  const log = join(dir, "stage.log");
  const summary = join(dir, "summary.md");
  writeFileSync(summary, "");
  const run = spawnSync("bash", [SCRIPT], {
    cwd: join(dir, "pkg"),
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${bin}:${process.env.PATH}`,
      PACK_DIR: join(dir, "packs"),
      SUMMARY_FILE: summary,
      FAKE_LOG: log,
      ...env,
    },
  });
  return {
    status: run.status,
    output: run.stdout + run.stderr,
    calls: existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : [],
    summary: readFileSync(summary, "utf8"),
  };
}

test("stages a version that is not on npm on latest, with provenance", () => {
  const result = stage({ name: "pkg-a", version: "1.2.0" }, { FAKE_CURRENT: "1.1.0" });
  assert.equal(result.status, 0, result.output);
  assert.equal(result.calls.length, 1);
  assert.match(result.calls[0], /--provenance --access public --tag latest$/);
  assert.match(result.summary, /`pkg-a` \| 1\.2\.0 \| staged on latest/);
});

test("skips a version npm already has without staging it", () => {
  const result = stage({ name: "pkg-a", version: "1.2.0" }, { FAKE_PUBLISHED: "1.2.0" });
  assert.equal(result.status, 0, result.output);
  assert.deepEqual(result.calls, []);
  assert.match(result.summary, /already published/);
});

test("stages a prerelease on the tag named by its identifier", () => {
  const result = stage({ name: "pkg-a", version: "2.0.0-beta.3" });
  assert.equal(result.status, 0, result.output);
  assert.match(result.calls[0], /--tag beta$/);
});

test("refuses a stable version below the one latest points at", () => {
  const result = stage({ name: "pkg-a", version: "1.0.9" }, { FAKE_CURRENT: "1.1.0" });
  assert.equal(result.status, 1);
  assert.deepEqual(result.calls, []);
  assert.match(result.output, /not above 1\.1\.0/);
});

test("refuses a stable version equal to the one latest points at", () => {
  const result = stage({ name: "pkg-a", version: "1.1.0" }, { FAKE_CURRENT: "1.1.0" });
  assert.equal(result.status, 1);
  assert.deepEqual(result.calls, []);
});

test("treats a version an earlier run staged as done", () => {
  const result = stage({ name: "pkg-a", version: "1.2.0" }, { FAKE_STAGE: "e409" });
  assert.equal(result.status, 0, result.output);
  assert.match(result.summary, /already staged/);
});

test("fails on any other staging error, even one that mentions staging", () => {
  const result = stage({ name: "pkg-a", version: "1.2.0" }, { FAKE_STAGE: "fail" });
  assert.equal(result.status, 1);
  assert.match(result.output, /staging pkg-a@1\.2\.0 failed/);
  assert.equal(result.summary, "");
});

test("leaves a private package alone", () => {
  const result = stage({ name: "pkg-a", version: "1.2.0", private: true });
  assert.equal(result.status, 0, result.output);
  assert.deepEqual(result.calls, []);
  assert.equal(result.summary, "");
});
