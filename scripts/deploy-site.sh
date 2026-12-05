#!/usr/bin/env bash
set -euo pipefail

# 悟鸣文档脱敏专家：多端构建 + 官网清单生成 + 阿里云 ECS 部署脚本
# 用法：
#   ./scripts/deploy-site.sh --build-all   # 先构建所有可用端（macOS M / Intel(若支持) + Windows x64 / ARM64），再部署官网
#   ./scripts/deploy-site.sh               # 使用当前已构建产物生成 releases.json 并部署到阿里云 ECS
#   ./scripts/deploy-site.sh --dry-run     # 仅本地生成 website/releases.json 与 .deploy-stage，不上传

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT_DIR"

REMOTE_HOST="${DEPLOY_HOST:-root@118.31.4.112}"
SSH_KEY="${DEPLOY_SSH_KEY:-$HOME/.ssh/aliyun_ecs_hangzhou_ed25519}"
REMOTE_DIR="${DEPLOY_DIR:-/var/www/wuming-redaction}"
SITE_PORT="${SITE_PORT:-8789}"
SSH_OPTS=(-i "$SSH_KEY" -o BatchMode=yes -o StrictHostKeyChecking=accept-new)

BUILD_ALL=0
DRY_RUN=0
for arg in "$@"; do
  case "$arg" in
    --build-all) BUILD_ALL=1 ;;
    --dry-run) DRY_RUN=1 ;;
    *) echo "Unknown argument: $arg" >&2; exit 1 ;;
  esac
done

VERSION="$(python3 -c 'import json; print(json.load(open("src-tauri/tauri.conf.json"))["version"])')"
PRODUCT_NAME="$(python3 -c 'import json; print(json.load(open("src-tauri/tauri.conf.json"))["productName"])')"
RELEASED_AT="$(date +%Y-%m-%d)"

echo "==> Product: $PRODUCT_NAME | Version: v$VERSION | Date: $RELEASED_AT"

if [[ "$BUILD_ALL" -eq 1 ]]; then
  echo "==> [1/4] Building macOS Apple Silicon (aarch64-apple-darwin) DMG..."
  env -u http_proxy -u https_proxy -u HTTP_PROXY -u HTTPS_PROXY -u all_proxy -u ALL_PROXY \
    pnpm tauri build --target aarch64-apple-darwin --bundles dmg

  echo "==> [2/4] Building macOS Intel (x86_64-apple-darwin) DMG (optional if ort-sys lacks x86_64)..."
  env -u http_proxy -u https_proxy -u HTTP_PROXY -u HTTPS_PROXY -u all_proxy -u ALL_PROXY \
    pnpm tauri build --target x86_64-apple-darwin --bundles dmg || \
    echo "WARN: macOS Intel build skipped (ort-sys upstream has no x86_64-apple-darwin prebuilt)."

  echo "==> [3/4] Building Windows x64 (x86_64-pc-windows-msvc) NSIS..."
  env -u http_proxy -u https_proxy -u HTTP_PROXY -u HTTPS_PROXY -u all_proxy -u ALL_PROXY \
    PATH="/opt/homebrew/opt/llvm/bin:/opt/homebrew/opt/lld/bin:$HOME/.cargo/bin:$PATH" \
    XWIN_ARCH="x86_64,aarch64" \
    pnpm tauri build --runner cargo-xwin --target x86_64-pc-windows-msvc --bundles nsis

  echo "==> [4/4] Building Windows ARM64 (aarch64-pc-windows-msvc) NSIS..."
  env -u http_proxy -u https_proxy -u HTTP_PROXY -u HTTPS_PROXY -u all_proxy -u ALL_PROXY \
    PATH="/opt/homebrew/opt/llvm/bin:/opt/homebrew/opt/lld/bin:$HOME/.cargo/bin:$PATH" \
    XWIN_ARCH="x86_64,aarch64" \
    pnpm tauri build --runner cargo-xwin --target aarch64-pc-windows-msvc --bundles nsis
fi

MAC_ARM_SRC="src-tauri/target/aarch64-apple-darwin/release/bundle/dmg/${PRODUCT_NAME}_${VERSION}_aarch64.dmg"
MAC_X64_SRC="src-tauri/target/x86_64-apple-darwin/release/bundle/dmg/${PRODUCT_NAME}_${VERSION}_x64.dmg"
WIN_X64_SRC="src-tauri/target/x86_64-pc-windows-msvc/release/bundle/nsis/${PRODUCT_NAME}_${VERSION}_x64-setup.exe"
WIN_ARM_SRC="src-tauri/target/aarch64-pc-windows-msvc/release/bundle/nsis/${PRODUCT_NAME}_${VERSION}_arm64-setup.exe"

