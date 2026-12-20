import { describe, expect, it } from "vitest";
import {
  ceilingDrift,
  consumersLeftBehind,
  duplicateSiblingCopies,
  installedDrift,
  isSibling,
  rangeFloor,
  groupUntestedFloors,
  floorsInOwnWorkspace,
  unpublishedWorkspaceVersions,
  pinnableSiblings,
  sharedFloor,
  floorWithInstalledDependents,
  peerInstallSpecs,
  unpublishedSiblings,
  untestedFloors,
} from "../src/checks.mjs";

describe("isSibling", () => {
  it("test_recognises_the_unscoped_framework_packages_by_name", () => {
    expect(isSibling("loopzero-sdk")).toBe(true);
    expect(isSibling("loopzero")).toBe(true);
    expect(isSibling("create-loopzero")).toBe(true);
    expect(isSibling("loopclaw")).toBe(true);
  });

  it("test_does_not_claim_a_scoped_name_even_when_it_ends_in_a_framework_name", () => {
    // `@getloopscale/ui` is the platform's own package. The framework moved off the scope, so a
    // scoped `loopzero-*` is somebody else's now, whoever owns the scope.
    expect(isSibling("@getloopscale/ui")).toBe(false);
    expect(isSibling("@getloopscale/loopzero-sdk")).toBe(false);
    expect(isSibling("@loopcode/cli")).toBe(false);
  });

  it("test_does_not_claim_names_that_only_contain_loopzero", () => {
    expect(isSibling("awesome-loopzero")).toBe(false);
    expect(isSibling("loopzero_sdk")).toBe(false);
    expect(isSibling("loopzerox")).toBe(false);
    expect(isSibling("vite")).toBe(false);
  });

  it("test_rejects_a_missing_name_without_throwing", () => {
    expect(isSibling(undefined)).toBe(false);
    expect(isSibling(null)).toBe(false);
  });
});

describe("ceilingDrift — check C: does the declared range still admit the published latest?", () => {
  // The three historical states this gate exists for. If it cannot flag these, it is a
  // probe that cannot detect the condition it screens for, and green means nothing.
  it("test_flags_the_di_agent_range_that_shipped_broken", () => {
    expect(ceilingDrift({ range: "^1.3.0", latest: "4.57.0" })).toMatchObject({ majorsBehind: 3 });
  });

  it("test_flags_the_studio_range_that_shipped_a_second_runtime_copy", () => {
    expect(ceilingDrift({ range: "^7.6.0", latest: "11.1.0" })).toMatchObject({ majorsBehind: 4 });
  });

  it("test_flags_the_studio_range_that_0_2_0_already_corrected_by_hand_once", () => {
    // The whole argument for automating this: the same range was fixed manually in
    // 0.2.0 and went stale again. A gate that only knows about today's drift would
    // have let the first one through too.
    expect(ceilingDrift({ range: "^0.39.0", latest: "11.1.0" })).toBeTruthy();
  });

  it("test_is_silent_on_the_corrected_ranges", () => {
    expect(ceilingDrift({ range: ">=4.0.1 <5", latest: "4.57.0" })).toBeNull();
    expect(ceilingDrift({ range: ">=11.0.0 <12", latest: "11.1.0" })).toBeNull();
    expect(ceilingDrift({ range: ">=4.0.0", latest: "4.59.0" })).toBeNull();
  });

  it("test_counts_a_zero_x_minor_as_a_major_because_semver_says_it_is_one", () => {
    // In 0.x the caret pins the minor, so ^0.26.1 does not admit 0.27.1. Reporting
    // that as "0 majors behind" would read as harmless when it is a hard exclusion.
    const drift = ceilingDrift({ range: "^0.26.1", latest: "0.27.1" });
    expect(drift).toBeTruthy();
    expect(drift.majorsBehind).toBe(1);
  });

  it("test_ignores_workspace_protocol_ranges_which_no_registry_can_answer", () => {
    expect(ceilingDrift({ range: "workspace:^", latest: "4.57.0" })).toBeNull();
    expect(ceilingDrift({ range: "workspace:*", latest: "4.57.0" })).toBeNull();
  });

  it("test_does_not_flag_a_prerelease_latest_against_a_stable_range", () => {
    // A `next` tag reaching `latest` briefly is not a reason to open a pull request
    // against every consumer in the organisation.
    expect(ceilingDrift({ range: ">=4.0.1 <5", latest: "5.0.0-next.1" })).toBeNull();
  });
});

describe("installedDrift — check A: does the range admit what the lockfile actually installs?", () => {
  it("test_flags_a_range_that_excludes_the_version_the_suite_runs_against", () => {
    // The offline half. It cannot see the two historical bugs — both were internally
    // coherent — but it catches the inverse mistake: tightening a range under a
    // lockfile that still resolves something else.
    expect(installedDrift({ range: ">=11.0.0 <12", installed: "7.6.0" })).toBeTruthy();
  });

  it("test_is_silent_when_the_installed_version_satisfies_the_range", () => {
    expect(installedDrift({ range: ">=4.0.1 <5", installed: "4.57.0" })).toBeNull();
  });

  it("test_is_silent_when_nothing_is_installed_because_absence_is_not_drift", () => {
    // An optional peer that the repository does not install is not a defect. Saying
    // otherwise would make the gate fire on every consumer of an optional peer.
    expect(installedDrift({ range: ">=4.0.1 <5", installed: null })).toBeNull();
  });
});

describe("rangeFloor — check B: which published version is the bottom of the range?", () => {
  const published = ["4.0.1", "4.0.2", "4.1.0", "4.19.3", "4.57.0", "5.0.0-next.1"];

  it("test_returns_the_lowest_published_version_the_range_admits", () => {
    expect(rangeFloor(">=4.0.1 <5", published)).toBe("4.0.1");
    expect(rangeFloor(">=4.1.0 <5", published)).toBe("4.1.0");
  });

  it("test_returns_the_lowest_real_version_not_the_hypothetical_one", () => {
    // `>=4.0.0` admits 4.0.0, which was never published. Testing against a version
    // that does not exist fails on resolution and looks like a version failure.
    expect(rangeFloor(">=4.0.0 <5", published)).toBe("4.0.1");
  });

  it("test_skips_prereleases_so_the_floor_leg_does_not_run_on_a_next_tag", () => {
    expect(rangeFloor(">=5.0.0", published)).toBeNull();
  });
});

