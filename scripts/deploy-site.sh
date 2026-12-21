#!/usr/bin/env bash
set -euo pipefail

# 悟鸣文档脱敏专家：多端构建 + Ed25519 签名 + 官网/更新清单生成 + 下载统计服务 + 腾讯云轻量部署脚本
# 用法：
#   ./scripts/deploy-site.sh --build-all   # 先构建并签名所有可用端（macOS M / Intel(若支持) + Windows x64 / ARM64），再部署官网
#   ./scripts/deploy-site.sh               # 使用当前已构建产物生成 releases.json 与 latest.json 并部署到腾讯云轻量
#   ./scripts/deploy-site.sh --dry-run     # 仅本地生成 website/releases.json、website/latest.json 与 .deploy-stage，不上传
#   ./scripts/deploy-site.sh --site-only   # 不重新生成清单、不上传安装包：只同步官网静态文件（沿用仓库内 releases.json / latest.json）与下载统计服务
#
# 旧版本安装包会保留在服务器 downloads/ 下（不随 --delete 删除），管理端可查看与替换各版本链接。
# 首次部署时若设置 WR_ADMIN_INITIAL_PASSWORD，会用它初始化管理端密码（已设置过则跳过）。
#
# 可选环境变量：
#   TAURI_SIGNING_PRIVATE_KEY          Ed25519 私钥内容（优先于 UPDATER_KEY_FILE）
#   TAURI_SIGNING_PRIVATE_KEY_PASSWORD Ed25519 私钥密码（默认空字符串）
#   UPDATER_KEY_FILE                   本机私钥文件路径（默认 ~/.wuming-redaction/updater.key）
#   RELEASE_NOTES                      写入 latest.json 的更新日志说明
#   SITE_BASE_URL                      官网与更新清单的基础 URL（默认 https://redaction.wumingai.xyz）
#   OSS_BASE_URL                       安装包与更新包的 OSS 公开地址前缀（需与本机 PicGo 配置的 bucket / path 一致）
#   DEPLOY_TARGET_DIR                  Cargo 构建产物目录（默认 src-tauri/target）
#   DEPLOY_STAGE_DIR                   本地暂存目录（默认 .deploy-stage）
#   DEPLOY_WEBSITE_DIR                 静态官网目录（默认 website）

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT_DIR"

# makensis 在无 UTF-8 locale 的环境（如后台任务）下处理中文产品名会以 std::bad_alloc 崩溃
export LC_ALL="${LC_ALL:-en_US.UTF-8}"

REMOTE_HOST="${DEPLOY_HOST:-root@43.156.59.156}"
SSH_KEY="${DEPLOY_SSH_KEY:-$HOME/.ssh/id_ed25519}"
REMOTE_DIR="${DEPLOY_DIR:-/var/www/wuming-redaction}"
SITE_PORT="${SITE_PORT:-8789}"
PUBLIC_IP="${REMOTE_HOST#*@}"
SITE_BASE_URL="${SITE_BASE_URL:-https://redaction.wumingai.xyz}"
SITE_BASE_URL="${SITE_BASE_URL%/}"
OSS_BASE_URL="${OSS_BASE_URL:-https://mingmingruyue-hz.oss-cn-hangzhou.aliyuncs.com/2025}"
OSS_BASE_URL="${OSS_BASE_URL%/}"
UPDATER_KEY_FILE="${UPDATER_KEY_FILE:-$HOME/.wuming-redaction/updater.key}"
TARGET_DIR="${DEPLOY_TARGET_DIR:-$ROOT_DIR/src-tauri/target}"
STAGE_DIR="${DEPLOY_STAGE_DIR:-$ROOT_DIR/.deploy-stage}"
WEBSITE_DIR="${DEPLOY_WEBSITE_DIR:-$ROOT_DIR/website}"
SSH_OPTS=(-i "$SSH_KEY" -o BatchMode=yes -o IdentitiesOnly=yes -o ConnectTimeout=30 -o StrictHostKeyChecking=accept-new)
printf -v RSYNC_SSH 'ssh -i %q -o BatchMode=yes -o IdentitiesOnly=yes -o ConnectTimeout=30 -o StrictHostKeyChecking=accept-new' "$SSH_KEY"
STATS_SRC_DIR="$ROOT_DIR/site-server"
STATS_REMOTE_DIR="/opt/wuming-redaction-stats"
STATS_DATA_DIR="/var/lib/wuming-redaction"
IP2REGION_URL="${IP2REGION_URL:-https://raw.githubusercontent.com/lionsoul2014/ip2region/master/data/ip2region_v4.xdb}"

