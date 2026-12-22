#!/usr/bin/env bash
# Verifies the bundled native assets against their expected SHA-256 hashes.
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

check_asset() {
    local relative_path="$1"
    local expected_sha="$2"
    local file="$ROOT_DIR/$relative_path"

    if [[ ! -f "$file" ]]; then
        echo "MISSING: $relative_path" >&2
        return 1
    fi

    local actual_sha size
    actual_sha="$(sha256sum "$file" | awk '{print $1}')"
    size="$(stat -c '%s' "$file")"

    if [[ "$actual_sha" != "$expected_sha" ]]; then
        echo "FAIL: $relative_path" >&2
        echo "  expected: $expected_sha" >&2
        echo "  actual:   $actual_sha" >&2
        return 1
    fi

    echo "OK: $relative_path ($size bytes, sha256 $actual_sha)"
}

check_asset \
    "android/app/src/main/assets/native/yunet_2023mar.onnx" \
    "8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4"

check_asset \
    "android/app/src/main/assets/public/models/antispoof/AntiSpoofing_bin_1.5_128.onnx" \
    "a6c0553fab996a56962baeb0a49013a03c32b866999f6aea76936b6833929bda"