describe("pinnableSiblings — a workspace member is not something to pin from the registry", () => {
  // Measured on getloopscale/loopzero#526. `loopzero-http` lives in that workspace at packages/http,
  // and `pin-floors` replaced the local link with `0.4.0` from the registry — the floor of the
  // `>=0.1.0-alpha.0` that `loopzero-agents` declares. `packages/loopzero` then failed to build:
  //
  //   error TS2724: '"loopzero-http"' has no exported member named 'createDecoratorHandler'
  //
  // Nobody anywhere has that combination. In development the workspace link is used; published,
  // `workspace:^` is rewritten to the CURRENT local version, never an old one. The declared range
  // is a promise to outside consumers, and the check that tests it is D — install the tarball as
  // a consumer would — not an override that overwrites a sibling with its own past.
  const published = { "loopzero-http": ["0.4.0", "1.0.0"], "loopzero-ui": ["1.1.0", "1.3.2"] };

  it("test_does_not_pin_a_sibling_that_lives_in_this_workspace", () => {
    const members = ["loopzero-http"];
    expect(pinnableSiblings([{ dep: "loopzero-http", range: ">=0.1.0-alpha.0" }], members)).toEqual([]);
  });

  it("test_still_pins_a_sibling_that_only_comes_from_the_registry", () => {
    // `loopzero-ui` is declared by this repository and built elsewhere. Its floor is exactly what
    // the leg exists to exercise.
    const out = pinnableSiblings([{ dep: "loopzero-ui", range: ">=1.1.0" }], ["loopzero-http"]);
    expect(out.map((r) => r.dep)).toEqual(["loopzero-ui"]);
  });

  it("test_keeps_the_external_ones_when_both_kinds_are_declared", () => {
    const out = pinnableSiblings(
      [{ dep: "loopzero-http", range: ">=0.1.0" }, { dep: "loopzero-ui", range: ">=1.1.0" }],
      ["loopzero-http"],
    );
    expect(out.map((r) => r.dep)).toEqual(["loopzero-ui"]);
  });

  it("test_an_empty_workspace_list_pins_everything_rather_than_nothing", () => {
    // A repository with no publishable members must not silently stop pinning. Failing open here
    // would turn the floor leg into a no-op with no signal that it had.
    const out = pinnableSiblings([{ dep: "loopzero-ui", range: ">=1.1.0" }], []);
    expect(out.map((r) => r.dep)).toEqual(["loopzero-ui"]);
  });
});

describe("groupUntestedFloors — the extra runs needed to exercise what the intersection cannot", () => {
  it("test_groups_packages_that_share_the_same_unexercised_floor_into_one_run", () => {
    // `loopzero-plugins` has fourteen packages declaring `loopzero >=0.50.1`. Fourteen separate
    // installs of the same version would cost fourteen times as much and prove one thing.
    const grouped = groupUntestedFloors([
      { dep: "loopzero", pkg: "loopzero-plugin-a", range: ">=0.50.1", claims: "0.50.1", tested: "0.52.1" },
      { dep: "loopzero", pkg: "loopzero-plugin-b", range: ">=0.50.1", claims: "0.50.1", tested: "0.52.1" },
    ]);
    expect(grouped).toHaveLength(1);
    expect(grouped[0]).toMatchObject({ dep: "loopzero", version: "0.50.1" });
    expect(grouped[0].packages).toEqual(["loopzero-plugin-a", "loopzero-plugin-b"]);
  });

  it("test_keeps_distinct_floors_of_the_same_sibling_apart_ordered_by_semver_not_string", () => {
    // Two floors of one sibling are two different claims and need two different installs.
    //
    // The order is semver, and these two versions are the case where that differs from sorting
    // strings: 4.4.1 precedes 4.19.3 by version and follows it alphabetically. A matrix sorted
    // the wrong way is not wrong in any visible way — which is why the assertion names it.
    const grouped = groupUntestedFloors([
      { dep: "loopzero-sdk", pkg: "loopzero-sdk-pty", range: ">=4.4.1", claims: "4.4.1", tested: "4.54.0" },
      { dep: "loopzero-sdk", pkg: "loopzero-sdk-tools", range: ">=4.19.3", claims: "4.19.3", tested: "4.54.0" },
    ]);
    expect(grouped.map((g) => g.version)).toEqual(["4.4.1", "4.19.3"]);
    expect(["4.4.1", "4.19.3"].slice().sort()).toEqual(["4.19.3", "4.4.1"]); // what a string sort gives
  });

  it("test_orders_runs_deterministically_so_a_matrix_does_not_reshuffle_between_runs", () => {
    // A matrix whose entries move between runs makes one failing job impossible to compare
    // against the same job yesterday.
    const input = [
      { dep: "zeta", pkg: "p2", range: ">=2.0.0", claims: "2.0.0", tested: "3.0.0" },
      { dep: "alpha", pkg: "p1", range: ">=1.0.0", claims: "1.0.0", tested: "3.0.0" },
    ];
    const a = groupUntestedFloors(input).map((g) => `${g.dep}@${g.version}`);
    const b = groupUntestedFloors([...input].reverse()).map((g) => `${g.dep}@${g.version}`);
    expect(a).toEqual(b);
    expect(a).toEqual(["alpha@1.0.0", "zeta@2.0.0"]);
  });

  it("test_returns_nothing_when_every_declared_floor_is_already_exercised", () => {
    expect(groupUntestedFloors([])).toEqual([]);
  });
});