BUILD_ALL=0
DRY_RUN=0
SITE_ONLY=0
for arg in "$@"; do
  case "$arg" in
    --build-all) BUILD_ALL=1 ;;
    --dry-run) DRY_RUN=1 ;;
    --site-only) SITE_ONLY=1 ;;
    *) echo "Unknown argument: $arg" >&2; exit 1 ;;
  esac
done

VERSION="$(python3 -c 'import json; print(json.load(open("src-tauri/tauri.conf.json", encoding="utf-8"))["version"])')"
PRODUCT_NAME="$(python3 -c 'import json; print(json.load(open("src-tauri/tauri.conf.json", encoding="utf-8"))["productName"])')"
RELEASED_AT="$(date +%Y-%m-%d)"
PUB_DATE="${RELEASE_PUB_DATE:-$(date -u +%Y-%m-%dT%H:%M:%SZ)}"
RELEASE_NOTES="${RELEASE_NOTES:-悟鸣文档脱敏专家 v${VERSION} 发布，包含功能更新与体验优化。}"

echo "==> Product: $PRODUCT_NAME | Version: v$VERSION | Date: $RELEASED_AT | PubDate: $PUB_DATE"

oss_sha256() {
  # 输出 OSS 上同名文件的 SHA-256；文件不存在时输出空
  local tmp sha=""
  tmp="$(mktemp)"
  if curl --noproxy '*' -fsS --max-time 300 -o "$tmp" "$1" 2>/dev/null; then
    sha="$(shasum -a 256 "$tmp" | cut -d' ' -f1)"
  fi
  rm -f "$tmp"
  printf '%s' "$sha"
}

