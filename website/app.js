(function () {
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

  function renderDownloads(manifest, recId) {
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
      primaryBtn.href = recommended.url;
      primaryBtn.setAttribute("download", recommended.filename || "");
      primaryLabel.textContent = `下载 ${recommended.label}`;
      primaryMeta.textContent = `${versionLabel} · ${recommended.sizeText}`;
      if (envHint) {
        envHint.textContent = `已根据当前设备自动推荐 ${recommended.label}，也支持在下方选择其他系统版本。`;
      }
    }

    if (!grid) return;
    grid.innerHTML = "";

    items.forEach((item) => {
      const isRec = item.id === recId;
      const card = document.createElement("article");
      card.className = `dl-card${isRec ? " is-recommended" : ""}`;

      const shaId = `sha-${item.id}`;
      card.innerHTML = `
        <div class="dl-top">
          <div>
            <h3 class="dl-os">${item.label}</h3>
            <p class="dl-arch">${item.subtitle}</p>
          </div>
          ${isRec ? '<span class="badge-rec">推荐当前设备</span>' : ""}
        </div>
        <div class="dl-meta">
          <span>${versionLabel}</span>
          <span>${item.format}</span>
          <span>${item.sizeText || "--"}</span>
        </div>
        <div class="dl-actions">
          <a class="dl-btn${item.url ? "" : " is-disabled"}" href="${item.url || "#"}" ${
            item.filename ? `download="${item.filename}"` : ""
          }>${item.url ? "立即下载" : "暂未提供（构建中）"}</a>
          ${
            item.sha256
              ? `<button type="button" class="sha-toggle" data-target="${shaId}">查看 SHA-256</button>`
              : ""
          }
        </div>
        ${
          item.sha256
            ? `<div class="sha-box" id="${shaId}">SHA-256: ${item.sha256}</div>`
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
    try {
      const res = await fetch("./releases.json", { cache: "no-store" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const manifest = await res.json();
      renderDownloads(manifest, recId);
    } catch (err) {
      const grid = document.getElementById("download-grid");
      if (grid) {
        grid.innerHTML = `<p style="color:#b42318">版本清单加载失败，请稍后刷新重试。</p>`;
      }
    }
  }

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

  const previewLightbox = document.getElementById("preview-lightbox");
  const openPreviewBtn = document.getElementById("open-preview-lightbox");
  const closePreviewBtn = document.getElementById("preview-lightbox-close");

  function openPreviewLightbox() {
    if (!previewLightbox) return;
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

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      closeContactModal();
      closePreviewLightbox();
    }
  });

  init();
})();
