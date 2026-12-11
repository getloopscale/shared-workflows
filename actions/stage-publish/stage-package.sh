#!/usr/bin/env bash
# Stages the package in the current directory on npm, unless its version is already there.
#
# Run once per package, in dependency order: by `pnpm -r --workspace-concurrency=1 exec` in a
# pnpm workspace, or directly at the root of a single-package repository. It never publishes:
# `npm stage publish` leaves the version on the registry where nobody can install it until a
# maintainer runs `npm stage approve` with their second factor.
#
# Environment:
#   PACK_DIR        where tarballs go (created if missing)
#   SUMMARY_FILE    a file each staged or skipped package is appended to, as a markdown row
#   RELEASE_CHANNEL the dist-tag for a stable version ("latest" unless the root says otherwise)
set -euo pipefail

# One markdown row of the release summary: package, version, what happened.
summary_row() {
  printf '| %s | %s | %s |\n' "\`$1\`" "$2" "$3" >> "${SUMMARY_FILE}"
}

manifest_field() {
  node -e 'const p = require("./package.json"); const v = p[process.argv[1]]; process.stdout.write(v === undefined ? "" : String(v));' "$1"
}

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

echo "stage   ${name}@${version} on '${tag}' from ${tarball}"
if output="$(npm stage publish "${tarball}" --provenance --access public --tag "${tag}" 2>&1)"; then
  echo "${output}" | tail -n 5
  summary_row "${name}" "${version}" "staged on ${tag}"
  exit 0
fi

echo "${output}"
# A rerun after a partial failure meets the versions the first run staged. The registry refuses
# them because a staged version takes the same slot as a published one; that is not a failure.
# Matched on the registry's exact E409 text (seen 2026-12-11), so no other error that happens to
# mention staging can pass as this one.
if echo "${output}" | grep -q 'Cannot publish over previously staged version'; then
  echo "::warning::${name}@${version} was already staged by an earlier run"
  summary_row "${name}" "${version}" "already staged"
  exit 0
fi
echo "::error::staging ${name}@${version} failed; the output is above"
exit 1
