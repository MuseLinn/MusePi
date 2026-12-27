#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
# Reproducible build recipe for MusePi's HarmonyOS ARM64 User-Mode Linux 6.18 engine
# (uml-ohos 87e6d92a / Kernarium 1.3 cd78628b / Alpine 3.24.4 aarch64).
# Run inside Ubuntu Linux (x86_64 or arm64) with OHOS 6.0 NDK installed.
set -euo pipefail

OHOS_NDK="${OHOS_NDK:-/opt/ohos-ndk}"
WORK_ROOT="${WORK_ROOT:-/tmp/musepi-uml-build}"
REPO_HARMONY="$(cd "$(dirname "$0")/.." && pwd -P)"
PIN_UML_OHOS="87e6d92a1c86b14208e7fb052dd8a91b6231f87f"

mkdir -p "$WORK_ROOT"
if [[ ! -d "$WORK_ROOT/HiSH/.git" ]]; then
  git clone --depth=1 https://github.com/harmoninux/HiSH.git "$WORK_ROOT/HiSH"
fi
if [[ ! -d "$WORK_ROOT/uml-ohos/.git" ]]; then
  git clone --filter=blob:none https://atomgit.com/realhackeris/uml-ohos.git "$WORK_ROOT/uml-ohos"
fi
git -C "$WORK_ROOT/uml-ohos" checkout --detach "$PIN_UML_OHOS"

# Provide OHOS NDK empty .a stubs for x86_64 host clang linking vmlinux.
WRAP_NDK="$WORK_ROOT/ohos-ndk-wrap"
rm -rf "$WRAP_NDK" && mkdir -p "$WRAP_NDK/llvm/bin"
for e in "$OHOS_NDK"/*; do [[ "$(basename "$e")" == "llvm" ]] || ln -s "$e" "$WRAP_NDK/"; done
for e in "$OHOS_NDK/llvm"/*; do [[ "$(basename "$e")" == "bin" ]] || ln -s "$e" "$WRAP_NDK/llvm/"; done
for e in "$OHOS_NDK/llvm/bin"/*; do [[ "$(basename "$e")" == "clang" ]] || ln -s "$e" "$WRAP_NDK/llvm/bin/"; done
cat > "$WRAP_NDK/llvm/bin/clang" << EOF
#!/usr/bin/env bash
extra=()
for a in "\$@"; do
  if [[ "\$a" == "--target=aarch64-unknown-linux-gnu" ]]; then
    extra=(-L$OHOS_NDK/sysroot/usr/lib/aarch64-linux-ohos)
    break
  fi
done
exec "$OHOS_NDK/llvm/bin/clang" "\${extra[@]}" "\$@"
EOF
chmod +x "$WRAP_NDK/llvm/bin/clang"

export ALPINE_URL="${ALPINE_URL:-https://mirrors.aliyun.com/alpine/v3.24/releases/aarch64/alpine-minirootfs-3.24.4-aarch64.tar.gz}"
export ALPINE_PACKAGES_URL="${ALPINE_PACKAGES_URL:-https://mirrors.aliyun.com/alpine/v3.24/main/aarch64}"
export BUSYBOX_URL="${BUSYBOX_URL:-https://mirrors.aliyun.com/debian/pool/main/b/busybox/busybox-static_1.37.0-6+b9_arm64.deb}"

OHOS_NDK="$WRAP_NDK" UML_OHOS_WS="$WORK_ROOT/uml-ohos" bash "$WORK_ROOT/HiSH/deps/uml/build.sh" --no-hap

OUT="$WORK_ROOT/uml-ohos/.build/hish"
mkdir -p "$REPO_HARMONY/entry/libs/arm64-v8a" "$REPO_HARMONY/entry/src/main/resources/rawfile/vm"
cp -f "$OUT/kernel/vmlinux" "$REPO_HARMONY/entry/libs/arm64-v8a/libuml_kernel_image.so"
cp -f "$OUT/worker-jit/libuml_shell_worker.so" "$REPO_HARMONY/entry/libs/arm64-v8a/libuml_shell_worker.so"
cp -f "$OHOS_NDK/llvm/lib/aarch64-linux-ohos/libc++_shared.so" "$REPO_HARMONY/entry/libs/arm64-v8a/libc++_shared.so"
cp -f "$OUT/disk/alpine/hish-alpine.extents.gz" "$REPO_HARMONY/entry/src/main/resources/rawfile/vm/musepi-alpine-arm64.extents.gz"
(cd "$REPO_HARMONY" && sha256sum -c scripts/uml-artifacts.sha256)
