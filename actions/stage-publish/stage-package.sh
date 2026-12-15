#!/usr/bin/env bash
# Releases the package in the current directory to npm, unless its version is already there.
#
# Run once per package, in dependency order: by `pnpm -r --workspace-concurrency=1 exec` in a
# pnpm workspace, or directly at the root of a single-package repository.
#
# Environment:
#   RELEASE_MODE    "stage" (the default) leaves the version on the registry where nobody can
#                   install it until a maintainer runs `npm stage approve` with a second factor;
#                   "publish" makes it public at once, and needs a trusted publisher created with
#                   `--allow-publish`
#   PACK_DIR        where tarballs go (created if missing)
#   SUMMARY_FILE    a file each staged or skipped package is appended to, as a markdown row
#   RELEASE_CHANNEL the dist-tag for a stable version ("latest" unless the root says otherwise)
set -euo pipefail

# One markdown row of the release summary: package, version, what happened.
summary_row() {
  printf '| %s | %s | %s |\n' "\`$1\`" "$2" "$3" >> "${SUMMARY_FILE}"
}

# npm answers ENEEDAUTH whenever the OIDC token exchange fails, and drops what the registry said.
# This repeats the exchange and prints the registry's status and message, never the token it may
# hand back, so a trust that does not match shows its reason in the log.
oidc_diagnosis() {
  if [ -z "${ACTIONS_ID_TOKEN_REQUEST_URL:-}" ] || [ -z "${ACTIONS_ID_TOKEN_REQUEST_TOKEN:-}" ]; then
    echo "::error::no OIDC token request in this job; the calling workflow needs 'id-token: write'"
    return 0
  fi
  local jwt encoded body status
  jwt="$(curl -sS -m 20 -H "Authorization: bearer ${ACTIONS_ID_TOKEN_REQUEST_TOKEN}" \
    "${ACTIONS_ID_TOKEN_REQUEST_URL}&audience=npm:registry.npmjs.org" |
    node -e 'let s = ""; process.stdin.on("data", (d) => (s += d)).on("end", () => { try { process.stdout.write(JSON.parse(s).value ?? "") } catch { process.stdout.write("") } })')"
  if [ -z "${jwt}" ]; then
    echo "::error::GitHub handed this job no OIDC token for the npm audience"
    return 0
  fi
  encoded="$(node -p 'encodeURIComponent(process.argv[1])' "$1")"
  body="$(mktemp)"
  status="$(curl -sS -m 20 -X POST -H "Authorization: Bearer ${jwt}" -o "${body}" -w '%{http_code}' \
    "https://registry.npmjs.org/-/npm/v1/oidc/token/exchange/package/${encoded}" || true)"
  local said
  said="$(node -e '
    const fs = require("node:fs");
    let text = fs.readFileSync(process.argv[1], "utf8");
    try {
      const parsed = JSON.parse(text);
      text = parsed.token !== undefined ? "a token" : (parsed.message ?? parsed.error ?? text);
    } catch {}
    process.stdout.write(String(text).slice(0, 500));
  ' "${body}")"
  rm -f "${body}"
  echo "::error::OIDC token exchange for $1 answered HTTP ${status}: ${said}"
}

manifest_field() {
  node -e 'const p = require("./package.json"); const v = p[process.argv[1]]; process.stdout.write(v === undefined ? "" : String(v));' "$1"
}

mode="${RELEASE_MODE:-stage}"
case "${mode}" in
  stage | publish) ;;
  *)
    echo "::error::RELEASE_MODE must be stage or publish, not '${mode}'"
    exit 1
    ;;
esac

name="$(manifest_field name)"
version="$(manifest_field version)"
private="$(manifest_field private)"

if [ -z "${name}" ] || [ "${private}" = "true" ]; then
  exit 0
fi
if [ -z "${version}" ]; then
  echo "::error::${name} has no version in $(pwd)/package.json"
  exit 1
fi

