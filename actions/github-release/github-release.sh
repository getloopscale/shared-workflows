#!/usr/bin/env bash
# Publishes the GitHub Release of the package in the current directory once its version is
# installable from npm, unless that release already exists.
#
# The release is the public record of a version: its notes are the version's section of the
# package's CHANGELOG.md, its tag is `<name>@<version>` on the commit that set the version, and
# products such as LoopGTM read it (and hear about it through GitHub's `release` webhook) to tell
# users what changed. It waits for npm on purpose: a staged version is not installable until a
# maintainer runs `npm stage approve`, and a release must never announce a version nobody can
# install. Running it again is safe, so the calling workflow runs it on a schedule.
#
# Run once per package: by `pnpm -r exec` in a pnpm workspace, or at the root of a single-package
# repository. Needs GH_TOKEN with `contents: write`.
#
# Environment:
#   SUMMARY_FILE  optional; each published or waiting package is appended to it as a markdown row
set -euo pipefail

summary_row() {
  if [ -n "${SUMMARY_FILE:-}" ]; then
    printf '| %s | %s | %s |\n' "\`$1\`" "$2" "$3" >> "${SUMMARY_FILE}"
  fi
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

tag="${name}@${version}"

# Prints the version when it is published, nothing while it is staged or was never published.
live="$(npm view "${tag}" version 2>/dev/null || true)"
if [ -z "${live}" ]; then
  echo "wait    ${tag} is not installable yet"
  summary_row "${name}" "${version}" "waiting for npm"
  exit 0
fi

# Only "release not found" means there is none. Any other failure (an outage, a token without
# access) stops here, so a release is never published twice or on a guess.
if view="$(gh release view "${tag}" 2>&1)"; then
  echo "skip    ${tag} already has a release"
  exit 0
elif ! grep -q "release not found" <<<"${view}"; then
  echo "::error::cannot tell whether ${tag} has a release: ${view}"
  exit 1
fi

# The commit whose package.json first carried this version.
commit="$(git log -n1 --format=%H -G"\"version\": \"${version}\"" -- package.json)"
if [ -z "${commit}" ]; then
  echo "::error::no commit sets the version ${version} in $(pwd)/package.json"
  exit 1
fi

notes="$(mktemp)"
trap 'rm -f "${notes}"' EXIT
if [ -f CHANGELOG.md ]; then
  # The lines under `## <version>` (or `## [<version>]`), up to the next `## ` heading.
  awk -v version="${version}" '
    /^## / {
      if (inside) exit
      heading = $2
      gsub(/[][]/, "", heading)
      if (heading == version) { inside = 1; next }
    }
    inside { print }
  ' CHANGELOG.md > "${notes}"
fi
if ! grep -q '[^[:space:]]' "${notes}"; then
  echo "::warning::${name} has no CHANGELOG.md section for ${version}; the release links to npm instead"
  printf 'Published on npm: https://www.npmjs.com/package/%s/v/%s\n' "${name}" "${version}" > "${notes}"
fi

gh release create "${tag}" --target "${commit}" --title "${tag}" --notes-file "${notes}"
echo "release ${tag}"
summary_row "${name}" "${version}" "released"