describe("ceilingDrift — a range ahead of the registry is not a range behind it", () => {
  // A two-release change declares the new floor before the version exists: the satellite says
  // `>=4.60.0` while the registry is at `4.59.0`. That is a real, temporary state — the package
  // cannot be installed by anyone until the SDK publishes — and the gate should say so.
  //
  // It did say something, and it said the opposite: `0 majors behind`, for a range that is ahead.
  // The measurement was right and the label described its mirror image.

  it("test_reports_a_range_the_registry_cannot_satisfy_yet_as_ahead_with_no_majors_behind_count", () => {
    const drift = ceilingDrift({ range: ">=4.60.0", latest: "4.59.0" });
    expect(drift).toBeTruthy();
    expect(drift.direction).toBe("ahead");
    // `0 majors behind` on a range that is ahead is the label that made this worth fixing:
    // a reader scanning the column sees a number that says "up to date, roughly".
    expect(drift.majorsBehind).toBeUndefined();
  });

  it("test_still_reports_an_ordinary_stale_range_as_behind", () => {
    const drift = ceilingDrift({ range: "^3.0.0", latest: "4.59.0" });
    expect(drift.direction).toBe("behind");
    expect(drift.majorsBehind).toBe(1);
  });

});

describe("unpublishedSiblings — what check D cannot get from the registry yet", () => {
  // A version pull request bumps a package and a sibling it depends on in the same cut.
  // `pnpm pack` rewrites `workspace:^` to the NEW local version, correctly, and the registry
  // does not have it yet — the version this very pull request exists to publish. Measured on
  // getloopscale/loopzero#524: loopzero@0.57.0 asking for loopzero-agents@^12.1.0 while npm had
  // 12.0.0, answering ETARGET. Any monorepo publishing two interdependent packages together
  // hits it, every time.
  const workspace = [
    { name: "loopzero-agents", version: "12.1.0", dir: "/w/packages/agents" },
    { name: "loopzero-ui", version: "1.3.2", dir: "/w/packages/ui" },
  ];
  const published = { "loopzero-agents": ["11.1.0", "12.0.0"], "loopzero-ui": ["1.3.0", "1.3.2"] };

  it("test_names_the_sibling_whose_local_version_the_registry_does_not_have", () => {
    const out = unpublishedSiblings({ references: [{ dep: "loopzero-agents" }], workspace, published });
    expect(out.map((s) => s.name)).toEqual(["loopzero-agents"]);
    expect(out[0].version).toBe("12.1.0");
    expect(out[0].reason).toBe("unpublished");
  });

  it("test_leaves_a_sibling_the_registry_already_has_to_be_installed_from_the_registry", () => {
    // Substituting a local tarball for a version that IS published would quietly stop testing
    // what a consumer actually resolves. Only the gap gets the local artifact.
    expect(unpublishedSiblings({ references: [{ dep: "loopzero-ui" }], workspace, published })).toEqual([]);
  });

  it("test_ignores_a_dependency_that_is_not_a_workspace_package_at_all", () => {
    // A genuinely missing dependency must still fail the install. That is the case check D
    // exists to catch, and it is indistinguishable from outside if this swallows it.
    expect(unpublishedSiblings({ references: [{ dep: "loopzero-nowhere" }], workspace, published })).toEqual([]);
  });

  it("test_substitutes_a_published_version_whose_local_contract_no_longer_matches", () => {
    // getloopscale/loopzero#659. The skip above asks "is this version number published?", which is a
    // different question from "is the published copy the one this workspace is about to publish?".
    // A release that widens a peer range across two workspace packages moves the CONTRACT without
    // moving the version number — changesets bumps at version time, not at pull-request time. So the
    // gate installed tomorrow's package against yesterday's sibling and reported two copies of a
    // peer, a pair publication never produces. Measured on getloopscale/loopzero#658, which it blocked.
    const ws = [
      {
        name: "loopzero-presenter",
        version: "0.8.0",
        dir: "/w/packages/presenter",
        manifest: { peerDependencies: { "loopzero-sdk": "^4.49.0 || ^5.0.0" } },
      },
    ];
    const pub = { "loopzero-presenter": ["0.7.0", "0.8.0"] };
    const manifests = { "loopzero-presenter": { "0.8.0": { peerDependencies: { "loopzero-sdk": "^4.49.0" } } } };
    const out = unpublishedSiblings({ references: [{ dep: "loopzero-presenter" }], workspace: ws, published: pub, manifests });
    expect(out.map((s) => s.name)).toEqual(["loopzero-presenter"]);
    // The report explains every substitution, and the older explanation — "the registry does not
    // have that version yet" — is FALSE here: it has it, with a different contract. A note that
    // names the wrong reason is worse than none, because it is read and believed.
    expect(out[0].reason).toBe("contract-moved");
  });

  it("test_a_workspace_protocol_range_is_not_a_moved_contract", () => {
    // The workspace manifest says `workspace:^` and the published one says the version pnpm
    // rewrote it to at pack time. Comparing those two raw strings finds a difference in EVERY
    // package that depends on a sibling, which would hand a local tarball to almost everything and
    // undo the narrowness the test above protects. A local protocol is a placeholder, not a
    // contract — the version it resolves to is already the `unpublished` branch's job.
    const ws = [
      {
        name: "loopzero-agents",
        version: "13.0.0",
        dir: "/w/packages/agents",
        manifest: { dependencies: { "loopzero-presenter": "workspace:^", "loopzero-sdk": "^5.0.0" } },
      },
    ];
    const pub = { "loopzero-agents": ["13.0.0"] };
    const manifests = {
      "loopzero-agents": { "13.0.0": { dependencies: { "loopzero-presenter": "0.9.0", "loopzero-sdk": "^5.0.0" } } },
    };
    expect(unpublishedSiblings({ references: [{ dep: "loopzero-agents" }], workspace: ws, published: pub, manifests })).toEqual([]);
  });

  it("test_leaves_a_published_version_alone_when_the_local_contract_is_identical", () => {
    // The narrowness is the point (#659). Substituting whenever a package is in the workspace would
    // stop testing what a consumer resolves — the reason the skip exists at all. Only a contract
    // that DIFFERS earns the local tarball.
    const ws = [
      {
        name: "loopzero-presenter",
        version: "0.8.0",
        dir: "/w/packages/presenter",
        manifest: { peerDependencies: { "loopzero-sdk": "^4.49.0" }, dependencies: {} },
      },
    ];
    const pub = { "loopzero-presenter": ["0.8.0"] };
    const manifests = { "loopzero-presenter": { "0.8.0": { peerDependencies: { "loopzero-sdk": "^4.49.0" } } } };
    expect(unpublishedSiblings({ references: [{ dep: "loopzero-presenter" }], workspace: ws, published: pub, manifests })).toEqual([]);
  });

  it("test_follows_a_substituted_tarballs_own_unpublished_asks", () => {
    // `loopzero-tauri` depends on `loopzero@0.57.0`, which is substituted — and that tarball then
    // requests `loopzero-agents@^12.1.0`, still absent. Substituting only the direct reference
    // moves the ETARGET one level down. Measured: this is what loopzero-tauri failed on.
    const deep = [
      { name: "loopzero", version: "0.57.0", dir: "/w/packages/loopzero", references: [{ dep: "loopzero-agents" }] },
      { name: "loopzero-agents", version: "12.1.0", dir: "/w/packages/agents" },
    ];
    const pub = { "loopzero": ["0.56.0"], "loopzero-agents": ["12.0.0"] };
    const out = unpublishedSiblings({ references: [{ dep: "loopzero" }], workspace: deep, published: pub });
    expect(out.map((s) => s.name).sort()).toEqual(["loopzero", "loopzero-agents"]);
  });

  it("test_returns_nothing_when_the_registry_answer_is_missing_rather_than_empty", () => {
    // No packument is not the same as no versions. Treating an unreachable registry as "nothing
    // is published" would substitute local tarballs for every sibling and test nothing real.
    expect(unpublishedSiblings({ references: [{ dep: "loopzero-agents" }], workspace, published: {} })).toEqual([]);
  });
});

