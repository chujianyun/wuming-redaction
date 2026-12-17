use crate::domain::{ComputePreference, ExecutionProviderKind, HardwareAccelerationInfo};

/// Raw hardware probe snapshot, decoupled from execution-provider resolution so platform
/// rules can be unit-tested deterministically on any host OS.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HardwareProbe {
    pub os: String,
    pub arch: String,
    pub gpu_available: bool,
    pub gpu_name: Option<String>,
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

pub fn detect_host_hardware_probe() -> HardwareProbe {
    let os = std::env::consts::OS.to_string();
    let arch = std::env::consts::ARCH.to_string();

    #[cfg(target_os = "macos")]
    {
        if arch == "aarch64" {
            let chip = std::process::Command::new("sysctl")
                .args(["-n", "machdep.cpu.brand_string"])
                .output()
                .ok()
                .filter(|out| out.status.success())
                .map(|out| String::from_utf8_lossy(&out.stdout).trim().to_string())
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| "Apple Silicon".to_string());
            return HardwareProbe {
                os,
                arch,
                gpu_available: true,
                gpu_name: Some(chip),
            };
        }
        return HardwareProbe {
            os,
            arch,
            gpu_available: false,
            gpu_name: None,
        };
    }

    #[cfg(target_os = "windows")]
    {
        return HardwareProbe {
            os,
            arch,
            gpu_available: true,
            gpu_name: Some("DirectML GPU".to_string()),
        };
    }

    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        HardwareProbe {
            os,
            arch,
            gpu_available: false,
            gpu_name: None,
        }
    }
}

pub fn resolve_hardware_acceleration(
    preference: ComputePreference,
    probe: &HardwareProbe,
) -> HardwareAccelerationInfo {
    if preference == ComputePreference::CpuOnly {
        return HardwareAccelerationInfo {
            os: probe.os.clone(),
            arch: probe.arch.clone(),
            gpu_available: probe.gpu_available,
            gpu_name: probe.gpu_name.clone(),
            compute_preference: preference,
            onnx_provider_chain: vec![ExecutionProviderKind::Cpu],
            gguf_provider_chain: vec![ExecutionProviderKind::Cpu],
            active_summary: "仅 CPU 模式（已禁用 GPU 加速）".to_string(),
        };
    }

    if probe.gpu_available {
        if probe.os == "macos" {
            let label = probe
                .gpu_name
                .as_deref()
                .unwrap_or("Apple Silicon");
            return HardwareAccelerationInfo {
                os: probe.os.clone(),
                arch: probe.arch.clone(),
                gpu_available: true,
                gpu_name: probe.gpu_name.clone(),
                compute_preference: preference,
                onnx_provider_chain: vec![
                    ExecutionProviderKind::Coreml,
                    ExecutionProviderKind::Cpu,
                ],
                gguf_provider_chain: vec![
                    ExecutionProviderKind::Metal,
                    ExecutionProviderKind::Cpu,
                ],
                active_summary: format!("{label} · Metal / CoreML 优先（自动回退 CPU）"),
            };
        }

        if probe.os == "windows" {
            let label = probe.gpu_name.as_deref().unwrap_or("DirectML GPU");
            return HardwareAccelerationInfo {
                os: probe.os.clone(),
                arch: probe.arch.clone(),
                gpu_available: true,
                gpu_name: probe.gpu_name.clone(),
                compute_preference: preference,
                onnx_provider_chain: vec![
                    ExecutionProviderKind::Directml,
                    ExecutionProviderKind::Cpu,
                ],
                gguf_provider_chain: vec![
                    ExecutionProviderKind::Directml,
                    ExecutionProviderKind::Cpu,
                ],
                active_summary: format!("{label} · DirectML 优先（自动回退 CPU）"),
            };
        }
    }

    HardwareAccelerationInfo {
        os: probe.os.clone(),
        arch: probe.arch.clone(),
        gpu_available: probe.gpu_available,
        gpu_name: probe.gpu_name.clone(),
        compute_preference: preference,
        onnx_provider_chain: vec![ExecutionProviderKind::Cpu],
        gguf_provider_chain: vec![ExecutionProviderKind::Cpu],
        active_summary: "未检测到可用 GPU 加速后端，已自动回退 CPU".to_string(),
    }
}

pub fn detect_hardware_acceleration(preference: ComputePreference) -> HardwareAccelerationInfo {
    static PROBE_CACHE: std::sync::OnceLock<HardwareProbe> = std::sync::OnceLock::new();
    let probe = PROBE_CACHE.get_or_init(detect_host_hardware_probe);
    resolve_hardware_acceleration(preference, probe)
}
