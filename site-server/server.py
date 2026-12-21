#!/usr/bin/env python3
"""悟鸣文档脱敏专家 官网下载统计 + 管理端服务。

只依赖 Python 3.9+ 标准库与 SQLite：
  - GET  /d/v<version>/<filename>   记录一次下载（地区 / 浏览器 / 系统 / 设备），302 跳转到实际下载地址
  - GET  /api/releases              官网下载卡片数据（合并管理端替换后的链接）
  - GET  /admin/                    管理端页面
  - /api/admin/*                    管理端接口（需登录）

命令行：
  server.py serve [--host 127.0.0.1] [--port 18790]
  server.py init-password      # 若尚未设置密码，用环境变量 WR_ADMIN_INITIAL_PASSWORD 初始化
  server.py reset-password     # 用环境变量 WR_ADMIN_NEW_PASSWORD 强制重置（忘记密码时通过 SSH 使用）

环境变量：
  WR_DB_PATH        SQLite 路径（默认 /var/lib/wuming-redaction/stats.db）
  WR_SITE_ROOT      官网静态目录，用于读取 releases.json（默认 /var/www/wuming-redaction）
  WR_IP2REGION_DB   ip2region v4 xdb 路径（默认 与 DB 同目录 ip2region_v4.xdb）
"""

from __future__ import annotations

import argparse
import hashlib
import hmac
import ipaddress
import json
import os
import re
import secrets
import socket
import sqlite3
import struct
import sys
import threading
import time
from contextlib import contextmanager
from http import HTTPStatus
from http.cookies import SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, quote, unquote, urlparse

HERE = os.path.dirname(os.path.abspath(__file__))
DB_PATH = os.environ.get("WR_DB_PATH", "/var/lib/wuming-redaction/stats.db")
SITE_ROOT = os.environ.get("WR_SITE_ROOT", "/var/www/wuming-redaction")
IP2REGION_DB = os.environ.get(
    "WR_IP2REGION_DB", os.path.join(os.path.dirname(DB_PATH), "ip2region_v4.xdb")
)

SESSION_COOKIE = "wr_admin"
SESSION_TTL = 7 * 24 * 3600
DEDUPE_WINDOW = 60  # 同一访客 60 秒内重复点击同一文件只计一次
VISIT_DEDUPE_WINDOW = 30  # 同一访客 30 秒内重复刷新同一页面只计一次 PV
TZ_OFFSET = "+8 hours"  # 统计按北京时间分天
PBKDF2_ITERATIONS = 240_000
LOGIN_MAX_FAILS = 5
LOGIN_LOCK_SECONDS = 15 * 60
MIN_PASSWORD_LEN = 8

BOT_RE = re.compile(
    r"bot|spider|crawl|slurp|preview|facebookexternalhit|headless|monitor|uptime|python-requests|go-http-client",
    re.I,
)


# --------------------------------------------------------------------------- #
# Database
# --------------------------------------------------------------------------- #

SCHEMA = """
CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS artifacts (
  version         TEXT NOT NULL,
  artifact_id     TEXT NOT NULL,
  label           TEXT NOT NULL DEFAULT '',
  subtitle        TEXT NOT NULL DEFAULT '',
  format          TEXT NOT NULL DEFAULT '',
  filename        TEXT NOT NULL,
  default_url     TEXT,
  sha256          TEXT,
  size_text       TEXT,
  released_at     TEXT,
  override_url    TEXT,
  override_sha256 TEXT,
  sort_order      INTEGER NOT NULL DEFAULT 0,
  updated_at      INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (version, artifact_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_artifacts_file ON artifacts(version, filename);
CREATE TABLE IF NOT EXISTS downloads (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  ts              INTEGER NOT NULL,
  version         TEXT NOT NULL,
  artifact_id     TEXT NOT NULL,
  filename        TEXT NOT NULL,
  target_url      TEXT NOT NULL,
  ip_masked       TEXT,
  ip_hash         TEXT,
  country         TEXT,
  province        TEXT,
  city            TEXT,
  isp             TEXT,
  browser         TEXT,
  browser_version TEXT,
  os              TEXT,
  os_version      TEXT,
  device          TEXT,
  arch            TEXT,
  source          TEXT,
  referrer        TEXT,
  user_agent      TEXT
);
CREATE INDEX IF NOT EXISTS idx_downloads_ts ON downloads(ts);
CREATE INDEX IF NOT EXISTS idx_downloads_ver ON downloads(version, artifact_id);
CREATE INDEX IF NOT EXISTS idx_downloads_dedupe ON downloads(ip_hash, filename, ts);
CREATE TABLE IF NOT EXISTS visits (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  ts              INTEGER NOT NULL,
  path            TEXT NOT NULL DEFAULT '/',
  ip_masked       TEXT,
  ip_hash         TEXT,
  country         TEXT,
  province        TEXT,
  city            TEXT,
  isp             TEXT,
  browser         TEXT,
  browser_version TEXT,
  os              TEXT,
  os_version      TEXT,
  device          TEXT,
  arch            TEXT,
  source          TEXT,
  referrer        TEXT,
  user_agent      TEXT
);
CREATE INDEX IF NOT EXISTS idx_visits_ts ON visits(ts);
CREATE INDEX IF NOT EXISTS idx_visits_dedupe ON visits(ip_hash, path, ts);
"""


def _open() -> sqlite3.Connection:
    os.makedirs(os.path.dirname(DB_PATH) or ".", exist_ok=True)
    conn = sqlite3.connect(DB_PATH, timeout=10)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA busy_timeout=5000")
    return conn


@contextmanager
def connect():
    """打开连接，结束时提交（异常则回滚）并关闭，避免句柄泄漏。"""
    conn = _open()
    try:
        yield conn
        conn.commit()
    except BaseException:
        conn.rollback()
        raise
    finally:
        conn.close()


def init_db() -> None:
    with connect() as conn:
        conn.executescript(SCHEMA)
        if get_setting(conn, "ip_salt") is None:
            set_setting(conn, "ip_salt", secrets.token_hex(16))


def get_setting(conn: sqlite3.Connection, key: str):
    row = conn.execute("SELECT value FROM settings WHERE key=?", (key,)).fetchone()
    return row["value"] if row else None


def set_setting(conn: sqlite3.Connection, key: str, value: str) -> None:
    conn.execute(
        "INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
        (key, value),
    )


# --------------------------------------------------------------------------- #
# Password & sessions
# --------------------------------------------------------------------------- #


def hash_password(password: str) -> str:
    salt = secrets.token_bytes(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, PBKDF2_ITERATIONS)
    return f"pbkdf2_sha256${PBKDF2_ITERATIONS}${salt.hex()}${digest.hex()}"