describe("sharedFloor — the floor a workspace can actually install", () => {
  const published = ["0.1.0", "0.1.1", "0.2.0"];

  it("test_returns_the_lowest_version_every_declared_range_admits_never_below_one_of_them", () => {
    // Two packages in one workspace, two different ranges for the same sibling. The
    // override is a single global value, so the only honest floor is one BOTH accept.
    //
    // The defect this replaced: taking the lowest INDIVIDUAL floor pinned 0.1.1 —
    // outside `^0.2.0` — and ran the suite on a combination no installer would resolve.
    // The red it produced was about the gate, not about the packages.
    expect(sharedFloor([">=0.1.1 <0.3", "^0.2.0"], published)).toBe("0.2.0");
    expect(sharedFloor([">=0.1.1 <0.3", "^0.2.0"], published)).not.toBe("0.1.1");
  });

  it("test_a_single_range_behaves_exactly_as_the_single_range_floor", () => {
    expect(sharedFloor(["^0.1.0 || ^0.2.0"], published)).toBe(rangeFloor("^0.1.0 || ^0.2.0", published));
  });

  it("test_ignores_workspace_protocol_ranges_which_pin_nothing", () => {
    expect(sharedFloor(["workspace:*", "^0.2.0"], published)).toBe("0.2.0");
  });

  it("test_returns_null_when_the_declared_ranges_share_no_published_version", () => {
    // Mutually exclusive ranges in one workspace are a real defect, but the floor leg
    // is not the place to pick a winner. Returning null lets the caller report it as
    // what it is instead of silently testing one side.
    expect(sharedFloor(["^0.1.0", "^0.2.0"], published)).toBeNull();
  });
});

describe("floorWithInstalledDependents — the floor the installed tree can actually take", () => {
  // Recorded from getloopscale/loopzero at af8993d58 (shared-workflows#27): `packages/host` declares
  // the peer `loopzero-gateway >=0.2.0 <1.0.0`, and the installed `loopzero-gateway-agent@0.6.0`
  // declares `loopzero-gateway >=0.7.0 <1.0.0`.
  const published = ["0.2.0", "0.3.0", "0.6.0", "0.7.0", "0.8.1"];
  const declarations = [{ pkg: "loopzero-host", range: ">=0.2.0 <1.0.0" }];

  it("test_raises_the_pin_to_the_higher_floor_an_installed_dependent_declares", () => {
    const result = floorWithInstalledDependents({
      declarations,
      dependents: [{ pkg: "loopzero-gateway-agent@0.6.0", range: ">=0.7.0 <1.0.0" }],
      publishedVersions: published,
    });
    expect(result.floor).toBe("0.7.0");
    expect(result.ownFloor).toBe("0.2.0");
    expect(result.raisedBy).toEqual([{ pkg: "loopzero-gateway-agent@0.6.0", range: ">=0.7.0 <1.0.0" }]);
    expect(result.conflicts).toEqual([]);
  });

  it("test_keeps_the_own_floor_when_no_dependent_declares_a_higher_one", () => {
    const result = floorWithInstalledDependents({
      declarations,
      dependents: [{ pkg: "loopzero-tui@1.0.0", range: "^0.2.0 || ^0.3.0" }],
      publishedVersions: published,
    });
    expect(result).toEqual({ floor: "0.2.0", ownFloor: "0.2.0", raisedBy: [], conflicts: [] });
  });

  it("test_names_the_dependents_whose_range_shares_no_version_with_the_own_floor_range", () => {
    // A stale copy deep in the tree must not silently drop the pin, nor be pinned under a range it
    // excludes. No floor is returned and the conflicting dependent is named.
    const result = floorWithInstalledDependents({
      declarations,
      dependents: [{ pkg: "loopzero-old@0.1.0", range: "^0.1.0" }],
      publishedVersions: published,
    });
    expect(result.floor).toBeNull();
    expect(result.ownFloor).toBe("0.2.0");
    expect(result.conflicts).toEqual([{ pkg: "loopzero-old@0.1.0", range: "^0.1.0" }]);
  });

  it("test_ignores_dependent_ranges_that_use_a_local_protocol", () => {
    const result = floorWithInstalledDependents({
      declarations,
      dependents: [{ pkg: "loopzero-linked@0.0.0", range: "workspace:*" }],
      publishedVersions: published,
    });
    expect(result.floor).toBe("0.2.0");
  });
});

