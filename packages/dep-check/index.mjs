#!/usr/bin/env node
/**
 * dep-check — the ecosystem dependency gate.
 *
 * Four questions, deliberately not collapsed into one, because they differ in what
 * they need in order to be answered and therefore in whether they may fail a build:
 *
 *   manifest   (A) does the declared range admit the version the lockfile installs?
 *                  offline, deterministic — BLOCKING
 *   floors     (B) which published version is the bottom of each range?
 *                  offline — feeds a CI matrix leg that runs the suite there
 *   registry   (C) does the range still admit the sibling's published latest?
 *                  needs the network — REPORTS, never blocks
 *   consumers  (D) who in the ecosystem breaks if this package publishes version X?
 *                  needs the network — run by the publisher, before the major
 *
 * C is the one that catches a range going stale, and it is exactly the one that must
 * not gate a push: on the day a sibling cuts a major, every repository in the
 * organisation would go red without anyone having touched anything. A build that
 * breaks on someone else's release schedule teaches a team to ignore red, and then
 * none of the other three mean anything either.
 */
import { parseArgs } from "node:util";
import { ceilingDrift, consumersLeftBehind, floorWithInstalledDependents, floorsInOwnWorkspace, groupUntestedFloors, installedDrift, isSibling, peerInstallSpecs, pinnableSiblings, rangeFloor, sharedFloor, unpublishedSiblings, unpublishedWorkspaceVersions, untestedFloors } from "./src/checks.mjs";
import { findPublishablePackages, installedSiblingManifests, pnpmLockedPackages, resolveInstalledVersion, siblingReferences } from "./src/ecosystem.mjs";
import { consumersOf, discoverEcosystemPackages, latestVersion, packument, publishedManifest, publishedVersions } from "./src/registry.mjs";
import { batchedWithDeps, detectBuildScript, detectPackageManager, pinOverrides } from "./src/package-manager.mjs";
import { installFromTarball } from "./src/tarball.mjs";

const { values: flags, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    root: { type: "string", default: "." },
    json: { type: "boolean", default: false },
    markdown: { type: "boolean", default: false },
    unlocked: { type: "boolean", default: false },
    // Repeatable: the floor leg builds every package that claims the floor, and one invocation
    // with N filters is measurably faster than N invocations (loopzero-plugins, 10 packages, cold:
    // 35.2s -> 23.4s). Without `multiple`, parseArgs keeps only the LAST occurrence, so a repeated
    // flag would silently build one package and report the whole leg green.
    package: { type: "string", multiple: true },
    help: { type: "boolean", short: "h", default: false },
  },
});
const [command, ...rest] = positionals;

const USAGE = `dep-check <command> [--root <dir>] [--json]

  manifest                    (A) declared range vs the version actually installed. Exits 1 on drift.
  floors                      (B) the lowest published version each range admits.
  floor-matrix                the extra runs needed to exercise floors the intersection misses.
  registry                    (C) declared range vs the sibling's published latest. Never exits 1.
  consumers <pkg> <version>   (E) who breaks if <pkg> publishes <version>.
  install                     (D) pack, install as a consumer, assert one copy of each sibling. Exits 1 on failure.
  audit                       every PUBLISHED first-party package, not only the ones in this checkout.
  impact                      who breaks if THIS checkout publishes the versions in its manifests.
  floor-overrides             the overrides that pin every sibling to the bottom of its range.
  pin-floors                  write those overrides into the repository's manifest, where its
                              package manager reads them. Detected from the lockfile, not the
                              packageManager field — the two can disagree.
  install-command             print the install command for this repository's lockfile.
  run-command <script>        print the command that runs a package script here (default: test).
                              --package <name> narrows it to one workspace member.
  pin-one <dep> <version>     pin a single sibling, for a per-package floor run.
  build-command               print this repository's build command, or nothing if it has none.
`;

/**
 * One line per finding — or JSON when a workflow reads it, or markdown when the
 * output is going into an issue body.
 *
 * The markdown form is deliberately not "the text form with pipes". An issue is read
 * by a person deciding whether to act, so it leads with what is broken for consumers
 * and separates it from what is merely a version behind.
 */
function report({ title, findings, columns, note }) {
  if (flags.json) {
    console.log(JSON.stringify({ command, findings }, null, 2));
    return;
  }
  if (flags.markdown) {
    console.log(renderMarkdown({ title, findings, note }));
    return;
  }
  console.log(`\n${title} — ${findings.length} finding${findings.length === 1 ? "" : "s"}`);
  if (note) console.log(note);
  for (const f of findings) console.log("  " + columns(f));
}

