// Endless supply of natural-looking fake names. 1:1 mirror of `src-tauri/src/redactor/fake_names.rs`.
//
// Every source hands out its handwritten pool first, then builds names as `head + middle* + tail`.
// Heads, middles and tails never share a character (across all sources), so a built name cannot start
// inside another one, nor be the first half of a longer one. Text that follows a name, digits
// included, can therefore never change what it restores to.

import { isAdminRegionStem } from "./regionRules";
import { handwrittenNames } from "./synthetic";

const NATURE_HEADS = "青碧翠星雪霞秋春晨金银紫蓝玉彩芳朝暖";
const NATURE_MIDDLES = "松竹梅兰桂枫柳荷菊桃杏梨莲鹤鹭雁鹿石";
const BRAND_MIDDLES = "元凌嘉联博凯恒华";

/** The characters a built name is made of. */
export interface Parts {
  heads: string;
  middles: string;
  tails: string;
  /** Middles in the shortest form: places may be `青溪`, people are always `沈文远`. */
  minMiddles: number;
}

const nature = (tails: string): Parts => ({ heads: NATURE_HEADS, middles: NATURE_MIDDLES, tails, minMiddles: 0 });
const brand = (tails: string): Parts => ({ heads: NATURE_HEADS, middles: BRAND_MIDDLES, tails, minMiddles: 0 });

export const PLACE = nature("溪湾湖潭泉谷岭坡洲桥塘川峰岩滩浦渡坪");
export const ROAD = nature("和安宁康泰盛顺兴");
export const COMPOUND = nature("庭居台阁轩榭廊");
export const PUBLIC_ORG = nature("樱榆槐棠杉柏桦蕾叶禾");
export const BRAND = brand("达隆昌鼎信诚源通腾创");
export const PROJECT = brand("帆航舟翼帜");
export const PERSON: Parts = {
  heads:
    "沈顾周许陆苏秦何宋唐谢韩傅梁曹彭魏孟严段邵董任袁施卢夏钟邱邹熊薛雷冯邓潘杜戴贺郑吴徐孙罗郭蔡贾丁崔谭廖范汪田姚侯龚常钱万",
  middles: "文思志晓雨子书若知明俊立",
  tails: "远然涵琪杰宇琳怡妍洁飞敏辉彬哲楠悦航峰宁",
  minMiddles: 1,
};

const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b));

/** The `index`-th built name; consecutive indexes look unrelated. `null` when it repeats a middle. */
function build(parts: Parts, seed: number, index: number): string | null {
  const { heads, middles, tails } = parts;
  let count = parts.minMiddles;
  let size = heads.length * middles.length ** count * tails.length;
  while (index >= size) {
    index -= size;
    count += 1;
    size *= middles.length;
  }
  let stride = Math.floor((size * 5) / 8) + 1;
  while (gcd(stride, size) !== 1) stride += 1;
  let rest = ((seed % size) + index * stride) % size;
  const take = (from: string): string => {
    const c = from[rest % from.length];
    rest = Math.floor(rest / from.length);
    return c;
  };
  const tail = take(tails);
  let name = take(heads);
  for (let i = 0; i < count; i += 1) {
    const middle = take(middles);
    if (name.includes(middle)) return null;
    name += middle;
  }
  return name + tail;
}

let handwritten: Set<string> | null = null;

/** Handwritten names and real regions a built name must not contain: `青松` would end early inside `青松溪`. */
function containsKnownName(name: string): boolean {
  handwritten ??= new Set(handwrittenNames());
  for (let i = 0; i < name.length; i += 1) {
    for (let j = i + 2; j <= name.length; j += 1) {
      const part = name.slice(i, j);
      if (handwritten.has(part) || isAdminRegionStem(part)) return true;
    }
  }
  return false;
}

type IsFree = (name: string) => boolean;

/** Hands out names one by one, never the same one twice. */
export class NameSource {
  private poolCursor = 0;
  private buildCursor = 0;

  constructor(
    private readonly seed: number,
    private readonly pool: readonly string[],
    private readonly parts: Parts
  ) {}

  /** The next handwritten name `isFree` accepts, while there are any. */
  nextHandwritten(isFree: IsFree): string | null {
    while (this.poolCursor < this.pool.length) {
      const name = this.pool[((this.seed % this.pool.length) + this.poolCursor) % this.pool.length];
      this.poolCursor += 1;
      if (isFree(name)) return name;
    }
    return null;
  }

  nextBuilt(isFree: IsFree): string {
    for (;;) {
      const name = build(this.parts, this.seed, this.buildCursor);
      this.buildCursor += 1;
      if (name && !containsKnownName(name) && isFree(name)) return name;
    }
  }

  next(isFree: IsFree): string {
    return this.nextHandwritten(isFree) ?? this.nextBuilt(isFree);
  }
}

const ENGLISH_FIRST = [
  "Adam", "Alice", "Brian", "Cathy", "Daniel", "Emma", "Frank", "Grace", "Henry", "Irene", "Jack", "Karen",
  "Leo", "Mia", "Nora", "Oscar", "Paul", "Ruby", "Sam", "Tina", "Victor", "Wendy", "Yvonne", "Zoe",
];
const ENGLISH_LAST = [
  "Bai", "Cao", "Deng", "Fang", "Gong", "Hou", "Jiang", "Kong", "Liao", "Meng", "Ning", "Ouyang",
  "Peng", "Qiu", "Ren", "Shao", "Tang", "Wei", "Xie", "Yan", "Zeng", "Zhong", "Zou",
];

/** `Alice Meng`, then `Alice B. Meng`, `Alice B. C. Meng`, ... */
export function englishName(seed: number, index: number): string {
  const pairs = ENGLISH_FIRST.length * ENGLISH_LAST.length;
  let size = pairs;
  let initials = 0;
  while (index >= size) {
    index -= size;
    size *= 26;
    initials += 1;
  }
  let rest = ((seed % size) + index) % size;
  // 24 and 23 share no factor, so the first 552 pairs are all different.
  const pair = rest % pairs;
  rest = Math.floor(rest / pairs);
  let name = ENGLISH_FIRST[pair % ENGLISH_FIRST.length];
  for (let i = 0; i < initials; i += 1) {
    name += ` ${String.fromCharCode(65 + (rest % 26))}.`;
    rest = Math.floor(rest / 26);
  }
  return `${name} ${ENGLISH_LAST[pair % ENGLISH_LAST.length]}`;
}
