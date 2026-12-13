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

find_tarball() {
   local pattern="$1"
   local matches=()
   shopt -s nullglob
   matches=("$pattern")
   shopt -u nullglob

   if [ "${#matches[@]}" -ne 1 ]; then
      echo "Expected exactly one tarball matching: $pattern"
      exit 1
   fi

   echo "file:../tarballs/$(basename "${matches[0]}")"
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
   bun -e 'import { prepareNativeCorePackage } from "./scripts/ci-release-publish.ts"; await prepareNativeCorePackage("packages/natives", true);' &&
      (cd "$ROOT_DIR/packages/natives" && bun pm pack --destination "$TARBALL_DIR" --quiet >/dev/null)
} || core_rc=$?
cp "$natives_pkg_backup" "$ROOT_DIR/packages/natives/package.json"
[ "$core_rc" -eq 0 ] || exit "$core_rc"

# 3. Pack the remaining workspace packages (natives core and coding-agent
#    handled separately). `client-core` is private but still packed here so its
#    prepack build and tarball file list stay release-safe. Its own private
#    sub-packages travel with it: `client-core` declares them as `workspace:*`,
#    which a tarball install cannot resolve and npm has never published.
for pkg in utils wire hashline catalog ai mnemopi snapcompact agent tui stats client-core musepi-type collab-proto sdk tool-select sandbox sandbox-local sandbox-policy sandbox-windows-acl win32-process; do
   (
      cd "$ROOT_DIR/packages/$pkg"
      bun pm pack --destination "$TARBALL_DIR" --quiet >/dev/null
   )
done

# `client-core` composes its private sub-packages under `packages/client/`;
# the tarball install must resolve every one it now declares (the island and
# sidebar homes joined the set with the ui-* split, and unlisted packages
# resolve against the public registry, where they 404).
for sub in ui-primitives locale ui-plugin-market markdown ui-agents ui-brand ui-charts ui-commands ui-composer ui-connection ui-conversation ui-layout ui-panel ui-seasonal-touches ui-settings ui-settings-form ui-settings-migration ui-settings-shortcuts ui-shell ui-sidebar ui-slots ui-status ui-theme motion session-info; do
   (
      cd "$ROOT_DIR/packages/client/$sub"
      bun pm pack --destination "$TARBALL_DIR" --quiet >/dev/null
   )
done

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
   bun -e 'import { applyPublishBin } from "./scripts/ci-release-publish.ts"; await applyPublishBin("packages/coding-agent", true);' &&
      (cd "$ROOT_DIR/packages/coding-agent" && bun pm pack --destination "$TARBALL_DIR" --quiet >/dev/null)
} || agent_rc=$?
cp "$agent_pkg_backup" "$ROOT_DIR/packages/coding-agent/package.json"
[ "$agent_rc" -eq 0 ] || exit "$agent_rc"