/** The issue-body form: what breaks a consumer first, what is merely behind after. */
function renderMarkdown({ title, findings, note }) {
  const contract = findings.filter((f) => f.severity === "contract");
  const behind = findings.filter((f) => f.severity !== "contract");
  const lines = [`## ${title}`, ""];
  if (note) lines.push(note.trim().replace(/^\s+/gm, ""), "");

  if (contract.length) {
    lines.push(
      "### Broken install contract",
      "",
      "A peer range that no longer admits the sibling's published `latest`. A consumer installing",
      "this combination gets an `ERESOLVE` from npm, or — worse, because it is silent — a second",
      "copy of the runtime hoisted above the one the app runs.",
      "",
      "| package | field | sibling | declares | latest | behind |",
      "| --- | --- | --- | --- | --- | --- |",
      ...contract.map((f) => `| \`${f.pkg}\`${f.deprecated ? " *(deprecated)*" : ""} | ${f.field} | \`${f.dep}\` | \`${f.range}\` | ${f.latest} | ${f.majorsBehind} |`),
      "",
    );
  } else {
    lines.push("### Broken install contract", "", "None.", "");
  }

  if (behind.length) {
    lines.push(
      "### Merely behind",
      "",
      "Ordinary dependencies one or more versions back. Renovate's job, not a gate's.",
      "",
      "| package | sibling | declares | latest |",
      "| --- | --- | --- | --- |",
      ...behind.map((f) => `| \`${f.pkg}\` | \`${f.dep}\` | \`${f.range}\` | ${f.latest} |`),
      "",
    );
  }
  return lines.join("\n");
}

/** Every sibling reference in the repository, paired with where it was declared. */
function collectReferences(root) {
  const refs = [];
  for (const pkg of findPublishablePackages(root)) {
    for (const ref of siblingReferences(pkg.manifest, isSibling)) {
      refs.push({ ...ref, pkg: pkg.manifest.name, dir: pkg.dir });
    }
  }
  return refs;
}

async function commandManifest(root) {
  const findings = [];
  for (const ref of collectReferences(root)) {
    const installed = resolveInstalledVersion(ref.dir, ref.dep);
    const drift = installedDrift({ range: ref.range, installed });
    if (drift) findings.push({ ...ref, ...drift });
  }
  report({
    title: "A) declared range vs installed version",
    findings,
    columns: (f) => `${f.pkg.padEnd(28)} ${f.field.padEnd(17)} ${f.dep.padEnd(22)} declares ${f.range} — installed ${f.installed}`,
  });
  return findings.length === 0 ? 0 : 1;
}

async function commandFloors(root) {
  const findings = [];
  for (const ref of collectReferences(root)) {
    const floor = rangeFloor(ref.range, await publishedVersions(ref.dep));
    if (floor) findings.push({ ...ref, floor });
  }
  report({
    title: "B) the bottom of each declared range",
    findings,
    note: "  Run the suite against these, not only against latest. A range is a claim about an interval.",
    columns: (f) => `${f.pkg.padEnd(28)} ${f.dep.padEnd(22)} ${f.range.padEnd(18)} floor ${f.floor}`,
  });
  return 0;
}

async function commandRegistry(root) {
  const refs = collectReferences(root);
  const latest = new Map();
  for (const { dep } of refs) {
    if (!latest.has(dep)) latest.set(dep, await latestVersion(dep));
  }
  const findings = [];
  for (const ref of refs) {
    const drift = ceilingDrift({ range: ref.range, latest: latest.get(ref.dep) });
    if (!drift) continue;
    // `ahead` outranks the peer/dependency distinction: a range the registry cannot satisfy at
    // all means the package installs nowhere, which is worse than a stale contract.
    const severity = drift.direction === "ahead" ? "unpublished" : ref.field === "peerDependencies" ? "contract" : "behind";
    findings.push({ ...ref, ...drift, severity });
  }
  // A stale peer is a broken install contract for every consumer; a stale dependency
  // is just being a version behind, which is ordinary and what Renovate is for.
  const rank = { unpublished: 0, contract: 1, behind: 2 };
  findings.sort((a, b) => rank[a.severity] - rank[b.severity]);
  report({
    title: "C) declared range vs published latest",
    findings,
    note: "  `unpublished` = the range's floor is ABOVE latest: no published version satisfies it, so this\n                  package installs nowhere until the sibling publishes. Expected mid-way through a\n                  two-release change, and a defect if it outlives one.\n  `contract`    = a peer range that no longer admits latest: consumers cannot install this combination.\n  `behind`      = an ordinary dependency one or more versions back.",
    columns: (f) =>
      f.direction === "ahead"
        ? `[${f.severity}] ${f.pkg.padEnd(26)} ${f.dep.padEnd(22)} ${f.range.padEnd(18)} latest ${f.latest} (nothing published satisfies this yet)`
        : `[${f.severity}] ${f.pkg.padEnd(26)} ${f.dep.padEnd(22)} ${f.range.padEnd(18)} latest ${f.latest} (${f.majorsBehind} major${f.majorsBehind === 1 ? "" : "s"} behind)`,
  });
  return 0; // never blocks — see the header
}

