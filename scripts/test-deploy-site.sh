#!/usr/bin/env bash
set -euo pipefail

# Self-test for scripts/deploy-site.sh (syntax, key guard, releases.json & latest.json generation)

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT_DIR"

echo "==> [1/5] Checking bash syntax..."
bash -n scripts/deploy-site.sh

VERSION="$(python3 -c 'import json; print(json.load(open("src-tauri/tauri.conf.json", encoding="utf-8"))["version"])')"
PRODUCT_NAME="$(python3 -c 'import json; print(json.load(open("src-tauri/tauri.conf.json", encoding="utf-8"))["productName"])')"

TMP_ROOT="$(mktemp -d)"
trap 'rm -rf "$TMP_ROOT"' EXIT

MOCK_TARGET="$TMP_ROOT/target"
MOCK_STAGE="$TMP_ROOT/stage"
MOCK_WEBSITE="$TMP_ROOT/website"
mkdir -p "$MOCK_WEBSITE"
cp website/index.html website/styles.css website/app.js website/icon.png \
  website/app-preview.png website/wechat-qr.jpg website/official-account-qr.jpg "$MOCK_WEBSITE/"

create_mock_required_artifacts() {
  local base="$1"
  mkdir -p \
    "$base/aarch64-apple-darwin/release/bundle/dmg" \
    "$base/aarch64-apple-darwin/release/bundle/macos" \
    "$base/x86_64-pc-windows-msvc/release/bundle/nsis" \
    "$base/aarch64-pc-windows-msvc/release/bundle/nsis"

  printf 'mock-mac-arm-dmg' > "$base/aarch64-apple-darwin/release/bundle/dmg/${PRODUCT_NAME}_${VERSION}_aarch64.dmg"
  printf 'mock-mac-arm-tar' > "$base/aarch64-apple-darwin/release/bundle/macos/${PRODUCT_NAME}.app.tar.gz"
  printf 'dW50cnVzdGVkIGNvbW1lbnQ6IG1vY2stZGFyd2luLWFhcmNoNjQtc2lnCg==' > "$base/aarch64-apple-darwin/release/bundle/macos/${PRODUCT_NAME}.app.tar.gz.sig"

  printf 'mock-win-x64-exe' > "$base/x86_64-pc-windows-msvc/release/bundle/nsis/${PRODUCT_NAME}_${VERSION}_x64-setup.exe"
  printf 'dW50cnVzdGVkIGNvbW1lbnQ6IG1vY2std2luLXg2NC1zaWcK' > "$base/x86_64-pc-windows-msvc/release/bundle/nsis/${PRODUCT_NAME}_${VERSION}_x64-setup.exe.sig"

  printf 'mock-win-arm-exe' > "$base/aarch64-pc-windows-msvc/release/bundle/nsis/${PRODUCT_NAME}_${VERSION}_arm64-setup.exe"
  printf 'dW50cnVzdGVkIGNvbW1lbnQ6IG1vY2std2luLWFybTY0LXNpZwo=' > "$base/aarch64-pc-windows-msvc/release/bundle/nsis/${PRODUCT_NAME}_${VERSION}_arm64-setup.exe.sig"
}

echo "==> [2/5] Testing --build-all fails clearly when signing key is missing..."
if env -u TAURI_SIGNING_PRIVATE_KEY UPDATER_KEY_FILE="$TMP_ROOT/nonexistent.key" \
  ./scripts/deploy-site.sh --build-all --dry-run >"$TMP_ROOT/key_err.log" 2>&1; then
  echo "FAIL: expected --build-all without signing key to fail" >&2
  exit 1
fi
grep -q "Missing Tauri updater Ed25519 signing private key" "$TMP_ROOT/key_err.log"
echo "    OK: missing signing key rejected cleanly."

echo "==> [3/5] Testing --dry-run with required artifacts (no Intel)..."
create_mock_required_artifacts "$MOCK_TARGET"

DEPLOY_TARGET_DIR="$MOCK_TARGET" \
DEPLOY_STAGE_DIR="$MOCK_STAGE" \
DEPLOY_WEBSITE_DIR="$MOCK_WEBSITE" \
OSS_BASE_URL="https://oss.example.com/pkg/" \
RELEASE_NOTES="测试发布说明 v${VERSION}" \
  ./scripts/deploy-site.sh --dry-run >/dev/null

python3 - "$VERSION" "$MOCK_STAGE" "$MOCK_WEBSITE" <<'PY'
import json, os, re, sys

version, stage_dir, website_dir = sys.argv[1:4]

for d in (stage_dir, website_dir):
    assert os.path.isfile(os.path.join(d, "releases.json")), f"missing releases.json in {d}"
    assert os.path.isfile(os.path.join(d, "latest.json")), f"missing latest.json in {d}"

