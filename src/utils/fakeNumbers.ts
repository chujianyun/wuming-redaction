// What the fake numbers look like. Mirrors `src-tauri/src/redactor/fake_numbers.rs`, which explains
// each format; both are checked by `e2e/fixtures-fake-number-cases.json`.

import type { EntityCategory } from "../types";
import { validIdCard, validLuhn, validUscc } from "./suspectRules";

const pad = (n: number, width: number) => String(n).padStart(width, "0");
const PLATE_LETTERS = "XYZWVUT";

/** The `n`th (from 1) fake for `orig`, or null for categories that are not numbers. */
export function nthFakeNumber(category: EntityCategory, orig: string, n: number): string | null {
  const serial = 1000 + n;
  switch (category) {
    case "phone": {
      if (/^[48]00/.test(orig)) return `400-2${pad(Math.floor(serial / 10000), 2)}-${pad(serial % 10000, 4)}`;
      if (/^[0(（]/.test(orig)) return `012-${pad(serial, 8)}`;
      const digits = `109${pad(139000 + n, 8)}`;
      const sep = orig.includes("-") ? "-" : orig.includes(" ") ? " " : "";
      return [digits.slice(0, 3), digits.slice(3, 7), digits.slice(7)].join(sep);
    }
    case "license_plate": {
      const block = Math.min(Math.floor((n - 1) / 9999), PLATE_LETTERS.length - 1);
      return `京A${PLATE_LETTERS[block]}${pad(n - block * 9999, 4)}X`;
    }
    case "id_card": {
      if (/^[A-Za-z]{0,2}\d{7,10}$/.test(orig)) {
        return `${/^[A-Za-z]/.test(orig) ? orig[0].toUpperCase() : ""}${pad(serial, 7)}X`;
      }
      const days = Math.floor((n - 1) / 999);
      const year = 1990 + Math.floor(days / 99);
      const tail = `13${pad((days % 99) + 1, 2)}${pad(((n - 1) % 999) + 1, 3)}`;
      return orig.length === 15 ? `110101${pad(year % 100, 2)}${tail}` : `110101${year}${tail}X`;
    }
    case "bank_card":
      return `6222000000${pad(serial, 6)}`;
    case "credit_code":
      return `91310000MA${pad(serial, 7)}V`;
    case "account":
      return `示例账号${pad(n, 2)}`;
    default:
      return null;
  }
}

/** Whether the value would pass as a real ID number, bank card or credit code. */
export function passesAChecksum(value: string): boolean {
  const digits = value.replace(/[A-Za-z]+$/, "");
  return (
    (/^\d{17}[\dXx]$/.test(value) && validIdCard(value)) ||
    (/^\d{16,19}$/.test(digits) && validLuhn(digits)) ||
    (/^[0-9A-HJ-NPQRTUWXY]{18}$/.test(value) && validUscc(value))
  );
}

/** Whether the detection rules should leave `value` alone because it is one of our own fakes. */
export function isOwnFake(category: EntityCategory, value: string): boolean {
  switch (category) {
    case "bank_card":
      return /^62220000000\d{5}$/.test(value) && !validLuhn(value);
    case "phone":
      return /^400-200-[1-9]\d{3}$/.test(value);
    case "account":
      return /^示例账号\d{2,}$/.test(value);
    default:
      return false;
  }
}