async function commandConsumers([pkg, nextVersion]) {
  if (!pkg || !nextVersion) {
    console.error("consumers needs a package and the version about to be published");
    return 2;
  }
  const consumers = await consumersOf(pkg);
  const findings = consumersLeftBehind({ consumers, nextVersion }).map((c) => ({ ...c, nextVersion }));
  report({
    title: `D) consumers left behind by ${pkg}@${nextVersion}`,
    findings,
    note: `  Checked ${consumers.length} published consumer${consumers.length === 1 ? "" : "s"} of ${pkg}.`,
    columns: (f) => `[${f.direction}] ${f.pkg.padEnd(26)} ${f.depType.padEnd(17)} declares ${f.range} — excludes ${nextVersion}`,
  });
  return 0; // informational by design: the release decides, this only tells it who pays
}

async function commandInstall(root) {
  const findings = [];
  const workspace = findPublishablePackages(root).map((p) => ({
    name: p.manifest.name,
    version: p.manifest.version,
    dir: p.dir,
    // Carried so the substitution can follow a substituted tarball's own unpublished asks.
    references: siblingReferences(p.manifest, isSibling),
    // Carried so the substitution can compare the contract this workspace declares against the one
    // the registry serves at the same version number (getloopscale/loopzero#659).
    manifest: p.manifest,
  }));
  const substitutions = [];
  // Built once for every workspace package, not per reference: the substitution walks
  // transitively, so it needs an answer for siblings the package under test never names.
  const published = {};
  for (const p of workspace) published[p.name] = await publishedVersions(p.name);
  // What the registry serves AT the workspace's own version, so a contract that moved without the
  // version moving is visible. Only that one version is fetched: it is the only one the substitution
  // decision compares against (getloopscale/loopzero#659).
  const manifests = {};
  for (const p of workspace) {
    const served = await publishedManifest(p.name, p.version);
    if (served) manifests[p.name] = { [p.version]: served };
  }
  // What the registry SERVES, as opposed to everything it holds. `peerInstallSpecs` asks whether
  // that version satisfies a declared range, which is the only way to tell a real prerelease floor
  // (`>=4.63.4-next.0`, latest does not satisfy) from a prerelease SENTINEL (`>=0.1.0-alpha.0`,
  // latest satisfies and the sentinel was never published).
  const latestServed = new Map();
  for (const p of workspace) latestServed.set(p.name, await latestVersion(p.name));

  // Every sibling ANY workspace package references, not only the ones this repository publishes.
  // `loopzero-sdk` is an ecosystem sibling published from another repository, so it appears in
  // `references` and never in `workspace` — and both maps above were keyed on `workspace` alone.
  // The result was that the sibling with the most consequential range had no version data at all,
  // and `peerInstallSpecs` fell through to `@latest` for exactly the package where the dist-tag is
  // wrong during a major migration (shared-workflows#62).
  for (const p of workspace) {
    for (const r of p.references ?? []) {
      if (published[r.dep] === undefined) published[r.dep] = await publishedVersions(r.dep);
      if (!latestServed.has(r.dep)) latestServed.set(r.dep, await latestVersion(r.dep));
    }
  }
  for (const pkg of findPublishablePackages(root)) {
    const refs = siblingReferences(pkg.manifest, isSibling);
    // What the registry cannot answer yet, taken from the workspace instead. Only the gap —
    // see `unpublishedSiblings`.
    const localSiblings = unpublishedSiblings({ references: refs, workspace, published, manifests });
    // Computed AFTER the substitution and from it: a peer this cut is about to publish must not
    // also be asked for as `@latest`, or the registry copy overrides the packed one on the same
    // command line — see `peerInstallSpecs`.
    // `published` crosses too: the spec is now the highest version the range ADMITS, not the
    // dist-tag, and that cannot be computed from `latest` alone (shared-workflows#62).
    const siblings = peerInstallSpecs({
      references: refs,
      localSiblings,
      latest: latestServed,
      published,
    });
    const result = installFromTarball({ packageDir: pkg.dir, repoRoot: root, alsoInstall: siblings, localSiblings });
    for (const s of result.substituted ?? []) substitutions.push({ pkg: pkg.manifest.name, ...s });
    if (!result.installed) {
      findings.push({ pkg: pkg.manifest.name, problem: result.reason, detail: result.detail });
    } else if (result.duplicates.length) {
      // The silent failure: it installed, and the tree has two runtimes in it.
      for (const d of result.duplicates) {
        findings.push({ pkg: pkg.manifest.name, problem: `two copies of ${d.dep}`, detail: d.versions.join(" and ") });
      }
    }
  }
  report({
    title: "D) install the tarball as a consumer would",
    findings,
    note: "  Packed with the workspace's own manager and installed with npm — two tools, two reasons.\n  Only pnpm rewrites `workspace:` at pack time, so npm-packed workspace members produce tarballs\n  that install nowhere. And pnpm has defaulted strict-peer-dependencies to false since v8, so\n  installing with it would pass on a broken peer contract no npm user can install.",
    columns: (f) => `${f.pkg.padEnd(28)} ${f.problem}${f.detail ? `\n      ${f.detail.replace(/\n/g, "\n      ")}` : ""}`,
  });
  // Named, not hidden. A tarball taken from the workspace is a weaker check than one resolved
  // from the registry — it tests the artifact this cut will publish rather than the one a
  // consumer can install today — and a reader deciding what a green D means has to know which
  // one they got. Same reason `untestedFloors` prints (#6).
  for (const s of substitutions) {
    const why =
      s.reason === 'contract-moved'
        ? 'the registry serves that version with different dependency ranges, so this cut is testing the pair it is about to publish rather than one publication never produces'
        : 'the registry does not have that version yet, so this cut is testing what it is about to publish';
    console.log(`  note: ${s.pkg} was installed against ${s.name}@${s.version} packed from this workspace — ${why}`);
  }
  return findings.length === 0 ? 0 : 1;
}