utils_tgz="$(find_tarball "$TARBALL_DIR"/musepi-pi-utils-*.tgz)"
wire_tgz="$(find_tarball "$TARBALL_DIR"/musepi-pi-wire-*.tgz)"
natives_tgz="$(find_tarball "$TARBALL_DIR"/musepi-pi-natives-[0-9]*.tgz)"
natives_leaf_tgz="$(find_tarball "$TARBALL_DIR"/musepi-pi-natives-"$host_tag"-*.tgz)"
hashline_tgz="$(find_tarball "$TARBALL_DIR"/musepi-hashline-*.tgz)"
catalog_tgz="$(find_tarball "$TARBALL_DIR"/musepi-pi-catalog-*.tgz)"
ai_tgz="$(find_tarball "$TARBALL_DIR"/musepi-pi-ai-*.tgz)"
mnemopi_tgz="$(find_tarball "$TARBALL_DIR"/musepi-pi-mnemopi-*.tgz)"
snapcompact_tgz="$(find_tarball "$TARBALL_DIR"/musepi-snapcompact-*.tgz)"
agent_tgz="$(find_tarball "$TARBALL_DIR"/musepi-pi-agent-core-*.tgz)"
tui_tgz="$(find_tarball "$TARBALL_DIR"/musepi-pi-tui-*.tgz)"
stats_tgz="$(find_tarball "$TARBALL_DIR"/musepi-musepi-stats-*.tgz)"
coding_agent_tgz="$(find_tarball "$TARBALL_DIR"/musepi-pi-coding-agent-*.tgz)"
desktop_web_tgz="$(find_tarball "$TARBALL_DIR"/musepi-client-core-*.tgz)"
musepi_type_tgz="$(find_tarball "$TARBALL_DIR"/musepi-musepi-type-*.tgz)"
collab_proto_tgz="$(find_tarball "$TARBALL_DIR"/musepi-collab-proto-*.tgz)"
sdk_tgz="$(find_tarball "$TARBALL_DIR"/musepi-sdk-*.tgz)"
tool_select_tgz="$(find_tarball "$TARBALL_DIR"/musepi-pi-tool-select-*.tgz)"
client_primitives_tgz="$(find_tarball "$TARBALL_DIR"/musepi-client-ui-primitives-*.tgz)"
client_locale_tgz="$(find_tarball "$TARBALL_DIR"/musepi-client-locale-*.tgz)"
client_market_tgz="$(find_tarball "$TARBALL_DIR"/musepi-client-ui-plugin-market-*.tgz)"
client_markdown_tgz="$(find_tarball "$TARBALL_DIR"/musepi-client-markdown-*.tgz)"
client_agents_tgz="$(find_tarball "$TARBALL_DIR"/musepi-client-ui-agents-*.tgz)"
client_brand_tgz="$(find_tarball "$TARBALL_DIR"/musepi-client-ui-brand-*.tgz)"
client_charts_tgz="$(find_tarball "$TARBALL_DIR"/musepi-client-ui-charts-*.tgz)"
client_commands_tgz="$(find_tarball "$TARBALL_DIR"/musepi-client-ui-commands-*.tgz)"
client_composer_tgz="$(find_tarball "$TARBALL_DIR"/musepi-client-ui-composer-*.tgz)"
client_connection_tgz="$(find_tarball "$TARBALL_DIR"/musepi-client-ui-connection-*.tgz)"
client_conversation_tgz="$(find_tarball "$TARBALL_DIR"/musepi-client-ui-conversation-*.tgz)"
client_layout_tgz="$(find_tarball "$TARBALL_DIR"/musepi-client-ui-layout-*.tgz)"
client_panel_tgz="$(find_tarball "$TARBALL_DIR"/musepi-client-ui-panel-*.tgz)"
client_seasonal_tgz="$(find_tarball "$TARBALL_DIR"/musepi-client-ui-seasonal-touches-*.tgz)"
client_settings_tgz="$(find_tarball "$TARBALL_DIR"/musepi-client-ui-settings-*.tgz)"
client_settings_form_tgz="$(find_tarball "$TARBALL_DIR"/musepi-client-ui-settings-form-*.tgz)"
client_settings_migration_tgz="$(find_tarball "$TARBALL_DIR"/musepi-client-ui-settings-migration-*.tgz)"
client_settings_shortcuts_tgz="$(find_tarball "$TARBALL_DIR"/musepi-client-ui-settings-shortcuts-*.tgz)"
client_shell_tgz="$(find_tarball "$TARBALL_DIR"/musepi-client-ui-shell-*.tgz)"
client_sidebar_tgz="$(find_tarball "$TARBALL_DIR"/musepi-client-ui-sidebar-*.tgz)"
client_slots_tgz="$(find_tarball "$TARBALL_DIR"/musepi-client-ui-slots-*.tgz)"
client_status_tgz="$(find_tarball "$TARBALL_DIR"/musepi-client-ui-status-*.tgz)"
client_theme_tgz="$(find_tarball "$TARBALL_DIR"/musepi-client-ui-theme-*.tgz)"
client_motion_tgz="$(find_tarball "$TARBALL_DIR"/musepi-client-motion-*.tgz)"
client_session_info_tgz="$(find_tarball "$TARBALL_DIR"/musepi-client-session-info-*.tgz)"
sandbox_tgz="$(find_tarball "$TARBALL_DIR"/musepi-sandbox-[0-9]*.tgz)"
sandbox_local_tgz="$(find_tarball "$TARBALL_DIR"/musepi-sandbox-local-*.tgz)"
sandbox_policy_tgz="$(find_tarball "$TARBALL_DIR"/musepi-sandbox-policy-*.tgz)"
sandbox_windows_acl_tgz="$(find_tarball "$TARBALL_DIR"/musepi-sandbox-windows-acl-*.tgz)"
win32_process_tgz="$(find_tarball "$TARBALL_DIR"/musepi-win32-process-*.tgz)"