describe("consumersLeftBehind — the reverse check, run by the publisher before a major", () => {
  const consumers = [
    { pkg: "loopzero-studio", repo: "loopzero-studio", range: ">=11.0.0 <12" },
    { pkg: "loopzero", repo: "loopzero", range: "^11.1.0" },
    { pkg: "@loopcode/agent", repo: "getloopscale-labs", range: ">=11.0.0 <13" },
  ];

  it("test_names_who_breaks_when_the_next_major_is_published", () => {
    const left = consumersLeftBehind({ consumers, nextVersion: "12.0.0" });
    expect(left.map((c) => c.pkg).sort()).toEqual(["loopzero", "loopzero-studio"]);
  });

  it("test_is_empty_for_a_patch_nobody_excludes", () => {
    expect(consumersLeftBehind({ consumers, nextVersion: "11.1.1" })).toEqual([]);
  });

  it("test_labels_a_consumer_that_already_requires_something_newer_as_ahead_not_behind", () => {
    // Seen for real: `loopzero@0.56.0` shipped requiring `loopzero-agents: ^12.0.0`
    // while the checkout still held 11.1.0. That consumer is not stranded by the
    // release — the checkout is behind the registry. Calling both "left behind" would
    // put a finding in the publisher's release with nothing for them to do about it.
    const ahead = [{ pkg: "loopzero", repo: "loopzero", range: "^12.0.0" }];
    const found = consumersLeftBehind({ consumers: ahead, nextVersion: "11.1.0" });
    expect(found).toHaveLength(1);
    expect(found[0].direction).toBe("ahead");
  });

  it("test_labels_a_genuinely_stranded_consumer_as_behind", () => {
    const stranded = [{ pkg: "loopzero-studio", repo: "loopzero-studio", range: "^7.6.0" }];
    expect(consumersLeftBehind({ consumers: stranded, nextVersion: "12.0.0" })[0].direction).toBe("behind");
  });

  it("test_can_be_asked_for_the_stranded_ones_only", () => {
    const mixed = [
      { pkg: "old", range: "^7.6.0" },
      { pkg: "new", range: "^12.0.0" },
    ];
    const found = consumersLeftBehind({ consumers: mixed, nextVersion: "11.1.0", direction: "behind" });
    expect(found.map((c) => c.pkg)).toEqual(["old"]);
  });
});

describe("duplicateSiblingCopies — check D: one runtime, or two?", () => {
  it("test_finds_the_second_copy_that_npm_installed_without_complaining", () => {
    // The studio defect exactly: `npm i loopzero loopzero-studio` succeeded and put
    // two runtimes in the tree. A gate that only asks "did the install fail?" is
    // green here, which is why this check asks a different question.
    const tree = {
      dependencies: {
        "loopzero-studio": { version: "0.2.0", dependencies: { "loopzero-agents": { version: "7.6.0" } } },
        loopzero: { version: "0.55.0", dependencies: { "loopzero-agents": { version: "11.1.0" } } },
      },
    };
    const dupes = duplicateSiblingCopies(tree);
    expect(dupes).toHaveLength(1);
    expect(dupes[0]).toMatchObject({ dep: "loopzero-agents", versions: ["7.6.0", "11.1.0"] });
  });

  it("test_is_silent_on_a_tree_with_one_copy_of_each_sibling", () => {
    const tree = {
      dependencies: {
        loopzero: { version: "0.55.0", dependencies: { "loopzero-agents": { version: "11.1.0" } } },
        "loopzero-studio": { version: "0.3.0" },
      },
    };
    expect(duplicateSiblingCopies(tree)).toEqual([]);
  });

  it("test_ignores_duplicate_copies_of_packages_outside_the_ecosystem", () => {
    // Two copies of `semver` in a tree is ordinary npm. This gate is about the
    // ecosystem's own runtime being loaded twice, not about tree hygiene at large.
    const tree = {
      dependencies: {
        a: { version: "1.0.0", dependencies: { semver: { version: "6.0.0" } } },
        b: { version: "1.0.0", dependencies: { semver: { version: "7.0.0" } } },
      },
    };
    expect(duplicateSiblingCopies(tree)).toEqual([]);
  });
});

describe("untestedFloors — which declared floors the intersection floor never installs", () => {
  const published = ["0.1.0", "0.1.1", "0.2.0"];

  it("test_names_the_package_whose_own_floor_is_below_the_pinned_one", () => {
    // The measured case (getloopscale/loopzero-di): the intersection is 0.2.0, so
    // `loopzero-di-agent`'s promise about 0.1.1 stops being verified by anything.
    const declarations = [
      { pkg: "loopzero-di-agent", range: ">=0.1.1 <0.3" },
      { pkg: "loopzero-orm", range: "^0.2.0" },
    ];
    expect(untestedFloors({ declarations, pinned: "0.2.0", publishedVersions: published })).toEqual([
      { pkg: "loopzero-di-agent", range: ">=0.1.1 <0.3", claims: "0.1.1", tested: "0.2.0" },
    ]);
  });

  it("test_says_nothing_when_every_declared_floor_is_the_pinned_one", () => {
    // Agreement is the common case and must stay silent — a note that fires on every
    // repository is a note nobody reads by the third one.
    const declarations = [
      { pkg: "loopzero-orm", range: "^0.2.0" },
      { pkg: "loopzero-di-agent", range: "^0.2.0" },
    ];
    expect(untestedFloors({ declarations, pinned: "0.2.0", publishedVersions: published })).toEqual([]);
  });

  it("test_ignores_a_range_that_admits_nothing_published", () => {
    // `^9.0.0` against a package that never reached 9 has no floor to leave untested.
    // It IS a defect, and it is reported by the check that owns it — repeating it here
    // as "untested floor" would name the wrong problem.
    const declarations = [{ pkg: "loopzero-ghost", range: "^9.0.0" }];
    expect(untestedFloors({ declarations, pinned: "0.2.0", publishedVersions: published })).toEqual([]);
  });

  it("test_reports_nothing_when_no_version_was_pinned_at_all", () => {
    // Ranges sharing no published version are skipped by `sharedFloor` rather than
    // pinned. With nothing installed there is no floor to be below.
    const declarations = [{ pkg: "loopzero-di-agent", range: ">=0.1.1 <0.3" }];
    expect(untestedFloors({ declarations, pinned: null, publishedVersions: published })).toEqual([]);
  });

  it("test_a_package_declaring_a_HIGHER_floor_is_not_a_finding", () => {
    // Its floor is the one being tested, or above it — either way the promise it makes
    // is not the one going unverified.
    const declarations = [{ pkg: "loopzero-orm", range: "^0.2.0" }];
    expect(untestedFloors({ declarations, pinned: "0.1.1", publishedVersions: published })).toEqual([]);
  });
});