/**
 * The organisation-wide view: every first-party package PUBLISHED, whether or not
 * a repository in this checkout owns it.
 *
 * The other commands read a repository, so a package with no repository is invisible
 * to all of them. That is not hypothetical — it is how five undeprecated packages
 * declaring peers on dead majors were found (getloopscale/.github#3). No repository's
 * CI could ever have caught those, because no repository contains them.
 */
async function commandAudit() {
  const names = await discoverEcosystemPackages();
  const latest = new Map();
  for (const n of names) latest.set(n, await latestVersion(n));

  const findings = [];
  for (const name of names) {
    const doc = await packument(name);
    const version = latest.get(name);
    const manifest = version ? doc?.versions?.[version] : null;
    if (!manifest) continue;
    for (const field of ["peerDependencies", "dependencies"]) {
      for (const [dep, range] of Object.entries(manifest[field] ?? {})) {
        if (!isSibling(dep)) continue;
        const drift = ceilingDrift({ range, latest: latest.get(dep) });
        if (drift) {
          findings.push({
            pkg: `${name}@${version}`,
            field,
            dep,
            ...drift,
            deprecated: Boolean(manifest.deprecated),
            // Same three-way severity as check C: a floor above latest means the published
            // package installs nowhere, which outranks a merely stale contract.
            severity: drift.direction === "ahead" ? "unpublished" : field === "peerDependencies" ? "contract" : "behind",
          });
        }
      }
    }
  }
  findings.sort((a, b) => b.majorsBehind - a.majorsBehind);
  report({
    title: "audit) every published first-party package",
    findings,
    note: `  Swept ${names.length} published packages. \`deprecated\` means the registry already warns people.`,
    columns: (f) =>
      `[${f.severity}]${f.deprecated ? "[deprecated]" : ""} ${f.pkg.padEnd(30)} ${f.field.padEnd(17)} ${f.dep.padEnd(20)} ${f.range.padEnd(16)} latest ${f.latest} ` +
      (f.direction === "ahead" ? "(nothing published satisfies this)" : `(${f.majorsBehind} behind)`),
  });
  return 0;
}