TARBALL_APP_DIR="$WORK_DIR/tarball-install"
mkdir -p "$TARBALL_APP_DIR"
(
   cd "$TARBALL_APP_DIR"
   bun init -y >/dev/null

   # Write overrides so bun resolves inter-package deps from tarballs, not the registry
   # (the version under test has not necessarily been published yet).
   node -e "
		const pkg = JSON.parse(require('fs').readFileSync('package.json', 'utf8'));
		pkg.overrides = {
			'@musepi/pi-utils': '$utils_tgz',
			'@musepi/pi-wire': '$wire_tgz',
			'@musepi/pi-natives': '$natives_tgz',
			'@musepi/pi-natives-$host_tag': '$natives_leaf_tgz',
			'@musepi/hashline': '$hashline_tgz',
			'@musepi/pi-ai': '$ai_tgz',
			'@musepi/pi-catalog': '$catalog_tgz',
			'@musepi/pi-mnemopi': '$mnemopi_tgz',
			'@musepi/snapcompact': '$snapcompact_tgz',
			'@musepi/pi-agent-core': '$agent_tgz',
			'@musepi/pi-tui': '$tui_tgz',
			'@musepi/musepi-stats': '$stats_tgz',
			'@musepi/pi-coding-agent': '$coding_agent_tgz',
			'@musepi/client-core': '$desktop_web_tgz',
			'@musepi/client-ui-primitives': '$client_primitives_tgz',
			'@musepi/client-locale': '$client_locale_tgz',
			'@musepi/client-ui-plugin-market': '$client_market_tgz',
			'@musepi/client-markdown': '$client_markdown_tgz',
			'@musepi/client-ui-agents': '$client_agents_tgz',
			'@musepi/client-ui-brand': '$client_brand_tgz',
			'@musepi/client-ui-charts': '$client_charts_tgz',
			'@musepi/client-ui-commands': '$client_commands_tgz',
			'@musepi/client-ui-composer': '$client_composer_tgz',
			'@musepi/client-ui-connection': '$client_connection_tgz',
			'@musepi/client-ui-conversation': '$client_conversation_tgz',
			'@musepi/client-ui-layout': '$client_layout_tgz',
			'@musepi/client-ui-panel': '$client_panel_tgz',
			'@musepi/client-ui-seasonal-touches': '$client_seasonal_tgz',
			'@musepi/client-ui-settings': '$client_settings_tgz',
			'@musepi/client-ui-settings-form': '$client_settings_form_tgz',
			'@musepi/client-ui-settings-migration': '$client_settings_migration_tgz',
			'@musepi/client-ui-settings-shortcuts': '$client_settings_shortcuts_tgz',
			'@musepi/client-ui-shell': '$client_shell_tgz',
			'@musepi/client-ui-sidebar': '$client_sidebar_tgz',
			'@musepi/client-ui-slots': '$client_slots_tgz',
			'@musepi/client-ui-status': '$client_status_tgz',
			'@musepi/client-ui-theme': '$client_theme_tgz',
			'@musepi/client-motion': '$client_motion_tgz',
			'@musepi/client-session-info': '$client_session_info_tgz',
			'@musepi/musepi-type': '$musepi_type_tgz',
			'@musepi/collab-proto': '$collab_proto_tgz',
			'@musepi/sdk': '$sdk_tgz',
			'@musepi/pi-tool-select': '$tool_select_tgz',
			'@musepi/sandbox': '$sandbox_tgz',
			'@musepi/sandbox-local': '$sandbox_local_tgz',
			'@musepi/sandbox-policy': '$sandbox_policy_tgz',
			'@musepi/sandbox-windows-acl': '$sandbox_windows_acl_tgz',
			'@musepi/win32-process': '$win32_process_tgz'
		};
		require('fs').writeFileSync('package.json', JSON.stringify(pkg, null, 2));
	"

   bun add "$utils_tgz" "$wire_tgz" "$natives_tgz" "$hashline_tgz" "$catalog_tgz" "$ai_tgz" "$mnemopi_tgz" "$snapcompact_tgz" "$agent_tgz" "$tui_tgz" "$stats_tgz" "$coding_agent_tgz" "$desktop_web_tgz" "$client_primitives_tgz" "$client_locale_tgz" "$client_market_tgz" "$client_markdown_tgz" "$client_agents_tgz" "$client_brand_tgz" "$client_charts_tgz" "$client_commands_tgz" "$client_composer_tgz" "$client_connection_tgz" "$client_conversation_tgz" "$client_layout_tgz" "$client_panel_tgz" "$client_seasonal_tgz" "$client_settings_tgz" "$client_settings_form_tgz" "$client_settings_migration_tgz" "$client_settings_shortcuts_tgz" "$client_shell_tgz" "$client_sidebar_tgz" "$client_slots_tgz" "$client_status_tgz" "$client_theme_tgz" "$client_motion_tgz" "$client_session_info_tgz" "$musepi_type_tgz" "$collab_proto_tgz" "$sdk_tgz" "$tool_select_tgz" "$sandbox_tgz" "$sandbox_local_tgz" "$sandbox_policy_tgz" "$sandbox_windows_acl_tgz" "$win32_process_tgz"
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