# `npm view <name>@<version> version` prints the version when it is published and prints nothing,
# with exit 0, when the package exists without that version. A package that was never published
# answers E404, which is also "not there yet".
published="$(npm view "${name}@${version}" version 2>/dev/null || true)"
if [ -n "${published}" ]; then
  echo "skip    ${name}@${version} is already on npm"
  summary_row "${name}" "${version}" "already published"
  exit 0
fi

# A prerelease goes to the tag named by its identifier (1.2.0-beta.3 -> beta); npm refuses to
# stage one without an explicit tag. A stable version goes to the channel, and must not be lower
# than the version that channel already points at, or approving it would move `latest` backwards.
case "${version}" in
  *-*)
    prerelease="${version#*-}"
    tag="${prerelease%%.*}"
    ;;
  *)
    tag="${RELEASE_CHANNEL:-latest}"
    current="$(npm view "${name}" "dist-tags.${tag}" 2>/dev/null || true)"
    if [ -n "${current}" ]; then
      node -e '
        const [a, b] = process.argv.slice(1).map((v) => v.split("-")[0].split(".").map(Number));
        for (let i = 0; i < 3; i++) { if (a[i] !== b[i]) process.exit(a[i] > b[i] ? 0 : 1); }
        process.exit(1);
      ' "${version}" "${current}" || {
        echo "::error::${name}@${version} is not above ${current}, the version on '${tag}'. Bump it on workspace before releasing."
        exit 1
      }
    fi
    ;;
esac

mkdir -p "${PACK_DIR}"
# `pnpm pack` rewrites `workspace:*` into the real version; `npm pack` would ship it verbatim.
if [ -f "$(git rev-parse --show-toplevel)/pnpm-workspace.yaml" ] || [ -f pnpm-lock.yaml ]; then
  tarball="$(pnpm pack --pack-destination "${PACK_DIR}" | tail -n 1)"
else
  tarball="${PACK_DIR}/$(npm pack --pack-destination "${PACK_DIR}" | tail -n 1)"
fi

if [ "${mode}" = "publish" ]; then
  echo "publish ${name}@${version} on '${tag}' from ${tarball}"
  if output="$(npm publish "${tarball}" --provenance --access public --tag "${tag}" 2>&1)"; then
    echo "${output}" | tail -n 5
    # cut-release.yml reads this line to say what a release made public.
    echo "published ${name}@${version}"
    summary_row "${name}" "${version}" "published on ${tag}"
    exit 0
  fi
  echo "${output}"
  if echo "${output}" | grep -q 'previously staged version'; then
    echo "::error::${name}@${version} waits for an approval from an earlier stage; run 'npm stage approve' or 'npm stage reject' on it"
  fi
  if echo "${output}" | grep -q 'ENEEDAUTH'; then
    oidc_diagnosis "${name}"
  fi
  summary_row "${name}" "${version}" "failed"
  echo "::error::publishing ${name}@${version} failed; the output is above"
  exit 1
fi

echo "stage   ${name}@${version} on '${tag}' from ${tarball}"
if output="$(npm stage publish "${tarball}" --provenance --access public --tag "${tag}" 2>&1)"; then
  echo "${output}" | tail -n 5
  summary_row "${name}" "${version}" "staged on ${tag}"
  exit 0
fi

echo "${output}"
# A rerun after a partial failure meets the versions the first run staged. The registry refuses
# them because a staged version takes the same slot as a published one; that is not a failure.
# Matched on the registry's exact E409 texts, so no other error that happens to mention staging can
# pass as this one. The first was seen 2026-12-11. The second, seen 2026-12-15, names a version that
# is staged and not yet approved: `npm view` above found no published one, so only a staged version
# can hold that slot.
if echo "${output}" | grep -qE 'Cannot publish over previously staged version|Cannot stage previously published version'; then
  echo "::warning::${name}@${version} was already staged by an earlier run"
  summary_row "${name}" "${version}" "already staged"
  exit 0
fi
if echo "${output}" | grep -q 'ENEEDAUTH'; then
  oidc_diagnosis "${name}"
fi
summary_row "${name}" "${version}" "failed"
echo "::error::staging ${name}@${version} failed; the output is above"
exit 1