STAGE_DIR="$ROOT_DIR/.deploy-stage"
rm -rf "$STAGE_DIR"
mkdir -p "$STAGE_DIR/downloads/v${VERSION}"

cp website/index.html website/styles.css website/app.js website/icon.png "$STAGE_DIR/"

python3 - "$VERSION" "$RELEASED_AT" "$STAGE_DIR" \
  "$MAC_ARM_SRC" "$MAC_X64_SRC" "$WIN_X64_SRC" "$WIN_ARM_SRC" <<'PY'
import hashlib, json, os, shutil, sys

version, released_at, stage_dir, mac_arm, mac_x64, win_x64, win_arm = sys.argv[1:8]

specs = [
    ("macos-arm64", "macOS (Apple Silicon)", "适用于 M1 / M2 / M3 / M4 芯片 Mac", "DMG", f"wuming-redaction_{version}_macos-arm64.dmg", mac_arm, True),
    ("macos-intel", "macOS (Intel 芯片)", "适用于 Intel 处理器 Mac", "DMG", f"wuming-redaction_{version}_macos-x64.dmg", mac_x64, False),
    ("windows-x64", "Windows 64 位 (x64)", "适用于主流 Intel / AMD 处理器 PC", "EXE 安装包", f"wuming-redaction_{version}_windows-x64-setup.exe", win_x64, True),
    ("windows-arm64", "Windows ARM64", "适用于高通 Snapdragon X / ARM 设备", "EXE 安装包", f"wuming-redaction_{version}_windows-arm64-setup.exe", win_arm, True),
]

artifacts = []
missing_required = []
for art_id, label, subtitle, fmt, ascii_name, src, required in specs:
    if not os.path.isfile(src):
        if required:
            missing_required.append((art_id, src))
        else:
            print(f"INFO: optional artifact not present, marking unavailable: {art_id}")
        artifacts.append({
            "id": art_id, "label": label, "subtitle": subtitle, "format": fmt,
            "filename": ascii_name, "url": None, "sizeBytes": 0, "sizeText": "--", "sha256": None,
        })
        continue
    dst = os.path.join(stage_dir, "downloads", f"v{version}", ascii_name)
    shutil.copy2(src, dst)
    size = os.path.getsize(dst)
    h = hashlib.sha256()
    with open(dst, "rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    artifacts.append({
        "id": art_id,
        "label": label,
        "subtitle": subtitle,
        "format": fmt,
        "filename": ascii_name,
        "url": f"./downloads/v{version}/{ascii_name}",
        "sizeBytes": size,
        "sizeText": f"{size / (1024 * 1024):.2f} MB",
        "sha256": h.hexdigest(),
    })

manifest = {
    "version": version,
    "releasedAt": released_at,
    "artifacts": artifacts,
}

for target in (os.path.join(stage_dir, "releases.json"), os.path.join("website", "releases.json")):
    with open(target, "w", encoding="utf-8") as f:
        json.dump(manifest, f, ensure_ascii=False, indent=2)
        f.write("\n")

if missing_required:
    print("ERROR: missing required build artifacts:", missing_required, file=sys.stderr)
    sys.exit(2)
print("Generated releases.json successfully.")
PY

if [[ "$DRY_RUN" -eq 1 ]]; then
  echo "==> Dry run complete. Staged files in $STAGE_DIR"
  exit 0
fi

echo "==> Syncing site & installers to ${REMOTE_HOST}:${REMOTE_DIR} ..."
ssh "${SSH_OPTS[@]}" "$REMOTE_HOST" "mkdir -p '$REMOTE_DIR'"
rsync -avz --delete -e "ssh -i $SSH_KEY -o BatchMode=yes -o StrictHostKeyChecking=accept-new" \
  "$STAGE_DIR/" "${REMOTE_HOST}:${REMOTE_DIR}/"

PUBLIC_IP="${REMOTE_HOST#*@}"
echo "==> Verifying HTTP response at http://${PUBLIC_IP}:${SITE_PORT}/ ..."
curl -fsS -I "http://${PUBLIC_IP}:${SITE_PORT}/" | head -n 5
curl -fsS "http://${PUBLIC_IP}:${SITE_PORT}/releases.json" | head -n 15
echo "==> Deployed v${VERSION} to http://${PUBLIC_IP}:${SITE_PORT}/"
