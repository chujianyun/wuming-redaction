use crate::domain::{
    ComputePreference, ExecutionProviderKind, HardwareAccelerationInfo, ModelFitAssessment,
    ModelFitLevel, OfflineModelInfo,
};
use crate::redactor::model_adapter::{default_models_dir, BUILTIN_MODEL_ID};
use std::path::Path;

/// Minimum RAM (in MiB) kept free for the OS and concurrent office apps (browser, IM, Word/WPS).
pub const MIN_SYSTEM_HEADROOM_MB: u64 = 1536;

/// Raw hardware probe snapshot, decoupled from execution-provider resolution so platform
/// rules can be unit-tested deterministically on any host OS.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HardwareProbe {
    pub os: String,
    pub arch: String,
    pub gpu_available: bool,
    pub gpu_name: Option<String>,
    pub total_ram_mb: Option<u64>,
    pub available_ram_mb: Option<u64>,
    pub cpu_cores: Option<u32>,
    pub available_disk_mb: Option<u64>,
}

/// Execution backend contract passed to future ONNX Runtime / llama.cpp `ModelDetector`
/// implementations so they honor the resolved GPU-first + CPU-fallback chain.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExecutionContext {
    pub compute_preference: ComputePreference,
    pub onnx_providers: Vec<ExecutionProviderKind>,
    pub gguf_providers: Vec<ExecutionProviderKind>,
}

impl From<&HardwareAccelerationInfo> for ExecutionContext {
    fn from(info: &HardwareAccelerationInfo) -> Self {
        Self {
            compute_preference: info.compute_preference,
            onnx_providers: info.onnx_provider_chain.clone(),
            gguf_providers: info.gguf_provider_chain.clone(),
        }
    }
}

#[derive(Debug, Clone)]
struct StaticHardwareInfo {
    os: String,
    arch: String,
    gpu_available: bool,
    gpu_name: Option<String>,
    total_ram_mb: Option<u64>,
    cpu_cores: Option<u32>,
}

fn detect_cpu_cores() -> Option<u32> {
    std::thread::available_parallelism()
        .ok()
        .map(|n| n.get() as u32)
}

fn existing_ancestor(path: &Path) -> &Path {
    path.ancestors()
        .find(|candidate| candidate.exists())
        .unwrap_or_else(|| Path::new("."))
}

/// Parse macOS `vm_stat` output into reclaimable + free memory in MiB.
pub fn parse_macos_vm_stat_available_mb(output: &str) -> Option<u64> {
    let mut page_size: u64 = 4096;
    let mut available_pages: u64 = 0;
    let mut matched = false;

    for line in output.lines() {
        let trimmed = line.trim();
        if let Some(rest) = trimmed.split("page size of ").nth(1) {
            if let Some(num_str) = rest.split_whitespace().next() {
                if let Ok(parsed) = num_str.parse::<u64>() {
                    if parsed > 0 {
                        page_size = parsed;
                    }
                }
            }
            continue;
        }
        let is_reclaimable = trimmed.starts_with("Pages free:")
            || trimmed.starts_with("Pages inactive:")
            || trimmed.starts_with("Pages speculative:")
            || trimmed.starts_with("Pages purgeable:");
        if is_reclaimable {
            if let Some((_, value_part)) = trimmed.split_once(':') {
                let digits = value_part.trim().trim_end_matches('.');
                if let Ok(pages) = digits.parse::<u64>() {
                    available_pages = available_pages.saturating_add(pages);
                    matched = true;
                }
            }
        }
    }

    if matched {
        Some(available_pages.saturating_mul(page_size) / (1024 * 1024))
    } else {
        None
    }
}

/// Parse POSIX `df -k <path>` output into available space in MiB.
pub fn parse_df_k_available_mb(output: &str) -> Option<u64> {
    let data_line = output
        .lines()
        .skip(1)
        .find(|line| !line.trim().is_empty())?;
    let cols: Vec<&str> = data_line.split_whitespace().collect();
    if cols.len() < 4 {
        return None;
    }
    // Standard POSIX/macOS/Linux `df -k`: Filesystem 1024-blocks Used Available Capacity ...
    // Walk from the `%` capacity column backwards when present to tolerate spaces in filesystem names.
    let avail_str = cols
        .iter()
        .position(|c| c.ends_with('%'))
        .and_then(|pct_idx| pct_idx.checked_sub(1))
        .and_then(|idx| cols.get(idx))
        .copied()
        .unwrap_or(cols[3]);
    let avail_kb = avail_str.parse::<u64>().ok()?;
    Some(avail_kb / 1024)
}