upload_packages_to_oss() {
  # 先传 OSS 并校验内容，再发布清单，避免官网与客户端拿到不可用的链接
  command -v picgo >/dev/null || { echo "ERROR: picgo CLI not found; cannot upload packages to OSS." >&2; exit 1; }
  local file url want
  for file in "$STAGE_DIR/downloads/v${VERSION}"/*; do
    url="${OSS_BASE_URL}/$(basename "$file")"
    want="$(shasum -a 256 "$file" | cut -d' ' -f1)"
    if [[ "$(oss_sha256 "$url")" == "$want" ]]; then
      echo "  -> already on OSS: $url"
      continue
    fi
    picgo upload "$file"
    if [[ "$(oss_sha256 "$url")" != "$want" ]]; then
      echo "ERROR: OSS package missing or SHA-256 mismatch after upload: $url" >&2
      exit 1
    fi
    echo "  -> uploaded: $url"
  done
}

deploy_stats_service() {
  echo "==> Syncing Nginx config (connected to wuming-admin 127.0.0.1:18800) to ${REMOTE_HOST} ..."
  rsync -az -e "$RSYNC_SSH" "$STATS_SRC_DIR/nginx/wuming-redaction.conf" "${REMOTE_HOST}:/etc/nginx/conf.d/wuming-redaction.conf.new"

  ssh "${SSH_OPTS[@]}" "$REMOTE_HOST" "bash -s" <<'REMOTE'
set -euo pipefail
conf=/etc/nginx/conf.d/wuming-redaction.conf
[[ -f "$conf" ]] && cp -f "$conf" "$conf.bak"
mv -f "$conf.new" "$conf"
if ! nginx -t 2>&1; then
  echo "  ERROR: nginx -t failed, restoring previous config" >&2
  [[ -f "$conf.bak" ]] && mv -f "$conf.bak" "$conf"
  exit 1
fi
systemctl is-active --quiet wuming-admin || { echo "  ERROR: wuming-admin service is not active" >&2; exit 1; }
systemctl reload nginx
REMOTE
}

verify_stats_service() {
  echo "==> Verifying stats service & admin ..."
  curl -fsS "${SITE_BASE_URL}/api/health"; echo
  curl -fsS -o /dev/null -w "  -> /admin/ HTTP %{http_code}\n" "${SITE_BASE_URL}/admin/"
  local rel_json first_url
  rel_json="$(curl -fsS "${SITE_BASE_URL}/api/releases")"
  printf '%s' "$rel_json" | head -c 300; echo
  first_url="$(printf '%s' "$rel_json" | python3 -c 'import json,sys; d=json.load(sys.stdin); print(next(a["url"] for a in d["artifacts"] if a["url"]))')"
  # 用 HEAD 校验跳转，HEAD 请求不计入下载量
  curl -sS -I -o /dev/null -w "  -> HEAD ${first_url} => %{http_code} -> %{redirect_url}\n" "${SITE_BASE_URL}${first_url}"
  # 官网按钮与更新清单必须直接指向 OSS（在 Python 内拉取，避免超长 HTML 超过 MAX_ARG_STRLEN）
  python3 - "$SITE_BASE_URL" "$OSS_BASE_URL" <<'PY'
import json, sys, urllib.request
base, oss = sys.argv[1:3]
def fetch(path):
    with urllib.request.urlopen(base + path, timeout=20) as r:
        return r.read().decode("utf-8")
releases = json.loads(fetch("/api/releases"))
latest = json.loads(fetch("/latest.json"))
page = fetch("/releases/")
urls = [a.get("directUrl") for a in releases["artifacts"] if a["url"]]
urls += [p["url"] for p in latest["platforms"].values()]
bad = [u for u in urls if not (u or "").startswith(oss + "/")]
if 'href="/d/' in page:
    bad.append("/releases/ page still links to /d/")
if bad:
    sys.exit(f"ERROR: download links not on OSS: {bad}")
print(f"  -> {len(urls)} download/updater links all on OSS")
PY
}

if [[ "$SITE_ONLY" -eq 1 ]]; then
  python3 "$ROOT_DIR/scripts/sync-site-version.py" "$WEBSITE_DIR"
  rm -rf "$STAGE_DIR"
  mkdir -p "$STAGE_DIR"
  cp -R "$WEBSITE_DIR/." "$STAGE_DIR/"
  if [[ "$DRY_RUN" -eq 1 ]]; then
    echo "==> Dry run (--site-only) complete. Staged files in $STAGE_DIR"
    exit 0
  fi
  echo "==> Syncing static site (site-only) to ${REMOTE_HOST}:${REMOTE_DIR} ..."
  ssh "${SSH_OPTS[@]}" "$REMOTE_HOST" "mkdir -p '$REMOTE_DIR'"
  rsync -avz --delete --exclude '/downloads/' -e "$RSYNC_SSH" "$STAGE_DIR/" "${REMOTE_HOST}:${REMOTE_DIR}/"
  deploy_stats_service
  for p in "/" "/docs/" "/docs/features/" "/docs/privacy/" "/docs/faq/" "/releases/"; do
    hdr="$(curl -fsS -I "${SITE_BASE_URL}${p}")"
    printf '%s\n' "$hdr" | head -n 1
  done
  verify_stats_service
  echo "==> Site-only deploy finished: ${SITE_BASE_URL}/  (admin: ${SITE_BASE_URL}/admin/)"
  exit 0
fi

if [[ "$BUILD_ALL" -eq 1 ]]; then
  if [[ -z "${TAURI_SIGNING_PRIVATE_KEY:-}" ]]; then
    if [[ -f "$UPDATER_KEY_FILE" && -s "$UPDATER_KEY_FILE" ]]; then
      TAURI_SIGNING_PRIVATE_KEY="$(cat "$UPDATER_KEY_FILE")"
      export TAURI_SIGNING_PRIVATE_KEY
      echo "==> Loaded Ed25519 signing key from $UPDATER_KEY_FILE"
    else
      echo "ERROR: Missing Tauri updater Ed25519 signing private key." >&2
      echo "       Set TAURI_SIGNING_PRIVATE_KEY env var or place key at: $UPDATER_KEY_FILE" >&2
      echo "       (Override key path via UPDATER_KEY_FILE; NEVER commit private keys to Git.)" >&2
      exit 1
    fi
  else
    export TAURI_SIGNING_PRIVATE_KEY
    echo "==> Using Ed25519 signing key from TAURI_SIGNING_PRIVATE_KEY env var"
  fi
  export TAURI_SIGNING_PRIVATE_KEY_PASSWORD="${TAURI_SIGNING_PRIVATE_KEY_PASSWORD:-}"

  echo "==> [1/4] Building macOS Apple Silicon (aarch64-apple-darwin) DMG + signed updater app..."
  env -u http_proxy -u https_proxy -u HTTP_PROXY -u HTTPS_PROXY -u all_proxy -u ALL_PROXY \
    pnpm tauri build --target aarch64-apple-darwin --bundles dmg,app

  echo "==> [2/4] Building macOS Intel (x86_64-apple-darwin) DMG + signed updater app (optional if ort-sys lacks x86_64)..."
  env -u http_proxy -u https_proxy -u HTTP_PROXY -u HTTPS_PROXY -u all_proxy -u ALL_PROXY \
    pnpm tauri build --target x86_64-apple-darwin --bundles dmg,app || \
    echo "WARN: macOS Intel build skipped (ort-sys upstream has no x86_64-apple-darwin prebuilt)."

  echo "==> [3/4] Building Windows x64 (x86_64-pc-windows-msvc) signed NSIS (with bundled VC++ & DirectML runtime DLLs)..."
  python3 "$ROOT_DIR/scripts/prepare-win-runtime.py" --arch x64
  env -u http_proxy -u https_proxy -u HTTP_PROXY -u HTTPS_PROXY -u all_proxy -u ALL_PROXY \
    PATH="/opt/homebrew/opt/llvm/bin:/opt/homebrew/opt/lld/bin:$HOME/.cargo/bin:$PATH" \
    XWIN_ARCH="x86_64,aarch64" \
    pnpm tauri build --runner cargo-xwin --target x86_64-pc-windows-msvc --bundles nsis \
      --config "$ROOT_DIR/.win-runtime/tauri.x64.conf.json"

  echo "==> [4/4] Building Windows ARM64 (aarch64-pc-windows-msvc) signed NSIS (with bundled VC++ & DirectML runtime DLLs)..."
  python3 "$ROOT_DIR/scripts/prepare-win-runtime.py" --arch arm64
  env -u http_proxy -u https_proxy -u HTTP_PROXY -u HTTPS_PROXY -u all_proxy -u ALL_PROXY \
    PATH="/opt/homebrew/opt/llvm/bin:/opt/homebrew/opt/lld/bin:$HOME/.cargo/bin:$PATH" \
    XWIN_ARCH="x86_64,aarch64" \
    pnpm tauri build --runner cargo-xwin --target aarch64-pc-windows-msvc --bundles nsis \
      --config "$ROOT_DIR/.win-runtime/tauri.arm64.conf.json"
fi

MAC_ARM_DMG_SRC="${TARGET_DIR}/aarch64-apple-darwin/release/bundle/dmg/${PRODUCT_NAME}_${VERSION}_aarch64.dmg"
MAC_X64_DMG_SRC="${TARGET_DIR}/x86_64-apple-darwin/release/bundle/dmg/${PRODUCT_NAME}_${VERSION}_x64.dmg"
MAC_ARM_UPDATER_DIR="${TARGET_DIR}/aarch64-apple-darwin/release/bundle/macos"
MAC_X64_UPDATER_DIR="${TARGET_DIR}/x86_64-apple-darwin/release/bundle/macos"
WIN_X64_SRC="${TARGET_DIR}/x86_64-pc-windows-msvc/release/bundle/nsis/${PRODUCT_NAME}_${VERSION}_x64-setup.exe"
WIN_ARM_SRC="${TARGET_DIR}/aarch64-pc-windows-msvc/release/bundle/nsis/${PRODUCT_NAME}_${VERSION}_arm64-setup.exe"

rm -rf "$STAGE_DIR"
mkdir -p "$STAGE_DIR/downloads/v${VERSION}"

cp -R "$WEBSITE_DIR/." "$STAGE_DIR/"

python3 - "$VERSION" "$PRODUCT_NAME" "$RELEASED_AT" "$PUB_DATE" "$RELEASE_NOTES" \
  "$OSS_BASE_URL" "$STAGE_DIR" "$WEBSITE_DIR" \
  "$MAC_ARM_DMG_SRC" "$MAC_X64_DMG_SRC" \
  "$MAC_ARM_UPDATER_DIR" "$MAC_X64_UPDATER_DIR" \
  "$WIN_X64_SRC" "$WIN_ARM_SRC" <<'PY'
import glob
import hashlib
import json
import os
import shutil
import sys

(
    version,
    product_name,
    released_at,
    pub_date,
    release_notes,
    oss_base_url,
    stage_dir,
    website_dir,
    mac_arm_dmg,
    mac_x64_dmg,
    mac_arm_updater_dir,
    mac_x64_updater_dir,
    win_x64_exe,
    win_arm_exe,
) = sys.argv[1:15]

downloads_dir = os.path.join(stage_dir, "downloads", f"v{version}")
os.makedirs(downloads_dir, exist_ok=True)


def resolve_macos_updater_tarball(bundle_macos_dir: str) -> str:
    canonical = os.path.join(bundle_macos_dir, f"{product_name}.app.tar.gz")
    if os.path.isfile(canonical):
        return canonical
    matches = sorted(glob.glob(os.path.join(bundle_macos_dir, "*.app.tar.gz")))
    if len(matches) == 1:
        return matches[0]
    return canonical


def read_signature(artifact_path: str):
    sig_path = f"{artifact_path}.sig"
    if not os.path.isfile(sig_path):
        return None, sig_path
    with open(sig_path, "r", encoding="utf-8") as f:
        sig = f.read().strip()
    if not sig:
        return "", sig_path
    return sig, sig_path


# 1. Website download cards manifest (releases.json)
installer_specs = [
    ("macos-arm64", "macOS (Apple Silicon)", "适用于 M1 / M2 / M3 / M4 芯片 Mac", "DMG", f"wuming-redaction_{version}_macos-arm64.dmg", mac_arm_dmg, True),
    ("macos-intel", "macOS (Intel 芯片)", "适用于 Intel 处理器 Mac", "DMG", f"wuming-redaction_{version}_macos-x64.dmg", mac_x64_dmg, False),
    ("windows-x64", "Windows 64 位 (x64)", "适用于主流 Intel / AMD 处理器 PC", "EXE 安装包", f"wuming-redaction_{version}_windows-x64-setup.exe", win_x64_exe, True),
    ("windows-arm64", "Windows ARM64", "适用于高通 Snapdragon X / ARM 设备", "EXE 安装包", f"wuming-redaction_{version}_windows-arm64-setup.exe", win_arm_exe, True),
]

artifacts = []
missing_required = []
staged_files = {}

for art_id, label, subtitle, fmt, ascii_name, src, required in installer_specs:
    if not os.path.isfile(src):
        if required:
            missing_required.append((art_id, src))
        else:
            print(f"INFO: optional installer not present, marking unavailable: {art_id}")
        artifacts.append({
            "id": art_id,
            "label": label,
            "subtitle": subtitle,
            "format": fmt,
            "filename": ascii_name,
            "url": None,
            "sizeBytes": 0,
            "sizeText": "--",
            "sha256": None,
        })
        continue

    dst = os.path.join(downloads_dir, ascii_name)
    shutil.copy2(src, dst)
    staged_files[src] = dst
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
        "url": f"{oss_base_url}/{ascii_name}",
        "sizeBytes": size,
        "sizeText": f"{size / (1024 * 1024):.2f} MB",
        "sha256": h.hexdigest(),
    })

releases_manifest = {
    "version": version,
    "releasedAt": released_at,
    "artifacts": artifacts,
}

# 2. Tauri v2 updater manifest (latest.json)
mac_arm_tar = resolve_macos_updater_tarball(mac_arm_updater_dir)
mac_x64_tar = resolve_macos_updater_tarball(mac_x64_updater_dir)

updater_specs = [
    ("darwin-aarch64", f"wuming-redaction_{version}_macos-arm64.app.tar.gz", mac_arm_tar, True),
    ("darwin-x86_64", f"wuming-redaction_{version}_macos-x64.app.tar.gz", mac_x64_tar, False),
    ("windows-x86_64", f"wuming-redaction_{version}_windows-x64-setup.exe", win_x64_exe, True),
    ("windows-aarch64", f"wuming-redaction_{version}_windows-arm64-setup.exe", win_arm_exe, True),
]

platforms = {}
for target_key, ascii_name, src, required in updater_specs:
    if not os.path.isfile(src):
        if required:
            missing_required.append((f"updater:{target_key}", src))
        else:
            print(f"INFO: optional updater artifact not present, omitting from latest.json: {target_key}")
        continue

    sig, sig_path = read_signature(src)
    if sig is None:
        missing_required.append((f"updater-sig:{target_key}", sig_path))
        continue
    if sig == "":
        missing_required.append((f"updater-sig-empty:{target_key}", sig_path))
        continue

    dst = os.path.join(downloads_dir, ascii_name)
    if src not in staged_files:
        shutil.copy2(src, dst)
        staged_files[src] = dst

    platforms[target_key] = {
        "signature": sig,
        "url": f"{oss_base_url}/{ascii_name}",
    }

latest_manifest = {
    "version": version,
    "notes": release_notes,
    "pub_date": pub_date,
    "platforms": platforms,
}

if missing_required:
    print("ERROR: missing or invalid required release/updater artifacts:", file=sys.stderr)
    for item_id, item_path in missing_required:
        print(f"  - {item_id}: {item_path}", file=sys.stderr)
    sys.exit(2)

if not platforms:
    print("ERROR: latest.json contains no platforms.", file=sys.stderr)
    sys.exit(2)

def atomic_write_json(path, obj):
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(obj, f, ensure_ascii=False, indent=2)
        f.write("\n")
    os.replace(tmp, path)

for target in (os.path.join(stage_dir, "releases.json"), os.path.join(website_dir, "releases.json")):
    atomic_write_json(target, releases_manifest)

for target in (os.path.join(stage_dir, "latest.json"), os.path.join(website_dir, "latest.json")):
    atomic_write_json(target, latest_manifest)

print(f"Generated releases.json and latest.json successfully (platforms: {', '.join(platforms.keys())}).")
PY
python3 "$ROOT_DIR/scripts/sync-site-version.py" "$STAGE_DIR" "$WEBSITE_DIR"

if [[ "$DRY_RUN" -eq 1 ]]; then
  echo "==> Dry run complete. Staged files in $STAGE_DIR"
  echo "==> Generated $STAGE_DIR/latest.json:"
  cat "$STAGE_DIR/latest.json"
  exit 0
fi

echo "==> Uploading installers & updater packages to Aliyun OSS ..."
upload_packages_to_oss

echo "==> Syncing site, installers & updater manifests to ${REMOTE_HOST}:${REMOTE_DIR} ..."
ssh "${SSH_OPTS[@]}" "$REMOTE_HOST" "mkdir -p '$REMOTE_DIR/downloads'"
# 静态官网整体同步（--delete），downloads/ 单独追加同步，保留历史版本安装包供管理端与旧链接使用
rsync -avz --delete --exclude '/downloads/' -e "$RSYNC_SSH" "$STAGE_DIR/" "${REMOTE_HOST}:${REMOTE_DIR}/"
rsync -avz -e "$RSYNC_SSH" "$STAGE_DIR/downloads/" "${REMOTE_HOST}:${REMOTE_DIR}/downloads/"

deploy_stats_service

if [[ -n "${UPDATER_MIRROR_HOST-root@118.31.4.112}" ]]; then
  # 已安装的旧客户端仍从阿里云 http://118.31.4.112:8789/latest.json 检查更新，这里只镜像更新清单与安装包
  MIRROR_HOST="${UPDATER_MIRROR_HOST-root@118.31.4.112}"
  MIRROR_KEY="${UPDATER_MIRROR_SSH_KEY:-$HOME/.ssh/aliyun_ecs_hangzhou_ed25519}"
  MIRROR_SSH_OPTS=(-i "$MIRROR_KEY" -o BatchMode=yes -o IdentitiesOnly=yes -o ConnectTimeout=30 -o StrictHostKeyChecking=accept-new)
  printf -v MIRROR_RSYNC_SSH 'ssh -i %q -o BatchMode=yes -o IdentitiesOnly=yes -o ConnectTimeout=30 -o StrictHostKeyChecking=accept-new' "$MIRROR_KEY"
  echo "==> Mirroring latest.json & installers to updater mirror ${MIRROR_HOST} ..."
  if ssh "${MIRROR_SSH_OPTS[@]}" "$MIRROR_HOST" "mkdir -p '$REMOTE_DIR/downloads'" \
    && rsync -az -e "$MIRROR_RSYNC_SSH" "$STAGE_DIR/downloads/" "${MIRROR_HOST}:${REMOTE_DIR}/downloads/" \
    && rsync -az -e "$MIRROR_RSYNC_SSH" "$STAGE_DIR/latest.json" "$STAGE_DIR/releases.json" "${MIRROR_HOST}:${REMOTE_DIR}/"; then
    echo "  -> mirror synced"
  else
    echo "  WARN: updater mirror sync failed (${MIRROR_HOST}); old clients may not see this update until fixed." >&2
  fi
fi

echo "==> Verifying HTTP 200 responses at ${SITE_BASE_URL}/ ..."
out="$(curl -fsS -I "${SITE_BASE_URL}/")"; printf '%s\n' "$out" | head -n 5
out="$(curl -fsS "${SITE_BASE_URL}/releases.json")"; printf '%s\n' "$out" | head -n 15
out="$(curl -fsS "${SITE_BASE_URL}/latest.json")"; printf '%s\n' "$out" | head -n 20

echo "==> Verifying all installer & updater package URLs return HTTP 200 ..."
python3 - "$STAGE_DIR/releases.json" "$STAGE_DIR/latest.json" "$SITE_BASE_URL" <<'PY' | while IFS= read -r url; do
import json, sys

releases_path, latest_path, base_url = sys.argv[1:4]
urls = []
seen = set()

with open(releases_path, "r", encoding="utf-8") as f:
    releases = json.load(f)
for art in releases.get("artifacts", []):
    rel = art.get("url")
    if rel:
        full = rel if rel.startswith(("http://", "https://")) else f"{base_url}/{rel.lstrip('./')}"
        if full not in seen:
            seen.add(full)
            urls.append(full)

with open(latest_path, "r", encoding="utf-8") as f:
    latest = json.load(f)
for _, entry in latest.get("platforms", {}).items():
    u = entry.get("url")
    if u and u not in seen:
        seen.add(u)
        urls.append(u)

for u in urls:
    print(u)
PY
  echo "  -> HEAD $url"
  hdr="$(curl -fsS -I "$url")"; printf '%s\n' "$hdr" | head -n 1
done

verify_stats_service

echo "==> Deployed v${VERSION} to ${SITE_BASE_URL}/  (admin: ${SITE_BASE_URL}/admin/)"