with open(os.path.join(stage_dir, "releases.json"), encoding="utf-8") as f:
    rel = json.load(f)
assert rel["version"] == version
assert len(rel["artifacts"]) == 4
by_id = {a["id"]: a for a in rel["artifacts"]}
assert by_id["macos-intel"]["url"] is None
for k in ("macos-arm64", "windows-x64", "windows-arm64"):
    assert by_id[k]["url"] == f"https://oss.example.com/pkg/{by_id[k]['filename']}", f"bad url for {k}"
    assert by_id[k]["sizeBytes"] > 0
    assert len(by_id[k]["sha256"]) == 64

with open(os.path.join(stage_dir, "latest.json"), encoding="utf-8") as f:
    latest = json.load(f)
assert latest["version"] == version
assert latest["notes"] == f"测试发布说明 v{version}"
assert re.match(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$", latest["pub_date"])
platforms = latest["platforms"]
assert set(platforms.keys()) == {"darwin-aarch64", "windows-x86_64", "windows-aarch64"}
for key, entry in platforms.items():
    assert entry["signature"].strip() != "", f"empty signature for {key}"
    assert entry["url"].startswith("https://oss.example.com/pkg/"), f"bad url for {key}"
    fname = entry["url"].rsplit("/", 1)[-1]
    assert os.path.isfile(os.path.join(stage_dir, "downloads", f"v{version}", fname)), f"missing staged file {fname}"

print("    OK: releases.json and latest.json validated (3 platforms).")
PY

echo "==> [4/5] Testing --dry-run with optional macOS Intel artifacts included..."
mkdir -p \
  "$MOCK_TARGET/x86_64-apple-darwin/release/bundle/dmg" \
  "$MOCK_TARGET/x86_64-apple-darwin/release/bundle/macos"
printf 'mock-mac-x64-dmg' > "$MOCK_TARGET/x86_64-apple-darwin/release/bundle/dmg/${PRODUCT_NAME}_${VERSION}_x64.dmg"
printf 'mock-mac-x64-tar' > "$MOCK_TARGET/x86_64-apple-darwin/release/bundle/macos/${PRODUCT_NAME}.app.tar.gz"
printf 'dW50cnVzdGVkIGNvbW1lbnQ6IG1vY2stZGFyd2luLXg4Nl82NC1zaWcK' > "$MOCK_TARGET/x86_64-apple-darwin/release/bundle/macos/${PRODUCT_NAME}.app.tar.gz.sig"

DEPLOY_TARGET_DIR="$MOCK_TARGET" \
DEPLOY_STAGE_DIR="$MOCK_STAGE" \
DEPLOY_WEBSITE_DIR="$MOCK_WEBSITE" \
  ./scripts/deploy-site.sh --dry-run >/dev/null

python3 - "$MOCK_STAGE" <<'PY'
import json, os, sys
stage_dir = sys.argv[1]
with open(os.path.join(stage_dir, "latest.json"), encoding="utf-8") as f:
    latest = json.load(f)
assert set(latest["platforms"].keys()) == {"darwin-aarch64", "darwin-x86_64", "windows-x86_64", "windows-aarch64"}
print("    OK: optional darwin-x86_64 included when present.")
PY

echo "==> [5/5] Testing missing/empty .sig file fails clearly without overwriting manifests..."
cp "$MOCK_WEBSITE/releases.json" "$TMP_ROOT/releases.prev.json"
cp "$MOCK_WEBSITE/latest.json" "$TMP_ROOT/latest.prev.json"
: > "$MOCK_TARGET/x86_64-pc-windows-msvc/release/bundle/nsis/${PRODUCT_NAME}_${VERSION}_x64-setup.exe.sig"
if DEPLOY_TARGET_DIR="$MOCK_TARGET" \
   DEPLOY_STAGE_DIR="$MOCK_STAGE" \
   DEPLOY_WEBSITE_DIR="$MOCK_WEBSITE" \
   ./scripts/deploy-site.sh --dry-run >"$TMP_ROOT/sig_err.log" 2>&1; then
  echo "FAIL: expected empty .sig to fail" >&2
  exit 1
fi
grep -q "updater-sig-empty:windows-x86_64" "$TMP_ROOT/sig_err.log"
cmp -s "$TMP_ROOT/releases.prev.json" "$MOCK_WEBSITE/releases.json"
cmp -s "$TMP_ROOT/latest.prev.json" "$MOCK_WEBSITE/latest.json"
echo "    OK: empty .sig rejected cleanly and existing manifests preserved."

echo "==> All deploy-site.sh self-tests passed!"
