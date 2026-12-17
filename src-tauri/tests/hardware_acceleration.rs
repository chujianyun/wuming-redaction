use tempfile::TempDir;
use wuming_redaction_lib::domain::{
    AppSettings, ComputePreference, ExecutionProviderKind, ModelFitLevel, OfflineModelInfo,
};
use wuming_redaction_lib::redactor::hardware::{
    detect_hardware_acceleration, evaluate_model_fit, parse_df_k_available_mb,
    parse_linux_meminfo_mb, parse_macos_vm_stat_available_mb, resolve_hardware_acceleration,
    ExecutionContext, HardwareProbe,
};
use wuming_redaction_lib::redactor::model_adapter::default_model_definitions;
use wuming_redaction_lib::settings::{load_settings_from_path, save_settings_to_path};

fn probe_with(
    os: &str,
    arch: &str,
    gpu_available: bool,
    gpu_name: Option<&str>,
    total_ram_mb: Option<u64>,
    available_ram_mb: Option<u64>,
    cpu_cores: Option<u32>,
    available_disk_mb: Option<u64>,
) -> HardwareProbe {
    HardwareProbe {
        os: os.into(),
        arch: arch.into(),
        gpu_available,
        gpu_name: gpu_name.map(str::to_string),
        total_ram_mb,
        available_ram_mb,
        cpu_cores,
        available_disk_mb,
    }
}

fn model_by_id(id: &str) -> OfflineModelInfo {
    default_model_definitions()
        .into_iter()
        .find(|m| m.id == id)
        .unwrap_or_else(|| panic!("missing builtin model {id}"))
}

#[test]
fn macos_apple_silicon_auto_prefers_coreml_and_metal_with_cpu_fallback() {
    let probe = probe_with(
        "macos",
        "aarch64",
        true,
        Some("Apple M3 Pro"),
        Some(18432),
        Some(9216),
        Some(12),
        Some(102_400),
    );

    let info = resolve_hardware_acceleration(ComputePreference::Auto, &probe);
    assert!(info.gpu_available);
    assert_eq!(info.total_ram_mb, Some(18432));
    assert_eq!(info.available_ram_mb, Some(9216));
    assert_eq!(info.cpu_cores, Some(12));
    assert_eq!(info.available_disk_mb, Some(102_400));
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
    let probe = probe_with(
        "windows",
        "x86_64",
        true,
        Some("DirectML"),
        Some(16384),
        Some(8192),
        Some(8),
        Some(51200),
    );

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
    assert!(info.active_summary.contains("显卡/核显"));
}

#[test]
fn cpu_only_preference_forces_cpu_even_when_gpu_is_available() {
    let probe = probe_with(
        "macos",
        "aarch64",
        true,
        Some("Apple M4"),
        Some(16384),
        Some(8192),
        Some(10),
        Some(51200),
    );

    let info = resolve_hardware_acceleration(ComputePreference::CpuOnly, &probe);
    assert_eq!(info.onnx_provider_chain, vec![ExecutionProviderKind::Cpu]);
    assert_eq!(info.gguf_provider_chain, vec![ExecutionProviderKind::Cpu]);
    assert!(info.active_summary.contains("仅 CPU"));
}

#[test]
fn missing_gpu_gracefully_falls_back_to_cpu() {
    let probe = probe_with(
        "linux",
        "x86_64",
        false,
        None,
        Some(8192),
        Some(4096),
        Some(4),
        Some(20480),
    );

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

    std::fs::write(
        &settings_path,
        r#"{"version":1,"strictOfflineMode":false,"offlineModelEnabled":true}"#,
    )
    .unwrap();
    let legacy = load_settings_from_path(&settings_path).unwrap();
    assert_eq!(legacy.compute_preference, ComputePreference::Auto);

    let updated = AppSettings {
        compute_preference: ComputePreference::CpuOnly,
        ..legacy
    };
    save_settings_to_path(&settings_path, &updated).unwrap();
    let reloaded = load_settings_from_path(&settings_path).unwrap();
    assert_eq!(reloaded.compute_preference, ComputePreference::CpuOnly);
}

#[test]
fn live_host_probe_returns_valid_providers_and_system_resources() {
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
    assert!(info.total_ram_mb.unwrap_or(0) > 512);
    assert!(info.available_ram_mb.unwrap_or(0) > 0);
    assert!(info.cpu_cores.unwrap_or(0) >= 1);
    assert!(info.available_disk_mb.is_some());
}

#[test]
fn parses_macos_vm_stat_linux_meminfo_and_df_k() {
    let vm_stat = "\
Mach Virtual Memory Statistics: (page size of 16384 bytes)
Pages free:                               10000.
Pages active:                             50000.
Pages inactive:                           20000.
Pages speculative:                         2000.
Pages purgeable:                           4000.
";
    // (10000 + 20000 + 2000 + 4000) * 16384 / 1048576 = 36000 / 64 = 562 MiB
    assert_eq!(parse_macos_vm_stat_available_mb(vm_stat), Some(562));

    let meminfo = "\
MemTotal:       16384000 kB
MemFree:         2048000 kB
MemAvailable:    8192000 kB
";
    assert_eq!(parse_linux_meminfo_mb(meminfo), (Some(16000), Some(8000)));

    let df_out = "\
Filesystem     1024-blocks      Used Available Capacity iused ifree %iused Mounted on
/dev/disk3s5     482797652 210000000 104857600    67%  400000 10000    1% /
";
    assert_eq!(parse_df_k_available_mb(df_out), Some(102_400));
}