/**
 * The reverse check, pointed at the version this checkout is about to publish.
 *
 * Every other command lives in the consumer and therefore fires after the fact: the
 * earliest a consumer can learn it was left behind is the moment the sibling has
 * already published. This one runs in the publisher's own release pull request, where
 * the number is already decided and someone can still act on who pays for it.
 *
 * Reads the version from the manifest rather than from a git diff, so it needs no
 * base ref and works the same on a release pull request, on a branch, and by hand.
 */
async function commandImpact(root) {
  const findings = [];
  let checked = 0;
  for (const pkg of findPublishablePackages(root)) {
    const { name, version } = pkg.manifest;
    if (!version) continue;
    const consumers = await consumersOf(name);
    checked += consumers.length;
    for (const left of consumersLeftBehind({ consumers, nextVersion: version, direction: "behind" })) {
      findings.push({ publishing: `${name}@${version}`, ...left });
    }
  }
  report({
    title: "who breaks if this checkout publishes what its manifests say",
    findings,
    note: `  Checked ${checked} published consumer declaration${checked === 1 ? "" : "s"}.\n  Informational: a major that leaves consumers behind may well be the right call — this only names who has to move.`,
    columns: (f) => `${f.publishing.padEnd(30)} leaves ${f.pkg.padEnd(26)} ${f.depType.padEnd(17)} declares ${f.range}`,
  });
  return 0;
}

/**
 * Check B, in the form a CI job can consume: the pnpm `overrides` block that pins
 * every sibling to the lowest published version its range admits.
 *
 * A wide range is a promise about an interval, and the devDependency only ever
 * exercises the top of it. Declaring `>=11 <13` while testing 12 exclusively is the
 * same class of claim as declaring `^7.6.0` while testing 7.6.0 — true about one
 * point, asserted about a span. This is what makes the bottom of the span real.
 *
 * When several packages in a workspace declare different ranges for the same sibling,
 * the floor is the bottom of their INTERSECTION. The override is one global value, so
 * it has to be a version all of them admit; pinning the lowest individual floor puts a
 * consumer on a version its own range excludes and then blames it for failing there.
 *
 * A sibling whose declared ranges share no published version is skipped rather than
 * pinned, and reported — the workspace cannot be installed as declared, which is a
 * finding of its own and not something to resolve by picking a side.
 *
 * The same holds for the ranges INSTALLED packages declare (#27): the override binds them too,
 * so the pin is the bottom of the intersection with theirs. They are read from `node_modules`,
 * which exists in the floor leg (it installs before pinning) and not in `floor-matrix`, which
 * plans from the checkout alone and so sees only the workspace's own ranges.
 */