describe("peerInstallSpecs — what check D may ask the registry for alongside the tarball", () => {
  // The half of the substitution that was missing, and the shape of the release it blocked.
  //
  // Measured on getloopscale/loopzero#604, cutting `loopzero-http@2.0.0` and `loopzero@0.64.0`
  // together. `loopzero-tauri` declares one sibling peer, `loopzero: ">=0.36.1"`, so check D ran:
  //
  //   npm install <tauri.tgz> <loopzero-http-2.0.0.tgz> <loopzero-0.64.0.tgz> loopzero@latest
  //
  // `loopzero@latest` is the registry's 0.63.1 — the version that pull request exists to replace —
  // and it depends on `loopzero-http@^1.2.0`. npm honoured the last spec for `loopzero`, so the
  // packed 0.64.0 lost to it and the tree carried BOTH `loopzero-http@2.0.0` (packed, at the root)
  // and `loopzero-http@1.2.0` (via the registry's loopzero). Check D reported the duplicate, and it
  // was right about the tree it was handed and wrong about the artefact.
  //
  // The duplicate cannot outlive the publish that resolves it: once `loopzero@0.64.0` is on the
  // registry, `loopzero@latest` requires `loopzero-http@^2.0.0` and there is one copy. So the check
  // was unsatisfiable BEFORE publishing, for every release that bumps a package and a sibling that
  // depends on it — the exact case `unpublishedSiblings` was written for, escaping through the one
  // path it did not cover.
  const localSiblings = [{ name: "loopzero", version: "0.64.0", dir: "/w/packages/loopzero" }];

  it("test_an_alternation_asks_for_the_highest_the_range_admits_not_the_dist_tag", () => {
    // getloopscale/shared-workflows#62. A range that admits two majors is what a workspace declares
    // WHILE it migrates, and `latest` sits on the OLD one for as long as the migration lasts:
    //
    //   loopzero-sdk   latest = 4.63.5      range = ^4.52.1 || ^5.0.0      5.3.3 also published
    //
    // `latest` satisfies the range — through its FIRST clause — so the old rule asked for
    // `loopzero-sdk@latest` and got 4.x, while the packed tarball's own tree resolved 5.3.3. Two
    // copies, reported against an artefact that has one. Measured on getloopscale/loopzero#683, where
    // it blocked a release; the condition appeared when 4.63.5 was published 33 minutes before the
    // run, so the verdict depended on WHEN the gate ran rather than on what the repository declares.
    //
    // A consumer resolving that range gets the highest version it admits, not the dist-tag. Asking
    // for what the consumer would get is the question this check exists to answer.
    const refs = [
      { dep: "loopzero-sdk", field: "peerDependencies", range: "^4.52.1 || ^5.0.0" },
    ];
    const out = peerInstallSpecs({
      references: refs,
      localSiblings: [],
      latest: new Map([["loopzero-sdk", "4.63.5"]]),
      published: { "loopzero-sdk": ["4.52.1", "4.63.5", "5.0.0", "5.3.3"] },
    });
    expect(out).toEqual(["loopzero-sdk@5.3.3"]);
  });

  it("test_without_a_version_list_it_falls_back_to_the_dist_tag", () => {
    // The state the PRODUCTION path was in, and the reason the three cases above passed while the
    // real gate went on failing: `index.mjs` built `published` and `latest` from the WORKSPACE
    // members only, so `loopzero-sdk` — an ecosystem sibling published from another repository —
    // had no entry, and this fallback ran for the one dependency whose dist-tag was wrong.
    //
    // The fallback itself is correct: absent evidence must not become an invented pin. What was
    // wrong was the caller never gathering the evidence. Asserted here so a future refactor that
    // drops the wiring shows up as a behaviour somebody chose rather than a silent regression.
    const refs = [
      { dep: "loopzero-sdk", field: "peerDependencies", range: "^4.52.1 || ^5.0.0" },
    ];
    const out = peerInstallSpecs({
      references: refs,
      localSiblings: [],
      latest: new Map([["loopzero-sdk", "4.63.5"]]),
      published: {},
    });
    expect(out).toEqual(["loopzero-sdk@latest"]);
  });

  it("test_a_sentinel_floor_still_resolves_to_the_highest_published", () => {
    // The shape loopzero#626 recorded: `>=0.1.0-alpha.0` is the idiom for "anything at or above
    // 0.1.0, prereleases included", and 0.1.0-alpha.0 was never published. Asking for the floor
    // installs `undefined`. Highest-satisfying answers it without needing to recognise the idiom.
    const refs = [{ dep: "loopzero-x", field: "peerDependencies", range: ">=0.1.0-alpha.0" }];
    const out = peerInstallSpecs({
      references: refs,
      localSiblings: [],
      latest: new Map([["loopzero-x", "2.0.0"]]),
      published: { "loopzero-x": ["1.0.0", "2.0.0"] },
    });
    expect(out).toEqual(["loopzero-x@2.0.0"]);
  });

  it("test_a_prerelease_floor_above_latest_resolves_to_the_prerelease", () => {
    // The shape loopzero-sdk#510 recorded: after `changeset version` in prerelease mode a package
    // declares the peer it was built against, and `latest` does not satisfy it. The old rule fell
    // back to the range's floor; the highest SATISFYING published version is the same answer when
    // the floor is all there is, and a better one when the line moved on.
    const refs = [{ dep: "loopzero-y", field: "peerDependencies", range: ">=4.63.4-next.0" }];
    const out = peerInstallSpecs({
      references: refs,
      localSiblings: [],
      latest: new Map([["loopzero-y", "4.63.3"]]),
      published: { "loopzero-y": ["4.63.3", "4.63.4-next.0", "4.63.4-next.1"] },
    });
    expect(out).toEqual(["loopzero-y@4.63.4-next.1"]);
  });

  it("test_asks_for_latest_when_the_registry_can_answer", () => {
    const refs = [{ dep: "loopzero-sdk", field: "peerDependencies", range: ">=4.0.0" }];
    expect(peerInstallSpecs({ references: refs, localSiblings: [] })).toEqual(["loopzero-sdk@latest"]);
    const caret = [{ field: "peerDependencies", dep: "loopzero", range: "^0.64.0" }];
    expect(peerInstallSpecs({ references: caret, localSiblings: [] })).toEqual(["loopzero@latest"]);
  });

  it("test_does_not_ask_for_a_sibling_the_packed_tarball_already_supplies", () => {
    // The regression. Without this, the substitution is added and then immediately overridden.
    const refs = [{ dep: "loopzero", field: "peerDependencies", range: ">=0.36.1" }];
    expect(peerInstallSpecs({ references: refs, localSiblings })).toEqual([]);
  });

  it("asks for the version a prerelease peer range names, not `latest`", () => {
    // After `changeset version` in pre mode every internal peer range points at the prerelease
    // being cut. `latest` is still the previous stable, so asking for it makes npm answer ERESOLVE
    // and the gate reports a package nobody can install — when the package is installable and was
    // simply paired with the wrong sibling. Measured on getloopscale/loopzero-sdk#510.
    const refs = [{ field: "peerDependencies", dep: "loopzero-sdk", range: ">=4.63.4-next.0" }];
    const latest = new Map([["loopzero-sdk", "4.63.3"]]);
    expect(peerInstallSpecs({ references: refs, localSiblings: [], latest })).toEqual([
      "loopzero-sdk@4.63.4-next.0",
    ]);
  });

  it("falls back to `latest` rather than throwing on an unparseable range", () => {
    const refs = [{ field: "peerDependencies", dep: "x", range: "nonsense" }];
    expect(peerInstallSpecs({ references: refs, localSiblings: [] })).toEqual(["x@latest"]);
  });

  it("keeps `latest` when the floor is a SENTINEL the registry never published", () => {
    // `>=0.1.0-alpha.0` is the idiom for "0.1.0 or above, prereleases included". The suffix is a
    // sentinel, not a release — asking for it installs `undefined`, which is what broke
    // getloopscale/loopzero#626. Latest satisfies the range, so latest is the right ask, and a rule
    // keyed on "the floor looks like a prerelease" gets this backwards.
    const refs = [{ field: "peerDependencies", dep: "loopzero-http", range: ">=0.1.0-alpha.0" }];
    const latest = new Map([["loopzero-http", "2.0.0"]]);
    expect(peerInstallSpecs({ references: refs, localSiblings: [], latest })).toEqual([
      "loopzero-http@latest",
    ]);
  });

  it("keeps `latest` when the registry answer is unknown, rather than inventing one", () => {
    const refs = [{ field: "peerDependencies", dep: "y", range: ">=9.9.9-next.0" }];
    expect(peerInstallSpecs({ references: refs, localSiblings: [] })).toEqual(["y@latest"]);
  });

  it("test_keeps_the_siblings_the_substitution_does_not_cover", () => {
    // Narrow, not blanket: one peer is being published by this cut and one is not, and only the
    // first is dropped. Dropping both would stop exercising a peer the registry can serve.
    const refs = [
      { dep: "loopzero", field: "peerDependencies", range: ">=0.36.1" },
      { dep: "loopzero-sdk", field: "peerDependencies", range: ">=4.0.0" },
    ];
    expect(peerInstallSpecs({ references: refs, localSiblings })).toEqual(["loopzero-sdk@latest"]);
  });

  it("test_ignores_anything_that_is_not_a_peer_dependency", () => {
    // Unchanged behaviour, pinned so the filter cannot widen unnoticed: an ordinary dependency
    // travels inside the tarball and must not be installed a second time from the registry.
    const refs = [
      { dep: "loopzero-sdk", field: "dependencies", range: "^4.0.0" },
      { dep: "loopzero-ui", field: "devDependencies", range: "^1.0.0" },
    ];
    expect(peerInstallSpecs({ references: refs, localSiblings: [] })).toEqual([]);
  });

  it("test_ignores_a_local_protocol_range", () => {
    // `workspace:` / `link:` / `file:` / `portal:` never reach a registry, so asking for
    // `@latest` on their behalf would test a package the consumer does not get.
    for (const range of ["workspace:*", "link:../x", "file:../x", "portal:../x"]) {
      const refs = [{ dep: "loopzero-sdk", field: "peerDependencies", range }];
      expect(peerInstallSpecs({ references: refs, localSiblings: [] })).toEqual([]);
    }
  });

  it("test_asks_once_when_a_peer_is_declared_twice", () => {
    // A duplicate spec is how the defect above expressed itself in the first place; the output
    // is a command line, and repeating a name on it invites npm to pick between two answers.
    const refs = [
      { dep: "loopzero-sdk", field: "peerDependencies", range: ">=4.0.0" },
      { dep: "loopzero-sdk", field: "peerDependencies", range: ">=4.1.0" },
    ];
    expect(peerInstallSpecs({ references: refs, localSiblings: [] })).toEqual(["loopzero-sdk@latest"]);
  });
});

