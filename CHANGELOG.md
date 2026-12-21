# Changelog

Changes to the reusable workflows, composite actions and the `loopzero-dep-check`
package this repository publishes.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Changed

- `release.yml` publishes `loopzero-release-channel` directly over OIDC on a `release-channel-v*` tag, as it already did for `loopzero-dep-check`, in place of staging it for `npm stage approve`. The `npm` environment now admits only `main` and the two release tag patterns.
- `workflow-lint.yml` runs actionlint from its GitHub release binary, checked against a pinned SHA-256 (`actionlint-version` and `actionlint-sha256`, 1.7.12 by default), instead of pulling the Docker Hub image. An anonymous pull that Docker Hub refused failed the job and stopped a release cut. The job fails when shellcheck is not on PATH, since actionlint would otherwise skip every `run:` block (#23).
- The workflows run on Node 22.19 by default, and `loopzero-dep-check` and `loopzero-release-channel` need it. Both were on 22.12.
- `actions/stage-publish` explains an `ENEEDAUTH` from `npm stage publish`: it repeats the OIDC token exchange for that package and prints the HTTP status and message the registry answered, never the token, and the release summary lists the package as failed (getloopscale/loopzero-gateways#16).
- `actions/stage-publish` also treats `409 Cannot stage previously published version` as a version an earlier run already staged, so a rerun goes on to the next package instead of stopping (getloopscale/loopzero-gateways#16).
- Workflows and actions are referenced as `getloopscale/shared-workflows`, and the two packages are published without an npm scope, as `loopzero-dep-check` and `loopzero-release-channel`, starting again at `0.1.0`. Callers must update every `uses:` line, and the `dep-check-version` default is now `0.1.0`.
- `loopzero-dep-check` treats a package as first-party by its name alone: `loopzero`, `create-loopzero`, `loopclaw`, or any `loopzero-<part>`. A scoped name such as `@getloopscale/loopzero-sdk` is no longer a sibling. `audit` and `consumers` discover packages with a registry search for `loopzero`, read every result page, and fail with an error when the search returns no `loopzero-<part>` package instead of reporting that nothing depends on the package.

### Added

- `stage-release.yml` and `actions/stage-publish` take `mode: publish`, which makes each version public over OIDC with no approval and no stored token. It runs in the `npm` environment, so only `main` can publish. The default stays `stage`. `cut-release.yml` lists what was published.
- `github-release.yml` and `actions/github-release`: publish a GitHub Release for every public package whose version is installable from npm and has none yet. The tag is `<name>@<version>` on the commit that set the version, and the notes are the version's section of the package's CHANGELOG.md, or a link to npm with a warning when that section is missing. A version still staged on npm waits, so callers run it on a schedule; a run that cannot tell whether a release exists fails instead of publishing twice. The release is what products such as LoopGTM read to announce a version.
- `cut-release.yml`, a reusable workflow that cuts a release from one manual dispatch (#3). It versions the pending changesets on top of `workspace`, pushes the commit to `workspace` and `develop` with a GitHub App token so the develop runs start, waits for the required workflows to pass there, fast-forwards `main`, and lists the `npm stage approve` commands from the release run in the job summary. It refuses when `workspace` is not a fast-forward of `develop` or no changeset is pending, and leaves `main` alone when a develop run fails.
- `renovate.yml`, a reusable workflow that runs self-hosted Renovate with the GitHub App token against the calling repository (#3). Commits carry the author of the `workspace` tip as author and committer, and `platformCommit` is off so GitHub never appears as the committer. The token can read the repository's Dependabot alerts, which Renovate needs to raise security updates.
- `stage-release.yml`, a reusable release workflow for a push to `main`. It checks that the commit already passed the named workflows on `develop`, builds, and stages every public package whose version is not on npm yet, over OIDC with provenance and in dependency order. Nothing becomes installable until a maintainer runs `npm stage approve` with a second factor, and the suite is not run again.
- `actions/commit-verified`: fails unless each named workflow has a successful push run on the same commit on `develop`.
- `actions/stage-publish`: the staging step of `stage-release.yml`, tested against a fake npm in CI.
- **The promotion gate accepts a per-item delivery branch, after checking every commit in it
  (#73).** It accepted only `workspace` (and the changesets bot), so `develop` could advance only by
  taking the whole of `workspace`. On 2026-10-17 a consumer had two READY items it could not deliver
  because three unfinished ones were on `workspace` beside them. A same-repository head matching
  `deliver/[A-Za-z0-9._-]+` now passes when every commit in it is the same patch as a `workspace`
  commit that `develop` does not have yet, or carries a `git cherry-pick -x` trailer naming one. A
  merge commit, or any other commit, fails the check and is printed with its SHA and subject. Forks,
  `workspace` and `changeset-release/develop` behave as before, and the required check keeps its
  name, `promotion-gate / develop accepts only workspace`. The commit check lives in
  `actions/promotion-gate` and runs only on the delivery path, after a full-history checkout.

### Fixed

- `loopzero-dep-check pin-floors` pins each sibling no lower than the floor every installed dependent declares. It read only the repository's own manifests, so in getloopscale/loopzero it pinned `loopzero-gateway` at 0.2.0 while the installed `loopzero-gateway-agent@0.6.0` declares `>=0.7.0`, and the floor suite failed on a tree no install produces. The pin is now 0.7.0 there, the log names the dependents that raised it, and a sibling whose installed dependents admit no common published version is reported and left unpinned (#27).
- `github-release.yml` takes `app-id` and `app-private-key`, so it can tag a version set by an older commit. With the job token GitHub answered 403 when the workflow files had changed since that commit, and no release of the repository was created.
- The setup action puts the node-gyp bundled with npm on PATH, so a dependency that compiles at install (better-sqlite3, node-pty) no longer stops it with `node-gyp: not found` (getloopscale/loopzero-sdk run 48850519440).
- The setup action finds npm's node-gyp on Windows runners too, where npm sits beside `node.exe` and the Linux path is empty, and gives it a `.cmd` shim for cmd and PowerShell (getloopscale/loopzero run 48962371092).

- **The setup action installs Node before it installs pnpm, so it provides a toolchain instead of
  requiring one (getloopscale/website#24).** `pnpm/action-setup` installs pnpm by shelling out to
  `npm ci`, and whichever npm that resolution reaches is the one that runs. On a hosted runner that
  is a working npm and the ordering never mattered; on a self-hosted runner whose bundled node ships
  a `bin/npm` stub with no library behind it, the install died before the action had set anything
  up. Measured on `getloopscale/website`, the only self-hosted consumer of eleven: CI red from
  2026-09-02 to 2026-09-17, fifteen days in which the job never reached a single check about the
  repository. `actions/setup-node` now runs first and prepends a real npm; it is called a second
  time afterwards because the pnpm-store cache needs pnpm to already exist, and that is the only
  reason there are two.
- **The self-test covers a runner whose npm is broken, which it could not before.** `setup-action`
  runs on `ubuntu-latest`, so it proved the action works exactly where the failure is impossible.
  The first replacement removed npm from PATH and passed before the fix — the runner's own bundled
  node has a working npm, so removing the one on PATH changes nothing. The condition is a broken
  npm, not a missing one; the job now shadows npm with a shim that fails the same way, and asserts
  the shim won the resolution before trusting the result.
- **Back-merge asks whether `main` introduced anything, not how many commits it has
  (getloopscale/loopzero#774).** It counted commits, and every promotion through
  `workspace -> develop -> main` leaves merge commits on `main` that exist on no other branch — so
  the count stayed above zero while the content was identical. Measured on `getloopscale/loopzero`:
  seven commits behind, zero non-merge commits, an empty three-dot diff, and every package version
  equal across the three branches. The cost was a back-merge pull request carrying zero files, a
  stale-warning able to fire on a request that can never be non-empty, and a real drift that would
  have looked exactly like the noise. It now asks `git diff --quiet A...B` — what `main` introduced
  since the merge base — which is also right for a merge commit that resolved a conflict, where
  `--no-merges` would have missed the content.
- **An empty back-merge pull request is closed instead of left open.** With nothing introduced, an
  open request is empty by definition: its commits arrived by another route, and the row it leaves
  reads exactly like drift. Closed rather than warned about, unlike a stale one — a stale request
  still carries commits somebody must land, so a human decides; an empty one carries nothing.



### Deprecated

- The `actionlint-image` input of `workflow-lint.yml`. When set, the job still runs that image with docker (#23).

### Removed

- `actions/snapshot` and `pypi-release.yml`. No repository called either one, and a `uses:` line that names them now fails.

## [0.12.0] - 2026-09-08

### Fixed

- **The install leg asks for the version a consumer would resolve, not the dist-tag
  (getloopscale/shared-workflows#62).** `peerInstallSpecs` asked for `@latest` whenever `latest`
  satisfied the declared range. A range admitting two majors is what a workspace declares WHILE it
  migrates, and the dist-tag sits on the OLD major for the duration — so `^4.52.1 || ^5.0.0` with
  `latest = 4.63.5` installed 4.x beside a tarball whose own tree resolved 5.3.3, and check D
  reported two copies of an artefact that has one. Measured on `getloopscale/loopzero#683`, where it
  blocked a release; the condition appeared when `loopzero-sdk@4.63.5` was published 33 minutes
  before the run, so the verdict depended on WHEN the gate ran rather than on what the repository
  declares.

  The spec is now the highest published version the range admits. That answers the two shapes the
  previous rule was built for — a prerelease floor above `latest` (loopzero-sdk#510) and a sentinel
  floor that was never published (loopzero#626) — without recognising which one it is looking at,
  because it asks the resolver's own question instead of a proxy for it.

- **Version data is gathered for every sibling REFERENCED, not only for the ones this repository
  publishes.** `published` and `latest` were built from the workspace members alone, so
  `loopzero-sdk` — an ecosystem sibling published from another repository — had no entry, and the
  fallback ran for the one dependency whose dist-tag was wrong. This half is why the unit tests for
  the fix above passed while the real gate went on failing: they were handed the data the production
  path never gathered.
## [0.11.1] - 2026-09-07

### Fixed

- **A `workspace:` range no longer reads as a moved contract (getloopscale/loopzero#659).** 0.11.0
  compared the workspace manifest against the published one key by key, and `pnpm pack` rewrites
  `workspace:^` to the version it resolves to — so the two differ on that key in EVERY package that
  depends on a sibling. `contractMoved` was therefore true almost everywhere, handing a local tarball
  to nearly every sibling and undoing the narrowness the comparison exists to keep. Measured on the
  `getloopscale/loopzero` workspace, where three packages were substituted with no contract having moved.

  A local protocol (`workspace:`, `link:`, `file:`, `portal:`) is a placeholder rather than a
  contract, and whether the version it resolves to is published is already the question the
  unpublished branch answers. Those keys are skipped.

  0.11.0 is published and should not be used: its substitution is broad where it was meant to be
  narrow. The failure it causes is a weaker check, never a false block.
## [0.11.0] - 2026-09-07

### Fixed

- **The install leg substitutes a sibling whose contract moved without its version moving
  (getloopscale/loopzero#659).** Check D skipped any sibling whose version number the registry already
  had. That answers "does this version exist?", which is a different question from "is the published
  copy the one this workspace is about to publish?".

  A release that widens a peer range across two workspace packages moves the contract and not the
  version, because changesets bumps at version time and not at pull-request time. So the leg packed
  tomorrow's package, resolved yesterday's sibling from npm, and reported two copies of a peer — a
  pair publication never produces. It is a required check, so the release could not merge, and no
  ordering of the old design avoided it: bumping first makes the packed tarball ask for a version npm
  does not have, and the install answers ETARGET instead.

  A sibling now also earns its local tarball when the registry serves its version with different
  `dependencies`, `peerDependencies` or `optionalDependencies`. The narrowness is deliberate — an
  identical contract is still installed from the registry, which is what makes the check test what a
  consumer resolves. Absent evidence answers "unchanged": a registry that returns no manifest must
  not read as "the contract moved", or every sibling gets a local tarball and the leg tests nothing.

  Each substitution now says WHICH gap it filled. The single note claimed the registry did not have
  the version, which is false for this case, and a note that names the wrong reason is worse than
  none because it is read and believed.
### Added

- **The back-merge says how long its pull request has been open (getloopscale/loopzero-sdk#566).**
  The workflow opened the pull request and stopped. A pull request sitting for ten hours printed
  the same line as one opened four minutes ago, so nothing distinguished "the mechanism ran" from
  "the mechanism ran and nobody acted on it" — `getloopscale/loopzero-sdk#548` sat that long and the
  drift was found by someone running `changeset status` by hand before a release cut.

  The age now appears on every run, and past four hours it becomes a warning annotation.

  **Four hours is from the distribution, not a round number.** Every back-merge pull request in the
  two repositories that had this workflow, in hours between opening and merging:

  ```
  loopzero-sdk        10, 1, 1, 0, 0, 0, 0, 12, 0, 0, 0, 0
  loopzero-gateways    0, 11, 0, 0, 0, 0, 0, 0
  ```

  Seventeen of twenty merged inside an hour; the three that did not took 10, 11 and 12. The gap
  between normal and stuck is an order of magnitude, so any threshold inside it separates them
  cleanly — four is four times the slowest ordinary case and below every outlier.

  The first draft said twelve hours, reasoning from "ten of twelve merged the same day". That would
  have missed the ten-hour incident that prompted the check: the summary was true and lost the
  shape the threshold needed.

  A warning rather than a failure, deliberately: this job runs on a push to `main`, and failing it
  would paint `main` red for something `main` did not do. A red that blocks nothing is a red people
  learn to scroll past.

  `createdAt` comes back in the call that was already asking for the number, so this costs no extra
  API request.

- **`backmerge.yml` is now a reusable workflow, and which mechanism it shares was decided by
  measurement (#53).** Three repositories had a back-merge and two mechanisms: `loopzero` pushed
  straight to `workspace`, `loopzero-sdk` and `loopzero-gateways` opened a pull request. Three
  instances of one job under two names (`backmerge.yml` and `release-backmerge.yml`), which is
  also why a grep for one of them reported two rather than three.

  The obvious objection to the push — that it bypasses review — is **false**. Measured
  2026-09-05: `workspace` carries no branch protection in ANY of the ten consumers, so neither
  mechanism bypasses anything. That was the reason this had been left undecided, and it did not
  survive being checked.

  What decided it was the opposite worry, also measured. A pull request only helps if somebody
  merges it, and an unmerged one leaves the branch exactly as far behind as no mechanism at all.
  Every back-merge pull request in both repositories was merged, all but one on the day it was
  opened. The failure mode did not happen, so the pull request keeps its advantage — a reviewable
  record of what came back — at no observed cost.

  **That evidence is narrower than it looks**, and the workflow now says so rather than leaving the
  limit to a review comment. Both repositories ALREADY opened pull requests — the sample is the
  repositories that had adopted the mechanism, which is survivorship. It shows the pull request
  works where it was chosen; it does not show that `loopzero`'s back-merges will be merged, because
  under the push nobody there ever had to merge one. The first back-merge pull request in a
  repository that is switching is the measurement this reasoning is still missing. Raised by the
  session that maintains `loopzero`, on reviewing the change to its own repository.

  The cost of being wrong is at least observable — an open pull request with the branch visibly
  behind `main`, rather than a silent drift.

  The push mechanism is not wrong. With two working options, the one that leaves a record is the
  one worth sharing.

- **`actions/setup` does NOT accept `registry-url`, and now says why (#54, corrected).** The
  entry this replaces claimed that seven of the nine `release.yml` pass `registry-url` and that
  its absence was what kept them off this action. **Both halves were false.** The grep behind the
  number counted the word wherever it appeared, and where it appears is inside a comment in seven
  of those workflows explaining why the setting is deliberately absent:

  > *"NO `registry-url`. It looks harmless and is not: setup-node writes
  > `//registry.npmjs.org/:_authToken=${NODE_AUTH_TOKEN}` into an npmrc UNCONDITIONALLY and points
  > NPM_CONFIG_USERCONFIG at it, then exports NODE_AUTH_TOKEN only if the caller supplied one —
  > which, under OIDC, nobody does."*

  Measured properly, by matching the YAML key rather than the string: **zero of nine use it**, and
  all nine publish through `actions/npm-oidc`. The input served nobody, and its docstring invited
  a configuration this ecosystem had already found and documented as harmful — worse than absent,
  because the next person converting a release workflow would have believed it.

  Removed, with the reasoning moved next to the `setup-node` call so the absence reads as a
  decision. The CI job now asserts the opposite property: that the action writes no `_authToken`
  npmrc on a caller's behalf.

  What survives the correction is the finding that prompted it: **22 workflows across the ten
  consumers set up Node and pnpm by hand and exactly one file uses this action.** The blocker was
  imagined; the duplication is real, and the action was a drop-in replacement all along.

- **`promotion-gate.yml` is now a reusable workflow, so the gate that protects `develop` has one
  home instead of ten (#51).** Measured 2026-09-05 across the ten consumers of this repository:
  nine held **byte-identical** copies of a 74-line gate (identical after stripping comments and
  blank lines) and one, `loopzero-sdk`, held a variant that had learned two things the other nine
  never received.

  That is the shape this repository exists to remove. A fix written into one copy reaches one
  repository, and the improvements the tenth made stayed there for as long as nobody compared.

  The shared version is the **union**, not either copy:

  | carried from | what |
  |---|---|
  | the nine | the multi-line diagnostics that cite `rules/git-safety.md` § 1 and tell the author what to do next |
  | `loopzero-sdk` | `timeout-minutes`, and the exemption for the changesets bot's own `changeset-release/develop` branch |

  The changesets exemption is what `getloopscale/loopzero-sdk#535` cost on 2026-09-03: every Version
  Packages pull request against `develop` failed the gate unconditionally, and branch protection
  refused even an admin override. It is harmless where unused — measured, every consumer releases
  from `main`, so the bot's branch is `changeset-release/main` and never reaches this gate — and it
  spares the next repository that moves its release the same deadlock.

  `concurrency` was deliberately **not** carried over, and the workflow says so rather than leaving
  its absence to read as an oversight: the job is two string comparisons with no checkout, and
  GitHub already reports the newest run's conclusion as the check status.

- **A preview that falls back to publishing everything now says it is not installable (#48).** The
  scoping added in `#46`/`#47` leaves one case open: a commit that touches no package directory —
  a CI change, a docs change, a root config change. There the enumeration publishes the whole set in
  one invocation and the cross-package URL rewrite comes back with it, so a default pnpm 11 refuses
  the result with `ERR_PNPM_EXOTIC_SUBDEP`.

  That fallback stays, and the reason is worth stating because the obvious alternative is wrong:
  `packages/*/tsconfig.json` extends the repository root, so a root-level change alters what every
  package BUILDS while touching no package directory. **"No package in the diff" does not mean "no
  package changed"**, and publishing nothing there would hide a real difference behind a 404.

  What changes is that the log now carries the consequence and the remedy, instead of leaving both
  to be discovered. An uninstallable preview that announces itself costs a minute; one that does not
  cost an afternoon — measured, since that is exactly how this was found while routing a consumer
  onto develop versions.


- **`preview.yml` checks out full history, so the scoping it added actually runs (#632).** The
  previous entry described a scope by diff; measured on `getloopscale/loopzero#637`, that scope
  **never fired**. `actions/checkout` defaults to depth 1, `git diff <base>...HEAD` needs a
  merge-base, and the step reported *"could not read a diff (shallow clone)"* and fell back to
  publishing all seven packages — which reintroduces the cross-URL the scoping exists to avoid.
  A `git fetch --depth=50` inside the step is not enough: it deepens one ref without giving the two
  histories a common ancestor.

  A fallback that always fires is worse than no mechanism: it reads as one and behaves as none.

  The enumeration also stopped conflating two facts. A diff that could not be READ and a diff that
  is EMPTY both publish everything, and reporting them identically is how a scope that never runs
  looks like a scope that ran and matched nothing. Three distinct messages, verified against a real
  repository: `could not read a diff against <base>`, `no package directory in the diff`, and
  `scoped to 3 of 7 package(s) this commit touched`.

  Cost: a full clone per preview run.


- **`preview.yml` scopes the preview to the packages a commit touched, instead of publishing one
  package per invocation (#632).** The previous entry described a loop; the loop was wrong, and it
  shipped for a few hours.

  The defect is unchanged: pkg.pr.new rewrites internal dependencies to preview URLs across every
  package in ONE invocation, so publishing the whole workspace made each preview declare its
  siblings as URLs — an exotic SUBdependency, which a default pnpm 11 refuses outright.

  **Why the loop was the wrong fix.** It removed the cross-URL everywhere, including where it is
  REQUIRED: a change spanning two packages needs the URL between them, and an invocation per package
  cannot produce it. I had measured that a default pnpm 11 consumer cannot install a cross-package
  preview at all — four setups, all refused, including the parent taken from the registry with a
  clean range and only the sibling overridden — and read that as "the property costs nothing". It
  does not follow: that measurement says the cross-URL does not help the DEFAULT consumer, not that
  it helps nobody, and anyone who took the documented workaround (`blockExoticSubdeps: false`) still
  depends on it. `getloopscale/loopzero#637` had already put the scope in the right place for one
  repository, and this brings the same shape to the default every other repository gets.

  A change inside one package publishes one, and its siblings stay on registry ranges; a change
  spanning two publishes both, and the URL between THEM survives.

  **Fails wide, deliberately.** No base ref, no history, a shallow clone that cannot reach it, an
  empty diff, a `git diff` that errors — every one of those falls back to publishing everything,
  which is what this workflow did before. Failing narrow would silently stop previewing the package
  somebody was about to verify, and an absent preview looks identical to a broken one. Verified on
  a real repository: no base → 7 packages; base touching three → "scoped to 3 of 7"; base that does
  not exist → 7 packages, with the reason on stderr and git's own `fatal:` suppressed so the step
  does not read as broken.

  Repositories passing their own `packages-command` are unaffected — this only changes the default.

- **`preview.yml` publishes one package per invocation, so its previews install (#44).** pkg.pr.new
  rewrites internal dependencies to preview URLs across every package in one invocation, so each
  preview declared its siblings as URLs — and from the consumer's side those are SUBdependencies,
  which pnpm 11 refuses out of the box:

  ```
  [ERR_PNPM_EXOTIC_SUBDEP] Exotic dependency "loopzero-presenter" (resolved via url)
  is not allowed in subdependencies when blockExoticSubdeps is enabled
  ```

  Nothing in the consumer's manifest is exotic; the exotic package arrives one level down, from the
  preview itself. So every preview this workflow produced for a monorepo with internal dependencies
  was uninstallable by a default pnpm 11 workspace — the exact consumer previews exist for.

  **Not a trade, though it reads like one.** Publishing separately means a preview cannot carry a
  cross-package change as a pair, and that pairing is ALREADY impossible for a default consumer.
  Measured against pnpm 11.25.0 on 2026-09-02, four attempts, all refused identically: the sibling
  as a direct dependency at a preview URL (with and without a workspace file), the sibling pinned
  through `overrides`, and — decisively — the parent taken from the REGISTRY with a clean `0.8.0`
  range and only the sibling overridden. pnpm blocks the EDGE, not the package, which also
  contradicts its documentation ("only direct dependencies … may use exotic sources"): a package
  that is both direct and transitive is refused for the transitive edge. There is no allowlist, so
  the only consumer-side escape remains `blockExoticSubdeps: false` for the whole workspace.

  Costs N invocations instead of one. The single assumption — that the rewrite is scoped to the
  packages in one invocation — checks itself: if it is broader, the next preview fails exactly as
  it does today and nothing is worse.

- **`dep-check floor-matrix` reports NOT CHECKED instead of deadlocking on a Version PR (#27).**
  The per-package floor legs pin one sibling under the manager's override field and then reinstall
  from the registry. On a Version Packages pull request the workspace already carries the versions
  that pull request exists to publish, so the re-resolution asks npm for a version that does not
  exist there yet — measured on `getloopscale/loopzero#533`: `ERR_PNPM_NO_MATCHING_VERSION … No
  matching version found for loopzero@0.57.1`, while the registry's newest was `0.57.0`. Two jobs red
  for a floor problem nobody had.

  Same structural deadlock `#17` fixed for check D, one step over: that fix substitutes packed
  workspace tarballs and lives in the tarball path, which these legs never take.

  The answer is to skip rather than to substitute. The leg's purpose is a claim about a sibling
  RANGE, and an unpublished sibling is not the thing under test — a local tarball would answer a
  question nobody asked while looking like the answer to the one that was. What must not happen is
  the leg going green: a floor that genuinely does not work and a resolution failure are
  indistinguishable from outside the job. So the plan emits an empty matrix and the run summary
  carries `NOT CHECKED (unpublished sibling in tree)`, naming every blocking package — the
  `untestedFloors` precedent, which exists for the same reason.

  Deliberately conservative: any unpublished workspace version blocks every leg, not only the legs
  that would demand it. Modelling which manifests a given override forces the manager to re-resolve
  is a claim about pnpm's resolver internals, and a wrong model fails toward a green leg that
  installed nothing. Over-skipping is loud; a false green is not.

- **New `actions/manifest-check`:** the published-manifest contract, checked instead of remembered.
  Audited across 50 publishable packages on 2026-09-01, and every rule is a defect that was found
  rather than a style someone preferred: 38 did not export `./package.json`, 30 had no `keywords`,
  18 declared no `sideEffects` at all, 12 had no `bugs` and 12 no `homepage`.

  The first was reproduced, not argued — `require('loopzero-di/package.json')` threw
  `ERR_PACKAGE_PATH_NOT_EXPORTED` while `@mastra/core` resolved. Bundlers, test-runner resolvers and
  version telemetry read that subpath.

  `sideEffects` must be DECLARED and may be any value: the check refuses silence, not a particular
  answer, because the right answer is not always `false`. `loopzero-di-agent` carries a module-scope
  `import "reflect-metadata"` in sixteen files, so `false` there would authorise a bundler to delete
  the polyfill and leave decorators without metadata in a consumer's production build.

  Two things this locks in that were already right: `types` is the first condition in all 50 exports
  maps — Node resolves conditions in declaration order, so a `types` after `import` is never reached
  — and every package publishes with `provenance: true`, which neither `next` nor `@mastra/core`
  does.

- **New `actions/checks-pass`:** a fan-in so ONE required status check can stand for every job in a
  workflow. Branch protection requires checks BY NAME, so every job added afterwards is advisory
  until somebody edits the list in every repository by hand. Measured across the ecosystem on
  2026-09-01: `loopzero` required 14 of the 52 checks that ran, `loopzero-ui` 5 of 30, `loopzero-sdk` 5
  of 20 — and `release channel`, the gate that stops a stable publish moving the `latest` dist-tag
  for every consumer, was required in ZERO repositories the week it was written. The fan-in makes
  the required name a property of the workflow instead of a list somebody maintains.

  A skipped dependency FAILS unless the caller names it in `allowed-skips`: a job that did not run
  reads exactly like a job that passed, which is the failure being closed, so it is not waived by
  default. The logic lives in `check.sh` rather than inline in `action.yml`, so the CI job that
  exercises its ten refusals runs the same bytes the action does instead of a copy that can rot
  apart from it.

  One constraint found by CI rather than by reading: the runner evaluates expressions inside a
  manifest's `description`, and `needs` is not a named value in an action's context — so spelling the
  usage example out in that field fails the whole action to load. The example lives in a comment.

- **`dep-check` 0.9.4:** check D now decides by SATISFACTION rather than by appearance. It asks for
  `@latest` when the served version satisfies the declared range, and for the range's floor only
  when it does not. 0.9.3 keyed on "the floor looks like a prerelease" and got the second shape
  backwards: `>=0.1.0-alpha.0` is the idiom for "0.1.0 or above, prereleases included", the suffix
  is a **sentinel** that was never published, and asking for it installed `undefined`
  (getloopscale/loopzero#626). The first shape stays fixed: `>=4.63.4-next.0` against a `latest` of
  4.63.3 still pairs with the floor (getloopscale/loopzero-sdk#510). One rule now covers both, and it
  is the question the check actually asks.

- **`preview.yml`:** no preview on a back-merge. A `main → workspace` pull request carries content
  that is already published, so there is nothing to preview — and those pull requests are opened by
  `github-actions[bot]`, whose runs GitHub holds for manual approval. Nobody approves them, so each
  expired and landed in the checks list as a failure: a red mark meaning "a preview nobody needed
  was not produced". A check that is red on every back-merge is a check people stop reading, and
  being read is the entire value of this one.

  `develop` is deliberately not excluded: a `develop -> main` pull request is the RELEASE, and its
  content is about to be published rather than already published — the one moment a preview answers
  something. Dependabot's pull requests are unaffected; measured, they run and pass.

### Fixed

- **`dep-check`:** check D asks for the version a prerelease peer range NAMES, instead of `@latest`.
  After `changeset version` in prerelease mode every internal peer range points at the prerelease
  being cut — `loopzero-sdk-tools@0.27.4-next.0` asks for `loopzero-sdk@">=4.63.4-next.0"` — while
  `latest` is still the previous stable. npm then answers ERESOLVE and the gate reported a package
  nobody can install, when the package was installable and had been paired with the wrong sibling.
  No range string can admit future prereleases (semver by design), so the rewrite is not avoidable
  and this is where it has to be understood. `@latest` stays the ask on a stable line, which is the
  question that line asks. Measured on getloopscale/loopzero-sdk#510.

### Fixed

- **`loopzero-dep-check` check D no longer contradicts itself on a release that bumps a package and
  one of its dependents together.** The check installs a package's sibling peers from the registry
  at `@latest` alongside the packed tarball, and it built that list independently of
  `unpublishedSiblings` — so when a peer was one this cut was about to publish, `<peer>@latest` and
  the packed tarball landed on the same `npm install` command line. npm honours the last spec for a
  name, the registry copy won, and the substitution written to make such a release pass was defeated
  by the argument next to it.

  Measured on `getloopscale/loopzero#604`, cutting `loopzero-http@2.0.0` and `loopzero@0.64.0` together:
  `loopzero@latest` was still 0.63.1, which depends on `loopzero-http@^1.2.0`, so the tree carried
  `loopzero-http` twice and the gate reported a duplicate that could not outlive the publish
  resolving it. The check was unsatisfiable BEFORE publishing, for exactly the release shape
  `unpublishedSiblings` exists to support.

  `peerInstallSpecs` now computes that list FROM the substitution, dropping only the peers the
  packed tarballs already supply. A peer the registry can serve keeps its `@latest`, because the
  point of the leg is to install what a consumer would actually get.

### Added

- A reusable SonarQube Cloud analysis workflow (`.github/workflows/sonar.yml`). Callers get a scan
  that imports coverage, which Automatic Analysis cannot do — its documentation states that "code
  coverage information is not supported". It requires `sonar-project.properties` at the repository
  root and fails loudly without it, because a scanner with no declared scope reads build output and
  reports a source file as a duplicate of its own bundle. A missing `SONAR_TOKEN` warns and skips
  rather than failing, so adopting the workflow does not turn a repository red before the secret
  exists.

  It exists as one workflow rather than eight copied steps for a measured reason: the only inline
  version in the ecosystem, in `loopzero-tui`, carried `if: matrix.node-version == '22.x'` against a
  matrix of `['22.12', '22']`. The condition was never true, the step reported `skipped` on every
  run for two months, and a skipped step is indistinguishable from a passing one in the checks list.

- `sonar.yml` inputs `build-command` and `coverage-artifact`, both for the same defect: a scan that
  passes while measuring nothing. `loopzero-sdk`'s first run reported `No coverage information will
  be saved because all LCOV files cannot be found` — its packages import each other through their
  published entry points, so nine suites failed to load before `pnpm build` had run.
  `build-command` runs first; `coverage-artifact` downloads coverage an earlier job already
  uploaded, for callers whose suite needs an environment (a sibling repository built from source,
  native bindings, bubblewrap) that reproducing here would only duplicate. The two coverage inputs
  are mutually exclusive and the workflow refuses a caller that sets both.


### Added

- **`loopzero-release-channel` + `actions/release-channel`** — a guard that refuses a release whose
  declared channel and actual changesets prerelease state disagree. `changeset pre exit`, a bad
  merge, or a conflict resolved the wrong way removes `.changeset/pre.json`; nothing errors; the
  next release publishes a stable version, moves the `latest` dist-tag for every consumer, and
  reports success. The guard requires two facts to agree — `"releaseChannel"` in the root manifest
  and `pre.json` — so cutting a stable release stays possible and becomes deliberate: it takes an
  edit a reviewer sees in the diff. 23 tests, including that a corrupt `pre.json` is never read as
  "we are on latest", which is the direction that publishes.

- **`actions/snapshot`** — publishes the current tree under a dist-tag that is never `latest`, so a
  change is installable from the registry before it is merged, including from another repository.
  A monorepo snapshots so a reviewer can install a pull request; an ecosystem of separate
  repositories needs it for the sharper case — `loopzero-http` reaching 2.0.0 in one repository
  while another declares a range that excludes it, which on 2026-08-31 left three published
  packages uninstallable by any npm user until a release gate found it.

  A composite action rather than a reusable workflow, deliberately: the steps run inside the
  caller's job, so the OIDC token is still minted by `release.yml` and every npm trusted-publisher
  connection — which matches per package, per repository and per workflow file — keeps matching.

  It exits prerelease mode **in the runner's copy only**, because `changeset version --snapshot`
  refuses outright while pre mode is on (`Snapshot release is not allowed in pre mode`). The last
  step asserts `HEAD` never moved, so a future edit cannot turn that ephemeral exit into a real one.

- **`.github/workflows/preview.yml`** — per-commit package previews via pkg.pr.new, reusable by
  every repository instead of living in one. A fix here is unverifiable from a sibling repository
  until it is on a registry; nine publishable repositories depend on each other, so that gap is
  where this ecosystem's expensive defects live. Previews cost nothing and burn no npm version,
  which is why they are the first thing to reach for — `actions/snapshot` is for when the answer
  has to come from registry.npmjs.org specifically.

  A reusable workflow rather than a composite action, and the difference from `actions/snapshot`
  is not stylistic: nothing here talks to npm, so there is no trusted-publisher constraint forcing
  the steps into the caller's job.

  The publishable-package list is derived from the `private` flag across `packages/*` and `apps/*`
  — handing pkg-pr-new a private package is undocumented behaviour. Verified identical to
  `loopzero-sdk`'s own `list-publishable-packages.mjs` across all seven changesets repositories.

  The package manager is detected from the lockfile rather than assumed — the shape `sonar.yml`
  already sets, with an `install-command` override. Nine repositories here use pnpm and one uses
  npm, and a workflow that assumed pnpm simply left that one without previews, which is how a
  shared mechanism quietly becomes an eight-of-nine mechanism. `build-command` accepts an empty
  string for a package that publishes its sources, so "no build" is stated rather than worked
  around.

## [dep-check 0.9.1] - 2026-08-27

### Fixed

- The organisation-wide audit labels an `ahead` range the same way check C does. `0.9.0` gave
  `ceilingDrift` a direction and taught check C to use it, and left the audit reading the old
  shape — so a published package whose floor sits above `latest` would have printed
  `(undefined behind)` and been filed under `contract`. Introduced by `0.9.0` and caught before
  it ran anywhere (#24)


## [dep-check 0.9.0] - 2026-08-27

### Fixed

- Check C distinguishes a range that is **ahead** of the registry from one that is behind it. Both
  miss `latest`, and they are opposite problems: behind means the range stopped at an older major,
  ahead means its floor is above everything published, so the package installs nowhere. The second
  was reported as `0 majors behind` — a reader scanning the column saw a number that reads as
  "roughly up to date" for a package no consumer can install (#24)

  It has a name of its own now, `unpublished`, and sorts above `contract`: a range the registry
  cannot satisfy at all is worse than a stale one. It is the expected state mid-way through a
  two-release change — a satellite declaring the floor it will need before the sibling publishes —
  and a defect if it outlives one, which is exactly the distinction the label has to carry.


## [dep-check 0.8.0] - 2026-08-27

### Fixed

- A sibling that lives in the workspace under test is no longer written into the **global** floor
  override. The override is one value for the whole tree, so forcing a published version over a
  workspace link failed the packages that consume it through `workspace:` and never see an old one.
  Measured on `getloopscale/loopzero`: `loopzero-http` was pinned at `0.4.0` — the floor of the
  `>=0.1.0-alpha.0` that `loopzero-agents` declares — and `packages/loopzero`, which declares
  `workspace:^` and claims nothing about `0.4.0`, failed to build against a version it has never
  been paired with. That is the defect #4 was, in a new place (#22)

### Changed

- Those floors are not dropped, they move to the per-package runs, where the floor is installed and
  only the packages that actually declare it are built. Dropping them would have cost a real
  finding: loopzero-di#44 was found exactly this way. Coverage is strictly larger than before —
  `loopzero-di` now exercises `loopzero-di@0.1.1` for `di-agent` and `loopzero-di@0.2.0` for `orm`
  as separate claims, where the global override could only ever test one of them (#22)


### Fixed

- `v1` follows `main`, not only releases. The release moves it after a publish, which covers a
  change that bumps the package — and not a change to the workflows themselves. The full-depth
  checkout, the build step, the per-package floor runs and the stable result check all landed on
  `main` with no version bump, and every one had to be pushed to `v1` by hand or it reached no
  consumer. Same class as #13: shipped, green, not delivered.

  It holds when the pinned `dep-check-version` is not on the registry yet, which is the state a
  version bump lands in before its tag: moving there would send consumers to
  `npx loopzero-dep-check@<unpublished>`, a failure at the point of use rather than a stale one
  (#15)


### Added

- `floors the shared pin cannot reach — result`, a check with a stable name that reports whether
  the per-package floor runs passed. The runs themselves are named after their matrix entry, which
  is what makes a failure legible without opening anything — and means the name changes with the
  repository's declared ranges, so it can never be a required check, and renders uninterpolated
  when the matrix is empty. This one always reports, fails if any entry failed, and treats a
  skipped matrix with a non-zero count as a gap rather than a pass. It is the one to mark required
  (#16)


## [dep-check 0.7.0] - 2026-08-27

### Added

- The floor leg exercises the floors a single global override cannot reach. It writes one override
  per sibling, so it can only pin a version every declared range admits — the bottom of the
  intersection — and where ranges diverge the lower floors were never installed. `0.5.0` started
  naming them; this runs them. One extra job per (sibling, unexercised floor), installing that
  floor and running only the packages that declare it (#16)

  The gap was not hypothetical: four packages in `loopzero-sdk` declared `>=4.0.0` and none compiled
  against `4.0.1` (loopzero-sdk#423) — live on the registry across ~54 releases of claimed interval,
  invisible to the shared pin, and found only by installing per package.

- `dep-check floor-matrix`, which prints those runs as JSON for a workflow matrix, and `pin-one`,
  which pins a single sibling. `run-command` and `build-command` take `--package` (#16)

### Fixed

- `build-command --package` builds the named package **and its workspace dependencies**, not the
  whole workspace. Building everything at a floor only some packages claim fails the ones whose own
  ranges exclude it — measured on `loopzero-sdk`, where building at `loopzero-sdk@4.4.1` failed on
  `sdk-cache`, which declares `>=4.54.0`. That is the defect #4 was, one level down (#16)

- Diagnostics from the floor commands go to stderr rather than stdout, so `floor-matrix` output
  parses as JSON (#16)


### Added

- The release advances `v1` itself, after verifying the registry actually serves the version and
  then reading the ref back to confirm it moved. It was the last manual step in a release and had
  been missed on two of six — `0.2.0` left the tag serving `0.1.0` and blocked the gate on
  `loopzero#521`; `0.5.0` left it serving `0.4.0`, so no consumer received that release. It runs as
  a separate job holding `contents: write` and no OIDC, so the job that mints the npm credential
  gains no repository write (#15)


## [dep-check 0.6.0] - 2026-08-27

### Fixed

- Check D can pass on a version pull request that bumps a package and a sibling it depends on in
  the same cut. It could not before, and no manifest change could make it: `pnpm pack` rewrites
  `workspace:^` to the new local version — correctly — and the install then asked npm for the
  version that pull request exists to publish, answering `ETARGET`. Measured on
  `getloopscale/loopzero#524`, where `loopzero@0.57.0` asked for `loopzero-agents@^12.1.0` while the
  registry had `12.0.0`. Every monorepo publishing two interdependent packages together meets this
  on its first version pull request (#17)

  Siblings the registry does not have yet are now packed from the workspace and installed from
  those tarballs, transitively — a substituted tarball brings its own unpublished asks with it, and
  filling only the direct reference moved the `ETARGET` one level down. The substitution is
  deliberately narrow: a sibling the registry already serves is still installed from the registry,
  and a dependency that is not a workspace package at all still fails the install, which is the
  case this check exists to catch.

  Every substitution is printed. A tarball taken from the workspace is a weaker check than one
  resolved from the registry, and a reader deciding what a green D means has to know which one they
  got (#6, #17)


### Fixed

- The gate runs the `loopzero-dep-check` version that was just released. `0.5.0` published to npm
  while the workflow's `dep-check-version` default stayed at `0.4.0` and the `v1` tag stayed on the
  commit before it, so no consumer received the release — the floor leg went on not naming its
  untested floors. Second time the moving ref has been left behind after a publish; the first was
  `0.2.0` (#13)

### Added

- The release refuses to publish a version the gate does not run. `release.yml` now compares the
  manifest version against the `dep-check-version` default in `dep-check.yml` and fails when they
  disagree, which is the state `0.5.0` published in. It guards the pin; moving `v1` is a separate
  step and a separate failure (#13)


## [dep-check 0.5.0] - 2026-08-27

### Added

- The range-floor leg names the declared floors it does NOT exercise. It pins the bottom of the
  intersection of every declared range, which is the only version a single global override can
  honestly take — and the consequence is that when two packages declare different ranges for the
  same sibling, only the higher floor is ever installed. `loopzero-di-agent` promises
  `loopzero-di >=0.1.1` and nothing verified 0.1.1; four packages in `loopzero-sdk` promise
  `>=4.0.0` and only 4.19.3 ran. The gap is not closed — closing it means installing each package
  against its own floor, N installs and a different job shape — but it is no longer invisible, so
  a green leg is not read as coverage it does not have (#6)

### Fixed

- The range-floor job checks out at full depth. It used the default depth of 1, so a suite that
  consults git history failed on the clone rather than on a range — `loopzero-tui`'s never-weaken
  guard diffs against a base SHA that a shallow clone does not contain. Its own CI checks out at
  depth 0 for exactly this reason. Workflow-only — it needed no release of its own, and ships
  here because this one carries it (#9)

## [dep-check 0.4.0] - 2026-08-27

### Fixed

- The range-floor leg builds the repository before running its suite. It reinstalled at the
  floor and went straight to the tests, so the suite ran against a tree with no `dist/` —
  an arrangement no CI in this ecosystem produces. `loopzero-tui` failed its publish-contract
  test on `publint --strict`, and `loopzero` reported `SKIP: dist/index.js not found (run
  pnpm build first)` alongside TS2307s for subpaths that exist only once built. Neither
  failure was about a declared range, and both read as one (#7)

### Added

- `dep-check build-command`, which prints the repository's build command — `build` when it
  exists, `build:packages` otherwise, and nothing at all for a repository that does not
  build, so the step is skipped rather than failed (#7)

## [dep-check 0.3.0] - 2026-08-27

### Fixed

- The range-floor leg no longer pins a sibling to a version some consumer's own range
  excludes. When several packages in one workspace declared different ranges for the same
  sibling, it took the lowest individual floor and wrote it as a single global override —
  so a package declaring `^0.2.0` had its suite run against `0.1.1` and was reported as
  broken for a combination no installer would resolve. The floor is now the bottom of the
  intersection: the lowest published version every declared range admits. Measured on
  `getloopscale/loopzero-di`, where `loopzero-di-agent` declares `>=0.1.1 <0.3` and
  `loopzero-orm` declares `^0.2.0` — the leg now pins `0.2.0` rather than `0.1.1` (#4)
- A sibling whose declared ranges share no published version is reported and left unpinned
  instead of silently resolved in favour of one of them. A workspace that cannot be
  installed as declared is a finding, not something for the floor leg to arbitrate (#4)

## [dep-check 0.2.0] - 2026-08-27

### Fixed

- The tarball the install leg tests is packed with the workspace's own package manager,
  detected from the repository root rather than from the package directory. In a workspace
  the lockfile sits at the root, so detecting from the package fell back to npm — which
  copies `workspace:` ranges verbatim and produces a tarball that installs nowhere. Every
  `workspace:`-depending package was reported as an install failure (#1)
- A run whose install leg was skipped no longer reads as one where it passed. The job
  writes what it actually checked to the step summary and emits a notice when a leg did
  not run (#1)

## [dep-check 0.1.0] - 2026-08-26

### Added

- First release. Checks declared sibling ranges against what is installed, against the
  registry, against the bottom of each declared range, and against a tarball installed the
  way a consumer would install it.
