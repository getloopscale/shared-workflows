/**
 * Everything that talks to the npm registry.
 *
 * Isolated from `checks.mjs` for one reason: the decision logic has to be provable
 * against the defects it exists to catch, and a function that reaches the network
 * cannot be tested by asserting on a range. What lives here is I/O and nothing else
 * — no judgement about what a version means.
 *
 * Uses the registry HTTP API rather than shelling out to `npm view`, because one
 * packument answers every question about a package at once and a subprocess per
 * question turns a 13-package sweep into 40 spawns.
 */
import { FIRST_PARTY_NAMES, isSibling } from "./checks.mjs";

const REGISTRY = process.env.NPM_REGISTRY ?? "https://registry.npmjs.org";

async function getJson(url) {
  const response = await fetch(url, { headers: { accept: "application/json" } });
  if (response.status === 404) return null;
  if (!response.ok) {
    // Fail loud. A gate that treats a 503 as "no drift found" reports clean on the
    // day the registry is down, which is worse than not running at all.
    throw new Error(`registry ${response.status} ${response.statusText} for ${url}`);
  }
  return response.json();
}

/** The full packument: every published version and its manifest. */
export async function packument(name) {
  return getJson(`${REGISTRY}/${encodeURIComponent(name)}`);
}

/** The version behind the `latest` dist-tag, or null when nothing is published. */
export async function latestVersion(name) {
  const doc = await packument(name);
  return doc?.["dist-tags"]?.latest ?? null;
}

/**
 * The manifest the registry SERVES for one exact version, or null when it serves none.
 *
 * A version number is not a contract: the registry can hold `0.8.0` while the workspace is about to
 * republish a different `0.8.0` with a widened peer range, because changesets moves the version at
 * version time and not at pull-request time. Reading the served manifest is what lets the install
 * leg tell those two apart (getloopscale/loopzero#659).
 */
export async function publishedManifest(name, version) {
  const doc = await packument(name);
  return doc?.versions?.[version] ?? null;
}

/** Every published version, in registry order. */
export async function publishedVersions(name) {
  const doc = await packument(name);
  return Object.keys(doc?.versions ?? {});
}

/**
 * Keep the ecosystem's own packages out of a full-text search result.
 *
 * The packages carry no npm scope, so the search is full text on the name (`text=loopzero`) and
 * the filtering happens here, by the same name rule `isSibling` applies. Without it, any
 * third-party package whose README mentions loopzero (`awesome-loopzero`, `@acme/loopzero-tools`)
 * would be swept in and asked about its peers. A third-party `loopzero-<anything>` still gets
 * through: an unscoped prefix is not a namespace, and nothing in a name can tell them apart.
 */
export function keepEcosystemPackages(names) {
  return [...new Set(names.filter(isSibling))].sort();
}

/** The registry caps one search page at 250 results. */
const SEARCH_PAGE_SIZE = 250;

/**
 * Which packages this organisation publishes.
 *
 * Discovered from the registry rather than kept in a list, because a hand-kept list
 * of an ecosystem that gains a package every few weeks is wrong within a month —
 * and a reverse check that silently omits a consumer is worse than no reverse check,
 * since it reports "nobody breaks" with authority.
 *
 * The names that do not start with `loopzero-` (`loopzero`, `create-loopzero`, `loopclaw`) are
 * appended unconditionally: a full-text search for `loopzero` does not reliably return a package
 * whose name lacks the word. A search that finds no `loopzero-<part>` at all throws instead of
 * returning those three names, because an empty discovery would make every reverse check report
 * "nobody depends on this" with nothing having been asked.
 *
 * `fetchJson` is injectable so the paging and the empty-result guard can be tested offline.
 */
export async function discoverEcosystemPackages({ fetchJson = getJson, registry = REGISTRY } = {}) {
  const names = [];
  for (let from = 0; ; from += SEARCH_PAGE_SIZE) {
    const doc = await fetchJson(`${registry}/-/v1/search?text=loopzero&size=${SEARCH_PAGE_SIZE}&from=${from}`);
    const objects = doc?.objects ?? [];
    names.push(...objects.map((o) => o?.package?.name));
    const total = Number(doc?.total ?? 0);
    if (objects.length < SEARCH_PAGE_SIZE || from + objects.length >= total) break;
  }
  const found = keepEcosystemPackages(names);
  if (!found.some((n) => n.startsWith("loopzero-"))) {
    throw new Error(
      `registry search at ${registry} for "loopzero" returned no loopzero-<part> package (${names.length} hits in total); ` +
        "refusing to treat an empty discovery as an ecosystem with no consumers",
    );
  }
  return keepEcosystemPackages([...found, ...FIRST_PARTY_NAMES]);
}

/**
 * Every published package that declares a dependency on `target`, with the range it
 * declares. Reads the `latest` manifest of each ecosystem package.
 */
export async function consumersOf(target, { depTypes = ["peerDependencies", "dependencies"] } = {}) {
  const names = await discoverEcosystemPackages();
  const consumers = [];
  for (const name of names) {
    if (name === target) continue;
    const doc = await packument(name);
    const latest = doc?.["dist-tags"]?.latest;
    const manifest = latest ? doc.versions[latest] : null;
    if (!manifest) continue;
    for (const depType of depTypes) {
      const range = manifest[depType]?.[target];
      if (range) consumers.push({ pkg: name, version: latest, depType, range });
    }
  }
  return consumers;
}