describe("unpublishedWorkspaceVersions — the reason a floor leg cannot ask the registry", () => {
  // getloopscale/shared-workflows#27. The floor legs pin one sibling under `pnpm.overrides` and then
  // run a plain install against the registry. On a Version Packages PR the workspace already
  // carries the versions that pull request exists to publish, so the re-resolution asks npm for
  // `loopzero@0.57.1` while the registry's newest is 0.57.0 — `ERR_PNPM_NO_MATCHING_VERSION`.
  //
  // Same structural deadlock #17 fixed for check D, on a different step: check D's fix lives in
  // the tarball path, and these legs never take it.
  //
  // The leg must not go green on this. What it exists to catch is a floor that genuinely does not
  // work, and from the outside a resolution failure is indistinguishable from one — so the run is
  // reported NOT CHECKED, with the reason named.
  it("test_names_a_workspace_package_whose_local_version_the_registry_does_not_have", () => {
    const blocked = unpublishedWorkspaceVersions({
      workspace: [{ name: "loopzero", version: "0.57.1" }],
      published: { "loopzero": ["0.57.0", "0.56.0"] },
    });
    expect(blocked).toEqual([{ name: "loopzero", version: "0.57.1" }]);
  });

  it("test_says_nothing_when_every_workspace_version_is_already_on_the_registry", () => {
    // The ordinary pull request. Nothing is skipped, and the legs run exactly as before — a gate
    // that fires on the normal case is a gate somebody disables.
    expect(
      unpublishedWorkspaceVersions({
        workspace: [{ name: "loopzero", version: "0.57.0" }],
        published: { "loopzero": ["0.57.0"] },
      }),
    ).toEqual([]);
  });

  it("test_treats_a_package_the_registry_cannot_answer_for_as_unknown_rather_than_unpublished", () => {
    // Missing is not empty, the same distinction `unpublishedSiblings` makes one function up. An
    // unreachable registry reporting "nothing is published" would skip every leg in every repo
    // and call the silence a result.
    expect(
      unpublishedWorkspaceVersions({
        workspace: [{ name: "loopzero", version: "0.57.1" }],
        published: {},
      }),
    ).toEqual([]);
  });

  it("test_reports_every_blocker_rather_than_the_first_one", () => {
    // A version cut bumps several packages at once, and naming one of them sends the reader to
    // fix a single manifest and meet the same failure again.
    const blocked = unpublishedWorkspaceVersions({
      workspace: [
        { name: "loopzero", version: "0.57.1" },
        { name: "loopzero-http", version: "0.5.0" },
        { name: "loopzero-agents", version: "12.0.0" },
      ],
      published: { "loopzero": ["0.57.0"], "loopzero-http": ["0.4.0"], "loopzero-agents": ["12.0.0"] },
    });
    expect(blocked.map((b) => b.name)).toEqual(["loopzero", "loopzero-http"]);
  });
});