/// Parse Linux `/proc/meminfo` into `(total_mb, available_mb)`.
pub fn parse_linux_meminfo_mb(output: &str) -> (Option<u64>, Option<u64>) {
    let mut total_mb = None;
    let mut available_mb = None;
    for line in output.lines() {
        let mut parts = line.split_whitespace();
        let Some(key) = parts.next() else { continue };
        let Some(val_str) = parts.next() else { continue };
        let Ok(kb) = val_str.parse::<u64>() else { continue };
        match key {
            "MemTotal:" => total_mb = Some(kb / 1024),
            "MemAvailable:" => available_mb = Some(kb / 1024),
            _ => {}
        }
    }
    (total_mb, available_mb)
}

#[cfg(target_os = "windows")]
mod win_probe {
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    use std::path::Path;

    #[repr(C)]
    struct MemoryStatusEx {
        dw_length: u32,
        dw_memory_load: u32,
        ull_total_phys: u64,
        ull_avail_phys: u64,
        ull_total_page_file: u64,
        ull_avail_page_file: u64,
        ull_total_virtual: u64,
        ull_avail_virtual: u64,
        ull_avail_extended_virtual: u64,
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn GlobalMemoryStatusEx(lp_buffer: *mut MemoryStatusEx) -> i32;
        fn GetDiskFreeSpaceExW(
            lp_directory_name: *const u16,
            lp_free_bytes_available_to_caller: *mut u64,
            lp_total_number_of_bytes: *mut u64,
            lp_total_number_of_free_bytes: *mut u64,
        ) -> i32;
    }

    pub fn memory_mb() -> (Option<u64>, Option<u64>) {
        let mut status = MemoryStatusEx {
            dw_length: std::mem::size_of::<MemoryStatusEx>() as u32,
            dw_memory_load: 0,
            ull_total_phys: 0,
            ull_avail_phys: 0,
            ull_total_page_file: 0,
            ull_avail_page_file: 0,
            ull_total_virtual: 0,
            ull_avail_virtual: 0,
            ull_avail_extended_virtual: 0,
        };
        let ok = unsafe { GlobalMemoryStatusEx(&mut status) };
        if ok != 0 {
            (
                Some(status.ull_total_phys / (1024 * 1024)),
                Some(status.ull_avail_phys / (1024 * 1024)),
            )
        } else {
            (None, None)
        }
    }

    pub fn available_disk_mb(dir: &Path) -> Option<u64> {
        let wide: Vec<u16> = OsStr::new(dir)
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();
        let mut free_avail: u64 = 0;
        let mut total: u64 = 0;
        let mut total_free: u64 = 0;
        let ok = unsafe {
            GetDiskFreeSpaceExW(wide.as_ptr(), &mut free_avail, &mut total, &mut total_free)
        };
        if ok != 0 {
            Some(free_avail / (1024 * 1024))
        } else {
            None
        }
    }
}

fn detect_static_hardware() -> StaticHardwareInfo {
    let os = std::env::consts::OS.to_string();
    let arch = std::env::consts::ARCH.to_string();
    let cpu_cores = detect_cpu_cores();

    #[cfg(target_os = "macos")]
    {
        let total_ram_mb = std::process::Command::new("sysctl")
            .args(["-n", "hw.memsize"])
            .output()
            .ok()
            .filter(|out| out.status.success())
            .and_then(|out| String::from_utf8_lossy(&out.stdout).trim().parse::<u64>().ok())
            .map(|bytes| bytes / (1024 * 1024));

        if arch == "aarch64" {
            let chip = std::process::Command::new("sysctl")
                .args(["-n", "machdep.cpu.brand_string"])
                .output()
                .ok()
                .filter(|out| out.status.success())
                .map(|out| String::from_utf8_lossy(&out.stdout).trim().to_string())
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| "Apple Silicon".to_string());
            return StaticHardwareInfo {
                os,
                arch,
                gpu_available: true,
                gpu_name: Some(chip),
                total_ram_mb,
                cpu_cores,
            };
        }
        return StaticHardwareInfo {
            os,
            arch,
            gpu_available: false,
            gpu_name: None,
            total_ram_mb,
            cpu_cores,
        };
    }

    #[cfg(target_os = "windows")]
    {
        let (total_ram_mb, _) = win_probe::memory_mb();
        return StaticHardwareInfo {
            os,
            arch,
            gpu_available: true,
            gpu_name: Some("DirectML".to_string()),
            total_ram_mb,
            cpu_cores,
        };
    }

    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let total_ram_mb = std::fs::read_to_string("/proc/meminfo")
            .ok()
            .and_then(|content| parse_linux_meminfo_mb(&content).0);
        StaticHardwareInfo {
            os,
            arch,
            gpu_available: false,
            gpu_name: None,
            total_ram_mb,
            cpu_cores,
        }
    }
}

