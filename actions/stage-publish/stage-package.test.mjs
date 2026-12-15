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
    eneedauth) echo "npm error code ENEEDAUTH"; echo "npm error need auth This command requires you to be logged in"; exit 1 ;;
    e409) echo "npm error 409 Conflict - Cannot publish over previously staged version"; exit 1 ;;
    e409-stage) echo 'npm error 409 Conflict - POST https://registry.npmjs.org/-/stage/package/pkg-a - Cannot stage previously published version "1.2.0".'; exit 1 ;;
    *) echo "npm error 403 Forbidden - staged publishing is not allowed for this trusted publisher"; exit 1 ;;
  esac
fi
if [ "$1" = publish ]; then
  echo "$*" >> "$FAKE_LOG"
  case "\${FAKE_PUBLISH:-ok}" in
    ok) echo "+ published"; exit 0 ;;
    eneedauth) echo "npm error code ENEEDAUTH"; exit 1 ;;
    staged) echo "npm error 409 Conflict - Cannot publish over previously staged version"; exit 1 ;;
    *) echo "npm error 403 Forbidden"; exit 1 ;;
  esac
fi
echo "unexpected npm call: $*" >&2
exit 2
`;

// The fake answers the GitHub OIDC token request with a fixed token, and the registry's token
// exchange with FAKE_EXCHANGE_STATUS and FAKE_EXCHANGE_BODY. Every URL it is asked for is logged.
const FAKE_CURL = `#!/usr/bin/env bash
out=""; url=""
while [ $# -gt 0 ]; do
  case "$1" in
    -o) out="$2"; shift 2 ;;
    -w|-H|-X|-m) shift 2 ;;
    -*) shift ;;
    *) url="$1"; shift ;;
  esac
done
echo "$url" >> "$FAKE_CURL_LOG"
case "$url" in
  *oidc/token/exchange*) printf '%s' "\${FAKE_EXCHANGE_BODY}" > "$out"; printf '%s' "\${FAKE_EXCHANGE_STATUS}" ;;
  *) printf '%s' '{"value":"fake-oidc-jwt"}' ;;