async function lowestFloors(root) {
  const ranges = new Map();
  // A sibling that lives in this workspace is not pinned: the override would replace the local
  // link with a published version, which is a pairing that exists nowhere. Its declared range is
  // still checked — by D, which installs the packed tarball the way a consumer would.
  const members = findPublishablePackages(root).map((p) => p.manifest.name);
  const all = collectReferences(root);
  const pinnable = pinnableSiblings(all, members);
  const perPackageOnly = all.filter((r) => !pinnable.includes(r));
  for (const ref of pinnable) {
    if (!ranges.has(ref.dep)) ranges.set(ref.dep, []);
    ranges.get(ref.dep).push({ pkg: ref.pkg, range: ref.range });
  }
  const dependents = new Map();
  const installRoots = [root, ...findPublishablePackages(root).map((p) => p.dir)];
  const locked = pnpmLockedPackages(root);
  for (const manifest of installedSiblingManifests(installRoots, isSibling)) {
    if (members.includes(manifest.name)) continue;
    if (locked && !locked.has(`${manifest.name}@${manifest.version}`)) continue;
    for (const ref of siblingReferences(manifest, isSibling)) {
      if (!ranges.has(ref.dep)) continue;
      if (!dependents.has(ref.dep)) dependents.set(ref.dep, []);
      dependents.get(ref.dep).push({ pkg: `${manifest.name}@${manifest.version}`, range: ref.range });
    }
  }
  const floors = new Map();
  const irreconcilable = [];
  const untested = [];
  for (const [dep, declarations] of ranges) {
    const versions = await publishedVersions(dep);
    const { floor, ownFloor, raisedBy, conflicts } = floorWithInstalledDependents({
      declarations,
      dependents: dependents.get(dep) ?? [],
      publishedVersions: versions,
    });
    if (floor) floors.set(dep, floor);
    else if (conflicts.length) {
      const who = conflicts.map((c) => `${c.pkg} (${c.range})`).join(", ");
      console.error(`  note: ${dep} floor ${ownFloor} is excluded by installed ${who}, and no published version satisfies them all — not pinned`);
    } else if (declarations.filter((d) => d.range && !/^(workspace|file|link):/.test(d.range)).length > 1) {
      irreconcilable.push({ dep, declared: declarations.map((d) => d.range) });
    }
    if (raisedBy.length) {
      const who = raisedBy.map((r) => `${r.pkg} (${r.range})`).join(", ");
      console.error(`  note: ${dep} pinned at ${floor}, not the workspace floor ${ownFloor}, which installed ${who} exclude${raisedBy.length === 1 ? "s" : ""}`);
    }
    for (const gap of untestedFloors({ declarations, pinned: floor, publishedVersions: versions })) {
      untested.push({ dep, ...gap });
    }
  }
  for (const { dep, declared } of irreconcilable) {
    // stderr, not stdout: `floor-matrix` writes JSON a workflow parses, and a diagnostic line
    // mixed into it makes the matrix unreadable. Still shown in the job log either way.
    console.error(`  note: ${dep} is declared as ${declared.join(" and ")}, which share no published version — not pinned`);
  }
  // Printed with the pins rather than kept for a caller, because the reader who needs it is the
  // one looking at a green floor leg and inferring more coverage than it has (#6).
  //
  // Grouped by the floor going untested, not listed per package: `loopzero-plugins` has fourteen
  // packages declaring `loopzero >=0.50.1`, and fourteen identical lines is a note nobody finishes
  // reading — the same reason the check exists is the reason it has to stay legible.
  for (const gap of groupUntestedFloors(untested)) {
    const who = gap.packages.length === 1 ? gap.packages[0] : `${gap.packages.length} packages (${gap.packages.join(", ")})`;
    console.error(`  note: ${who} declare${gap.packages.length === 1 ? "s" : ""} ${gap.dep} ${gap.range}, whose floor ${gap.version} is NOT exercised — the leg installs ${gap.tested}, the bottom of the intersection with the other declared ranges`);
  }
  // A sibling that lives in this workspace does not go into the GLOBAL override — the override is
  // one value for the whole tree, and forcing a published version over a workspace link fails the
  // packages that consume it via `workspace:` and never see an old one. Measured on loopzero#526:
  // `loopzero-http` was pinned at `0.4.0`, the floor of the `>=0.1.0-alpha.0` that
  // `loopzero-agents` declares, and `packages/loopzero` — which declares `workspace:^` and claims
  // nothing about `0.4.0` — failed to build. Defect #4 exactly, in a new place.
  //
  // The claim is still worth checking, and it is checked: these go to the PER-PACKAGE runs, where
  // that floor is installed and only the packages that actually declare it are built. That is how
  // loopzero-di#44 was found, so dropping them entirely would have cost a real finding.
  for (const ref of perPackageOnly) {
    if (!ref.range || /^(workspace|file|link|portal):/.test(ref.range)) continue;
    const versions = await publishedVersions(ref.dep);
    const claims = rangeFloor(ref.range, versions);
    if (!claims) continue;
    untested.push({ dep: ref.dep, pkg: ref.pkg, range: ref.range, claims, tested: "(not pinned globally)" });
    console.error(`  note: ${ref.pkg} declares ${ref.dep} ${ref.range} and ${ref.dep} lives in this workspace — floor ${claims} goes to its own run rather than a global override`);
  }
  lowestFloors.lastUntested = untested;
  return Object.fromEntries([...floors.entries()].sort());
}

// GitHub caps a matrix at 256 jobs, and a floor leg that fans out to hundreds is a bill, not a
// gate. Twenty is well above what any repository here produces — loopzero-sdk, the widest, has
// three — and the overflow is reported rather than dropped.
const MAX_FLOOR_RUNS = 20;

/**
 * The extra runs the floor leg needs to exercise what a single global override cannot.
 *
 * Printed as JSON for a workflow matrix. Empty is the normal answer — most repositories declare
 * one range per sibling, and there is nothing the intersection misses.
 */
