import { mkdtempSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { findPublishablePackages, installedSiblingManifests, pnpmLockedPackages, resolveInstalledVersion, siblingReferences } from "../src/ecosystem.mjs";
import { isSibling } from "../src/checks.mjs";

function scratchRepo() {
  const root = mkdtempSync(join(tmpdir(), "dep-check-"));
  const write = (rel, json) => {
    const dir = join(root, rel);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "package.json"), JSON.stringify(json));
    return dir;
  };
  return { root, write };
}

describe("findPublishablePackages", () => {
  it("test_skips_the_private_workspace_root_and_keeps_the_published_package", () => {
    const { root, write } = scratchRepo();
    write(".", { name: "some-monorepo", private: true });
    write("packages/sdk", { name: "loopzero-sdk", version: "4.57.0" });
    const found = findPublishablePackages(root);
    expect(found.map((f) => f.manifest.name)).toEqual(["loopzero-sdk"]);
  });

  it("test_keeps_a_single_package_repository_that_publishes_from_its_root", () => {
    // `loopzero-skills` is one package at the repository root, not a workspace.
    const { root, write } = scratchRepo();
    write(".", { name: "loopzero-skills", version: "0.4.2" });
    expect(findPublishablePackages(root).map((f) => f.manifest.name)).toEqual(["loopzero-skills"]);
  });
});

describe("siblingReferences", () => {
  it("test_reports_the_field_each_reference_came_from", () => {
    const refs = siblingReferences(
      {
        dependencies: { "loopzero-agents": "^11.1.0", react: "^19.0.0" },
        peerDependencies: { "loopzero-sdk": ">=4.0.1 <5", vite: ">=6 <9" },
      },
      isSibling,
    );
    expect(refs).toEqual([
      { field: "peerDependencies", dep: "loopzero-sdk", range: ">=4.0.1 <5" },
      { field: "dependencies", dep: "loopzero-agents", range: "^11.1.0" },
    ]);
  });

  it("test_returns_nothing_for_a_manifest_with_no_sibling_at_all", () => {
    expect(siblingReferences({ dependencies: { react: "^19.0.0" } }, isSibling)).toEqual([]);
  });
});

describe("resolveInstalledVersion", () => {
  it("test_reads_the_version_from_the_nearest_node_modules", () => {
    const { root, write } = scratchRepo();
    const pkgDir = write("packages/studio", { name: "loopzero-studio" });
    write("packages/studio/node_modules/loopzero-agents", { name: "loopzero-agents", version: "11.1.0" });
    expect(resolveInstalledVersion(pkgDir, "loopzero-agents")).toBe("11.1.0");
  });

  it("test_walks_up_to_a_hoisted_copy_the_way_node_resolution_does", () => {
    const { root, write } = scratchRepo();
    const pkgDir = write("packages/studio", { name: "loopzero-studio" });
    write("node_modules/loopzero-agents", { name: "loopzero-agents", version: "7.6.0" });
    expect(resolveInstalledVersion(pkgDir, "loopzero-agents")).toBe("7.6.0");
  });

  it("test_returns_null_when_nothing_is_installed_rather_than_guessing", () => {
    const { root, write } = scratchRepo();
    const pkgDir = write("packages/studio", { name: "loopzero-studio" });
    expect(resolveInstalledVersion(pkgDir, "loopzero-sdk")).toBeNull();
  });
});

describe("installedSiblingManifests", () => {
  const found = (dirs) =>
    installedSiblingManifests(dirs, isSibling)
      .map((m) => `${m.name}@${m.version}`)
      .sort();

  it("test_reads_siblings_from_the_pnpm_virtual_store", () => {
    // The layout pnpm 10 writes: every installed copy is a real directory under
    // `.pnpm/<id>/node_modules/<name>`, and the top-level entries are symlinks into it.
    const { root, write } = scratchRepo();
    write("node_modules/.pnpm/loopzero-gateway-agent@0.6.0/node_modules/loopzero-gateway-agent", {
      name: "loopzero-gateway-agent",
      version: "0.6.0",
      dependencies: { "loopzero-gateway": ">=0.7.0 <1.0.0" },
    });
    write("node_modules/.pnpm/react@19.0.0/node_modules/react", { name: "react", version: "19.0.0" });
    symlinkSync(
      join(root, "node_modules/.pnpm/loopzero-gateway-agent@0.6.0/node_modules/loopzero-gateway-agent"),
      join(root, "node_modules/loopzero-gateway-agent"),
    );
    expect(found([root])).toEqual(["loopzero-gateway-agent@0.6.0"]);
  });

  it("test_reads_siblings_nested_under_another_package_the_way_npm_installs_them", () => {
    const { root, write } = scratchRepo();
    write("node_modules/loopzero-host", { name: "loopzero-host", version: "0.3.0" });
    write("node_modules/some-tool/node_modules/loopzero-gateway", { name: "loopzero-gateway", version: "0.7.0" });
    write("node_modules/@scope/thing/node_modules/loopzero-sdk", { name: "loopzero-sdk", version: "4.60.0" });
    expect(found([root])).toEqual(["loopzero-gateway@0.7.0", "loopzero-host@0.3.0", "loopzero-sdk@4.60.0"]);
  });

  it("test_skips_symlinked_workspace_members_whose_ranges_are_read_from_the_checkout", () => {
    const { root, write } = scratchRepo();
    const member = write("packages/host", { name: "loopzero-host", version: "0.3.0" });
    mkdirSync(join(root, "node_modules"), { recursive: true });
    symlinkSync(member, join(root, "node_modules/loopzero-host"));
    expect(found([root])).toEqual([]);
  });

  it("test_returns_nothing_for_a_checkout_that_was_never_installed", () => {
    const { root } = scratchRepo();
    expect(found([root])).toEqual([]);
  });
});

describe("pnpmLockedPackages", () => {
  it("test_lists_the_name_and_version_of_every_package_the_lockfile_resolves", () => {
    // Shape of pnpm 10's lockfile v9: `packages:` keys are `name@version`, `snapshots:` keys add
    // the peer suffix in parentheses.
    const { root } = scratchRepo();
    writeFileSync(
      join(root, "pnpm-lock.yaml"),
      [
        "lockfileVersion: '9.0'",
        "packages:",
        "  '@types/ws@8.18.1':",
        "    resolution: {integrity: sha512-x}",
        "  loopzero-acp@0.1.18:",
        "    resolution: {integrity: sha512-y}",
        "snapshots:",
        "  loopzero-acp@0.1.18(loopzero-sdk@0.18.0(ws@8.23.1)):",
        "    dependencies:",
        "      ws: 8.23.1",
        "",
      ].join("\n"),
    );
    expect([...pnpmLockedPackages(root)].sort()).toEqual(["@types/ws@8.18.1", "loopzero-acp@0.1.18"]);
  });

  it("test_returns_null_when_the_repository_does_not_use_pnpm", () => {
    const { root } = scratchRepo();
    expect(pnpmLockedPackages(root)).toBeNull();
  });
});
