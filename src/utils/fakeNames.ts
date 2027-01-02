// 1:1 TypeScript mirror of `src-tauri/src/redactor/fake_names.rs` (Feedback #147).
// Combinatorial collision-free synthetic Chinese name generator with real admin-region exclusion.

import { CN_ADMIN_REGIONS_RAW } from "./cnRegionsData";

let cachedRealRegionStems: Set<string> | null = null;

export function realAdminRegionStems(): Set<string> {
  if (cachedRealRegionStems) return cachedRealRegionStems;
  const sufs = [
    "特别行政区",
    "自治区",
    "自治州",
    "自治县",
    "自治旗",
    "省",
    "市",
    "州",
    "县",
    "区",
    "盟",
    "旗",
  ];
  const set = new Set<string>();
  for (const raw of CN_ADMIN_REGIONS_RAW.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    set.add(line);
    for (const suf of sufs) {
      if (line.endsWith(suf) && line.length - suf.length >= 2) {
        set.add(line.slice(0, -suf.length));
        break;
      }
    }
  }
  cachedRealRegionStems = set;
  return set;
}

export function isRealAdminRegionStem(name: string): boolean {
  return realAdminRegionStems().has(name);
}

export interface NameParts {
  heads: readonly string[];
  middles: readonly string[];
  tails: readonly string[];
}

function chars(s: string): readonly string[] {
  return Array.from(s);
}

export const PLACE_PARTS: NameParts = {
  heads: chars(
    "清云青松南东白翠兰锦北枫碧银晨烟霜霁岚秋春苍丹素澄幽静朗明晴霞梅桃杏桐杉樟桑菊鹤鹭雁鸥凤鹿风露星月曦晚初微远浅深寒暖逸轻灵秀雅舒恬旷悠澈湛莹瑶琳"
  ),
  middles: chars("和安平宁清静明朗悠然舒逸雅韵轻柔婉润煦晖晴岚碧翠"),
  tails: chars(
    "澜汀渚岫溪涧湾潭坡谷坞洲川泉壑岭崖峰峦岗坪原野陂塘泽畔岸浦矶滨溟渊澄漪涟泓漾洄沧岚霭霞霓霖霁霏霄羽轩"
  ),
};

export const BRAND_PARTS: NameParts = {
  heads: chars(
    "启远瀚澄锦星朗博睿天青恒明盛景清融嘉泰宏领聚卓信瑞安华鸿正鼎祥荣德兴昌永康汇泽耀诚裕丰润达通顺捷宇"
  ),
  middles: chars("华泰安和明远盛达润泽诚兴"),
  tails: chars(
    "明景海观程耀润雅行工岚远德华源通禾和图航力达丰泰宇盛瑞荣昌泽诚捷宏博裕恒顺安康铭晟轩跃驰"
  ),
};

export const PUBLIC_ORG_PARTS: NameParts = {
  heads: chars("青白翠霜紫玉海银雪金幽碧晴暖星云竹汀苇松柳桂秋兰梅荷枫柏杉桐"),
  middles: chars("清和安宁润泽明朗"),
  tails: chars("桐桦柏枫藤兰棠杉松桂禾荷川阳澜影岸涛香泉韵轩林溪坡坞洲汀"),
};

export const ROAD_PARTS: NameParts = {
  heads: chars("清弘兴建德广育振向迎滨顺福宁致瑞宏通景裕昌永康汇明安泰和盛达"),
  middles: chars("安和平宁康泰"),
  tails: chars("风文业胜安才华阳宾河达康远和兴明民盛宁泽昌顺通泰瑞宏润朗"),
};

export const COMPOUND_PARTS: NameParts = {
  heads: chars("景栖望听润瑞御怡书翰澜溪翠梧芳春映临清逸鸿熙风澄锦雅悦星"),
  middles: chars("和雅清润明景"),
  tails: chars("澜云岳风泽景香林湾谷微桐华晖月溪韵禧和雅悦居轩庭阁"),
};

const PERSON_SURNAMES = chars(
  "林沈顾周许陆苏程秦何宋唐江谢韩傅梁叶方曹彭魏陶姜孟严段邵董任袁施卢夏钟邱邹熊薛雷"
);
const PERSON_GIVEN_1 = chars(
  "致知明砚景承念书朗思清叙鹤婉沐临晏归长安云令修舒启文星青疏慕鸣"
);
const PERSON_GIVEN_2 = chars(
  "远微川清行泽安瑶之源和白鸣宁风如舟节曜漪澜起仪怀山德松桐晏"
);