#[test]
fn evaluate_model_fit_distinguishes_tiers_and_constraints() {
    let astrlink = model_by_id("astrlink");
    let uie = model_by_id("uie"); // 98 MB disk, 260 MB RAM
    let lfm25 = model_by_id("lfm25"); // 173 MB disk, 420 MB RAM
    let aiguard = model_by_id("aiguard"); // 680 MB RAM

    // 1) 8 GB office laptop with healthy free RAM
    let hw_8g = resolve_hardware_acceleration(
        ComputePreference::Auto,
        &probe_with(
            "windows",
            "x86_64",
            true,
            Some("DirectML"),
            Some(8192),
            Some(3072),
            Some(4),
            Some(20480),
        ),
    );
    assert_eq!(evaluate_model_fit(&hw_8g, &astrlink, 0).level, ModelFitLevel::Recommended);
    assert_eq!(evaluate_model_fit(&hw_8g, &uie, 0).level, ModelFitLevel::Compatible);
    assert_eq!(evaluate_model_fit(&hw_8g, &lfm25, 0).level, ModelFitLevel::NotRecommended);
    assert_eq!(evaluate_model_fit(&hw_8g, &aiguard, 0).level, ModelFitLevel::NotRecommended);

    // 2) 16 GB mainstream laptop (8 cores)
    let hw_16g = resolve_hardware_acceleration(
        ComputePreference::Auto,
        &probe_with(
            "windows",
            "x86_64",
            true,
            Some("DirectML"),
            Some(16384),
            Some(8192),
            Some(8),
            Some(51200),
        ),
    );
    assert_eq!(evaluate_model_fit(&hw_16g, &uie, 0).level, ModelFitLevel::Recommended);
    assert_eq!(evaluate_model_fit(&hw_16g, &lfm25, 0).level, ModelFitLevel::Recommended);
    assert_eq!(evaluate_model_fit(&hw_16g, &aiguard, 0).level, ModelFitLevel::Compatible);

    // 3) 16 GB laptop with only 4 CPU cores -> compatible (slightly slow) for 200+ MB models
    let hw_16g_4c = resolve_hardware_acceleration(
        ComputePreference::Auto,
        &probe_with(
            "windows",
            "x86_64",
            true,
            Some("DirectML"),
            Some(16384),
            Some(8192),
            Some(4),
            Some(51200),
        ),
    );
    assert_eq!(evaluate_model_fit(&hw_16g_4c, &uie, 0).level, ModelFitLevel::Compatible);

    // 4) Low free RAM + concurrent enabled model
    let hw_tight = resolve_hardware_acceleration(
        ComputePreference::Auto,
        &probe_with(
            "macos",
            "aarch64",
            true,
            Some("Apple M2"),
            Some(16384),
            Some(1900),
            Some(8),
            Some(51200),
        ),
    );
    // 1900 >= 260 + 1536 (1796) -> still Recommended alone
    assert_eq!(evaluate_model_fit(&hw_tight, &uie, 0).level, ModelFitLevel::Recommended);
    // With 260 MB already active, 1900 < 420 + 260 + 1536 (2216) -> NotRecommended
    assert_eq!(evaluate_model_fit(&hw_tight, &lfm25, 260).level, ModelFitLevel::NotRecommended);

    // 5) Insufficient disk space (only affects uninstalled models)
    let hw_low_disk = resolve_hardware_acceleration(
        ComputePreference::Auto,
        &probe_with(
            "macos",
            "aarch64",
            true,
            Some("Apple M2"),
            Some(16384),
            Some(8192),
            Some(8),
            Some(120),
        ),
    );
    // uie is ~98 MB * 1.5 = ~148 MB > 120 MB
    assert_eq!(
        evaluate_model_fit(&hw_low_disk, &uie, 0).level,
        ModelFitLevel::InsufficientDisk
    );
    let mut uie_installed = uie.clone();
    uie_installed.installed = true;
    assert_eq!(
        evaluate_model_fit(&hw_low_disk, &uie_installed, 0).level,
        ModelFitLevel::Recommended
    );

    // 6) 32 GB high-spec machine
    let hw_32g = resolve_hardware_acceleration(
        ComputePreference::Auto,
        &probe_with(
            "macos",
            "aarch64",
            true,
            Some("Apple M3 Max"),
            Some(32768),
            Some(16384),
            Some(14),
            Some(204_800),
        ),
    );
    assert_eq!(evaluate_model_fit(&hw_32g, &aiguard, 0).level, ModelFitLevel::Recommended);
}
