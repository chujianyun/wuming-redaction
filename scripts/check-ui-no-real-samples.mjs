#!/usr/bin/env node
// Static guard preventing real place names, real local government organs, real gov domains,
// or user-feedback phone numbers from leaking back into user-facing UI / website copy.
// Excludes core recognition dictionaries (`cnRegionsData.ts`, `regionRules.ts`, `publicOrgRules.ts`, etc.).

import fs from "node:fs";
import path from "node:path";

const ROOTS = ["src", "website"];
const EXCLUDED_FILES = new Set([
  "src/utils/cnRegionsData.ts",
  "src/utils/regionRules.ts",
  "src/utils/publicOrgRules.ts",
  "src/utils/generalOrgRules.ts",
  "src/utils/suspectRules.ts",
  "src/utils/contactRules.ts",
  "src/utils/docNoRules.ts",
  "src/utils/synthetic.ts",
  "src/utils/addressRules.ts",
]);

const TEXT_EXTS = new Set([".ts", ".tsx", ".js", ".jsx", ".html", ".json", ".txt", ".css"]);

const BANNED_PATTERNS = [
  { label: "真实地名（云南）", re: /云南/ },
  { label: "真实地名（楚雄）", re: /楚雄/ },
  { label: "真实地名（永仁）", re: /永仁/ },
  { label: "真实地名（莲池乡）", re: /莲池乡/ },
  { label: "真实地名（大理）", re: /大理/ },
  { label: "真实地名（景哈哈尼族乡）", re: /景哈哈尼族/ },
  { label: "真实地名（禄丰市）", re: /禄丰市/ },
  { label: "真实地名（栋川镇）", re: /栋川镇/ },
  { label: "真实地名（彝海街道）", re: /彝海街道/ },
  { label: "真实地名（攀枝花市）", re: /攀枝花市/ },
  { label: "真实地名（丽江）", re: /丽江/ },
  { label: "真实地名（宁蒗）", re: /宁蒗/ },
  { label: "真实地名（昆明/官渡/春城路）", re: /昆明|官渡区|春城路/ },
  { label: "真实地名（大把关村委会）", re: /大把关村委会/ },
  { label: "真实地名（杭州星河）", re: /杭州星河/ },
  { label: "真实政府域名（cxz.gov.cn）", re: /cxz\.gov\.cn/i },
  { label: "真实反馈电话/云南区号", re: /08883152688|0878-3012345/ },
  { label: "云南真实身份证行政码", re: /5301021990/ },
  { label: "真实地方文号代字（云财预/楚办字/浙政发）", re: /云财预|楚办字|浙政发/ },
  { label: "易关联真实公司（华南电网）", re: /华南电网/ },
  { label: "云南车牌示例（云A）", re: /云A[·•\- ]?12345/ },
];

function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith(".") || entry.name === "node_modules" || entry.name === "dist") continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(full, out);
    } else if (TEXT_EXTS.has(path.extname(entry.name))) {
      out.push(full);
    }
  }
  return out;
}

const findings = [];
for (const root of ROOTS) {
  for (const file of walk(root)) {
    const norm = file.split(path.sep).join("/");
    if (EXCLUDED_FILES.has(norm)) continue;
    const content = fs.readFileSync(file, "utf8");
    const lines = content.split(/\r?\n/);
    lines.forEach((line, idx) => {
      for (const rule of BANNED_PATTERNS) {
        if (rule.re.test(line)) {
          findings.push({
            file: norm,
            line: idx + 1,
            label: rule.label,
            snippet: line.trim().slice(0, 120),
          });
        }
      }
    });
  }
}

if (findings.length > 0) {
  console.error(`FAIL: found ${findings.length} real-entity sample leak(s) in user-facing files:`);
  for (const f of findings) {
    console.error(`  - ${f.file}:${f.line} [${f.label}] ${f.snippet}`);
  }
  process.exit(1);
}

console.log(`PASS: scanned ${ROOTS.join(", ")} (excluding ${EXCLUDED_FILES.size} dictionary modules) — 0 real-entity sample leaks.`);