fn detect_dynamic_resources(models_dir: &Path) -> (Option<u64>, Option<u64>) {
    let target = existing_ancestor(models_dir);

    #[cfg(target_os = "macos")]
    {
        let available_ram_mb = std::process::Command::new("vm_stat")
            .output()
            .ok()
            .filter(|out| out.status.success())
            .and_then(|out| parse_macos_vm_stat_available_mb(&String::from_utf8_lossy(&out.stdout)));
        let available_disk_mb = std::process::Command::new("df")
            .arg("-k")
            .arg(target)
            .output()
            .ok()
            .filter(|out| out.status.success())
            .and_then(|out| parse_df_k_available_mb(&String::from_utf8_lossy(&out.stdout)));
        return (available_ram_mb, available_disk_mb);
    }

    #[cfg(target_os = "windows")]
    {
        let (_, available_ram_mb) = win_probe::memory_mb();
        let available_disk_mb = win_probe::available_disk_mb(target);
        return (available_ram_mb, available_disk_mb);
    }

    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let available_ram_mb = std::fs::read_to_string("/proc/meminfo")
            .ok()
            .and_then(|content| parse_linux_meminfo_mb(&content).1);
        let available_disk_mb = std::process::Command::new("df")
            .arg("-k")
            .arg(target)
            .output()
            .ok()
            .filter(|out| out.status.success())
            .and_then(|out| parse_df_k_available_mb(&String::from_utf8_lossy(&out.stdout)));
        (available_ram_mb, available_disk_mb)
    }
}

pub fn detect_host_hardware_probe() -> HardwareProbe {
    static STATIC_CACHE: std::sync::OnceLock<StaticHardwareInfo> = std::sync::OnceLock::new();
    let static_info = STATIC_CACHE.get_or_init(detect_static_hardware);
    let (available_ram_mb, available_disk_mb) = detect_dynamic_resources(&default_models_dir());
    HardwareProbe {
        os: static_info.os.clone(),
        arch: static_info.arch.clone(),
        gpu_available: static_info.gpu_available,
        gpu_name: static_info.gpu_name.clone(),
        total_ram_mb: static_info.total_ram_mb,
        available_ram_mb,
        cpu_cores: static_info.cpu_cores,
        available_disk_mb,
    }
}

pub fn resolve_hardware_acceleration(
    preference: ComputePreference,
    probe: &HardwareProbe,
) -> HardwareAccelerationInfo {
    let base = HardwareAccelerationInfo {
        os: probe.os.clone(),
        arch: probe.arch.clone(),
        gpu_available: probe.gpu_available,
        gpu_name: probe.gpu_name.clone(),
        compute_preference: preference,
        onnx_provider_chain: vec![ExecutionProviderKind::Cpu],
        gguf_provider_chain: vec![ExecutionProviderKind::Cpu],
        active_summary: String::new(),
        total_ram_mb: probe.total_ram_mb,
        available_ram_mb: probe.available_ram_mb,
        cpu_cores: probe.cpu_cores,
        available_disk_mb: probe.available_disk_mb,
    };

    if preference == ComputePreference::CpuOnly {
        return HardwareAccelerationInfo {
            active_summary: "仅 CPU 模式（已禁用 GPU 加速）".to_string(),
            ..base
        };
    }

    if probe.gpu_available {
        if probe.os == "macos" {
            let label = probe.gpu_name.as_deref().unwrap_or("Apple Silicon");
            return HardwareAccelerationInfo {
                onnx_provider_chain: vec![
                    ExecutionProviderKind::Coreml,
                    ExecutionProviderKind::Cpu,
                ],
                gguf_provider_chain: vec![
                    ExecutionProviderKind::Metal,
                    ExecutionProviderKind::Cpu,
                ],
                active_summary: format!("{label} · Metal / CoreML 优先（自动回退 CPU）"),
                ..base
            };
        }

        if probe.os == "windows" {
            let label = probe.gpu_name.as_deref().unwrap_or("DirectML");
            let summary = if label == "DirectML" {
                "DirectML 优先（实际以显卡/核显为准，自动回退 CPU）".to_string()
            } else {
                format!("{label} · DirectML 优先（自动回退 CPU）")
            };
            return HardwareAccelerationInfo {
                onnx_provider_chain: vec![
                    ExecutionProviderKind::Directml,
                    ExecutionProviderKind::Cpu,
                ],
                gguf_provider_chain: vec![
                    ExecutionProviderKind::Directml,
                    ExecutionProviderKind::Cpu,
                ],
                active_summary: summary,
                ..base
            };
        }
    }

    HardwareAccelerationInfo {
        active_summary: "未检测到可用 GPU 加速后端，已自动回退 CPU".to_string(),
        ..base
    }
}

pub fn detect_hardware_acceleration(preference: ComputePreference) -> HardwareAccelerationInfo {
    let probe = detect_host_hardware_probe();
    resolve_hardware_acceleration(preference, &probe)
}

