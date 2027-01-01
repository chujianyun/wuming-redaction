(function () {
  // Sticky nav border on scroll & mobile menu
  const nav = document.getElementById("nav");
  const navMenuBtn = document.getElementById("nav-menu-btn");
  const navLinks = document.getElementById("nav-links");

  function updateNavScroll() {
    if (!nav) return;
    nav.classList.toggle("scrolled", window.scrollY > 8);
  }

  window.addEventListener("scroll", updateNavScroll, { passive: true });
  updateNavScroll();

  if (navMenuBtn && nav) {
    navMenuBtn.addEventListener("click", () => {
      const open = nav.classList.toggle("open");
      navMenuBtn.setAttribute("aria-expanded", String(open));
    });
  }

  if (navLinks && nav && navMenuBtn) {
    navLinks.querySelectorAll("a").forEach((a) => {
      a.addEventListener("click", () => {
        nav.classList.remove("open");
        navMenuBtn.setAttribute("aria-expanded", "false");
      });
    });
  }

  // Theme switcher (system -> light -> dark -> system)
  const themeToggle = document.getElementById("theme-toggle");
  const themeOrder = ["system", "light", "dark"];
  if (themeToggle) {
    themeToggle.addEventListener("click", () => {
      const current = window.getThemeMode ? window.getThemeMode() : "system";
      const next = themeOrder[(themeOrder.indexOf(current) + 1) % themeOrder.length];
      if (window.setThemeMode) window.setThemeMode(next);
    });
    if (window.getThemeMode) {
      const mode = window.getThemeMode();
      themeToggle.dataset.mode = mode;
    }
  }

  // Interactive redaction preview
  const demoDoc = document.getElementById("demo-doc");
  const btnRedacted = document.getElementById("btn-mode-redacted");
  const btnOriginal = document.getElementById("btn-mode-original");

  function setDemoMode(mode) {
    if (!demoDoc) return;
    demoDoc.dataset.mode = mode;
    const isRedacted = mode === "redacted";
    btnRedacted.classList.toggle("is-active", isRedacted);
    btnRedacted.setAttribute("aria-selected", String(isRedacted));
    btnOriginal.classList.toggle("is-active", !isRedacted);
    btnOriginal.setAttribute("aria-selected", String(!isRedacted));
    demoDoc.querySelectorAll(".entity").forEach((el) => {
      el.textContent = isRedacted ? el.dataset.mask : el.dataset.orig;
    });
  }

  if (btnRedacted && btnOriginal) {
    btnRedacted.addEventListener("click", () => setDemoMode("redacted"));
    btnOriginal.addEventListener("click", () => setDemoMode("original"));
  }

  // Copy buttons
  document.querySelectorAll(".copy-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const text = btn.dataset.copy || "";
      try {
        await navigator.clipboard.writeText(text);
        const prev = btn.textContent;
        btn.textContent = "已复制";
        setTimeout(() => (btn.textContent = prev), 1500);
      } catch (_) {}
    });
  });

  // Platform detection & releases.json rendering
  async function detectRecommendedPlatform() {
    const ua = navigator.userAgent || "";
    const platform = (navigator.platform || "").toLowerCase();

    let archHint = "";
    if (navigator.userAgentData && navigator.userAgentData.getHighEntropyValues) {
      try {
        const vals = await navigator.userAgentData.getHighEntropyValues(["architecture", "platform"]);
        archHint = (vals.architecture || "").toLowerCase();
      } catch (_) {}
    }

    if (/win/i.test(platform) || /windows/i.test(ua)) {
      if (archHint.includes("arm") || /arm64|aarch64/i.test(ua)) {
        return "windows-arm64";
      }
      return "windows-x64";
    }

    if (/mac/i.test(platform) || /macintosh/i.test(ua)) {
      if (archHint.includes("x86")) return "macos-intel";
      if (archHint.includes("arm")) return "macos-arm64";
      try {
        const canvas = document.createElement("canvas");
        const gl = canvas.getContext("webgl");
        if (gl) {
          const dbg = gl.getExtension("WEBGL_debug_renderer_info");
          const renderer = dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : "";
          if (/intel/i.test(renderer)) return "macos-intel";
        }
      } catch (_) {}
      return "macos-arm64";
    }

    return "macos-arm64";
  }

  // 下载统计：下载按钮直接指向 OSS，点击时另发一个后台请求到 /d/v<版本>/<文件名> 计数；
  // 统计失败不影响下载。
  function trackingInfo() {
    let from = "";
    let ref = "";
    try {
      const page = new URLSearchParams(window.location.search);
      from = (page.get("from") || page.get("utm_source") || "").slice(0, 64);
      if (document.referrer) {
        const u = new URL(document.referrer);
        if (u.host && u.host !== window.location.host) ref = u.host;
      }
    } catch (_) {}
    return { from, ref };
  }

  function trackingParams() {
    const params = new URLSearchParams();
    const { from, ref } = trackingInfo();
    if (from) params.set("from", from);
    if (ref) params.set("ref", ref);
    const qs = params.toString();
    return qs ? `?${qs}` : "";
  }

  // 访问统计：页面打开时静默上报，失败不影响官网正常浏览
  function reportVisit() {
    try {
      if (window.location.protocol !== "http:" && window.location.protocol !== "https:") return;
      const { from, ref } = trackingInfo();
      const payload = JSON.stringify({
        path: window.location.pathname || "/",
        from,
        ref,
      });
      fetch("/api/visit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: payload,
        keepalive: true,
      }).catch(() => {});
    } catch (_) {}
  }

  const OSS_PACKAGE_RE = /\.aliyuncs\.com\/.*\/(wuming-redaction_(\d+\.\d+\.\d+)_[^/?#]+)$/;

  // 返回下载链接对应的计数地址；不是安装包链接时返回 null
  function trackPathOf(link) {
    if (link.dataset.track) return link.dataset.track;
    const m = link.href.match(OSS_PACKAGE_RE);
    return m ? `/d/v${m[2]}/${m[1]}` : null;
  }

  function reportDownload(e) {
    if (e.type === "auxclick" && e.button !== 1) return;
    const link = e.target instanceof Element ? e.target.closest("a[href]") : null;
    const path = link && trackPathOf(link);
    if (!path) return;
    try {
      // redirect: "manual" 只触发计数，不跟随跳转去重复下载安装包
      fetch(path + trackingParams(), { redirect: "manual", cache: "no-store", keepalive: true }).catch(() => {});
    } catch (_) {}
  }

  document.addEventListener("click", reportDownload);
  document.addEventListener("auxclick", reportDownload);

  function escHtml(s) {
    return String(s ?? "").replace(/[&<>"']/g, (ch) => ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    }[ch]));
  }

  function safeUrl(u) {
    const s = String(u ?? "").trim();
    if (!s) return "#";
    if (/^https?:\/\//i.test(s)) return s;
    if (s.startsWith("/") && !s.startsWith("//")) return s;
    return "#";
  }

  function renderDownloads(manifest, recId) {
    (manifest.artifacts || []).forEach((item) => {
      // /api/releases 的 url 是计数地址，directUrl 才是安装包真实地址
      if (item.url && item.directUrl) {
        item.trackUrl = item.url;
        item.url = item.directUrl;
      }
    });
    const versionLabel = `v${manifest.version}`;
    const navVer = document.getElementById("nav-version");
    const relVer = document.getElementById("release-version");
    const relDate = document.getElementById("release-date");
    const primaryBtn = document.getElementById("primary-download-btn");
    const primaryLabel = document.getElementById("primary-download-label");
    const primaryMeta = document.getElementById("primary-download-meta");
    const envHint = document.getElementById("detected-env-hint");
    const grid = document.getElementById("download-grid");

    if (navVer) navVer.textContent = versionLabel;
    if (relVer) relVer.textContent = versionLabel;
    if (relDate) relDate.textContent = manifest.releasedAt || "--";

    const items = manifest.artifacts || [];
    const recommended = items.find((item) => item.id === recId && item.url) || items.find((i) => i.url);

    if (recommended && primaryBtn) {
      primaryBtn.href = safeUrl(recommended.url);
      if (recommended.trackUrl) primaryBtn.dataset.track = safeUrl(recommended.trackUrl);
      primaryBtn.setAttribute("download", recommended.filename || "");
      primaryLabel.textContent = `下载 ${recommended.label}`;
      if (primaryMeta) primaryMeta.textContent = `${versionLabel} · ${recommended.sizeText}`;
      if (envHint) {
        envHint.innerHTML = `${escHtml(versionLabel)} · ${escHtml(recommended.sizeText)} · 文档在本机处理 · <a href="#downloads">其他系统版本</a>`;
      }
    }

    if (!grid) return;
    grid.innerHTML = "";

    items.forEach((item) => {
      const isRec = item.id === recId;
      const card = document.createElement("article");
      card.className = `dl-card${isRec ? " is-recommended" : ""}`;

      const shaId = `sha-${escHtml(item.id)}`;
      const itemHref = item.url ? safeUrl(item.url) : "#";
      const trackAttr = item.trackUrl ? ` data-track="${escHtml(safeUrl(item.trackUrl))}"` : "";
      card.innerHTML = `
        <div class="dl-top">
          <div>
            <h3 class="dl-os">${escHtml(item.label)}</h3>
            <p class="dl-arch">${escHtml(item.subtitle)}</p>
          </div>
          ${isRec ? '<span class="badge-rec">推荐当前设备</span>' : ""}
        </div>
        <div class="dl-meta">
          <span>${escHtml(versionLabel)}</span>
          <span>${escHtml(item.format)}</span>
          <span>${escHtml(item.sizeText || "--")}</span>
        </div>
        <div class="dl-actions">
          <a class="dl-btn${item.url ? "" : " is-disabled"}" href="${escHtml(itemHref)}" ${
            item.filename ? `download="${escHtml(item.filename)}"` : ""
          }${trackAttr}>${item.url ? "立即下载" : "暂未提供（构建中）"}</a>
          ${
            item.sha256
              ? `<button type="button" class="sha-toggle" data-target="${shaId}">查看 SHA-256</button>`
              : ""
          }
        </div>
        ${
          item.sha256
            ? `<div class="sha-box" id="${shaId}">SHA-256: ${escHtml(item.sha256)}</div>`
            : ""
        }
      `;
      grid.appendChild(card);
    });

    grid.querySelectorAll(".sha-toggle").forEach((btn) => {
      btn.addEventListener("click", () => {
        const box = document.getElementById(btn.dataset.target);
        if (!box) return;
        const open = box.classList.toggle("is-open");
        btn.textContent = open ? "隐藏 SHA-256" : "查看 SHA-256";
      });
    });
  }

  async function init() {
    const recId = await detectRecommendedPlatform();
    const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), 8000) : null;
    try {
      let manifest = null;
      const fetchOpts = {
        cache: "no-store",
        signal: controller ? controller.signal : undefined,
      };
      try {
        // 优先读取服务端目录（包含管理端替换后的链接）
        const live = await fetch("/api/releases", fetchOpts);
        if (live.ok) manifest = await live.json();
      } catch (_) {}
      if (!manifest || !Array.isArray(manifest.artifacts)) {
        const res = await fetch("/releases.json", fetchOpts);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        manifest = await res.json();
      }
      renderDownloads(manifest, recId);
      renderLatestReleaseChips(manifest);
    } catch (_) {
      const grid = document.getElementById("download-grid");
      if (grid) {
        grid.innerHTML = `<article class="dl-card is-recommended" style="grid-column: 1 / -1">
          <div class="dl-top">
            <div>
              <h3 class="dl-os">前往 GitHub Releases 获取安装包</h3>
              <p class="dl-arch">版本清单暂未加载成功，可直接从开源发布页下载 macOS / Windows 安装包。</p>
            </div>
          </div>
          <div class="dl-actions">
            <a class="dl-btn" href="https://github.com/chujianyun/wuming-redaction/releases" target="_blank" rel="noopener noreferrer">打开 GitHub Releases →</a>
          </div>
        </article>`;
      }
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  // Contact modal
  const contactModal = document.getElementById("contact-modal");
  const contactModalClose = document.getElementById("contact-modal-close");

  function openContactModal() {
    if (!contactModal) return;
    contactModal.hidden = false;
    document.body.style.overflow = "hidden";
  }

  function closeContactModal() {
    if (!contactModal || contactModal.hidden) return;
    contactModal.hidden = true;
    document.body.style.overflow = "";
  }

  document.querySelectorAll("[data-open-contact]").forEach((btn) => {
    btn.addEventListener("click", openContactModal);
  });

  if (contactModalClose) {
    contactModalClose.addEventListener("click", closeContactModal);
  }

  if (contactModal) {
    contactModal.addEventListener("click", (e) => {
      if (e.target === contactModal) closeContactModal();
    });
  }

  // Preview lightbox
  const previewLightbox = document.getElementById("preview-lightbox");
  const openPreviewBtn = document.getElementById("open-preview-lightbox");
  const closePreviewBtn = document.getElementById("preview-lightbox-close");

  function openPreviewLightbox() {
    if (!previewLightbox) return;
    const lightboxImg = previewLightbox.querySelector(".lightbox-img");
    if (lightboxImg) {
      const isDark = document.documentElement.dataset.theme === "dark";
      lightboxImg.src = document.querySelector(isDark ? ".app-preview-img.for-dark" : ".app-preview-img.for-light").src;
    }
    previewLightbox.hidden = false;
    document.body.style.overflow = "hidden";
  }

  function closePreviewLightbox() {
    if (!previewLightbox || previewLightbox.hidden) return;
    previewLightbox.hidden = true;
    document.body.style.overflow = "";
  }

  if (openPreviewBtn) {
    openPreviewBtn.addEventListener("click", openPreviewLightbox);
  }
  if (closePreviewBtn) {
    closePreviewBtn.addEventListener("click", closePreviewLightbox);
  }
  if (previewLightbox) {
    previewLightbox.addEventListener("click", (e) => {
      if (e.target === previewLightbox) closePreviewLightbox();
    });
  }

  function renderLatestReleaseChips(manifest) {
    const wrap = document.getElementById("latest-release-downloads");
    if (!wrap || !manifest || !Array.isArray(manifest.artifacts)) return;
    const available = manifest.artifacts.filter((item) => item.url);
    if (available.length === 0) return;
    wrap.innerHTML = available
      .map(
        (item) =>
          `<a class="release-dl-chip" href="${escHtml(safeUrl(item.url))}" download="${escHtml(item.filename || "")}"${item.trackUrl ? ` data-track="${escHtml(safeUrl(item.trackUrl))}"` : ""}>${escHtml(item.label)} <span>${escHtml(item.sizeText || "")}</span></a>`
      )
      .join("");
  }

  // Docs mobile TOC drawer & scroll-spy
  const docSidebar = document.getElementById("doc-sidebar");
  const tocOpenBtn = document.getElementById("toc-open-btn");
  const tocCloseBtn = document.getElementById("toc-close-btn");
  const tocScrim = document.getElementById("toc-scrim");

  function setTocOpen(open) {
    if (!docSidebar) return;
    docSidebar.classList.toggle("is-open", open);
    if (tocScrim) tocScrim.classList.toggle("is-open", open);
    if (tocOpenBtn) tocOpenBtn.setAttribute("aria-expanded", String(open));
    document.body.style.overflow = open ? "hidden" : "";
  }

  if (tocOpenBtn) {
    tocOpenBtn.addEventListener("click", () => setTocOpen(true));
  }
  if (tocCloseBtn) {
    tocCloseBtn.addEventListener("click", () => setTocOpen(false));
  }
  if (tocScrim) {
    tocScrim.addEventListener("click", () => setTocOpen(false));
  }
  if (docSidebar) {
    docSidebar.querySelectorAll("a").forEach((link) => {
      link.addEventListener("click", () => {
        if (docSidebar.classList.contains("is-open")) setTocOpen(false);
      });
    });
  }

  const subLinks = [...document.querySelectorAll('.doc-sub-list a[href^="#"]')];
  if (subLinks.length > 0) {
    const sections = subLinks
      .map((a) => ({ a, el: document.getElementById(a.getAttribute("href").slice(1)) }))
      .filter((item) => item.el);

    function updateTocActive() {
      const y = window.scrollY + 120;
      let current = sections[0];
      for (const item of sections) {
        if (item.el.offsetTop <= y) current = item;
      }
      sections.forEach((item) => {
        item.a.classList.toggle("is-current", item === current);
      });
    }

    window.addEventListener("scroll", updateTocActive, { passive: true });
    updateTocActive();
  }

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      closeContactModal();
      closePreviewLightbox();
      if (docSidebar && docSidebar.classList.contains("is-open")) {
        setTocOpen(false);
      }
      if (nav && nav.classList.contains("open")) {
        nav.classList.remove("open");
        if (navMenuBtn) navMenuBtn.setAttribute("aria-expanded", "false");
      }
    }
  });

  reportVisit();
  init();
})();