describe("floorsInOwnWorkspace — a floor the leg cannot exercise because it would duplicate the package", () => {
  it("test_drops_a_floor_on_a_package_this_very_workspace_publishes", () => {
    // getloopscale/loopzero-sdk#569. The leg pins the dep under `pnpm.overrides` and reinstalls.
    // When the dep is ALSO a package in this workspace, the override rewrites its spec into a
    // plain semver range, destroying the `workspace:` protocol guarantee — pnpm "will refuse to
    // resolve to anything other than a local workspace package" only while that protocol is in
    // the spec. With `linkWorkspacePackages` defaulting to false, the range resolves from the
    // registry and the published tarball lands beside the workspace copy.
    //
    // Measured on loopzero-sdk, same checkout and machine: peak RSS 452 MB without the override,
    // 4,432 MB with it. tsup's DTS worker walks 14 MB of published `.d.ts` instead of the
    // workspace source, and the runner OOMs.
    //
    // It is also the wrong question: a floor is a claim about what a CONSUMER resolves, and a
    // consumer never has this workspace's copy.
    const untested = [
      { pkg: "loopzero-sdk-tools", dep: "loopzero-sdk", range: ">=5.0.0-next.1", claims: "5.0.0", tested: "5.0.1" },
      { pkg: "loopzero-sdk-tools", dep: "vite", range: ">=5.0.0", claims: "5.0.0", tested: "5.4.0" },
    ];

    const out = floorsInOwnWorkspace({ untested, workspace: ["loopzero-sdk", "loopzero-sdk-tools"] });

    expect(out.map((r) => r.dep)).toEqual(["vite"]);
  });

  it("test_keeps_a_sibling_floor_that_lives_in_a_DIFFERENT_repository", () => {
    // The primary case this whole check exists for: `loopzero-plugins` has fourteen packages on
    // `loopzero >=0.50.1`, and `loopzero` is a different repository. Overriding it duplicates
    // nothing, so the leg works and must keep running. Excluding every sibling would have gutted
    // the feature to fix the workspace-self case.
    const untested = [
      { pkg: "loopzero-plugin-a", dep: "loopzero", range: ">=0.50.1", claims: "0.50.1", tested: "0.57.0" },
    ];

    const out = floorsInOwnWorkspace({ untested, workspace: ["loopzero-plugin-a", "loopzero-plugin-b"] });

    expect(out.map((r) => r.dep)).toEqual(["loopzero"]);
  });

  it("test_an_all_self_referential_input_yields_nothing_rather_than_a_leg_that_OOMs", () => {
    const untested = [
      { pkg: "loopzero-cli", dep: "loopzero-sdk", range: ">=5.0.0", claims: "5.0.0", tested: "5.0.1" },
    ];

    expect(floorsInOwnWorkspace({ untested, workspace: ["loopzero-sdk", "loopzero-cli"] })).toEqual([]);
  });

  it("test_an_empty_workspace_list_changes_nothing", () => {
    // Fail open, not closed: a caller that could not read the workspace must not silently drop
    // every floor and report a green check that exercised nothing.
    const untested = [
      { pkg: "loopzero-cli", dep: "loopzero-sdk", range: ">=5.0.0", claims: "5.0.0", tested: "5.0.1" },
    ];

    expect(floorsInOwnWorkspace({ untested, workspace: [] })).toHaveLength(1);
  });
});
