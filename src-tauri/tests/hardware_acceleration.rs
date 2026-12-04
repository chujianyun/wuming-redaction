use tempfile::TempDir;
use wuming_redaction_lib::domain::{AppSettings, ComputePreference, ExecutionProviderKind};
use wuming_redaction_lib::redactor::hardware::{
    detect_hardware_acceleration, resolve_hardware_acceleration, ExecutionContext, HardwareProbe,
};
use wuming_redaction_lib::settings::{load_settings_from_path, save_settings_to_path};

#[test]
fn macos_apple_silicon_auto_prefers_coreml_and_metal_with_cpu_fallback() {
    let probe = HardwareProbe {
        os: "macos".into(),
        arch: "aarch64".into(),
        gpu_available: true,
        gpu_name: Some("Apple M3 Pro".into()),
    };

    let info = resolve_hardware_acceleration(ComputePreference::Auto, &probe);
    assert!(info.gpu_available);
    assert_eq!(
        info.onnx_provider_chain,
        vec![ExecutionProviderKind::Coreml, ExecutionProviderKind::Cpu]
    );
    assert_eq!(
        info.gguf_provider_chain,
        vec![ExecutionProviderKind::Metal, ExecutionProviderKind::Cpu]
    );
    assert!(info.active_summary.contains("Apple M3 Pro"));
    assert!(info.active_summary.contains("Metal / CoreML"));

    let ctx = ExecutionContext::from(&info);
    assert_eq!(ctx.compute_preference, ComputePreference::Auto);
    assert_eq!(ctx.onnx_providers, info.onnx_provider_chain);
    assert_eq!(ctx.gguf_providers, info.gguf_provider_chain);
}

#[test]
fn windows_directml_auto_prefers_directml_with_cpu_fallback() {
    let probe = HardwareProbe {
        os: "windows".into(),
        arch: "x86_64".into(),
        gpu_available: true,
        gpu_name: Some("DirectML GPU".into()),
    };

    let info = resolve_hardware_acceleration(ComputePreference::Auto, &probe);
    assert_eq!(
        info.onnx_provider_chain,
        vec![ExecutionProviderKind::Directml, ExecutionProviderKind::Cpu]
    );
    assert_eq!(
        info.gguf_provider_chain,
        vec![ExecutionProviderKind::Directml, ExecutionProviderKind::Cpu]
    );
    assert!(info.active_summary.contains("DirectML"));
}

#[test]
fn cpu_only_preference_forces_cpu_even_when_gpu_is_available() {
    let probe = HardwareProbe {
        os: "macos".into(),
        arch: "aarch64".into(),
        gpu_available: true,
        gpu_name: Some("Apple M4".into()),
    };

    let info = resolve_hardware_acceleration(ComputePreference::CpuOnly, &probe);
    assert_eq!(info.onnx_provider_chain, vec![ExecutionProviderKind::Cpu]);
    assert_eq!(info.gguf_provider_chain, vec![ExecutionProviderKind::Cpu]);
    assert!(info.active_summary.contains("仅 CPU"));
}

#[test]
fn missing_gpu_gracefully_falls_back_to_cpu() {
    let probe = HardwareProbe {
        os: "linux".into(),
        arch: "x86_64".into(),
        gpu_available: false,
        gpu_name: None,
    };

    let info = resolve_hardware_acceleration(ComputePreference::Auto, &probe);
    assert!(!info.gpu_available);
    assert_eq!(info.onnx_provider_chain, vec![ExecutionProviderKind::Cpu]);
    assert_eq!(info.gguf_provider_chain, vec![ExecutionProviderKind::Cpu]);
    assert!(info.active_summary.contains("回退 CPU"));
}

#[test]
fn settings_compute_preference_defaults_to_auto_and_round_trips_cpu_only() {
    let dir = TempDir::new().unwrap();
    let settings_path = dir.path().join("settings.json");

    // Legacy settings.json without computePreference should deserialize cleanly as Auto.
    std::fs::write(
        &settings_path,
        r#"{"version":1,"strictOfflineMode":false,"offlineModelEnabled":true}"#,
    )
    .unwrap();
    let legacy = load_settings_from_path(&settings_path).unwrap();
    assert_eq!(legacy.compute_preference, ComputePreference::Auto);

    // Save CpuOnly and verify round-trip.
    let updated = AppSettings {
        compute_preference: ComputePreference::CpuOnly,
        ..legacy
    };
    save_settings_to_path(&settings_path, &updated).unwrap();
    let reloaded = load_settings_from_path(&settings_path).unwrap();
    assert_eq!(reloaded.compute_preference, ComputePreference::CpuOnly);
}

#[test]
fn live_host_probe_returns_valid_non_empty_provider_chains() {
    let info = detect_hardware_acceleration(ComputePreference::Auto);
    assert!(!info.onnx_provider_chain.is_empty());
    assert!(!info.gguf_provider_chain.is_empty());
    assert_eq!(
        info.onnx_provider_chain.last(),
        Some(&ExecutionProviderKind::Cpu)
    );
    assert_eq!(
        info.gguf_provider_chain.last(),
        Some(&ExecutionProviderKind::Cpu)
    );
}
