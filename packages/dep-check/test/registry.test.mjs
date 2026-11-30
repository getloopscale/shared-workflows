import { describe, expect, it } from "vitest";
import { discoverEcosystemPackages, keepEcosystemPackages } from "../src/registry.mjs";

describe("keepEcosystemPackages", () => {
  it("test_keeps_the_prefixed_packages_and_the_three_unprefixed_first_party_names", () => {
    expect(keepEcosystemPackages(["loopzero-sdk", "loopzero", "create-loopzero", "loopclaw"])).toEqual([
      "create-loopzero",
      "loopclaw",
      "loopzero",
      "loopzero-sdk",
    ]);
  });

  it("test_drops_a_third_party_package_that_merely_mentions_loopzero", () => {
    // The query is full text, so anything whose README says "loopzero" comes back with it.
    expect(keepEcosystemPackages(["awesome-loopzero", "@acme/loopzero-tools", "@getloopscale/ui", "@getloopscale/loopzero-sdk"])).toEqual([]);
  });

  it("test_survives_a_malformed_search_result_without_throwing", () => {
    // A search hit with no name is not worth crashing the whole sweep over.
    expect(keepEcosystemPackages([undefined, null, "loopzero-ui"])).toEqual(["loopzero-ui"]);
  });

  it("test_deduplicates_because_the_entry_names_are_appended_unconditionally", () => {
    expect(keepEcosystemPackages(["loopzero", "loopzero", "create-loopzero"])).toEqual([
      "create-loopzero",
      "loopzero",
    ]);
  });
});

/** A fake registry search: serves `names` in pages of `size`, recording every URL asked. */
function fakeSearch(names) {
  const urls = [];
  const fetchJson = async (url) => {
    urls.push(url);
    const params = new URL(url).searchParams;
    const size = Number(params.get("size"));
    const from = Number(params.get("from") ?? 0);
    return {
      total: names.length,
      objects: names.slice(from, from + size).map((name) => ({ package: { name } })),
    };
  };
  return { fetchJson, urls };
}

describe("discoverEcosystemPackages", () => {
  it("test_searches_by_name_not_by_scope", async () => {
    const { fetchJson, urls } = fakeSearch(["loopzero-sdk"]);
    await discoverEcosystemPackages({ fetchJson, registry: "https://registry.example" });
    const params = new URL(urls[0]).searchParams;
    expect(params.get("text")).toBe("loopzero");
    expect(urls[0]).not.toContain("getloopscale");
  });

  it("test_keeps_only_first_party_hits_and_appends_the_unprefixed_names", async () => {
    const { fetchJson } = fakeSearch(["loopzero-sdk", "awesome-loopzero", "@getloopscale/loopzero-sdk", "loopzero-http"]);
    expect(await discoverEcosystemPackages({ fetchJson, registry: "https://registry.example" })).toEqual([
      "create-loopzero",
      "loopclaw",
      "loopzero",
      "loopzero-http",
      "loopzero-sdk",
    ]);
  });

  it("test_reads_every_page_when_the_hits_exceed_one_page", async () => {
    // One page holds 250. The ecosystem plus every README that mentions it can pass that, and a
    // first page read alone would drop whichever packages the registry happened to rank last.
    const many = Array.from({ length: 260 }, (_, i) => `loopzero-part-${String(i).padStart(3, "0")}`);
    const { fetchJson, urls } = fakeSearch(many);
    const found = await discoverEcosystemPackages({ fetchJson, registry: "https://registry.example" });
    expect(urls).toHaveLength(2);
    expect(found).toContain("loopzero-part-259");
    expect(found.filter((n) => n.startsWith("loopzero-part-"))).toHaveLength(260);
  });

  it("test_throws_when_the_search_finds_no_prefixed_package", async () => {
    // The failure this guards against: a query the registry answers with nothing (a scope that no
    // longer holds the packages, a search outage that returns 200 and an empty list). Returning
    // the three appended names would let every reverse check report "nobody depends on this".
    const { fetchJson } = fakeSearch(["awesome-loopzero"]);
    await expect(discoverEcosystemPackages({ fetchJson, registry: "https://registry.example" })).rejects.toThrow(
      /returned no loopzero-<part> package/,
    );
  });

  it("test_throws_when_the_search_endpoint_is_missing", async () => {
    // getJson maps a 404 to null.
    await expect(discoverEcosystemPackages({ fetchJson: async () => null, registry: "https://registry.example" })).rejects.toThrow(
      /returned no loopzero-<part> package/,
    );
  });
});
