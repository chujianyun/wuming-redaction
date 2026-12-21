"""site-server 自测：python3 -m unittest site-server/test_server.py -v

可设置 WR_TEST_XDB 指向 ip2region_v4.xdb 以同时验证地区解析。
"""

import http.client
import json
import os
import shutil
import sys
import tempfile
import threading
import unittest

TMP = tempfile.mkdtemp(prefix="wr-stats-test-")
os.environ["WR_DB_PATH"] = os.path.join(TMP, "data", "stats.db")
os.environ["WR_SITE_ROOT"] = os.path.join(TMP, "site")
if os.environ.get("WR_TEST_XDB"):
    os.environ["WR_IP2REGION_DB"] = os.environ["WR_TEST_XDB"]

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import server  # noqa: E402

UA_MAC_CHROME = (
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
)
UA_WIN_EDGE = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0"
)
UA_WECHAT_IOS = (
    "Mozilla/5.0 (iPhone; CPU iPhone OS 17_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 MicroMessenger/8.0.47(0x18002f2c) NetType/WIFI Language/zh_CN"
)
UA_SAFARI = (
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15"
)


def write_releases(version, with_intel=False):
    os.makedirs(os.path.join(TMP, "site", "downloads", f"v{version}"), exist_ok=True)
    arts = []
    for art_id, label, fname, present in [
        ("macos-arm64", "macOS (Apple Silicon)", f"wuming-redaction_{version}_macos-arm64.dmg", True),
        ("macos-intel", "macOS (Intel 芯片)", f"wuming-redaction_{version}_macos-x64.dmg", with_intel),
        ("windows-x64", "Windows 64 位 (x64)", f"wuming-redaction_{version}_windows-x64-setup.exe", True),
    ]:
        arts.append(
            {
                "id": art_id,
                "label": label,
                "subtitle": "",
                "format": "DMG",
                "filename": fname,
                "url": f"./downloads/v{version}/{fname}" if present else None,
                "sizeText": "1.00 MB" if present else "--",
                "sha256": "a" * 64 if present else None,
            }
        )
    path = os.path.join(TMP, "site", "releases.json")
    with open(path, "w", encoding="utf-8") as f:
        json.dump({"version": version, "releasedAt": "2026-12-10", "artifacts": arts}, f, ensure_ascii=False)
    # 保证 mtime 变化被识别
    st = os.stat(path)
    os.utime(path, (st.st_atime, st.st_mtime + len(version)))


class ServerTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        write_releases("0.2.7")
        server.init_db()
        server.sync_catalog(force=True)
        write_releases("0.2.8")
        server.sync_catalog(force=True)
        with server.connect() as conn:
            server.set_password(conn, "w1251314", initial=True)
        cls.httpd = server.ThreadingHTTPServer(("127.0.0.1", 0), server.Handler)
        cls.port = cls.httpd.server_address[1]
        threading.Thread(target=cls.httpd.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.httpd.shutdown()
        shutil.rmtree(TMP, ignore_errors=True)

    def req(self, method, path, body=None, headers=None, cookie=None):
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        h = {"X-Admin-Request": "1"}
        h.update(headers or {})
        if cookie:
            h["Cookie"] = cookie
        data = None
        if body is not None:
            data = json.dumps(body).encode()
            h["Content-Type"] = "application/json"
        conn.request(method, path, body=data, headers=h)
        res = conn.getresponse()
        raw = res.read()
        conn.close()
        try:
            payload = json.loads(raw.decode() or "{}")
        except ValueError:
            payload = raw.decode()
        return res, payload

    def login(self, password="w1251314", ip="10.0.0.9"):
        res, data = self.req("POST", "/api/admin/login", {"password": password}, {"X-Real-IP": ip})
        cookie = res.getheader("Set-Cookie")
        return res, data, (cookie.split(";")[0] if cookie else None)

    # ------------------------------------------------------------------ #
    def test_01_download_redirect_and_record(self):
        path = "/d/v0.2.8/wuming-redaction_0.2.8_macos-arm64.dmg?from=gzh&ref=mp.weixin.qq.com"
        res, _ = self.req("GET", path, headers={"User-Agent": UA_MAC_CHROME, "X-Real-IP": "120.229.1.1"})
        self.assertEqual(res.status, 302)
        self.assertEqual(res.getheader("Location"), "/downloads/v0.2.8/wuming-redaction_0.2.8_macos-arm64.dmg")
        # 60 秒内重复点击不重复计数
        self.req("GET", path, headers={"User-Agent": UA_MAC_CHROME, "X-Real-IP": "120.229.1.1"})
        # HEAD 与爬虫不计数
        self.req("HEAD", path, headers={"User-Agent": UA_WIN_EDGE, "X-Real-IP": "1.0.1.5"})
        self.req("GET", path, headers={"User-Agent": "Googlebot/2.1", "X-Real-IP": "8.8.8.8"})
        # 不同访客计数
        self.req(
            "GET",
            "/d/v0.2.8/wuming-redaction_0.2.8_windows-x64-setup.exe",
            headers={"User-Agent": UA_WIN_EDGE, "X-Real-IP": "1.0.1.5", "Sec-CH-UA-Platform-Version": '"15.0.0"'},
        )
        self.req(
            "GET",
            "/d/v0.2.7/wuming-redaction_0.2.7_macos-arm64.dmg",
            headers={"User-Agent": UA_WECHAT_IOS, "X-Real-IP": "223.5.5.5"},
        )
        with server.connect() as conn:
            rows = conn.execute("SELECT * FROM downloads ORDER BY id").fetchall()
        self.assertEqual(len(rows), 3)
        first = rows[0]
        self.assertEqual(first["source"], "gzh")
        self.assertEqual(first["referrer"], "mp.weixin.qq.com")
        self.assertEqual(first["browser"], "Chrome")
        self.assertEqual(first["os"], "macOS")
        self.assertEqual(first["ip_masked"], "120.229.1.*")
        self.assertNotIn("120.229.1.1", json.dumps([dict(r) for r in rows]))
        self.assertEqual(rows[1]["browser"], "Edge")
        self.assertEqual(rows[1]["os_version"], "11")
        self.assertEqual(rows[2]["browser"], "微信")
        self.assertEqual(rows[2]["device"], "手机")
        if server.ip_region().available:
            self.assertEqual(first["province"], "广东省")
            self.assertEqual(first["city"], "深圳市")

    def test_02_unknown_file_404(self):
        res, _ = self.req("GET", "/d/v9.9.9/nope.dmg")
        self.assertEqual(res.status, 404)
        res, _ = self.req("GET", "/d/v0.2.8/wuming-redaction_0.2.8_macos-x64.dmg")
        self.assertEqual(res.status, 404)

    def test_03_admin_requires_login(self):
        res, _ = self.req("GET", "/api/admin/stats")
        self.assertEqual(res.status, 401)
        res, data = self.req("GET", "/api/admin/me")
        self.assertFalse(data["loggedIn"])

    def test_04_login_and_stats(self):
        res, data, cookie = self.login()
        self.assertEqual(res.status, 200)
        self.assertTrue(data["passwordIsInitial"])
        self.assertIn("HttpOnly", res.getheader("Set-Cookie"))
        res, stats = self.req("GET", "/api/admin/stats?days=0", cookie=cookie)
        self.assertEqual(res.status, 200)
        self.assertEqual(stats["totals"]["all"], 3)
        self.assertEqual(stats["totals"]["today"], 3)
        self.assertEqual(stats["totals"]["range_unique"], 3)
        self.assertEqual(sum(r["count"] for r in stats["byVersion"]), 3)
        self.assertEqual(stats["byVersion"][0]["version"], "0.2.8")
        browsers = {r["name"]: r["count"] for r in stats["dims"]["browser"]}
        self.assertEqual(browsers, {"Chrome": 1, "Edge": 1, "微信": 1})
        res, stats = self.req("GET", "/api/admin/stats?days=0&version=0.2.7", cookie=cookie)
        self.assertEqual(stats["totals"]["all"], 1)
        res, recs = self.req("GET", "/api/admin/downloads?page=1&size=2", cookie=cookie)
        self.assertEqual(recs["total"], 3)
        self.assertEqual(len(recs["items"]), 2)

    def test_05_artifacts_override(self):
        _, _, cookie = self.login()
        res, data = self.req("GET", "/api/admin/artifacts", cookie=cookie)
        versions = [v["version"] for v in data["versions"]]
        self.assertEqual(versions, ["0.2.8", "0.2.7"])
        intel = next(a for a in data["versions"][0]["artifacts"] if a["id"] == "macos-intel")
        self.assertIsNone(intel["effectiveUrl"])

        res, err = self.req(
            "PUT", "/api/admin/artifacts",
            {"version": "0.2.8", "artifactId": "macos-intel", "overrideUrl": "javascript:alert(1)"}, cookie=cookie,
        )
        self.assertEqual(res.status, 400)
        res, _ = self.req(
            "PUT", "/api/admin/artifacts",
            {"version": "0.2.8", "artifactId": "macos-intel", "overrideUrl": "https://cdn.example.com/intel.dmg",
             "overrideSha256": "B" * 64},
            cookie=cookie,
        )
        self.assertEqual(res.status, 200)
        res, pub = self.req("GET", "/api/releases")
        intel_pub = next(a for a in pub["artifacts"] if a["id"] == "macos-intel")
        self.assertEqual(intel_pub["url"], "/d/v0.2.8/wuming-redaction_0.2.8_macos-x64.dmg")
        self.assertEqual(intel_pub["sha256"], "b" * 64)
        res, _ = self.req("GET", intel_pub["url"], headers={"User-Agent": UA_SAFARI, "X-Real-IP": "114.114.114.114"})
        self.assertEqual(res.status, 302)
        self.assertEqual(res.getheader("Location"), "https://cdn.example.com/intel.dmg")
        # 恢复默认
        self.req("PUT", "/api/admin/artifacts", {"version": "0.2.8", "artifactId": "macos-intel", "overrideUrl": ""}, cookie=cookie)
        res, pub = self.req("GET", "/api/releases")
        self.assertIsNone(next(a for a in pub["artifacts"] if a["id"] == "macos-intel")["url"])

    def test_06_csrf_header_required(self):
        _, _, cookie = self.login()
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        conn.request("PUT", "/api/admin/artifacts", body=b"{}", headers={"Cookie": cookie, "Content-Type": "application/json"})
        res = conn.getresponse()
        res.read()
        conn.close()
        self.assertEqual(res.status, 400)

    def test_07_change_password(self):
        _, _, cookie = self.login()
        _, _, other = self.login()
        res, err = self.req("POST", "/api/admin/password", {"oldPassword": "bad", "newPassword": "newpass123"}, cookie=cookie)
        self.assertEqual(res.status, 400)
        res, err = self.req("POST", "/api/admin/password", {"oldPassword": "w1251314", "newPassword": "short"}, cookie=cookie)
        self.assertEqual(res.status, 400)
        res, _ = self.req("POST", "/api/admin/password", {"oldPassword": "w1251314", "newPassword": "newpass123"}, cookie=cookie)
        self.assertEqual(res.status, 200)
        # 当前会话仍有效，其他会话失效
        self.assertEqual(self.req("GET", "/api/admin/stats", cookie=cookie)[0].status, 200)
        self.assertEqual(self.req("GET", "/api/admin/stats", cookie=other)[0].status, 401)
        self.assertEqual(self.login("w1251314")[0].status, 401)
        res, data, _ = self.login("newpass123")
        self.assertEqual(res.status, 200)
        self.assertFalse(data["passwordIsInitial"])

    def test_08_login_lockout(self):
        for _ in range(server.LOGIN_MAX_FAILS):
            self.login("wrong", ip="203.0.113.7")
        res, data, _ = self.login("newpass123", ip="203.0.113.7")
        self.assertEqual(res.status, 429)

    def test_10_keepalive_body_not_reused(self):
        """同一 keep-alive 连接先输错再输对密码，第二次必须用新的请求体。"""
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        h = {"X-Admin-Request": "1", "Content-Type": "application/json", "X-Real-IP": "198.51.100.3"}
        conn.request("POST", "/api/admin/login", body=json.dumps({"password": "bad"}).encode(), headers=h)
        r1 = conn.getresponse(); r1.read()
        conn.request("POST", "/api/admin/login", body=json.dumps({"password": "newpass123"}).encode(), headers=h)
        r2 = conn.getresponse(); r2.read()
        conn.close()
        self.assertEqual(r1.status, 401)
        self.assertEqual(r2.status, 200)

    def test_11_visit_tracking_and_stats(self):
        # 匿名上报访问：正常访客 + 30 秒内去重 + 爬虫过滤 + 另一访客
        r1, _ = self.req(
            "POST",
            "/api/visit",
            {"path": "/", "from": "gzh", "ref": "mp.weixin.qq.com"},
            {"User-Agent": UA_MAC_CHROME, "X-Real-IP": "120.229.1.1"},
        )
        self.assertEqual(r1.status, 204)
        # 30 秒内同 IP 同路径不重复计数
        self.req("POST", "/api/visit", {"path": "/"}, {"User-Agent": UA_MAC_CHROME, "X-Real-IP": "120.229.1.1"})
        # 爬虫不计数
        self.req("POST", "/api/visit", {"path": "/"}, {"User-Agent": "Googlebot/2.1", "X-Real-IP": "8.8.8.8"})
        # 另一访客
        self.req(
            "POST",
            "/api/visit",
            {"path": "/", "ref": "github.com"},
            {"User-Agent": UA_WIN_EDGE, "X-Real-IP": "1.0.1.5", "Sec-CH-UA-Platform-Version": '"15.0.0"'},
        )
        # 未登录禁止查看访问统计与明细
        self.assertEqual(self.req("GET", "/api/admin/visits/stats")[0].status, 401)
        self.assertEqual(self.req("GET", "/api/admin/visits")[0].status, 401)

        _, _, cookie = self.login("newpass123")
        res, vstats = self.req("GET", "/api/admin/visits/stats?days=30", cookie=cookie)
        self.assertEqual(res.status, 200)
        self.assertEqual(vstats["totals"]["all"], 2)
        self.assertEqual(vstats["totals"]["all_unique"], 2)
        self.assertEqual(vstats["totals"]["today"], 2)
        self.assertGreater(vstats["totals"]["conversion"], 0)
        refs = {r["name"]: r["count"] for r in vstats["dims"]["referrer"]}
        self.assertEqual(refs, {"mp.weixin.qq.com": 1, "github.com": 1})

        res, vlist = self.req("GET", "/api/admin/visits?page=1&size=10", cookie=cookie)
        self.assertEqual(res.status, 200)
        self.assertEqual(vlist["total"], 2)
        self.assertEqual(vlist["items"][0]["path"], "/")
        self.assertNotIn("120.229.1.1", json.dumps(vlist))

    def test_09_admin_page(self):
        res, body = self.req("GET", "/admin/")
        self.assertEqual(res.status, 200)
        self.assertIn("管理端", body)
        self.assertEqual(res.getheader("X-Frame-Options"), "DENY")

    def test_12_url_re_and_download_traversal_and_direct_url(self):
        self.assertIsNone(server.URL_RE.match('https://example.com/"><img src=x>'))
        self.assertIsNone(server.URL_RE.match("https://oss.example.com/中文.dmg"))
        self.assertIsNone(server.URL_RE.match("//evil.example.com/a.dmg"))
        self.assertIsNotNone(server.URL_RE.match("https://oss.example.com/a.dmg"))
        self.assertIsNotNone(server.URL_RE.match("/downloads/v0.2.8/a.dmg"))

        res, _ = self.req("GET", "/d/v0.2.8/..%2f..%2f..%2fetc%2fpasswd")
        self.assertEqual(res.status, 404)

        res, rel = self.req("GET", "/api/releases")
        self.assertEqual(res.status, 200)
        for art in rel["artifacts"]:
            if art["url"]:
                self.assertIn("directUrl", art)
                self.assertTrue(art["directUrl"])

    def test_13_rejects_chunked_negative_and_oversized_body(self):
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=5)
        conn.putrequest("POST", "/api/visit")
        conn.putheader("Transfer-Encoding", "chunked")
        conn.endheaders()
        conn.send(b"0\r\n\r\n")
        resp = conn.getresponse()
        resp.read()
        self.assertEqual(resp.status, 501)
        conn.close()

        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=5)
        conn.putrequest("POST", "/api/visit")
        conn.putheader("Content-Length", "-1")
        conn.endheaders()
        resp = conn.getresponse()
        resp.read()
        self.assertEqual(resp.status, 400)
        conn.close()

        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=5)
        conn.putrequest("POST", "/api/visit")
        conn.putheader("Content-Length", str(70 * 1024))
        conn.endheaders()
        resp = conn.getresponse()
        resp.read()
        self.assertEqual(resp.status, 413)
        conn.close()

    def test_14_limiter_ipv6_bucket_and_inflight(self):
        lim = server.LoginLimiter()
        self.assertEqual(lim.try_acquire("2408:8207:1234:5678::1"), 0)
        lim.finish("2408:8207:1234:5678::1", False)
        for i in range(2, 6):
            self.assertEqual(lim.try_acquire(f"2408:8207:1234:5678::{i}"), 0)
            lim.finish(f"2408:8207:1234:5678::{i}", False)
        # Same /64 subnet must be locked out
        self.assertGreater(lim.try_acquire("2408:8207:1234:5678::ffff"), 0)

    def test_15_by_version_count_descending_and_ip_region_empty_slot(self):
        with server.connect() as conn:
            stats = server.compute_stats(conn, 0, None, None)
            self.assertIsInstance(stats["byVersion"], list)
        # Verify IpRegion rejects empty (0, 0) slot safely
        with tempfile.NamedTemporaryFile(delete=False) as tf:
            tf.write(b"\x00" * (256 + 256 * 256 * 8))
            xdb_path = tf.name
        try:
            fake = server.IpRegion(xdb_path)
            self.assertEqual(fake.lookup("8.8.8.8")["country"], "")
        finally:
            os.unlink(xdb_path)


class UaParseTest(unittest.TestCase):
    def test_cases(self):
        p = server.parse_user_agent
        self.assertEqual(p(UA_SAFARI)["browser"], "Safari")
        self.assertEqual(p(UA_WIN_EDGE)["os_version"], "10/11")
        self.assertEqual(p(UA_WIN_EDGE)["arch"], "x64")
        self.assertEqual(p(UA_WECHAT_IOS)["os"], "iOS")
        self.assertEqual(p(UA_WECHAT_IOS)["os_version"], "17.1")
        self.assertEqual(p("curl/8.4.0")["device"], "命令行")
        self.assertEqual(p(UA_MAC_CHROME, {"arch": '"arm"'})["arch"], "ARM64")
        q = p("Mozilla/5.0 (Windows NT 10.0; WOW64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/108.0.0.0 Safari/537.36 QIHU 360SE")
        self.assertEqual(q["browser"], "360 浏览器")

    def test_mask(self):
        self.assertEqual(server.mask_ip("1.2.3.4"), "1.2.3.*")
        self.assertEqual(server.mask_ip("2408:8207:1234:5678::1"), "2408:8207:1234:*")


if __name__ == "__main__":
    unittest.main(verbosity=2)
