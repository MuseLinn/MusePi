#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/../.."
ROOT_DIR="$(pwd)"
WORK_DIR="$(mktemp -d)"
TMP_WORK_DIR="$WORK_DIR/tmp"
mkdir -p "$TMP_WORK_DIR"
export TMPDIR="$TMP_WORK_DIR"

NATIVES_PACKAGE="$ROOT_DIR/packages/natives/package.json"
NATIVES_PACKAGE_INITIAL="$WORK_DIR/natives-package.initial.json"
TOOL_VIEWS_GENERATED="$ROOT_DIR/packages/coding-agent/src/export/html/tool-views.generated.js"
TOOL_VIEWS_INITIAL="$WORK_DIR/tool-views.generated.initial.js"
cp "$NATIVES_PACKAGE" "$NATIVES_PACKAGE_INITIAL"
cp "$TOOL_VIEWS_GENERATED" "$TOOL_VIEWS_INITIAL"
restore_workspace() {
   cp "$NATIVES_PACKAGE_INITIAL" "$NATIVES_PACKAGE"
   cp "$TOOL_VIEWS_INITIAL" "$TOOL_VIEWS_GENERATED"
   rm -rf "$WORK_DIR"
}
trap restore_workspace EXIT

section() {
   echo ""
   echo "=== $1 ==="
}

smoke_cli() {
   local musepi_bin="$1"
   local runtime_dir
   runtime_dir="$(mktemp -d "$WORK_DIR/compiled-runtime.XXXXXX")"
   XDG_DATA_HOME="$runtime_dir/xdg" HOME="$runtime_dir/home" "$musepi_bin" --version
   XDG_DATA_HOME="$runtime_dir/xdg" HOME="$runtime_dir/home" "$musepi_bin" --help >/dev/null
   XDG_DATA_HOME="$runtime_dir/xdg" HOME="$runtime_dir/home" "$musepi_bin" stats --summary >/dev/null
   # Spawns bundled workers and serves the stats dashboard once. Regression
   # probe for #1011/#1027 worker loading and for npm/compiled distributions
   # missing the dashboard assets that `stats --summary` never touches.
   XDG_DATA_HOME="$runtime_dir/xdg" HOME="$runtime_dir/home" "$musepi_bin" --smoke-test
}

align_native_manifest() {
   local addon_version=""
   local addon
   local candidate_version
   local candidates=()
   HOST_ADDON_FILENAME="$(bun -e 'import { detectHostAvx2Support, resolveLocalHostAddon } from "./scripts/host-detect.ts"; process.stdout.write(resolveLocalHostAddon({ platform: process.platform, arch: process.arch, avx2: detectHostAvx2Support() }).filename);')"
   candidates=("$ROOT_DIR/packages/natives/native/$HOST_ADDON_FILENAME")

   if [ "${#candidates[@]}" -eq 0 ]; then
      echo "No native addon found for install smoke" >&2
      exit 1
   fi
   for addon in "${candidates[@]}"; do
      candidate_version="$(bun "$ROOT_DIR/scripts/install-tests/native-version.ts" "$addon")" || exit 1
      if [ -z "$addon_version" ]; then
         addon_version="$candidate_version"
      elif [ "$addon_version" != "$candidate_version" ]; then
         echo "Native addon version mismatch: $addon_version vs $candidate_version ($addon)" >&2
         exit 1
      fi
   done

   local declared_version
   declared_version="$(jq -r '.version' "$NATIVES_PACKAGE")"
   if [ "$declared_version" = "$addon_version" ]; then return; fi

   echo "Aligning install smoke native manifest $declared_version → $addon_version"
   jq --arg version "$addon_version" '.version = $version' "$NATIVES_PACKAGE" > "$WORK_DIR/natives-package.aligned.json"
   mv "$WORK_DIR/natives-package.aligned.json" "$NATIVES_PACKAGE"
}
section "Binary install smoke"
if [ "${MUSEPI_INSTALL_TEST_SKIP_NATIVE_BUILD:-0}" != "1" ]; then
   bun --cwd=packages/natives run build
fi
align_native_manifest
bun --cwd=packages/coding-agent run build

BINARY_DIR="$WORK_DIR/binary-bin"
mkdir -p "$BINARY_DIR"
cp packages/coding-agent/dist/musepi "$BINARY_DIR/musepi"
smoke_cli "$BINARY_DIR/musepi"

section "Source install smoke"
SOURCE_BUN_HOME="$WORK_DIR/bun-source"
(
   export BUN_INSTALL="$SOURCE_BUN_HOME"
   export PATH="$BUN_INSTALL/bin:$PATH"
   bun --cwd="$ROOT_DIR/packages/coding-agent" link
   smoke_cli "$BUN_INSTALL/bin/musepi"
)