/// Evaluate how well a model fits the host's hardware, considering other concurrently enabled models.
/// Mirrors `src/modelFit.ts` on the frontend so both layers stay deterministic and consistent.
pub fn evaluate_model_fit(
    hw: &HardwareAccelerationInfo,
    model: &OfflineModelInfo,
    active_other_ram_mb: u64,
) -> ModelFitAssessment {
    if model.id == BUILTIN_MODEL_ID || model.ram_mb == 0 {
        return ModelFitAssessment {
            level: ModelFitLevel::Recommended,
            label: "始终流畅".into(),
            reason: "零额外内存占用，任何电脑均可即开即用".into(),
        };
    }

    if !model.installed {
        if let (Some(bytes), Some(avail_disk)) = (model.expected_bytes, hw.available_disk_mb) {
            if bytes > 0 {
                // Require 1.5x download size to accommodate temporary files and extraction.
                let required_bytes = bytes.saturating_mul(3).div_ceil(2);
                let required_mb = required_bytes.div_ceil(1024 * 1024).max(1);
                if avail_disk < required_mb {
                    return ModelFitAssessment {
                        level: ModelFitLevel::InsufficientDisk,
                        label: "空间不足".into(),
                        reason: format!(
                            "模型目录剩余磁盘约 {avail_disk} MB，下载与解压至少需要约 {required_mb} MB"
                        ),
                    };
                }
            }
        }
    }

    let model_ram = u64::from(model.ram_mb);
    let projected_ram = model_ram.saturating_add(active_other_ram_mb);
    let is_ram_tight = hw
        .available_ram_mb
        .is_some_and(|avail| avail < projected_ram.saturating_add(MIN_SYSTEM_HEADROOM_MB));
    let is_apple_silicon = hw.os == "macos" && hw.arch == "aarch64";
    let is_low_cores = hw.cpu_cores.is_some_and(|c| c <= 4) && !is_apple_silicon;

    let Some(total_ram) = hw.total_ram_mb else {
        return ModelFitAssessment {
            level: ModelFitLevel::Compatible,
            label: "可用".into(),
            reason: "未能获取本机内存容量，请按实际运行体验选用".into(),
        };
    };

    if total_ram <= 8192 {
        if model_ram >= 350 {
            return ModelFitAssessment {
                level: ModelFitLevel::NotRecommended,
                label: "暂不推荐".into(),
                reason: "8 GB 及以下内存运行该模型易卡顿，建议优先选择更轻的型号".into(),
            };
        }
        if is_ram_tight {
            return ModelFitAssessment {
                level: ModelFitLevel::NotRecommended,
                label: "暂不推荐".into(),
                reason: "当前可用内存偏紧，启用后可能影响其他办公软件流畅度".into(),
            };
        }
        if model_ram >= 180 {
            return ModelFitAssessment {
                level: ModelFitLevel::Compatible,
                label: "可用 · 略慢".into(),
                reason: "可在 8 GB 内存下运行，处理长文档时耗时可能略长".into(),
            };
        }
        return ModelFitAssessment {
            level: ModelFitLevel::Recommended,
            label: "推荐本机".into(),
            reason: "体积与内存占用适中，适合当前电脑日常使用".into(),
        };
    }

    if total_ram <= 16384 {
        if is_ram_tight {
            return ModelFitAssessment {
                level: ModelFitLevel::NotRecommended,
                label: "暂不推荐".into(),
                reason: "当前可用内存偏紧，建议关闭部分后台程序后再启用".into(),
            };
        }
        if model_ram >= 500 {
            return ModelFitAssessment {
                level: ModelFitLevel::Compatible,
                label: "可用 · 略慢".into(),
                reason: "16 GB 内存可运行，但占用偏高，建议单独启用".into(),
            };
        }
        if is_low_cores && model_ram >= 200 {
            return ModelFitAssessment {
                level: ModelFitLevel::Compatible,
                label: "可用 · 略慢".into(),
                reason: "CPU 核心数较少，批量处理长文档时耗时可能稍长".into(),
            };
        }
        return ModelFitAssessment {
            level: ModelFitLevel::Recommended,
            label: "推荐本机".into(),
            reason: "适合本机配置，推荐优先使用".into(),
        };
    }

    if is_ram_tight {
        return ModelFitAssessment {
            level: ModelFitLevel::NotRecommended,
            label: "暂不推荐".into(),
            reason: "当前可用内存偏紧，建议先释放部分内存后再启用".into(),
        };
    }

    ModelFitAssessment {
        level: ModelFitLevel::Recommended,
        label: "推荐本机".into(),
        reason: "本机配置充裕，可流畅运行".into(),
    }
}
