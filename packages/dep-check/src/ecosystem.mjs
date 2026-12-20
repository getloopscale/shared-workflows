/**
 * Reading the repository under test: which packages it publishes, which siblings
 * each one declares, and which version of a sibling is actually installed.
 *
 * "Actually installed" is the load-bearing part of check A. A manifest can claim any
 * range; only the resolved tree can say what the suite ran against. Resolving it
 * turned out to have four wrong answers before a right one — `loopzero-studio`'s
 * `version-floor.test.ts` documents all four — so this file resolves through the
 * package directory rather than through `require`, which is the one route that does
 * not depend on the dependency exporting `./package.json`.
 */
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";

const DEP_FIELDS = ["peerDependencies", "dependencies"];

function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

/**
 * Every publishable package in a repository.
 *
 * `private: true` packages are skipped: they ship nothing, so a range they declare
 * binds no consumer and flagging it is noise. Workspace roots and test fixtures are
 * private for exactly this reason.
 */
export function findPublishablePackages(repoRoot) {
  const found = [];
  const consider = (dir) => {
    const manifestPath = join(dir, "package.json");
    const manifest = readJson(manifestPath);
    if (manifest?.name && !manifest.private) found.push({ dir, manifestPath, manifest });
  };

  consider(repoRoot);
  const packagesDir = join(repoRoot, "packages");
  if (existsSync(packagesDir)) {
    for (const entry of readdirSync(packagesDir, { withFileTypes: true })) {
      if (entry.isDirectory()) consider(join(packagesDir, entry.name));
    }
  }
  return found;
}

/** Every sibling a manifest declares, with the field it was declared in. */
export function siblingReferences(manifest, isSibling) {
  const refs = [];
  for (const field of DEP_FIELDS) {
    for (const [dep, range] of Object.entries(manifest[field] ?? {})) {
      if (isSibling(dep)) refs.push({ field, dep, range });
    }
  }
  return refs;
}

/**
 * The version of `dep` that `fromDir` actually resolves, or null when it resolves
 * nothing — which is the normal case for an optional peer a repository does not
 * install, and must not be reported as drift.
 *
 * Walks node_modules directories upward instead of using `require.resolve` or
 * `import.meta.resolve`: the first needs the dependency to export `./package.json`
 * (most here do not, and the failure looks like a version failure), and the second
 * is unavailable under Vite's SSR transform.
 */
export function resolveInstalledVersion(fromDir, dep) {
  let dir = realpathSync(fromDir);
  for (;;) {
    const candidate = join(dir, "node_modules", dep, "package.json");
    if (existsSync(candidate)) return readJson(candidate)?.version ?? null;
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

/**
 * The manifest of every sibling installed under the given directories, one per `name@version`.
 *
 * The floor override is global, so it binds every installed package that depends on a sibling,
 * not only the ones this workspace publishes (shared-workflows#27). Their declared ranges live in
 * their installed `package.json`: pnpm's lockfile keeps only the RESOLVED version of a
 * dependency, so the range a dependent declares cannot be read from it.
 *
 * Walks real directories only. In pnpm every installed copy is a real directory under
 * `node_modules/.pnpm/<id>/node_modules/<name>`, and the other entries are symlinks into it or
 * into the workspace; npm and yarn nest real copies under `node_modules/<pkg>/node_modules`.
 * Skipping symlinks visits each copy once and leaves workspace members out, whose ranges the
 * caller reads from the checkout.
 */
export function installedSiblingManifests(dirs, isSibling) {
  const found = new Map();
  const visitNodeModules = (nodeModules) => {
    if (!existsSync(nodeModules)) return;
    for (const entry of readdirSync(nodeModules, { withFileTypes: true })) {
      const path = join(nodeModules, entry.name);
      if (entry.name === ".pnpm") {
        for (const store of readdirSync(path, { withFileTypes: true })) {
          if (store.isDirectory()) visitNodeModules(join(path, store.name, "node_modules"));
        }
      } else if (entry.name.startsWith("@") && entry.isDirectory()) {
        for (const scoped of readdirSync(path, { withFileTypes: true })) {
          visitPackage(join(path, scoped.name), `${entry.name}/${scoped.name}`, scoped);
        }
      } else if (!entry.name.startsWith(".")) {
        visitPackage(path, entry.name, entry);
      }
    }
  };
  const visitPackage = (dir, name, entry) => {
    if (!entry.isDirectory()) return;
    if (isSibling(name)) {
      const manifest = readJson(join(dir, "package.json"));
      if (manifest?.name && manifest.version) found.set(`${manifest.name}@${manifest.version}`, manifest);
    }
    visitNodeModules(join(dir, "node_modules"));
  };
  for (const dir of dirs) {
    const nodeModules = join(dir, "node_modules");
    if (existsSync(nodeModules) && !lstatSync(nodeModules).isSymbolicLink()) visitNodeModules(nodeModules);
  }
  return [...found.values()];
}

/**
 * Every `name@version` pnpm's lockfile resolves, or null when the repository has no
 * `pnpm-lock.yaml`.
 *
 * pnpm does not prune `node_modules/.pnpm` on every install, so a long-lived checkout keeps copies
 * the lockfile dropped long ago. Measured on a local getloopscale/loopzero checkout: three old
 * `loopzero-acp` copies (0.1.8, 0.1.15, 0.1.17) each declaring a caret on an old `loopzero-sdk`,
 * while the lockfile lists only 0.1.18. Read as dependents they made the sdk floor unpinnable.
 * A fresh CI install has no such copies; filtering by the lockfile makes a local run agree with it.
 *
 * Read with a line pattern rather than a YAML parser: the keys of `packages:` and `snapshots:`
 * are the only lines indented by exactly two spaces that end in a colon, and the name and version
 * are all this needs from them.
 */
export function pnpmLockedPackages(repoRoot) {
  const lockfile = join(repoRoot, "pnpm-lock.yaml");
  if (!existsSync(lockfile)) return null;
  const locked = new Set();
  const key = /^ {2}'?((?:@[^/\s']+\/)?[^@\s'/]+)@([^\s'(:]+)/;
  for (const line of readFileSync(lockfile, "utf8").split("\n")) {
    const match = line.match(key);
    if (match) locked.add(`${match[1]}@${match[2]}`);
  }
  return locked;
}