def verify_password(password: str, stored: str | None) -> bool:
    if not stored:
        return False
    try:
        algo, iters, salt_hex, digest_hex = stored.split("$")
        if algo != "pbkdf2_sha256":
            return False
        digest = hashlib.pbkdf2_hmac(
            "sha256", password.encode("utf-8"), bytes.fromhex(salt_hex), int(iters)
        )
        return hmac.compare_digest(digest.hex(), digest_hex)
    except (ValueError, TypeError):
        return False


def set_password(conn: sqlite3.Connection, password: str, initial: bool) -> None:
    set_setting(conn, "admin_password", hash_password(password))
    set_setting(conn, "password_is_initial", "1" if initial else "0")
    set_setting(conn, "password_changed_at", str(int(time.time())))


def token_hash(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def create_session(conn: sqlite3.Connection) -> str:
    token = secrets.token_urlsafe(32)
    now = int(time.time())
    conn.execute("DELETE FROM sessions WHERE expires_at < ?", (now,))
    conn.execute(
        "INSERT INTO sessions(token_hash, created_at, expires_at) VALUES(?, ?, ?)",
        (token_hash(token), now, now + SESSION_TTL),
    )
    return token


def session_valid(conn: sqlite3.Connection, token: str | None) -> bool:
    if not token:
        return False
    row = conn.execute(
        "SELECT expires_at FROM sessions WHERE token_hash=?", (token_hash(token),)
    ).fetchone()
    return bool(row and row["expires_at"] > time.time())


class LoginLimiter:
    MAX_TRACKED = 10_000

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._fails: dict[str, list[float]] = {}
        self._inflight: dict[str, int] = {}

    @staticmethod
    def _bucket(ip: str) -> str:
        try:
            addr = ipaddress.ip_address(ip)
            if addr.version == 6:
                return str(ipaddress.ip_network(f"{ip}/64", strict=False))
        except ValueError:
            pass
        return ip

    def _prune_locked(self, now: float) -> None:
        if len(self._fails) <= self.MAX_TRACKED:
            expired = [k for k, (_, until, *rest) in self._fails.items() if (until and until < now) or (not until and rest and now - rest[0] > LOGIN_LOCK_SECONDS)]
            for k in expired:
                if not self._inflight.get(k):
                    self._fails.pop(k, None)
            return
        # Hard cap memory under distributed spraying.
        for k in list(self._fails.keys())[: len(self._fails) - self.MAX_TRACKED // 2]:
            if not self._inflight.get(k):
                self._fails.pop(k, None)

    def locked_for(self, ip: str) -> int:
        key = self._bucket(ip)
        with self._lock:
            now = time.time()
            entry = self._fails.get(key)
            if not entry:
                return 0
            fails, until = entry[0], entry[1]
            remain = int(until - now)
            return remain if remain > 0 else 0

    def try_acquire(self, ip: str) -> int:
        """Reserve an attempt slot before expensive PBKDF2 to close concurrent TOCTOU bypass."""
        key = self._bucket(ip)
        with self._lock:
            now = time.time()
            self._prune_locked(now)
            entry = self._fails.get(key, [0, 0.0, now])
            fails, until = entry[0], entry[1]
            last_ts = entry[2] if len(entry) > 2 else now
            if until and until > now:
                return max(1, int(until - now))
            if (until and until <= now) or (not until and now - last_ts > LOGIN_LOCK_SECONDS):
                fails = 0
                until = 0.0
            inflight = self._inflight.get(key, 0)
            if fails + inflight >= LOGIN_MAX_FAILS:
                return max(1, LOGIN_LOCK_SECONDS)
            self._inflight[key] = inflight + 1
            self._fails[key] = [fails, until, now]
            return 0

    def finish(self, ip: str, ok: bool) -> None:
        key = self._bucket(ip)
        with self._lock:
            inflight = self._inflight.get(key, 0)
            if inflight <= 1:
                self._inflight.pop(key, None)
            else:
                self._inflight[key] = inflight - 1
            if ok:
                self._fails.pop(key, None)
            else:
                now = time.time()
                entry = self._fails.get(key, [0, 0.0, now])
                fails = entry[0] + 1
                until = now + LOGIN_LOCK_SECONDS if fails >= LOGIN_MAX_FAILS else 0.0
                self._fails[key] = [fails, until, now]

    def fail(self, ip: str) -> None:
        key = self._bucket(ip)
        with self._lock:
            now = time.time()
            self._prune_locked(now)
            entry = self._fails.get(key, [0, 0.0, now])
            fails, until = entry[0], entry[1]
            last_ts = entry[2] if len(entry) > 2 else now
            if (until and until < now) or (not until and now - last_ts > LOGIN_LOCK_SECONDS):
                fails = 0
            fails += 1
            until = now + LOGIN_LOCK_SECONDS if fails >= LOGIN_MAX_FAILS else 0.0
            self._fails[key] = [fails, until, now]

    def success(self, ip: str) -> None:
        key = self._bucket(ip)
        with self._lock:
            self._fails.pop(key, None)
            self._inflight.pop(key, None)


LIMITER = LoginLimiter()


# --------------------------------------------------------------------------- #
# ip2region (xdb, IPv4) — 纯标准库实现
# --------------------------------------------------------------------------- #


class IpRegion:
    HEADER = 256
    VECTOR_COLS = 256
    VECTOR_SIZE = 8
    SEGMENT_SIZE = 14

    def __init__(self, path: str) -> None:
        self.buf = b""
        if os.path.isfile(path):
            with open(path, "rb") as f:
                self.buf = f.read()

    @property
    def available(self) -> bool:
        return len(self.buf) > self.HEADER + 256 * 256 * 8

    def lookup(self, ip: str) -> dict:
        empty = {"country": "", "province": "", "city": "", "isp": ""}
        try:
            addr = ipaddress.ip_address(ip)
        except ValueError:
            return empty
        if addr.is_private or addr.is_loopback or addr.is_link_local:
            return {"country": "内网", "province": "", "city": "", "isp": ""}
        if addr.version != 4 or not self.available:
            return empty
        n = struct.unpack(">I", socket.inet_aton(ip))[0]
        il0, il1 = n >> 24, (n >> 16) & 0xFF
        off = self.HEADER + (il0 * self.VECTOR_COLS + il1) * self.VECTOR_SIZE
        s_ptr, e_ptr = struct.unpack_from("<II", self.buf, off)
        if s_ptr == 0 or e_ptr == 0 or e_ptr < s_ptr:
            return empty
        lo, hi = 0, (e_ptr - s_ptr) // self.SEGMENT_SIZE
        while lo <= hi:
            mid = (lo + hi) // 2
            p = s_ptr + mid * self.SEGMENT_SIZE
            if p + self.SEGMENT_SIZE > len(self.buf):
                return empty
            sip, eip, dlen, dptr = struct.unpack_from("<IIHI", self.buf, p)
            if n < sip:
                hi = mid - 1
            elif n > eip:
                lo = mid + 1
            else:
                parts = self.buf[dptr : dptr + dlen].decode("utf-8", "replace").split("|")
                parts += [""] * (4 - len(parts))
                clean = ["" if v in ("0", "Reserved") else v for v in parts[:4]]
                if clean[3] in ("电信", "联通", "移动", "广电"):
                    clean[3] = "中国" + clean[3]
                return {"country": clean[0], "province": clean[1], "city": clean[2], "isp": clean[3]}
        return empty


IP_REGION: IpRegion | None = None


def ip_region() -> IpRegion:
    global IP_REGION
    if IP_REGION is None:
        IP_REGION = IpRegion(IP2REGION_DB)
    return IP_REGION


def mask_ip(ip: str) -> str:
    try:
        addr = ipaddress.ip_address(ip)
    except ValueError:
        return ""
    if addr.version == 4:
        a, b, c, _ = ip.split(".")
        return f"{a}.{b}.{c}.*"
    groups = addr.exploded.split(":")
    return ":".join(groups[:3]) + ":*"


# --------------------------------------------------------------------------- #
# User-Agent parsing
# --------------------------------------------------------------------------- #

BROWSER_RULES = [
    ("微信", r"MicroMessenger/([\d.]+)"),
    ("企业微信", r"wxwork/([\d.]+)"),
    ("钉钉", r"DingTalk/([\d.]+)"),
    ("飞书", r"(?:Lark|Feishu)/([\d.]+)"),
    ("QQ", r"\sQQ/([\d.]+)"),
    ("QQ 浏览器", r"(?:MQQBrowser|QQBrowser)/([\d.]+)"),
    ("360 浏览器", r"(?:360SE|360EE|QIHU 360\w*)(?:/([\d.]+))?"),
    ("搜狗浏览器", r"(?:MetaSr|SogouMobileBrowser)\s?/?([\d.]+)?"),
    ("UC 浏览器", r"UCBrowser/([\d.]+)"),
    ("夸克", r"Quark/([\d.]+)"),
    ("百度", r"baiduboxapp/([\d.]+)"),
    ("华为浏览器", r"HuaweiBrowser/([\d.]+)"),
    ("小米浏览器", r"MiuiBrowser/([\d.]+)"),
    ("Edge", r"Edg(?:e|A|iOS)?/([\d.]+)"),
    ("Opera", r"(?:OPR|Opera)/([\d.]+)"),
    ("Firefox", r"(?:Firefox|FxiOS)/([\d.]+)"),
    ("Chrome", r"(?:CriOS|Chrome)/([\d.]+)"),
    ("Safari", r"Version/([\d.]+).*Safari/"),
    ("curl", r"curl/([\d.]+)"),
    ("wget", r"Wget/([\d.]+)"),
]
BROWSER_RULES_RE = [(name, re.compile(pat, re.I)) for name, pat in BROWSER_RULES]


def _major(version: str | None, parts: int = 1) -> str:
    if not version:
        return ""
    return ".".join(version.split(".")[:parts])


def parse_user_agent(ua: str, ch: dict | None = None) -> dict:
    ua = ua or ""
    ch = ch or {}
    result = {"browser": "其他", "browser_version": "", "os": "其他", "os_version": "", "device": "桌面", "arch": ""}

    for name, rx in BROWSER_RULES_RE:
        m = rx.search(ua)
        if m:
            result["browser"] = name
            result["browser_version"] = _major(m.group(1) if m.groups() else "")
            break

    platform_version = (ch.get("platform_version") or "").strip('"')
    if m := re.search(r"Windows NT ([\d.]+)", ua):
        nt = m.group(1)
        result["os"] = "Windows"
        mapping = {"10.0": "10/11", "6.3": "8.1", "6.2": "8", "6.1": "7"}
        result["os_version"] = mapping.get(nt, nt)
        if nt == "10.0" and platform_version:
            try:
                result["os_version"] = "11" if int(platform_version.split(".")[0]) >= 13 else "10"
            except ValueError:
                pass
        if re.search(r"ARM64|aarch64", ua, re.I):
            result["arch"] = "ARM64"
        elif re.search(r"Win64|x64|WOW64", ua):
            result["arch"] = "x64"
    elif m := re.search(r"(?:iPhone|CPU) OS ([\d_]+)", ua):
        result["os"] = "iPadOS" if "iPad" in ua else "iOS"
        result["os_version"] = _major(m.group(1).replace("_", "."), 2)
    elif m := re.search(r"Android ([\d.]+)", ua):
        result["os"] = "Android"
        result["os_version"] = _major(m.group(1))
    elif re.search(r"HarmonyOS|OpenHarmony", ua):
        result["os"] = "HarmonyOS"
    elif m := re.search(r"Mac OS X ([\d_.]+)", ua):
        result["os"] = "macOS"
        version = m.group(1).replace("_", ".")
        # Safari / Chrome 冻结在 10.15.7，此时无法得知真实版本
        result["os_version"] = "" if version.startswith("10.15") else _major(version, 2)
        if platform_version:
            result["os_version"] = _major(platform_version)
    elif "CrOS" in ua:
        result["os"] = "ChromeOS"
    elif "Linux" in ua:
        result["os"] = "Linux"

    ch_arch = (ch.get("arch") or "").strip('"').lower()
    if ch_arch:
        bitness = (ch.get("bitness") or "").strip('"')
        result["arch"] = "ARM64" if ch_arch == "arm" else ("x64" if bitness == "64" or ch_arch == "x86" else ch_arch)

    ch_mobile = (ch.get("mobile") or "").strip()
    if "iPad" in ua or ("Android" in ua and "Mobile" not in ua and result["os"] == "Android"):
        result["device"] = "平板"
    elif ch_mobile == "?1" or re.search(r"Mobile|iPhone|Android", ua):
        result["device"] = "手机"
    elif result["browser"] in ("curl", "wget"):
        result["device"] = "命令行"
    return result


# --------------------------------------------------------------------------- #
# Release catalog sync (releases.json -> artifacts table)
# --------------------------------------------------------------------------- #

_catalog_lock = threading.Lock()
_catalog_mtime = 0.0


def sync_catalog(force: bool = False) -> None:
    global _catalog_mtime
    path = os.path.join(SITE_ROOT, "releases.json")
    try:
        mtime = os.path.getmtime(path)
    except OSError:
        return
    if not force and mtime == _catalog_mtime:
        return
    with _catalog_lock:
        if not force and mtime == _catalog_mtime:
            return
        try:
            with open(path, "r", encoding="utf-8") as f:
                manifest = json.load(f)
        except (OSError, ValueError):
            return
        version = str(manifest.get("version") or "").strip()
        if not version:
            return
        now = int(time.time())
        with connect() as conn:
            for idx, art in enumerate(manifest.get("artifacts") or []):
                art_id = art.get("id")
                filename = art.get("filename")
                if not art_id or not filename:
                    continue
                raw_url = str(art.get("url") or "").strip()
                if raw_url.startswith(("http://", "https://")):
                    default_url = raw_url
                elif raw_url:
                    default_url = f"/downloads/v{version}/{filename}"
                else:
                    default_url = None
                conn.execute(
                    """
                    INSERT INTO artifacts(version, artifact_id, label, subtitle, format, filename,
                                          default_url, sha256, size_text, released_at, sort_order, updated_at)
                    VALUES(?,?,?,?,?,?,?,?,?,?,?,?)
                    ON CONFLICT(version, artifact_id) DO UPDATE SET
                      label=excluded.label, subtitle=excluded.subtitle, format=excluded.format,
                      filename=excluded.filename, default_url=excluded.default_url, sha256=excluded.sha256,
                      size_text=excluded.size_text, released_at=excluded.released_at,
                      sort_order=excluded.sort_order
                    """,
                    (
                        version,
                        art_id,
                        art.get("label") or "",
                        art.get("subtitle") or "",
                        art.get("format") or "",
                        filename,
                        default_url,
                        art.get("sha256"),
                        art.get("sizeText"),
                        manifest.get("releasedAt"),
                        idx,
                        now,
                    ),
                )
            set_setting(conn, "latest_version", version)
        _catalog_mtime = mtime


def version_key(v: str):
    return tuple(int(x) if x.isdigit() else 0 for x in re.split(r"[.\-]", v))


def effective_url(row: sqlite3.Row) -> str | None:
    return row["override_url"] or row["default_url"]


# --------------------------------------------------------------------------- #
# Stats queries
# --------------------------------------------------------------------------- #


def _where(days: int, version: str, artifact: str = "") -> tuple[str, list]:
    clauses, args = [], []
    if days > 0:
        clauses.append("ts >= ?")
        args.append(int(time.time()) - days * 86400)
    if version and version != "all":
        clauses.append("version = ?")
        args.append(version)
    if artifact and artifact != "all":
        clauses.append("artifact_id = ?")
        args.append(artifact)
    return ("WHERE " + " AND ".join(clauses)) if clauses else "", args


DIMENSIONS = {
    "region": "CASE WHEN country='中国' THEN COALESCE(NULLIF(province,''),'中国（未知省份）') "
    "WHEN country='' OR country IS NULL THEN '未知' ELSE country END",
    "city": "CASE WHEN country='中国' THEN COALESCE(NULLIF(province,''),'') || ' ' || COALESCE(NULLIF(city,''),'未知城市') "
    "WHEN country='' OR country IS NULL THEN '未知' ELSE country || ' ' || COALESCE(NULLIF(city,''), '') END",
    "isp": "COALESCE(NULLIF(isp,''),'未知')",
    "browser": "browser",
    "os": "os || CASE WHEN os_version<>'' THEN ' ' || os_version ELSE '' END",
    "device": "device",
    "source": "COALESCE(NULLIF(source,''),'直接访问')",
}


def compute_stats(conn: sqlite3.Connection, days: int, version: str, artifact: str = "") -> dict:
    where, args = _where(days, version, artifact)
    day_expr = f"date(ts, 'unixepoch', '{TZ_OFFSET}')"
    today = conn.execute(f"SELECT date('now', '{TZ_OFFSET}') AS d").fetchone()["d"]

    def scalar(sql: str, params: list) -> int:
        return int(conn.execute(sql, params).fetchone()[0] or 0)

    _, ver_args = _where(0, version, artifact)
    ver_where = _where(0, version, artifact)[0]
    joiner = " AND " if ver_where else " WHERE "
    totals = {
        "all": scalar(f"SELECT COUNT(*) FROM downloads {ver_where}", ver_args),
        "today": scalar(
            f"SELECT COUNT(*) FROM downloads {ver_where}{joiner}{day_expr} = ?", ver_args + [today]
        ),
        "last7": scalar(
            f"SELECT COUNT(*) FROM downloads {ver_where}{joiner}ts >= ?", ver_args + [int(time.time()) - 7 * 86400]
        ),
        "last30": scalar(
            f"SELECT COUNT(*) FROM downloads {ver_where}{joiner}ts >= ?", ver_args + [int(time.time()) - 30 * 86400]
        ),
        "range": scalar(f"SELECT COUNT(*) FROM downloads {where}", args),
        "range_unique": scalar(f"SELECT COUNT(DISTINCT ip_hash) FROM downloads {where}", args),
    }

    trend_days = days if 0 < days <= 90 else 30
    trend_rows = conn.execute(
        f"SELECT {day_expr} AS day, COUNT(*) AS c FROM downloads "
        f"{ver_where}{joiner}ts >= ? GROUP BY day ORDER BY day",
        ver_args + [int(time.time()) - trend_days * 86400],
    ).fetchall()
    counts = {r["day"]: r["c"] for r in trend_rows}
    trend = []
    for i in range(trend_days - 1, -1, -1):
        d = conn.execute(f"SELECT date('now', '{TZ_OFFSET}', ?) AS d", (f"-{i} days",)).fetchone()["d"]
        trend.append({"day": d, "count": counts.get(d, 0)})

    by_version = [
        dict(r)
        for r in conn.execute(
            f"""
            SELECT d.version, d.artifact_id, COALESCE(a.label, d.artifact_id) AS label, COUNT(*) AS count
            FROM downloads d LEFT JOIN artifacts a ON a.version=d.version AND a.artifact_id=d.artifact_id
            {where.replace('ts', 'd.ts').replace('version =', 'd.version =').replace('artifact_id =', 'd.artifact_id =')}
            GROUP BY d.version, d.artifact_id
            """,
            args,
        ).fetchall()
    ]
    by_version.sort(key=lambda r: (version_key(r["version"]), r["count"]), reverse=True)

    dims = {}
    for key, expr in DIMENSIONS.items():
        rows = conn.execute(
            f"SELECT {expr} AS name, COUNT(*) AS count FROM downloads {where} "
            f"GROUP BY name ORDER BY count DESC LIMIT 15",
            args,
        ).fetchall()
        dims[key] = [dict(r) for r in rows]

    return {"today": today, "totals": totals, "trend": trend, "byVersion": by_version, "dims": dims}


VISIT_DIMENSIONS = {
    **DIMENSIONS,
    "referrer": "COALESCE(NULLIF(referrer,''),'直接访问')",
}


def compute_visit_stats(conn: sqlite3.Connection, days: int) -> dict:
    where, args = _where(days, "all")
    day_expr = f"date(ts, 'unixepoch', '{TZ_OFFSET}')"
    today = conn.execute(f"SELECT date('now', '{TZ_OFFSET}') AS d").fetchone()["d"]
    now = int(time.time())

    def scalar(sql: str, params: list) -> int:
        return int(conn.execute(sql, params).fetchone()[0] or 0)

    range_pv = scalar(f"SELECT COUNT(*) FROM visits {where}", args)
    range_uv = scalar(f"SELECT COUNT(DISTINCT ip_hash) FROM visits {where}", args)
    range_dl = scalar(f"SELECT COUNT(*) FROM downloads {where}", args)
    range_dl_uv = scalar(f"SELECT COUNT(DISTINCT ip_hash) FROM downloads {where}", args)

    totals = {
        "all": scalar("SELECT COUNT(*) FROM visits", []),
        "all_unique": scalar("SELECT COUNT(DISTINCT ip_hash) FROM visits", []),
        "today": scalar(f"SELECT COUNT(*) FROM visits WHERE {day_expr} = ?", [today]),
        "today_unique": scalar(f"SELECT COUNT(DISTINCT ip_hash) FROM visits WHERE {day_expr} = ?", [today]),
        "last7": scalar("SELECT COUNT(*) FROM visits WHERE ts >= ?", [now - 7 * 86400]),
        "last30": scalar("SELECT COUNT(*) FROM visits WHERE ts >= ?", [now - 30 * 86400]),
        "range": range_pv,
        "range_unique": range_uv,
        "range_downloads": range_dl,
        "range_download_unique": range_dl_uv,
        "conversion": round((range_dl_uv / range_uv) * 100, 1) if range_uv else 0.0,
    }

    trend_days = days if 0 < days <= 90 else 30
    trend_rows = conn.execute(
        f"SELECT {day_expr} AS day, COUNT(*) AS c, COUNT(DISTINCT ip_hash) AS u FROM visits "
        f"WHERE ts >= ? GROUP BY day ORDER BY day",
        [now - trend_days * 86400],
    ).fetchall()
    by_day = {r["day"]: (r["c"], r["u"]) for r in trend_rows}
    trend = []
    for i in range(trend_days - 1, -1, -1):
        d = conn.execute(f"SELECT date('now', '{TZ_OFFSET}', ?) AS d", (f"-{i} days",)).fetchone()["d"]
        c, u = by_day.get(d, (0, 0))
        trend.append({"day": d, "count": c, "unique": u})

    dims = {}
    for key, expr in VISIT_DIMENSIONS.items():
        rows = conn.execute(
            f"SELECT {expr} AS name, COUNT(*) AS count FROM visits {where} "
            f"GROUP BY name ORDER BY count DESC LIMIT 15",
            args,
        ).fetchall()
        dims[key] = [dict(r) for r in rows]

    return {"today": today, "totals": totals, "trend": trend, "dims": dims}


def list_artifacts(conn: sqlite3.Connection) -> list[dict]:
    rows = conn.execute("SELECT * FROM artifacts").fetchall()
    counts = {
        (r["version"], r["artifact_id"]): r["c"]
        for r in conn.execute("SELECT version, artifact_id, COUNT(*) AS c FROM downloads GROUP BY 1, 2")
    }
    versions: dict[str, dict] = {}
    for r in rows:
        v = versions.setdefault(
            r["version"], {"version": r["version"], "releasedAt": r["released_at"], "artifacts": [], "total": 0}
        )
        c = counts.get((r["version"], r["artifact_id"]), 0)
        v["total"] += c
        v["artifacts"].append(
            {
                "id": r["artifact_id"],
                "label": r["label"],
                "format": r["format"],
                "filename": r["filename"],
                "defaultUrl": r["default_url"],
                "overrideUrl": r["override_url"],
                "effectiveUrl": effective_url(r),
                "sha256": r["sha256"],
                "overrideSha256": r["override_sha256"],
                "sizeText": r["size_text"],
                "trackUrl": f"/d/v{r['version']}/{quote(r['filename'])}",
                "count": c,
                "sortOrder": r["sort_order"],
            }
        )
    out = sorted(versions.values(), key=lambda v: version_key(v["version"]), reverse=True)
    for v in out:
        v["artifacts"].sort(key=lambda a: a["sortOrder"])
    return out


def public_releases(conn: sqlite3.Connection) -> dict | None:
    latest = get_setting(conn, "latest_version")
    if not latest:
        return None
    rows = conn.execute(
        "SELECT * FROM artifacts WHERE version=? ORDER BY sort_order", (latest,)
    ).fetchall()
    if not rows:
        return None
    artifacts = []
    for r in rows:
        url = effective_url(r)
        artifacts.append(
            {
                "id": r["artifact_id"],
                "label": r["label"],
                "subtitle": r["subtitle"],
                "format": r["format"],
                "filename": r["filename"],
                "url": f"/d/v{latest}/{quote(r['filename'])}" if url else None,
                "directUrl": url,
                "sizeText": (r["size_text"] if not r["override_url"] else None) or "--",
                "sha256": r["override_sha256"] or (None if r["override_url"] else r["sha256"]),
            }
        )
    return {"version": latest, "releasedAt": rows[0]["released_at"], "artifacts": artifacts}


# --------------------------------------------------------------------------- #
# HTTP handler
# --------------------------------------------------------------------------- #

URL_RE = re.compile(r"^(?:https?://[\x21\x23-\x26\x28-\x3b\x3d\x3f-\x5b\x5d-\x7e]+|/(?!/)[\x21\x23-\x26\x28-\x3b\x3d\x3f-\x5b\x5d-\x7e]*)$", re.I)
SHA_RE = re.compile(r"^[0-9a-fA-F]{64}$")


class Handler(BaseHTTPRequestHandler):
    server_version = "WumingRedactionStats/1.0"
    protocol_version = "HTTP/1.1"
    timeout = 15

    def handle(self) -> None:
        try:
            super().handle()
        except (ConnectionResetError, BrokenPipeError, TimeoutError):
            pass

    # ---- helpers -------------------------------------------------------- #
    def log_message(self, fmt: str, *args) -> None:  # noqa: D401
        sys.stderr.write("[%s] %s\n" % (self.log_date_time_string(), fmt % args))

    def client_ip(self) -> str:
        peer = self.client_address[0]
        if peer in ("127.0.0.1", "::1"):
            ip = (self.headers.get("X-Real-IP") or "").strip()
            if ip:
                return ip
        return peer

    def cookie_token(self) -> str | None:
        raw = self.headers.get("Cookie")
        if not raw:
            return None
        c = SimpleCookie()
        try:
            c.load(raw)
        except Exception:
            return None
        morsel = c.get(SESSION_COOKIE)
        return morsel.value if morsel else None

    def send_json(self, data, status: int = 200, extra_headers: dict | None = None) -> None:
        body = json.dumps(data, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        for k, v in (extra_headers or {}).items():
            self.send_header(k, v)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def send_text(self, text: str, status: int = 200, ctype: str = "text/plain; charset=utf-8") -> None:
        body = text.encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        if ctype.startswith("text/html"):
            self.send_header("X-Frame-Options", "DENY")
            self.send_header("Referrer-Policy", "same-origin")
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def read_json(self) -> dict:
        """读取并缓存请求体；任何响应前都会先读完，避免 keep-alive 连接残留请求体。"""
        if hasattr(self, "_json_body"):
            return self._json_body
        self._json_body = {}
        try:
            length = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            length = 0
        if length > 64 * 1024:
            self.close_connection = True
            return self._json_body
        if length > 0:
            raw = self.rfile.read(length)
            try:
                data = json.loads(raw.decode("utf-8"))
                if isinstance(data, dict):
                    self._json_body = data
            except (ValueError, UnicodeDecodeError):
                pass
        return self._json_body

    def require_admin(self, conn: sqlite3.Connection, mutating: bool = False) -> bool:
        if mutating and self.headers.get("X-Admin-Request") != "1":
            self.send_json({"error": "缺少请求头"}, 400)
            return False
        if not session_valid(conn, self.cookie_token()):
            self.send_json({"error": "未登录或登录已过期"}, 401)
            return False
        return True

    # ---- routing -------------------------------------------------------- #
    def do_HEAD(self) -> None:
        self.do_GET()

    def do_GET(self) -> None:
        parsed = urlparse(self.path)
        path = parsed.path
        query = parse_qs(parsed.query)
        try:
            if path.startswith("/d/"):
                return self.handle_download(path, query)
            if path in ("/admin", "/admin/"):
                if path == "/admin":
                    self.send_response(301)
                    self.send_header("Location", "/admin/")
                    self.send_header("Content-Length", "0")
                    self.end_headers()
                    return
                with open(os.path.join(HERE, "admin.html"), "r", encoding="utf-8") as f:
                    return self.send_text(f.read(), ctype="text/html; charset=utf-8")
            if path == "/icon.png":  # 生产由 Nginx 直接提供；本地调试时兜底
                icon = os.path.join(SITE_ROOT, "icon.png")
                if os.path.isfile(icon):
                    with open(icon, "rb") as f:
                        data = f.read()
                    self.send_response(200)
                    self.send_header("Content-Type", "image/png")
                    self.send_header("Content-Length", str(len(data)))
                    self.end_headers()
                    if self.command != "HEAD":
                        self.wfile.write(data)
                    return
            if path == "/api/health":
                return self.send_json({"ok": True, "ip2region": ip_region().available})
            if path == "/api/releases":
                sync_catalog()
                with connect() as conn:
                    data = public_releases(conn)
                return self.send_json(data) if data else self.send_json({"error": "no catalog"}, 404)
            if path.startswith("/api/admin/"):
                return self.handle_admin_get(path, query)
            self.send_json({"error": "not found"}, 404)
        except Exception as exc:  # pragma: no cover - 防止单个请求拖垮服务
            self.log_message("ERROR %s: %r", path, exc)
            try:
                self.send_json({"error": "internal error"}, 500)
            except Exception:
                pass

    def do_POST(self) -> None:
        self._mutate()

    def do_PUT(self) -> None:
        self._mutate()

    def _mutate(self) -> None:
        path = urlparse(self.path).path
        # keep-alive 下同一个 Handler 实例会处理多个请求，必须清掉上一个请求的缓存
        self.__dict__.pop("_json_body", None)
        if self.headers.get("Transfer-Encoding"):
            self.close_connection = True
            return self.send_json({"error": "不支持 Transfer-Encoding"}, 501)
        raw_cl = self.headers.get("Content-Length")
        if raw_cl is not None:
            try:
                cl = int(raw_cl)
            except ValueError:
                self.close_connection = True
                return self.send_json({"error": "无效的 Content-Length"}, 400)
            if cl < 0:
                self.close_connection = True
                return self.send_json({"error": "无效的 Content-Length"}, 400)
            if cl > 64 * 1024:
                self.close_connection = True
                return self.send_json({"error": "请求体过大"}, 413)
        self.read_json()
        try:
            if path == "/api/visit":
                return self.handle_visit()
            if path.startswith("/api/admin/"):
                return self.handle_admin_mutation(path)
            self.send_json({"error": "not found"}, 404)
        except Exception as exc:  # pragma: no cover
            self.log_message("ERROR %s: %r", path, exc)
            self.send_json({"error": "internal error"}, 500)

    # ---- /api/visit ----------------------------------------------------- #
    def handle_visit(self) -> None:
        ua = self.headers.get("User-Agent") or ""
        if not BOT_RE.search(ua):
            data = self.read_json()
            raw_path = str(data.get("path") or "/").strip()
            visit_path = (raw_path if raw_path.startswith("/") else "/" + raw_path)[:120]
            source = str(data.get("from") or "").strip()[:64]
            referrer = str(data.get("ref") or "").strip()[:200]
            ip = self.client_ip()
            now = int(time.time())
            with connect() as conn:
                salt = get_setting(conn, "ip_salt") or ""
                ip_h = hashlib.sha256((salt + ip).encode("utf-8")).hexdigest()[:32]
                dup = conn.execute(
                    "SELECT 1 FROM visits WHERE ip_hash=? AND path=? AND ts>=? LIMIT 1",
                    (ip_h, visit_path, now - VISIT_DEDUPE_WINDOW),
                ).fetchone()
                if not dup:
                    ch = {
                        "platform_version": self.headers.get("Sec-CH-UA-Platform-Version"),
                        "arch": self.headers.get("Sec-CH-UA-Arch"),
                        "bitness": self.headers.get("Sec-CH-UA-Bitness"),
                        "mobile": self.headers.get("Sec-CH-UA-Mobile"),
                    }
                    ua_info = parse_user_agent(ua, ch)
                    region = ip_region().lookup(ip)
                    conn.execute(
                        """
                        INSERT INTO visits(ts, path, ip_masked, ip_hash, country, province, city, isp,
                                           browser, browser_version, os, os_version, device, arch,
                                           source, referrer, user_agent)
                        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
                        """,
                        (
                            now,
                            visit_path,
                            mask_ip(ip),
                            ip_h,
                            region["country"],
                            region["province"],
                            region["city"],
                            region["isp"],
                            ua_info["browser"],
                            ua_info["browser_version"],
                            ua_info["os"],
                            ua_info["os_version"],
                            ua_info["device"],
                            ua_info["arch"],
                            source,
                            referrer,
                            ua[:400],
                        ),
                    )
        self.send_response(204)
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", "0")
        self.end_headers()

    # ---- /d/ ------------------------------------------------------------ #
    def handle_download(self, path: str, query: dict) -> None:
        m = re.match(r"^/d/v([^/]+)/([^/]+)$", path)
        if not m:
            return self.send_text("Not Found", 404)
        version, filename = unquote(m.group(1)), unquote(m.group(2))
        if any(
            not seg or seg in (".", "..") or "/" in seg or "\\" in seg or "\x00" in seg or any(ord(c) < 0x20 for c in seg)
            for seg in (version, filename)
        ):
            return self.send_text("Not Found", 404)
        sync_catalog()
        with connect() as conn:
            row = conn.execute(
                "SELECT * FROM artifacts WHERE version=? AND filename=?", (version, filename)
            ).fetchone()
            target = effective_url(row) if row else None
            if not target:
                # 目录里没有该文件：对 /downloads/ 下的真实文件直接放行，不计数
                dl_root = os.path.realpath(os.path.join(SITE_ROOT, "downloads"))
                cand = os.path.realpath(os.path.join(dl_root, f"v{version}", filename))
                if cand.startswith(dl_root + os.sep) and os.path.isfile(cand):
                    target = f"/downloads/v{quote(version)}/{quote(filename)}"
                else:
                    return self.send_text("该安装包不存在或已下线", 404)
            elif self.command == "GET":
                self.record_download(conn, row, target, query)

        self.send_response(302)
        self.send_header("Location", target)
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", "0")
        self.end_headers()

    def record_download(self, conn: sqlite3.Connection, row: sqlite3.Row, target: str, query: dict) -> None:
        ua = self.headers.get("User-Agent") or ""
        if BOT_RE.search(ua):
            return
        ip = self.client_ip()
        salt = get_setting(conn, "ip_salt") or ""
        ip_h = hashlib.sha256((salt + ip).encode("utf-8")).hexdigest()[:32]
        now = int(time.time())
        dup = conn.execute(
            "SELECT 1 FROM downloads WHERE ip_hash=? AND filename=? AND version=? AND ts>=? LIMIT 1",
            (ip_h, row["filename"], row["version"], now - DEDUPE_WINDOW),
        ).fetchone()
        if dup:
            return
        ch = {
            "platform_version": self.headers.get("Sec-CH-UA-Platform-Version"),
            "arch": self.headers.get("Sec-CH-UA-Arch"),
            "bitness": self.headers.get("Sec-CH-UA-Bitness"),
            "mobile": self.headers.get("Sec-CH-UA-Mobile"),
        }
        ua_info = parse_user_agent(ua, ch)
        region = ip_region().lookup(ip)
        source = (query.get("from") or query.get("utm_source") or [""])[0][:64]
        referrer = (query.get("ref") or [""])[0][:200]
        conn.execute(
            """
            INSERT INTO downloads(ts, version, artifact_id, filename, target_url, ip_masked, ip_hash,
                                  country, province, city, isp, browser, browser_version, os, os_version,
                                  device, arch, source, referrer, user_agent)
            VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
            """,
            (
                now,
                row["version"],
                row["artifact_id"],
                row["filename"],
                target,
                mask_ip(ip),
                ip_h,
                region["country"],
                region["province"],
                region["city"],
                region["isp"],
                ua_info["browser"],
                ua_info["browser_version"],
                ua_info["os"],
                ua_info["os_version"],
                ua_info["device"],
                ua_info["arch"],
                source,
                referrer,
                ua[:400],
            ),
        )

    # ---- admin GET ------------------------------------------------------ #
    def handle_admin_get(self, path: str, query: dict) -> None:
        def q(name: str, default: str = "") -> str:
            return (query.get(name) or [default])[0]

        with connect() as conn:
            if path == "/api/admin/me":
                ok = session_valid(conn, self.cookie_token())
                return self.send_json(
                    {
                        "loggedIn": ok,
                        "passwordIsInitial": ok and get_setting(conn, "password_is_initial") == "1",
                        "ip2region": ip_region().available,
                    }
                )
            if not self.require_admin(conn):
                return
            sync_catalog()
            if path == "/api/admin/stats":
                try:
                    days = max(0, min(3650, int(q("days", "30"))))
                except ValueError:
                    days = 30
                return self.send_json(compute_stats(conn, days, q("version", "all"), q("artifact", "all")))
            if path == "/api/admin/visits/stats":
                try:
                    days = max(0, min(3650, int(q("days", "30"))))
                except ValueError:
                    days = 30
                return self.send_json(compute_visit_stats(conn, days))
            if path == "/api/admin/visits":
                try:
                    page = max(1, int(q("page", "1")))
                    size = max(1, min(200, int(q("size", "50"))))
                    days = max(0, int(q("days", "0")))
                except ValueError:
                    page, size, days = 1, 50, 0
                where, args = _where(days, "all")
                total = conn.execute(f"SELECT COUNT(*) FROM visits {where}", args).fetchone()[0]
                rows = conn.execute(
                    f"""SELECT id, ts, path, ip_masked, country, province, city, isp,
                               browser, browser_version, os, os_version, device, arch, source, referrer
                        FROM visits {where} ORDER BY ts DESC, id DESC LIMIT ? OFFSET ?""",
                    args + [size, (page - 1) * size],
                ).fetchall()
                return self.send_json({"total": total, "page": page, "size": size, "items": [dict(r) for r in rows]})
            if path == "/api/admin/artifacts":
                return self.send_json({"versions": list_artifacts(conn)})
            if path == "/api/admin/downloads":
                try:
                    page = max(1, int(q("page", "1")))
                    size = max(1, min(200, int(q("size", "50"))))
                    days = max(0, int(q("days", "0")))
                except ValueError:
                    page, size, days = 1, 50, 0
                where, args = _where(days, q("version", "all"), q("artifact", "all"))
                total = conn.execute(f"SELECT COUNT(*) FROM downloads {where}", args).fetchone()[0]
                rows = conn.execute(
                    f"""SELECT id, ts, version, artifact_id, ip_masked, country, province, city, isp,
                               browser, browser_version, os, os_version, device, arch, source, referrer
                        FROM downloads {where} ORDER BY ts DESC, id DESC LIMIT ? OFFSET ?""",
                    args + [size, (page - 1) * size],
                ).fetchall()
                return self.send_json({"total": total, "page": page, "size": size, "items": [dict(r) for r in rows]})
        self.send_json({"error": "not found"}, 404)

    # ---- admin mutations ------------------------------------------------ #
    def handle_admin_mutation(self, path: str) -> None:
        ip = self.client_ip()
        if path == "/api/admin/login":
            if self.headers.get("X-Admin-Request") != "1":
                return self.send_json({"error": "缺少请求头"}, 400)
            remain = LIMITER.try_acquire(ip)
            if remain:
                return self.send_json({"error": f"尝试次数过多，请 {remain // 60 + 1} 分钟后再试"}, 429)
            data = self.read_json()
            try:
                with connect() as conn:
                    if not verify_password(str(data.get("password") or ""), get_setting(conn, "admin_password")):
                        LIMITER.finish(ip, False)
                        return self.send_json({"error": "密码错误"}, 401)
                    token = create_session(conn)
                    initial = get_setting(conn, "password_is_initial") == "1"
            except Exception:
                LIMITER.finish(ip, False)
                raise
            LIMITER.finish(ip, True)
            cookie = f"{SESSION_COOKIE}={token}; Path=/; HttpOnly; SameSite=Strict; Max-Age={SESSION_TTL}"
            if (self.headers.get("X-Forwarded-Proto") or "") == "https":
                cookie += "; Secure"
            return self.send_json({"ok": True, "passwordIsInitial": initial}, extra_headers={"Set-Cookie": cookie})

        with connect() as conn:
            if path == "/api/admin/logout":
                token = self.cookie_token()
                if token:
                    conn.execute("DELETE FROM sessions WHERE token_hash=?", (token_hash(token),))
                return self.send_json(
                    {"ok": True},
                    extra_headers={"Set-Cookie": f"{SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0"},
                )
            if not self.require_admin(conn, mutating=True):
                return
            data = self.read_json()
            if path == "/api/admin/password":
                old, new = str(data.get("oldPassword") or ""), str(data.get("newPassword") or "")
                if not verify_password(old, get_setting(conn, "admin_password")):
                    return self.send_json({"error": "当前密码不正确"}, 400)
                if len(new) < MIN_PASSWORD_LEN:
                    return self.send_json({"error": f"新密码至少 {MIN_PASSWORD_LEN} 位"}, 400)
                if new == old:
                    return self.send_json({"error": "新密码不能与当前密码相同"}, 400)
                set_password(conn, new, initial=False)
                # 其他设备的登录全部失效，只保留当前会话
                current = token_hash(self.cookie_token() or "")
                conn.execute("DELETE FROM sessions WHERE token_hash<>?", (current,))
                return self.send_json({"ok": True})
            if path == "/api/admin/artifacts":
                version = str(data.get("version") or "")
                art_id = str(data.get("artifactId") or "")
                url = str(data.get("overrideUrl") or "").strip()
                sha = str(data.get("overrideSha256") or "").strip().lower()
                if url and not URL_RE.match(url):
                    return self.send_json({"error": "链接需以 http://、https:// 或 / 开头"}, 400)
                if sha and not SHA_RE.match(sha):
                    return self.send_json({"error": "SHA-256 应为 64 位十六进制"}, 400)
                cur = conn.execute(
                    "UPDATE artifacts SET override_url=?, override_sha256=?, updated_at=? WHERE version=? AND artifact_id=?",
                    (url or None, (sha or None) if url else None, int(time.time()), version, art_id),
                )
                if cur.rowcount == 0:
                    return self.send_json({"error": "版本或安装包不存在"}, 404)
                return self.send_json({"ok": True})
        self.send_json({"error": "not found"}, 404)


# --------------------------------------------------------------------------- #
# CLI
# --------------------------------------------------------------------------- #


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = parser.add_subparsers(dest="cmd")
    serve = sub.add_parser("serve")
    serve.add_argument("--host", default="127.0.0.1")
    serve.add_argument("--port", type=int, default=18790)
    sub.add_parser("init-password")
    sub.add_parser("reset-password")
    args = parser.parse_args(argv)

    init_db()

    if args.cmd == "init-password":
        pwd = os.environ.get("WR_ADMIN_INITIAL_PASSWORD", "")
        with connect() as conn:
            if get_setting(conn, "admin_password"):
                print("admin password already set; skipped")
                return 0
            if len(pwd) < 6:
                print("WR_ADMIN_INITIAL_PASSWORD is required (>= 6 chars)", file=sys.stderr)
                return 1
            set_password(conn, pwd, initial=True)
        print("admin password initialized")
        return 0

    if args.cmd == "reset-password":
        pwd = os.environ.get("WR_ADMIN_NEW_PASSWORD", "")
        if len(pwd) < MIN_PASSWORD_LEN:
            print(f"WR_ADMIN_NEW_PASSWORD is required (>= {MIN_PASSWORD_LEN} chars)", file=sys.stderr)
            return 1
        with connect() as conn:
            set_password(conn, pwd, initial=False)
            conn.execute("DELETE FROM sessions")
        print("admin password reset; all sessions revoked")
        return 0

    host, port = (args.host, args.port) if args.cmd == "serve" else ("127.0.0.1", 18790)
    with connect() as conn:
        if not get_setting(conn, "admin_password"):
            generated = secrets.token_urlsafe(9)
            set_password(conn, generated, initial=True)
            print(f"[init] admin password was not set; generated one-time password: {generated}", flush=True)
    sync_catalog(force=True)
    print(
        f"Listening on http://{host}:{port}  db={DB_PATH}  site={SITE_ROOT}  ip2region={'on' if ip_region().available else 'off'}",
        flush=True,
    )
    httpd = ThreadingHTTPServer((host, port), Handler)
    httpd.daemon_threads = True
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        pass
    return 0


if __name__ == "__main__":
    sys.exit(main())