function gcd(a: number, b: number): number {
  let x = Math.abs(a);
  let y = Math.abs(b);
  while (y !== 0) {
    const t = x % y;
    x = y;
    y = t;
  }
  return x;
}

function coprimeStride(modulus: number, seed: number): number {
  if (modulus <= 1) return 1;
  let step = Math.max(1, Math.abs(seed) % modulus) | 1;
  step = (step + Math.floor((modulus * 37) / 100) + 13) % modulus;
  if (step === 0) step = 1;
  while (gcd(step, modulus) !== 1) {
    step = (step + 1) % modulus;
    if (step === 0) step = 1;
  }
  return step;
}

export function buildCombinatorialName(
  parts: NameParts,
  seed: number,
  index: number
): string | null {
  const { heads, middles, tails } = parts;
  const twoSpace = heads.length * tails.length;
  if (index < twoSpace) {
    const stride = coprimeStride(twoSpace, seed);
    const offset = Math.abs(seed) % twoSpace;
    const slot = (offset + (index % twoSpace) * stride) % twoSpace;
    const h = heads[Math.floor(slot / tails.length)];
    const t = tails[slot % tails.length];
    if (h === t) return null;
    return `${h}${t}`;
  }

  const threeSpace = heads.length * middles.length * tails.length;
  const idx3 = index - twoSpace;
  if (idx3 >= threeSpace) return null;
  const stride = coprimeStride(threeSpace, (Math.imul(seed, 31) + 7) >>> 0);
  const offset = Math.abs(seed) % threeSpace;
  const slot = (offset + (idx3 % threeSpace) * stride) % threeSpace;
  const tailIdx = slot % tails.length;
  const rem = Math.floor(slot / tails.length);
  const midIdx = rem % middles.length;
  const headIdx = Math.floor(rem / middles.length);
  const h = heads[headIdx];
  const m = middles[midIdx];
  const t = tails[tailIdx];
  if (h === m || m === t || h === t) return null;
  return `${h}${m}${t}`;
}

export function nextCombinatorialName(
  parts: NameParts,
  seed: number,
  cursorBox: { value: number },
  isFree: (cand: string) => boolean
): string | null {
  const total =
    parts.heads.length * parts.tails.length +
    parts.heads.length * parts.middles.length * parts.tails.length;
  const maxProbes = 200_000;
  for (let p = 0; p < maxProbes; p += 1) {
    const idx = cursorBox.value;
    cursorBox.value += 1;
    const cand = buildCombinatorialName(parts, seed, idx);
    if (cand === null) {
      if (idx >= total) return null;
      continue;
    }
    if (!isRealAdminRegionStem(cand) && isFree(cand)) {
      return cand;
    }
  }
  return null;
}

export function nextCombinatorialPerson(
  seed: number,
  cursorBox: { value: number },
  isFree: (cand: string) => boolean
): string | null {
  const total = PERSON_SURNAMES.length * PERSON_GIVEN_1.length * PERSON_GIVEN_2.length;
  const stride = coprimeStride(total, (seed + 17) >>> 0);
  const offset = Math.abs(seed) % total;
  for (let p = 0; p < 50_000; p += 1) {
    if (cursorBox.value >= total) return null;
    const idx = cursorBox.value;
    cursorBox.value += 1;
    const slot = (offset + idx * stride) % total;
    const c2 = PERSON_GIVEN_2[slot % PERSON_GIVEN_2.length];
    const rem = Math.floor(slot / PERSON_GIVEN_2.length);
    const c1 = PERSON_GIVEN_1[rem % PERSON_GIVEN_1.length];
    const sn = PERSON_SURNAMES[Math.floor(rem / PERSON_GIVEN_1.length)];
    if (sn === c1 || c1 === c2 || sn === c2) continue;
    const given = `${c1}${c2}`;
    if (isRealAdminRegionStem(given)) continue;
    const full = `${sn}${c1}${c2}`;
    if (!isRealAdminRegionStem(full) && isFree(full)) {
      return full;
    }
  }
  return null;
}