async function commandFloorMatrix(root) {
  await lowestFloors(root);

  // #27 — the leg reinstalls from the registry, so a workspace version the registry does not have
  // yet turns every run into ERR_PNPM_NO_MATCHING_VERSION. An empty matrix is the honest answer;
  // a red job here would report a floor problem that nobody has, and a green one would report a
  // check that never ran.
  const workspace = findPublishablePackages(root).map((p) => ({
    name: p.manifest.name,
    version: p.manifest.version,
  }));

  // getloopscale/loopzero-sdk#569 — drop the floors whose dep this workspace publishes. Overriding
  // one of our own packages installs its published tarball beside the workspace copy (452 MB ->
  // 4,432 MB peak, measured) and asks a question the leg cannot answer anyway.
  const exercisable = floorsInOwnWorkspace({
    untested: lowestFloors.lastUntested ?? [],
    workspace: workspace.map((p) => p.name),
  });
  const dropped = (lowestFloors.lastUntested ?? []).length - exercisable.length;
  if (dropped > 0) {
    // Never silent: a floor nobody exercises must not read as a floor that passed.
    console.error(
      `::notice::${dropped} floor gap(s) skipped — the dep is published by this workspace, so ` +
        "pinning it installs its own tarball beside the local copy. A consumer never resolves it " +
        "that way, so the leg could not answer the question it was asked.",
    );
  }
  const runs = groupUntestedFloors(exercisable);
  const published = {};
  for (const pkg of workspace) published[pkg.name] = await publishedVersions(pkg.name);
  const blocked = unpublishedWorkspaceVersions({ workspace, published });
  if (blocked.length && runs.length) {
    const names = blocked.map((b) => `${b.name}@${b.version}`).join(", ");
    console.error(
      `::notice::${runs.length} floor leg(s) NOT CHECKED (unpublished sibling in tree): ${names}. ` +
        "The reinstall resolves from the registry, which does not have these yet — this is the " +
        "Version PR case, not a floor problem. They run again on the next ordinary pull request.",
    );
    console.log("[]");
    return 0;
  }

  const capped = runs.slice(0, MAX_FLOOR_RUNS);
  if (runs.length > capped.length) {
    // Never a silent cap: a truncated matrix reads as "everything was covered" when it was not.
    console.error(`::warning::${runs.length} unexercised floors, running the first ${capped.length}; ${runs.length - capped.length} not checked`);
  }
  console.log(JSON.stringify(capped));
  return 0;
}

async function commandFloorOverrides(root) {
  const overrides = await lowestFloors(root);
  if (flags.json) {
    console.log(JSON.stringify(overrides, null, 2));
    return 0;
  }
  console.log("\noverrides pinning every sibling to the bottom of its declared range:\n");
  for (const [dep, version] of Object.entries(overrides)) console.log(`  ${dep.padEnd(24)} ${version}`);
  if (!Object.keys(overrides).length) console.log("  (none — no sibling range in this repository resolves to a published version)");
  return 0;
}

/** The floor overrides, computed and written where this repository's manager reads them. */
async function commandPinFloors(root) {
  const lowest = await lowestFloors(root);
  const result = pinOverrides(root, lowest);
  if (!Object.keys(result.written).length) {
    console.log("no floor to pin — no sibling range in this repository resolves to a published version");
    return 0;
  }
  console.log(`pinned ${Object.keys(result.written).length} sibling(s) under \`${result.field}\` for ${result.manager}:`);
  for (const [dep, version] of Object.entries(result.written)) console.log(`  ${dep.padEnd(24)} ${version}`);
  return 0;
}

/**
 * The install command for this repository, chosen by the lockfile on disk.
 *
 * A workflow that hardcodes `pnpm install --frozen-lockfile` fails on a repository that
 * uses npm, and the failure looks like a dependency problem rather than a wrong guess.
 */
function commandInstallCommand(root, { unlocked = false } = {}) {
  const detected = detectPackageManager(root);
  if (!detected) {
    console.error(`no lockfile in ${root}: cannot tell which package manager this repository uses`);
    return 1;
  }
  console.log((unlocked ? detected.unlocked : detected.install).join(" "));
  return 0;
}

/**
 * The command that runs a package script here — `pnpm test`, `npm run test`, and so on.
 *
 * Exists because detecting the manager for the install and then hardcoding `pnpm test`
 * is the same as not detecting it: the floor leg failed on the ecosystem's one npm
 * repository with `pnpm: command not found`, exit 127, in a job whose name said it had
 * run the suite at the bottom of every declared range. It had run nothing.
 */
