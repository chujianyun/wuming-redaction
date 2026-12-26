//! What the fake numbers look like: phones, plates, IDs, bank cards, credit codes and accounts.
//! Each kind uses a form the numbering rules leave no room for, so a fake is unlikely to belong to
//! a real person or company. Rules change and some are only partly public, so this is not a promise.
//!
//! Mirrored by `src/utils/fakeNumbers.ts`; both are checked by `e2e/fixtures-fake-number-cases.json`.

use crate::domain::EntityCategory;
use crate::redactor::rules::{is_valid_cn_id_card, is_valid_luhn, is_valid_uscc};

/// The `n`th (from 1) fake for `orig`, or `None` for categories that are not numbers.
/// Callers skip values that are taken or that `passes_a_checksum`.
pub fn nth_fake_number(category: EntityCategory, orig: &str, n: usize) -> Option<String> {
    let serial = 1000 + n;
    Some(match category {
        EntityCategory::Phone => {
            if orig.starts_with("400") || orig.starts_with("800") {
                // 4002-4005 are not in the list of assigned 400 numbers (2017 numbering plan).
                format!("400-2{:02}-{:04}", serial / 10_000, serial % 10_000)
            } else if orig.starts_with(['0', '(', '（']) {
                // 012 is not an area code, and local numbers start with 2-8 (same plan).
                format!("012-{serial:08}")
            } else {
                // 109 is listed as spare (same plan).
                let digits = format!("109{:08}", 139_000 + n);
                let (a, b, c) = (&digits[..3], &digits[3..7], &digits[7..]);
                if orig.contains('-') {
                    format!("{a}-{b}-{c}")
                } else if orig.contains(' ') {
                    format!("{a} {b} {c}")
                } else {
                    digits
                }
            }
        }
        EntityCategory::LicensePlate => {
            // A 6-character serial never has letters at both ends (GA 36-2018, tables 3, 5 and 6).
            // I and O are not used either, but they are too easy to misread as 1 and 0.
            const LETTERS: &[u8] = b"XYZWVUT";
            let block = ((n - 1) / 9_999).min(LETTERS.len() - 1);
            format!("京A{}{:04}X", LETTERS[block] as char, n - block * 9_999)
        }
        EntityCategory::IdCard if is_permit_number(orig) => {
            // Ordinary passports end in a digit. Not confirmed for every kind of permit.
            let letter: String = orig.chars().take(1).filter(char::is_ascii_alphabetic).collect();
            format!("{}{serial:07}X", letter.to_ascii_uppercase())
        }
        EntityCategory::IdCard => {
            // There is no 13th month (GB 11643-1999, 5.1.2).
            let (seq, days) = ((n - 1) % 999 + 1, (n - 1) / 999);
            let (day, year) = (days % 99 + 1, 1990 + days / 99);
            if orig.len() == 15 {
                format!("110101{:02}13{day:02}{seq:03}", year % 100)
            } else {
                format!("110101{year}13{day:02}{seq:03}X")
            }
        }
        // Numbers with a valid check digit are skipped by the caller.
        EntityCategory::BankCard => format!("6222000000{serial:06}"),
        // I, O, Z, S and V are not used (GB 32100-2015, 4.1).
        EntityCategory::CreditCode => format!("91310000MA{serial:07}V"),
        EntityCategory::Account => format!("示例账号{n:02}"),
        _ => return None,
    })
}

/// Passport or travel permit: up to two letters, then 7-10 digits.
fn is_permit_number(orig: &str) -> bool {
    let digits = orig.trim_start_matches(|c: char| c.is_ascii_alphabetic());
    orig.len() - digits.len() <= 2 && (7..=10).contains(&digits.len()) && all_digits(digits)
}

/// Whether the value would pass as a real ID number, bank card or credit code. All three are
/// checked for every kind: an ID number without its final X can also happen to pass as a bank card.
pub fn passes_a_checksum(value: &str) -> bool {
    let digits = value.trim_end_matches(|c: char| c.is_ascii_alphabetic());
    is_valid_cn_id_card(value) || is_valid_luhn(digits) || is_valid_uscc(value)
}

/// Whether the detection rules should leave `value` alone because it is one of our own fakes.
/// Only needed for kinds the rules would otherwise pick up again. Kept to the exact formats and
/// ranges handed out first: redacting a fake twice is harmless, missing a real value is not.
pub fn is_own_fake(category: EntityCategory, value: &str) -> bool {
    match category {
        EntityCategory::BankCard => {
            value.strip_prefix("62220000000").is_some_and(|r| r.len() == 5 && all_digits(r))
                && !is_valid_luhn(value)
        }
        EntityCategory::Phone => value
            .strip_prefix("400-200-")
            .is_some_and(|r| r.len() == 4 && all_digits(r) && !r.starts_with('0')),
        EntityCategory::Account => {
            value.strip_prefix("示例账号").is_some_and(|r| r.len() >= 2 && all_digits(r))
        }
        _ => false,
    }
}

fn all_digits(s: &str) -> bool {
    s.bytes().all(|b| b.is_ascii_digit())
}