section "Tarball install smoke"
TARBALL_DIR="$WORK_DIR/tarballs"
mkdir -p "$TARBALL_DIR"
host_tag="$(bun -e "process.stdout.write(\`\${process.platform}-\${process.arch}\`)")"

# Native addon split: the published core ships only the loader (no `.node`); the
# prebuilt binary lives in a per-platform leaf package pulled in as an optional
# dependency. Reproduce that exact published topology so this smoke proves the
# installed core resolves its addon through the leaf, not a bundled binary.

# 1. Generate + pack the host-platform leaf (carries only the freshly built
#    host addon, not stale ISA siblings left by earlier local builds).
HOST_PACKAGE_DIR="$WORK_DIR/natives-host-package"
mkdir -p "$HOST_PACKAGE_DIR/native"
cp "$ROOT_DIR/packages/natives/package.json" "$HOST_PACKAGE_DIR/package.json"
cp "$ROOT_DIR/packages/natives/native/$HOST_ADDON_FILENAME" "$HOST_PACKAGE_DIR/native/$HOST_ADDON_FILENAME"
HOST_PACKAGE_DIR="$HOST_PACKAGE_DIR" HOST_TAG="$host_tag" bun -e 'import { generateNpmPackages } from "./packages/natives/scripts/gen-npm-packages.ts"; await generateNpmPackages({ packageDir: process.env.HOST_PACKAGE_DIR, tags: [process.env.HOST_TAG ?? ""] });'
(
   cd "$HOST_PACKAGE_DIR/npm/$host_tag"
   bun pm pack --destination "$TARBALL_DIR" --quiet >/dev/null
)

# 2. Pack the core with its *published* manifest: the same rewrite release uses
#    drops `.node` from `files` and adds the leaf `optionalDependencies`. Always
#    restore the working-tree manifest so local runs aren't left mutated.
natives_pkg_backup="$WORK_DIR/natives-package.json.orig"
cp "$ROOT_DIR/packages/natives/package.json" "$natives_pkg_backup"
core_rc=0
{
   bun -e 'import { prepareNativeCorePackage } from "./scripts/npm-publish.ts"; await prepareNativeCorePackage("packages/natives", true);' &&
      (cd "$ROOT_DIR/packages/natives" && bun pm pack --destination "$TARBALL_DIR" --quiet >/dev/null)
} || core_rc=$?
cp "$natives_pkg_backup" "$ROOT_DIR/packages/natives/package.json"
[ "$core_rc" -eq 0 ] || exit "$core_rc"

# 3. Pack the remaining workspace packages (natives core and coding-agent
#    handled separately). The set is discovered from the workspace dependency
#    closure of coding-agent and client-core (plus every packages/client/*
#    subpackage), so a newly added workspace package is packed here instead of
#    falling through to the public registry (404) during `bun add` below.
TARBALL_PACK_DIRS="$WORK_DIR/tarball-pack-dirs.txt"
bun "$ROOT_DIR/scripts/install-tests/tarball-packages.ts" > "$TARBALL_PACK_DIRS"
while IFS= read -r pkg_dir; do
   [ -n "$pkg_dir" ] || continue
   (
      cd "$ROOT_DIR/$pkg_dir"
      bun pm pack --destination "$TARBALL_DIR" --quiet >/dev/null
   )
done < "$TARBALL_PACK_DIRS"

# 4. Pack the coding agent with its *published* manifest: release swaps
#    `bin.musepi` from `src/cli.ts` to the prepack bundle `dist/cli.js`. The repo
#    manifest keeps pointing at source so `bun link`/`install.sh --source`
#    work without a build, so the swap must be reproduced here for the smoke
#    to exercise the bundled worker-host entry the published package ships.
#    Always restore the working-tree manifest.
agent_pkg_backup="$WORK_DIR/coding-agent-package.json.orig"
cp "$ROOT_DIR/packages/coding-agent/package.json" "$agent_pkg_backup"
agent_rc=0
{
   bun -e 'import { applyPublishBin } from "./scripts/npm-publish.ts"; await applyPublishBin("packages/coding-agent", true);' &&
      (cd "$ROOT_DIR/packages/coding-agent" && bun pm pack --destination "$TARBALL_DIR" --quiet >/dev/null)
} || agent_rc=$?
cp "$agent_pkg_backup" "$ROOT_DIR/packages/coding-agent/package.json"
[ "$agent_rc" -eq 0 ] || exit "$agent_rc"

# Build the temporary app's `overrides` and direct-add list from the packed
# archives themselves: every `workspace:*`/`catalog:` dependency inside a
# tarball packs as its lockstep version, so a package missing from the map
# would be requested from the public registry (404 for unpublished versions).
TARBALL_MAP="$WORK_DIR/tarball-map.tsv"
: > "$TARBALL_MAP"
for tgz in "$TARBALL_DIR"/*.tgz; do
   [ -f "$tgz" ] || continue
   name="$(tar -xOzf "$tgz" package/package.json | node -e 'let s = ""; process.stdin.on("data", d => { s += d; }).on("end", () => process.stdout.write(JSON.parse(s).name));')"
   printf '%s\t%s\n' "$name" "$(basename "$tgz")" >> "$TARBALL_MAP"
done
TARBALL_OVERRIDES="$WORK_DIR/tarball-overrides.json"
TARBALL_ADD_LIST="$WORK_DIR/tarball-add.txt"
node -e '
   const fs = require("fs");
   const [mapFile, hostTag, overridesFile, addListFile] = process.argv.slice(1);
   const overrides = {};
   const add = [];
   for (const line of fs.readFileSync(mapFile, "utf8").split(/\r?\n/)) {
      if (!line) continue;
      const [name, file] = line.split("\t");
      overrides[name] = `file:../tarballs/${file}`;
      // The platform leaf arrives through optionalDependencies of
      // @musepi/pi-natives plus this override, never as a direct dependency.
      if (name !== `@musepi/pi-natives-${hostTag}`) add.push(`../tarballs/${file}`);
   }
   fs.writeFileSync(overridesFile, JSON.stringify(overrides, null, 2));
   fs.writeFileSync(addListFile, add.join("\n") + "\n");
' "$TARBALL_MAP" "$host_tag" "$TARBALL_OVERRIDES" "$TARBALL_ADD_LIST"

# Pin every external (non-workspace) resolution to the version bun.lock
# locks. The throwaway app has no lockfile, so without this each external
# range floats to the newest registry release — and a partial upstream
# publish breaks the smoke through no fault of the packed tarballs (shiki
# 4.8.0 was published minutes before its @shikijs/*@4.8.0 subpackages
# existed, failing resolution with `No version matching "4.8.0"`). Locked
# versions are the ones this repo's own install already fetched; a name
# locked at two versions cannot be pinned by an override and stays floating.
LOCKFILE_OVERRIDES="$WORK_DIR/lockfile-overrides.json"
bun -e '
   const lock = Bun.JSONC.parse(await Bun.file("bun.lock").text());
   const pins = {};
   const ambiguous = new Set();
   for (const [name, entry] of Object.entries(lock.packages)) {
      const id = Array.isArray(entry) ? entry[0] : "";
      const at = id.lastIndexOf("@");
      if (at <= 0) continue;
      const version = id.slice(at + 1);
      if (/^(workspace|file|link|patch|git|npm|portal|catalog):/.test(version)) continue;
      if (version.includes("/") && !/^\d/.test(version)) continue;
      if (pins[name] !== undefined && pins[name] !== version) ambiguous.add(name);
      pins[name] = version;
   }
   for (const name of ambiguous) delete pins[name];
   await Bun.write(process.argv[1], JSON.stringify(pins, null, 2));
' "$LOCKFILE_OVERRIDES"

TARBALL_APP_DIR="$WORK_DIR/tarball-install"
mkdir -p "$TARBALL_APP_DIR"
(
   cd "$TARBALL_APP_DIR"
   bun init -y >/dev/null

   # Overrides: workspace packages resolve from the packed tarballs (the
   # version under test has not necessarily been published yet); every other
   # package resolves at its bun.lock-locked version (see LOCKFILE_OVERRIDES
   # above). Tarball entries win on overlap.
   node -e '
      const fs = require("fs");
      const pkg = JSON.parse(fs.readFileSync("package.json", "utf8"));
      const lockPins = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
      const tarballOverrides = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
      pkg.overrides = { ...lockPins, ...tarballOverrides };
      fs.writeFileSync("package.json", JSON.stringify(pkg, null, 2));
   ' "$LOCKFILE_OVERRIDES" "$TARBALL_OVERRIDES"

   tarball_add=()
   while IFS= read -r tarball; do
      [ -n "$tarball" ] && tarball_add+=("$tarball")
   done < "$TARBALL_ADD_LIST"
   bun add "${tarball_add[@]}"
   # The platform leaf must arrive through the core's optionalDependencies +
   # override, not as a direct dependency — assert it landed before smoking so a
   # resolution regression is distinguishable from a runtime loader bug.
   leaf_dir="node_modules/@musepi/pi-natives-$host_tag"
   [ -d "$leaf_dir" ] || {
      echo "Platform leaf package not installed: $leaf_dir"
      exit 1
   }
   wire_proto="$(bun -e 'import { COLLAB_PROTO } from "@musepi/pi-wire"; process.stdout.write(String(COLLAB_PROTO));')"
   [ "$wire_proto" = "3" ] || {
      echo "Unexpected @musepi/pi-wire COLLAB_PROTO: $wire_proto"
      exit 1
   }
   omptype_probe="$(bun -e '
      import { type } from "@musepi/musepi-type";
      import { Type } from "@musepi/musepi-type/typebox";
      const root = type({ name: "string", enabled: "boolean = false" }).assert({ name: "omp" });
      const typebox = Type.Object({ name: Type.String() }).assert({ name: "tb" });
      process.stdout.write(`${root.name}:${root.enabled}:${typebox.name}`);
   ')"
   [ "$omptype_probe" = "omp:false:tb" ] || {
      echo "Unexpected @musepi/musepi-type probe result: $omptype_probe"
      exit 1
   }

   [ -f "node_modules/@musepi/client-core/dist/index.html" ] || {
      echo "Desktop web tarball did not install built dist/index.html"
      exit 1
   }
   smoke_cli ./node_modules/.bin/musepi
)

echo ""
echo "All install method smoke tests passed"