function commandRunCommand(root, script) {
  const detected = detectPackageManager(root);
  if (!detected) {
    console.error(`no lockfile in ${root}: cannot tell which package manager this repository uses`);
    return 1;
  }
  // `--package` narrows it to one workspace member, which the per-package floor leg needs: it
  // installs a sibling at ONE package's declared floor, and running the whole workspace there
  // would fail packages whose own ranges exclude that version — the defect #4 was.
  const base = flags.package?.length ? detected.filtered(flags.package[0]) : detected.run;
  console.log([...base, script || "test"].join(" "));
  return 0;
}

/** Pin a single sibling, for a run that exercises one package's own declared floor (#16). */
function commandPinOne(root, dep, version) {
  if (!dep || !version) {
    console.error("usage: dep-check pin-one <dep> <version>");
    return 1;
  }
  const result = pinOverrides(root, { [dep]: version });
  console.log(`pinned ${dep} ${version} under \`${result.field}\` for ${result.manager}`);
  return 0;
}

/**
 * The build command for this repository, or nothing if it has no build.
 *
 * The floor leg reinstalls at the bottom of every range and then runs the suite. It did
 * NOT build in between, so it ran the tests against a tree with no `dist/` — something no
 * real CI here produces. Both repositories whose CI builds before testing failed on that
 * and not on a range: `loopzero-tui`'s publish-contract test reported
 * `publint --strict` errors, and `loopzero` reported `SKIP: dist/index.js not found (run
 * pnpm build first)` alongside TS2307s for subpaths that only exist once built.
 *
 * A leg that skips a step the real pipeline performs is not testing the floor. It is
 * testing an arrangement that never ships.
 *
 * `build` is preferred over `build:packages` when a repository has both, because it is
 * the one that produces everything a consumer sees. A caller needing the other passes
 * `build-command` explicitly.
 */
function commandBuildCommand(root) {
  const detected = detectPackageManager(root);
  if (!detected) {
    console.error(`no lockfile in ${root}: cannot tell which package manager this repository uses`);
    return 1;
  }
  const script = detectBuildScript(root);
  // `--package` builds that package AND what it depends on, nothing else. Building the whole
  // workspace at a floor only one package claims fails the packages whose own ranges exclude it:
  // measured on loopzero-sdk, `pnpm build` at `loopzero-sdk@4.4.1` failed on `sdk-cache`, which
  // declares `>=4.54.0` and has no business being compiled there. That is the defect #4 was,
  // reintroduced one level down.
  // `--package` may be repeated. One invocation for the whole leg plans the task graph once and
  // builds each shared dependency once; the per-package loop it replaces did both N times.
  // Measured on loopzero-plugins (10 packages, cold): 35.2s/39.6s sequential vs 23.4s/24.0s
  // batched. `batchedWithDeps` returns null for managers whose multi-package form is unverified,
  // and the single-package path is what it always was.
  const packages = flags.package === undefined ? [] : [flags.package].flat();
  const batched = packages.length > 1 ? batchedWithDeps(detected, packages) : null;
  const base = batched ?? (packages.length ? detected.filteredWithDeps(packages[0]) : detected.run);
  if (script) console.log([...base, script].join(" "));
  return 0;
}

const commands = {
  manifest: () => commandManifest(flags.root),
  floors: () => commandFloors(flags.root),
  registry: () => commandRegistry(flags.root),
  install: () => commandInstall(flags.root),
  consumers: () => commandConsumers(rest),
  audit: () => commandAudit(),
  impact: () => commandImpact(flags.root),
  "floor-overrides": () => commandFloorOverrides(flags.root),
  "floor-matrix": () => commandFloorMatrix(flags.root),
  "pin-floors": () => commandPinFloors(flags.root),
  "install-command": () => commandInstallCommand(flags.root, { unlocked: flags.unlocked }),
  "run-command": () => commandRunCommand(flags.root, rest[0]),
  "build-command": () => commandBuildCommand(flags.root),
  "pin-one": () => commandPinOne(flags.root, rest[0], rest[1]),
};

if (flags.help || !command || !commands[command]) {
  console.log(USAGE);
  process.exit(command && !commands[command] ? 2 : 0);
}
process.exit(await commands[command]());