esac
`;

function stage(manifest, env = {}) {
  const dir = mkdtempSync(join(tmpdir(), "stage-package-"));
  const bin = join(dir, "bin");
  execFileSync("mkdir", ["-p", bin, join(dir, "pkg")]);
  writeFileSync(join(bin, "npm"), FAKE_NPM);
  chmodSync(join(bin, "npm"), 0o755);
  writeFileSync(join(bin, "curl"), FAKE_CURL);
  chmodSync(join(bin, "curl"), 0o755);
  const curlLog = join(dir, "curl.log");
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
      FAKE_CURL_LOG: curlLog,
      ...env,
    },
  });
  return {
    status: run.status,
    output: run.stdout + run.stderr,
    calls: existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : [],
    summary: readFileSync(summary, "utf8"),
    curlCalls: existsSync(curlLog) ? readFileSync(curlLog, "utf8").trim().split("\n") : [],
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

test("treats the registry's second wording for a version an earlier run staged as done", () => {
  const result = stage({ name: "pkg-a", version: "1.2.0" }, { FAKE_STAGE: "e409-stage" });
  assert.equal(result.status, 0, result.output);
  assert.match(result.summary, /already staged/);
});

test("fails on any other staging error, even one that mentions staging", () => {
  const result = stage({ name: "pkg-a", version: "1.2.0" }, { FAKE_STAGE: "fail" });
  assert.equal(result.status, 1);
  assert.match(result.output, /staging pkg-a@1\.2\.0 failed/);
  assert.match(result.summary, /`pkg-a` \| 1\.2\.0 \| failed/);
});

test("explains ENEEDAUTH with what the registry answered to the OIDC token exchange", () => {
  const result = stage(
    { name: "@scope/pkg-a", version: "1.2.0" },
    {
      FAKE_STAGE: "eneedauth",
      ACTIONS_ID_TOKEN_REQUEST_URL: "https://token.actions.example/request?x=1",
      ACTIONS_ID_TOKEN_REQUEST_TOKEN: "request-token",
      FAKE_EXCHANGE_STATUS: "404",
      FAKE_EXCHANGE_BODY: '{"message":"No trusted publisher matches this workflow"}',
    },
  );
  assert.equal(result.status, 1);
  assert.match(
    result.output,
    /OIDC token exchange for @scope\/pkg-a answered HTTP 404: No trusted publisher matches this workflow/,
  );
  assert.ok(
    result.curlCalls.includes(
      "https://registry.npmjs.org/-/npm/v1/oidc/token/exchange/package/%40scope%2Fpkg-a",
    ),
    result.curlCalls.join("\n"),
  );
  assert.doesNotMatch(result.output, /fake-oidc-jwt/);
});

test("never prints the token an exchange that worked hands back", () => {
  const result = stage(
    { name: "pkg-a", version: "1.2.0" },
    {
      FAKE_STAGE: "eneedauth",
      ACTIONS_ID_TOKEN_REQUEST_URL: "https://token.actions.example/request?x=1",
      ACTIONS_ID_TOKEN_REQUEST_TOKEN: "request-token",
      FAKE_EXCHANGE_STATUS: "201",
      FAKE_EXCHANGE_BODY: '{"token":"npm_secret_value"}',
    },
  );
  assert.match(result.output, /OIDC token exchange for pkg-a answered HTTP 201: a token/);
  assert.doesNotMatch(result.output, /npm_secret_value/);
});

test("says so when the job has no OIDC token to exchange", () => {
  const result = stage(
    { name: "pkg-a", version: "1.2.0" },
    { FAKE_STAGE: "eneedauth", ACTIONS_ID_TOKEN_REQUEST_URL: "" },
  );
  assert.match(result.output, /no OIDC token request in this job/);
  assert.deepEqual(result.curlCalls, []);
});

test("publishes directly in publish mode, with provenance, and never stages", () => {
  const result = stage(
    { name: "pkg-a", version: "1.2.0" },
    { RELEASE_MODE: "publish", FAKE_CURRENT: "1.1.0" },
  );
  assert.equal(result.status, 0, result.output);
  assert.equal(result.calls.length, 1);
  assert.match(result.calls[0], /^publish .*--provenance --access public --tag latest$/);
  assert.match(result.output, /^published pkg-a@1\.2\.0$/m);
  assert.match(result.summary, /`pkg-a` \| 1\.2\.0 \| published on latest/);
});

test("fails in publish mode when the version waits for an approval, because nobody can install it", () => {
  const result = stage(
    { name: "pkg-a", version: "1.2.0" },
    { RELEASE_MODE: "publish", FAKE_PUBLISH: "staged" },
  );
  assert.equal(result.status, 1);
  assert.match(result.output, /npm stage approve/);
  assert.match(result.summary, /failed/);
});

test("explains ENEEDAUTH in publish mode too", () => {
  const result = stage(
    { name: "pkg-a", version: "1.2.0" },
    { RELEASE_MODE: "publish", FAKE_PUBLISH: "eneedauth", ACTIONS_ID_TOKEN_REQUEST_URL: "" },
  );
  assert.equal(result.status, 1);
  assert.match(result.output, /no OIDC token request in this job/);
});

test("refuses a mode it does not know before packing", () => {
  const result = stage({ name: "pkg-a", version: "1.2.0" }, { RELEASE_MODE: "pubish" });
  assert.equal(result.status, 1);
  assert.deepEqual(result.calls, []);
  assert.match(result.output, /RELEASE_MODE must be stage or publish/);
});

test("leaves a private package alone", () => {
  const result = stage({ name: "pkg-a", version: "1.2.0", private: true });
  assert.equal(result.status, 0, result.output);
  assert.deepEqual(result.calls, []);
  assert.equal(result.summary, "");
});
