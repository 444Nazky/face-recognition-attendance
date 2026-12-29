#!/usr/bin/env bash
# Cross-compile libabsensi_pad.so for Android arm64-v8a (aarch64-linux-android).
# Requires: Rust toolchain with the aarch64-linux-android target and the Android NDK.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/../.." && pwd)"
TARGET="aarch64-linux-android"
API_LEVEL="${ANDROID_API_LEVEL:-26}"

NDK="${ANDROID_NDK_HOME:-${ANDROID_NDK_ROOT:-}}"
if [[ -z "${NDK}" ]]; then
  for candidate in \
    "${HOME}/android-sdk/ndk/27.1.12297006" \
    "${HOME}/Android/Sdk/ndk/27.1.12297006" \
    "${ANDROID_HOME:-}/ndk/27.1.12297006" \
    "${ANDROID_SDK_ROOT:-}/ndk/27.1.12297006"; do
    if [[ -n "${candidate}" && -d "${candidate}" ]]; then
      NDK="${candidate}"
      break
    fi
  done
fi
if [[ -z "${NDK}" ]]; then
  NDK="$(ls -d "${HOME}"/android-sdk/ndk/* 2>/dev/null | sort -V | tail -n 1 || true)"
fi
if [[ -z "${NDK}" || ! -d "${NDK}" ]]; then
  echo "error: Android NDK not found; set ANDROID_NDK_HOME" >&2
  exit 1
fi

TOOLCHAIN="${NDK}/toolchains/llvm/prebuilt/linux-x86_64/bin"
CLANG="${TOOLCHAIN}/aarch64-linux-android${API_LEVEL}-clang"
AR="${TOOLCHAIN}/llvm-ar"
if [[ ! -x "${CLANG}" ]]; then
  echo "error: clang not found at ${CLANG}" >&2
  exit 1
fi
if [[ ! -x "${AR}" ]]; then
  echo "error: llvm-ar not found at ${AR}" >&2
  exit 1
fi

export CARGO_TARGET_AARCH64_LINUX_ANDROID_LINKER="${CLANG}"
export CC_aarch64_linux_android="${CLANG}"
export CXX_aarch64_linux_android="${TOOLCHAIN}/aarch64-linux-android${API_LEVEL}-clang++"
export AR_aarch64_linux_android="${AR}"
export RANLIB_aarch64_linux_android="${TOOLCHAIN}/llvm-ranlib"

CARGO_BIN="${CARGO:-cargo}"
TARGET_DIR="${CARGO_TARGET_DIR:-${SCRIPT_DIR}/target}"

"${CARGO_BIN}" build \
  --release \
  --manifest-path "${SCRIPT_DIR}/Cargo.toml" \
  --target "${TARGET}" \
  --target-dir "${TARGET_DIR}"

BUILT_SO="${TARGET_DIR}/${TARGET}/release/libabsensi_pad.so"
if [[ ! -f "${BUILT_SO}" ]]; then
  echo "error: expected build output missing: ${BUILT_SO}" >&2
  exit 1
fi

OUT_DIR="${REPO_ROOT}/android/app/src/main/jniLibs/arm64-v8a"
mkdir -p "${OUT_DIR}"
cp "${BUILT_SO}" "${OUT_DIR}/libabsensi_pad.so"

echo "Built ${OUT_DIR}/libabsensi_pad.so"
file "${OUT_DIR}/libabsensi_pad.so"
ls -lh "${OUT_DIR}/libabsensi_pad.so"
