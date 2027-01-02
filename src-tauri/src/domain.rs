use crate::redactor::table_fields::TableField;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EntityCategory {
    Org,
    Person,
    Project,
    Term,
    Phone,
    IdCard,
    BankCard,
    CreditCode,
    Email,
    Address,
    Region,
    LicensePlate,
    Account,
    Amount,
    DocNo,
    Date,
    Secret,
    Ip,
    Domain,
    Url,
    Sensitive,
    Custom,
}

pub fn is_valid_custom_tag_code(code: &str) -> bool {
    let mut chars = code.trim().chars();
    matches!(chars.next(), Some(c) if ('\u{4E00}'..='\u{9FA5}').contains(&c))
        && chars.next().is_none()
}

impl EntityCategory {
    pub fn code(self) -> &'static str {
        match self {
            Self::Org => "企",
            Self::Person => "人",
            Self::Project => "项",
            Self::Term => "词",
            Self::Phone => "号",
            Self::IdCard => "证",
            Self::BankCard => "卡",
            Self::CreditCode => "码",
            Self::Email => "邮",
            Self::Address => "址",
            Self::Region => "区",
            Self::LicensePlate => "车",
            Self::Account => "账",
            Self::Amount => "金",
            Self::DocNo => "文",
            Self::Date => "日",
            Self::Secret => "密",
            Self::Ip => "网",
            Self::Domain => "域",
            Self::Url => "链",
            Self::Sensitive => "敏",
            Self::Custom => "自",
        }
    }

    pub fn from_code(code: &str) -> Option<Self> {
        match code.trim() {
            "企" => Some(Self::Org),
            "人" => Some(Self::Person),
            "项" => Some(Self::Project),
            "词" => Some(Self::Term),
            "号" => Some(Self::Phone),
            "证" => Some(Self::IdCard),
            "卡" => Some(Self::BankCard),
            "码" => Some(Self::CreditCode),
            "邮" => Some(Self::Email),
            "址" => Some(Self::Address),
            "区" => Some(Self::Region),
            "车" => Some(Self::LicensePlate),
            "账" => Some(Self::Account),
            "金" => Some(Self::Amount),
            "文" => Some(Self::DocNo),
            "日" => Some(Self::Date),
            "密" => Some(Self::Secret),
            "网" => Some(Self::Ip),
            "域" => Some(Self::Domain),
            "链" => Some(Self::Url),
            "敏" => Some(Self::Sensitive),
            "自" => Some(Self::Custom),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MatchSource {
    Model = 1,
    Regex = 2,
    Dict = 3,
}

impl MatchSource {
    pub fn priority(self) -> u8 {
        self as u8
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum RedactionMode {
    #[default]
    Placeholder,
    Synthetic,
    Mask,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum PlaceholderStyle {
    #[default]
    Hex,
    Lenticular,
}

pub fn format_alias_suffix(alias_slot: usize) -> String {
    if alias_slot == 0 {
        return String::new();
    }
    let mut n = alias_slot;
    let mut chars = Vec::new();
    while n > 0 {
        let rem = (n - 1) % 26;
        chars.push((b'a' + rem as u8) as char);
        n = (n - 1) / 26;
    }
    chars.into_iter().rev().collect()
}

impl PlaceholderStyle {
    pub fn brackets(self) -> (&'static str, &'static str) {
        match self {
            Self::Hex => ("〔", "〕"),
            Self::Lenticular => ("【", "】"),
        }
    }

    pub fn format_token(self, category: EntityCategory, index: usize) -> String {
        self.format_token_with_code(category.code(), index)
    }

    pub fn format_token_with_code(self, code: &str, index: usize) -> String {
        let (lb, rb) = self.brackets();
        format!("{lb}{code}{index:02}{rb}")
    }

    pub fn format_alias_token_with_code(self, code: &str, index: usize, alias_slot: usize) -> String {
        let (lb, rb) = self.brackets();
        let suffix = format_alias_suffix(alias_slot);
        format!("{lb}{code}{index:02}{suffix}{rb}")
    }
}

/// Fixed-point scaling unit for user-defined proportional amount scaling (`10_000 == 1.0`).
/// Keeps `RuleConfig` / `AppSettings` `Eq`-compatible with zero floating-point drift.
pub const AMOUNT_SCALE_UNIT: u32 = 10_000;
/// Minimum allowed custom scale factor (`0.01`).
pub const AMOUNT_SCALE_MIN_FIXED: u32 = 100;
/// Maximum allowed custom scale factor (`1000.0`).
pub const AMOUNT_SCALE_MAX_FIXED: u32 = 10_000_000;

/// Normalizes a user-configured fixed-point scale factor (ten-thousandths).
/// Rejects values outside `[0.01, 1000.0]` and exact `1.0` (`10_000`, which would not redact).
pub fn normalize_custom_scale_fixed(raw: Option<u32>) -> Option<u32> {
    raw.filter(|&v| {
        (AMOUNT_SCALE_MIN_FIXED..=AMOUNT_SCALE_MAX_FIXED).contains(&v) && v != AMOUNT_SCALE_UNIT
    })
}

/// One switch per kind of sensitive content.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", from = "StoredRuleConfig")]
pub struct RuleConfig {
    pub person: bool,
    pub org: bool,
    pub org_general: bool,
    pub phone: bool,
    pub id_card: bool,
    pub passport: bool,
    pub bank_card: bool,
    pub credit_code: bool,
    pub email: bool,
    pub license_plate: bool,
    pub social_account: bool,
    pub amount: bool,
    pub doc_no: bool,
    pub date_year: bool,
    pub date_month: bool,
    pub date_day: bool,
    pub region_admin: bool,
    pub region_town: bool,
    pub region_address: bool,
    pub region_merge_adjacent: bool,
    pub region_merge_org_suffix: bool,
    pub secret: bool,
    pub ip: bool,
    pub public_ip: bool,
    pub domain: bool,
    pub url: bool,
    pub shared_mapping: bool,
    pub placeholder_style: PlaceholderStyle,
    pub keep_amount_unit: bool,
    pub keep_entity_suffix: bool,
    pub redaction_mode: RedactionMode,
    pub amount_proportional_scale: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub amount_scale_custom_factor: Option<u32>,
    #[serde(default)]
    pub amount_scale_seed_offset: u32,
    pub link_alias_tokens: bool,
}

impl RuleConfig {
    /// Projects, addresses and custom terms have no switch of their own, so they are always on.
    pub fn allows(&self, category: EntityCategory) -> bool {
        match category {
            EntityCategory::Person => self.person,
            EntityCategory::Org => self.org,
            EntityCategory::Phone => self.phone,
            EntityCategory::IdCard => self.id_card || self.passport,
            EntityCategory::BankCard => self.bank_card,
            EntityCategory::CreditCode => self.credit_code,
            EntityCategory::Email => self.email,
            EntityCategory::LicensePlate => self.license_plate,
            EntityCategory::Account => self.social_account,
            EntityCategory::Amount => self.amount,
            EntityCategory::DocNo => self.doc_no,
            EntityCategory::Date => self.any_date(),
            EntityCategory::Region => self.any_region(),
            EntityCategory::Secret => self.secret,
            EntityCategory::Ip => self.ip || self.public_ip,
            EntityCategory::Domain => self.domain,
            EntityCategory::Url => self.url,
            EntityCategory::Project
            | EntityCategory::Term
            | EntityCategory::Address
            | EntityCategory::Sensitive
            | EntityCategory::Custom => true,
        }
    }

    /// The must-redact dictionary only yields to the person and organisation switches: a number
    /// the user listed by hand is redacted even when that kind of number is switched off.
    pub fn allows_dict_term(&self, category: EntityCategory) -> bool {
        !matches!(category, EntityCategory::Person | EntityCategory::Org) || self.allows(category)
    }

    pub fn any_contact(&self) -> bool {
        self.phone
            || self.id_card
            || self.passport
            || self.bank_card
            || self.credit_code
            || self.email
            || self.license_plate
            || self.social_account
    }

    pub fn any_date(&self) -> bool {
        self.date_year || self.date_month || self.date_day
    }

    pub fn any_region(&self) -> bool {
        self.region_admin || self.region_town
    }

    /// The local models look for people and organisations.
    pub fn uses_model(&self) -> bool {
        self.person || self.org
    }

    /// Returns the validated user-specified proportional amount scale factor (`f64`), if set.
    pub fn custom_scale_factor_f64(&self) -> Option<f64> {
        normalize_custom_scale_fixed(self.amount_scale_custom_factor)
            .map(|v| (v as f64) / (AMOUNT_SCALE_UNIT as f64))
    }
}

/// Reads settings from any version. Up to v0.3.4 one switch covered several kinds (`orgPerson`,
/// `contact`, `tech`, and `amount` also covered document numbers); each kind inherits it.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoredRuleConfig {
    org_person: Option<bool>,
    contact: Option<bool>,
    tech: Option<bool>,
    person: Option<bool>,
    org: Option<bool>,
    org_general: Option<bool>,
    phone: Option<bool>,
    id_card: Option<bool>,
    passport: Option<bool>,
    bank_card: Option<bool>,
    credit_code: Option<bool>,
    email: Option<bool>,
    license_plate: Option<bool>,
    social_account: Option<bool>,
    amount: Option<bool>,
    doc_no: Option<bool>,
    date: Option<bool>,
    date_year: Option<bool>,
    date_month: Option<bool>,
    date_day: Option<bool>,
    date_year_month: Option<bool>,
    date_full: Option<bool>,
    region: Option<bool>,
    region_admin: Option<bool>,
    region_town: Option<bool>,
    region_address: Option<bool>,
    region_merge_adjacent: Option<bool>,
    region_merge_org_suffix: Option<bool>,
    secret: Option<bool>,
    ip: Option<bool>,
    public_ip: Option<bool>,
    domain: Option<bool>,
    url: Option<bool>,
    shared_mapping: Option<bool>,
    placeholder_style: Option<PlaceholderStyle>,
    keep_amount_unit: Option<bool>,
    keep_entity_suffix: Option<bool>,
    redaction_mode: Option<RedactionMode>,
    amount_proportional_scale: Option<bool>,
    amount_scale_custom_factor: Option<u32>,
    amount_scale_seed_offset: Option<u32>,
    link_alias_tokens: Option<bool>,
}

impl From<StoredRuleConfig> for RuleConfig {
    fn from(s: StoredRuleConfig) -> Self {
        let pick = |own: Option<bool>, group: Option<bool>| own.or(group).unwrap_or(true);
        let org = pick(s.org, s.org_person);
        let region_admin = pick(s.region_admin, s.region);
        let region_town = pick(s.region_town, s.region);
        let region_address = s.region_address.unwrap_or_else(|| {
            if s.region_admin.is_some() || s.region_town.is_some() {
                region_admin || region_town
            } else {
                s.region.unwrap_or(true)
            }
        });
        Self {
            person: pick(s.person, s.org_person),
            org,
            org_general: s.org_general.unwrap_or(org),
            phone: pick(s.phone, s.contact),
            id_card: pick(s.id_card, s.contact),
            passport: pick(s.passport, s.contact),
            bank_card: pick(s.bank_card, s.contact),
            credit_code: pick(s.credit_code, s.contact),
            email: pick(s.email, s.contact),
            license_plate: pick(s.license_plate, s.contact),
            social_account: pick(s.social_account, s.contact),
            amount: pick(s.amount, None),
            doc_no: pick(s.doc_no, s.amount),
            date_year: pick(s.date_year, s.date),
            date_month: s
                .date_month
                .or(s.date_year_month)
                .or(s.date_full)
                .or(s.date)
                .unwrap_or(true),
            date_day: s.date_day.or(s.date_full).or(s.date).unwrap_or(true),
            region_admin,
            region_town,
            region_address,
            region_merge_adjacent: pick(s.region_merge_adjacent, None),
            region_merge_org_suffix: s.region_merge_org_suffix.unwrap_or(org),
            secret: pick(s.secret, s.tech),
            ip: pick(s.ip, s.tech),
            public_ip: s.public_ip.unwrap_or(false),
            domain: pick(s.domain, s.tech),
            url: pick(s.url, s.domain.or(s.tech)),
            shared_mapping: pick(s.shared_mapping, None),
            placeholder_style: s.placeholder_style.unwrap_or(PlaceholderStyle::Hex),
            keep_amount_unit: pick(s.keep_amount_unit, None),
            keep_entity_suffix: s.keep_entity_suffix.unwrap_or(true),
            redaction_mode: s.redaction_mode.unwrap_or(RedactionMode::Placeholder),
            amount_proportional_scale: s.amount_proportional_scale.unwrap_or(false),
            amount_scale_custom_factor: normalize_custom_scale_fixed(s.amount_scale_custom_factor),
            amount_scale_seed_offset: s.amount_scale_seed_offset.unwrap_or(0),
            link_alias_tokens: s.link_alias_tokens.unwrap_or(true),
        }
    }
}

impl Default for RuleConfig {
    fn default() -> Self {
        Self {
            person: true,
            org: true,
            org_general: true,
            phone: true,
            id_card: true,
            passport: true,
            bank_card: true,
            credit_code: true,
            email: true,
            license_plate: true,
            social_account: true,
            amount: true,
            doc_no: true,
            date_year: true,
            date_month: true,
            date_day: true,
            region_admin: true,
            region_town: true,
            region_address: true,
            region_merge_adjacent: true,
            region_merge_org_suffix: true,
            secret: true,
            ip: true,
            public_ip: false,
            domain: true,
            url: true,
            shared_mapping: true,
            placeholder_style: PlaceholderStyle::Hex,
            keep_amount_unit: true,
            keep_entity_suffix: true,
            redaction_mode: RedactionMode::Placeholder,
            amount_proportional_scale: false,
            amount_scale_custom_factor: None,
            amount_scale_seed_offset: 0,
            link_alias_tokens: true,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DictGroup {
    pub primary: String,
    #[serde(default)]
    pub aliases: Vec<String>,
    pub category: EntityCategory,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub custom_code: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub custom_replacement: Option<String>,
    #[serde(default)]
    pub auto_added: bool,
}

impl DictGroup {
    pub fn effective_code(&self) -> &str {
        self.custom_code
            .as_deref()
            .filter(|c| is_valid_custom_tag_code(c))
            .unwrap_or_else(|| self.category.code())
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Span {
    pub start: usize,
    pub end: usize,
    pub text: String,
    pub category: EntityCategory,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub custom_code: Option<String>,
    pub source: MatchSource,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub confidence: Option<f32>,
}

impl Span {
    pub fn effective_code(&self) -> &str {
        self.custom_code
            .as_deref()
            .filter(|c| is_valid_custom_tag_code(c))
            .unwrap_or_else(|| self.category.code())
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MappingEntry {
    pub token: String,
    pub orig: String,
    pub category: EntityCategory,
    pub source: MatchSource,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub confidence: Option<f32>,
}

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LayerHitStats {
    pub dict_count: usize,
    pub regex_count: usize,
    pub model_count: usize,
    pub low_confidence_count: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HiddenMetadataItem {
    pub kind: String,
    pub label: String,
    pub detail: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DocumentMetadataSummary {
    pub doc_path: String,
    pub doc_name: String,
    pub items: Vec<HiddenMetadataItem>,
    pub total_count: usize,
    #[serde(default)]
    pub image_count: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveredTerm {
    pub text: String,
    pub category: EntityCategory,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DocInput {
    pub id: String,
    pub name: String,
    pub content: String,
    /// Labelled values the reader found in tables. `None` for text that never was a table file.
    #[serde(default)]
    pub table_fields: Option<Vec<TableField>>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum RedactedSegment {
    Plain {
        text: String,
    },
    /// Looks sensitive but is left as is until the user decides.
    Suspect {
        text: String,
        category: EntityCategory,
        reason: String,
    },
    Token {
        token: String,
        orig: String,
        category: EntityCategory,
        source: MatchSource,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        confidence: Option<f32>,
    },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DocRedactionResult {
    pub doc_id: String,
    pub redacted_text: String,
    #[serde(default)]
    pub redacted_name_stem: String,
    pub segments: Vec<RedactedSegment>,
    pub mappings: Vec<MappingEntry>,
    pub secret_hits: Vec<String>,
    pub discovered_terms: Vec<DiscoveredTerm>,
    #[serde(default)]
    pub layer_stats: LayerHitStats,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ActiveModelBackendInfo {
    pub model_id: String,
    pub active_provider: ExecutionProviderKind,
    pub fell_back_to_cpu: bool,
    pub fallback_reason: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchRedactionOutput {
    pub results: Vec<DocRedactionResult>,
    pub global_mappings: Vec<MappingEntry>,
    pub discovered_terms: Vec<DiscoveredTerm>,
    #[serde(default)]
    pub active_inference_backends: Vec<ActiveModelBackendInfo>,
    #[serde(default)]
    pub model_warnings: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub amount_scale_factor: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", rename_all_fields = "camelCase")]
pub enum RestoreSegment {
    Plain {
        text: String,
    },
    Restored {
        token: String,
        orig: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        raw: Option<String>,
    },
    Fuzzy {
        raw: String,
        expected_token: String,
        orig: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        reason: Option<String>,
    },
    Unmatched {
        raw: String,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DocRestoreResult {
    pub doc_id: String,
    pub restored_text: String,
    pub segments: Vec<RestoreSegment>,
    pub exact_count: usize,
    pub fuzzy_count: usize,
    pub unmatched_count: usize,
    #[serde(default)]
    pub synthetic_mode: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum InstallOrigin {
    Builtin,
    Downloaded,
    ManualImport,
    LocalScan,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum VerificationStatus {
    Verified,
    UnverifiedCustom,
    Builtin,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InstalledModelMetadata {
    pub model_id: String,
    pub install_origin: InstallOrigin,
    pub verification_status: VerificationStatus,
    pub sha256: Option<String>,
    pub primary_file: String,
    pub installed_at: String,
    pub source_url: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OfflineModelInfo {
    pub id: String,
    pub name: String,
    pub size: String,
    pub ram_mb: u32,
    pub runtime: String,
    pub badge: String,
    pub badge_rec: bool,
    pub desc: String,
    pub installed: bool,
    pub enabled: bool,
    pub local_path: Option<String>,
    pub install_origin: Option<InstallOrigin>,
    pub verification_status: Option<VerificationStatus>,
    pub download_available: bool,
    pub artifact_filename: Option<String>,
    pub expected_bytes: Option<u64>,
    pub expected_sha256: Option<String>,
    pub installed_at: Option<String>,
    #[serde(default = "default_true")]
    pub engine_ready: bool,
    #[serde(default)]
    pub engine_note: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum ModelSelectMode {
    #[default]
    Single,
    Multi,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum ComputePreference {
    #[default]
    Auto,
    CpuOnly,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ExecutionProviderKind {
    Coreml,
    Metal,
    Directml,
    Cuda,
    Cpu,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ModelFitLevel {
    Recommended,
    Compatible,
    NotRecommended,
    InsufficientDisk,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelFitAssessment {
    pub level: ModelFitLevel,
    pub label: String,
    pub reason: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HardwareAccelerationInfo {
    pub os: String,
    pub arch: String,
    pub gpu_available: bool,
    pub gpu_name: Option<String>,
    pub compute_preference: ComputePreference,
    pub onnx_provider_chain: Vec<ExecutionProviderKind>,
    pub gguf_provider_chain: Vec<ExecutionProviderKind>,
    pub active_summary: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub total_ram_mb: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub available_ram_mb: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cpu_cores: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub available_disk_mb: Option<u64>,
}

fn default_settings_version() -> u32 {
    1
}

fn default_true() -> bool {
    true
}

fn default_enabled_model_ids() -> Vec<String> {
    vec!["astrlink".to_string()]
}

fn default_global_shortcut() -> String {
    "Alt+Shift+R".to_string()
}

fn default_active_profile_id() -> String {
    "default".to_string()
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum MappingHistoryStorage {
    #[default]
    MemoryOnly,
    EncryptedLocal,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum LegacyImportPromptMode {
    #[default]
    AskOnDegraded,
    AlwaysAsk,
    Never,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResidualFinding {
    pub file_name: String,
    pub part_path: String,
    pub token: String,
    pub orig: String,
    pub count: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileAuditResult {
    pub file_name: String,
    pub output_path: String,
    pub scanned_parts: usize,
    pub scrubbed_metadata_count: usize,
    pub stripped_exif_count: usize,
    pub unhandled_image_count: usize,
    pub residuals: Vec<ResidualFinding>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportAuditSummary {
    pub passed: bool,
    pub total_files: usize,
    pub total_scanned_parts: usize,
    pub total_scrubbed_metadata: usize,
    pub total_stripped_exif: usize,
    pub total_unhandled_images: usize,
    pub total_residual_hits: usize,
    pub files: Vec<FileAuditResult>,
    pub audited_at: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BurnSessionReport {
    pub cleared_onnx_cache_entries: usize,
    pub cleared_memory_history_entries: usize,
    pub removed_disk_history: bool,
    pub cleared_legacy_converters: usize,
    #[serde(default)]
    pub cleared_onnx_sessions: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchOperationProgress {
    pub op: String,
    pub current: usize,
    pub total: usize,
    pub file_name: String,
    pub stage: String,
    pub done: bool,
    pub cancelled: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum PlaceholderColorMode {
    #[default]
    Source,
    Category,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum ThemeMode {
    #[default]
    System,
    Light,
    Dark,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, Default)]
#[serde(rename_all = "kebab-case")]
pub enum DropEffectStyle {
    #[default]
    RedactSwipe,
    VaultShield,
    PrivacyScan,
    InkStamp,
    InkRipple,
    MagneticVortex,
    BubblePop,
    MechanicalCaps,
    PaperConfetti,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CustomTag {
    pub code: String,
    pub label: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppSettings {
    #[serde(default = "default_settings_version")]
    pub version: u32,
    #[serde(default)]
    pub strict_offline_mode: bool,
    #[serde(default)]
    pub custom_model_source_url: Option<String>,
    #[serde(default = "default_true")]
    pub offline_model_enabled: bool,
    #[serde(default)]
    pub model_select_mode: ModelSelectMode,
    #[serde(default = "default_enabled_model_ids")]
    pub enabled_model_ids: Vec<String>,
    #[serde(default)]
    pub compute_preference: ComputePreference,
    #[serde(default = "default_true")]
    pub auto_check_updates: bool,
    #[serde(default)]
    pub accepted_disclaimer_version: u32,
    #[serde(default)]
    pub show_disclaimer_on_startup: bool,
    #[serde(default)]
    pub onboarding_completed: bool,
    #[serde(default)]
    pub rules: RuleConfig,
    #[serde(default = "default_true")]
    pub append_guard_prompt: bool,
    #[serde(default = "default_true")]
    pub highlight_restored: bool,
    #[serde(default = "default_true")]
    pub auto_open_folder: bool,
    #[serde(default)]
    pub auto_add_model_terms: bool,
    #[serde(default)]
    pub theme_mode: ThemeMode,
    #[serde(default)]
    pub drop_effect_enabled: bool,
    #[serde(default)]
    pub drop_effect_style: DropEffectStyle,
    #[serde(default)]
    pub drop_effect_sound_enabled: bool,
    #[serde(default)]
    pub custom_export_dir: Option<String>,
    #[serde(default = "default_true")]
    pub scrub_office_metadata: bool,
    #[serde(default = "default_true")]
    pub redact_export_filename: bool,
    #[serde(default = "default_true")]
    pub global_shortcut_enabled: bool,
    #[serde(default = "default_global_shortcut")]
    pub global_shortcut: String,
    #[serde(default = "default_active_profile_id")]
    pub active_profile_id: String,
    #[serde(default)]
    pub custom_tags: Vec<CustomTag>,
    #[serde(default)]
    pub mapping_history_storage: MappingHistoryStorage,
    #[serde(default = "default_true")]
    pub post_export_audit_enabled: bool,
    #[serde(default)]
    pub legacy_import_prompt_mode: LegacyImportPromptMode,
    #[serde(default)]
    pub placeholder_color_mode: PlaceholderColorMode,
    #[serde(default = "default_true")]
    pub windows_context_menu_enabled: bool,
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            version: default_settings_version(),
            strict_offline_mode: false,
            custom_model_source_url: None,
            offline_model_enabled: true,
            model_select_mode: ModelSelectMode::Single,
            enabled_model_ids: default_enabled_model_ids(),
            compute_preference: ComputePreference::Auto,
            auto_check_updates: true,
            accepted_disclaimer_version: 0,
            show_disclaimer_on_startup: false,
            onboarding_completed: false,
            rules: RuleConfig::default(),
            append_guard_prompt: true,
            highlight_restored: true,
            auto_open_folder: true,
            auto_add_model_terms: false,
            theme_mode: ThemeMode::System,
            drop_effect_enabled: false,
            drop_effect_style: DropEffectStyle::RedactSwipe,
            drop_effect_sound_enabled: false,
            custom_export_dir: None,
            scrub_office_metadata: true,
            redact_export_filename: true,
            global_shortcut_enabled: true,
            global_shortcut: default_global_shortcut(),
            active_profile_id: default_active_profile_id(),
            custom_tags: Vec::new(),
            mapping_history_storage: MappingHistoryStorage::MemoryOnly,
            post_export_audit_enabled: true,
            legacy_import_prompt_mode: LegacyImportPromptMode::AskOnDegraded,
            placeholder_color_mode: PlaceholderColorMode::Source,
            windows_context_menu_enabled: true,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RedactionProfile {
    #[serde(default = "default_settings_version")]
    pub version: u32,
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub dict_raw: String,
    #[serde(default)]
    pub whitelist: Vec<String>,
    #[serde(default)]
    pub updated_at: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RedactionProfileSummary {
    pub id: String,
    pub name: String,
    pub is_default: bool,
    pub dict_count: usize,
    pub whitelist_count: usize,
    pub updated_at: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DictionaryProfile {
    #[serde(default = "default_settings_version")]
    pub version: u32,
    #[serde(default)]
    pub dict_raw: String,
    #[serde(default)]
    pub whitelist: Vec<String>,
}

impl Default for DictionaryProfile {
    fn default() -> Self {
        Self {
            version: default_settings_version(),
            dict_raw: String::new(),
            whitelist: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LoadedDictionaryProfile {
    pub exists: bool,
    pub version: u32,
    pub dict_raw: String,
    pub whitelist: Vec<String>,
}

impl LoadedDictionaryProfile {
    pub fn missing() -> Self {
        Self {
            exists: false,
            version: default_settings_version(),
            dict_raw: String::new(),
            whitelist: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DictBackupSummary {
    pub id: String,
    pub file_name: String,
    pub reason: String,
    pub app_version: String,
    pub created_at: String,
    pub profile_count: usize,
    pub total_dict_entries: usize,
    pub total_whitelist_entries: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProfilesBootstrapResult {
    pub profiles: Vec<RedactionProfileSummary>,
    pub default_profile: RedactionProfile,
    pub default_exists_on_disk: bool,
    pub recovered_from: Option<String>,
    pub recovery_notice: Option<String>,
    pub storage_error: Option<String>,
    pub data_dir: String,
    pub mirror_dir: Option<String>,
}
