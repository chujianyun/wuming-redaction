use std::path::PathBuf;
use std::sync::atomic::AtomicBool;
use tempfile::tempdir;
use wuming_redaction_lib::commands::run_load_files_with_progress;
use wuming_redaction_lib::opened_files::{paths_from_args, OpenedFiles};

#[test]
fn files_wait_in_order_until_taken_once() {
    let dir = tempdir().unwrap();
    let paths: Vec<PathBuf> = ["合同 终稿.docx", "名单.xls"].map(|n| dir.path().join(n)).into();
    for p in &paths {
        std::fs::write(p, b"x").unwrap();
    }
    let files = OpenedFiles::default();
    assert!(files.add(paths.clone()));
    // Repeats and missing files are ignored.
    assert!(!files.add([paths[0].clone(), dir.path().join("没有.txt")]));
    let expected: Vec<String> = paths.iter().map(|p| p.to_string_lossy().into()).collect();
    assert_eq!(files.take(), expected);
    assert!(files.take().is_empty());
}

#[test]
fn folders_are_preserved_in_queue_and_expanded_by_loader_to_supported_documents_only() {
    let dir = tempdir().unwrap();
    let sub = dir.path().join("子目录");
    let hidden_dir = dir.path().join(".git");
    std::fs::create_dir_all(&sub).unwrap();
    std::fs::create_dir_all(&hidden_dir).unwrap();

    let root_txt = dir.path().join("01_说明.txt");
    let sub_md = sub.join("02_汇报.md");
    std::fs::write(&root_txt, "根目录文本").unwrap();
    std::fs::write(&sub_md, "# 子目录文档").unwrap();
    // Should be ignored when scanning a folder:
    std::fs::write(dir.path().join("photo.png"), b"png").unwrap();
    std::fs::write(dir.path().join(".DS_Store"), b"ds").unwrap();
    std::fs::write(dir.path().join("~$临时锁文件.docx"), b"lock").unwrap();
    std::fs::write(hidden_dir.join("ignored.txt"), "hidden").unwrap();

    let files = OpenedFiles::default();
    assert!(files.add([dir.path().to_path_buf()]));
    let taken = files.take();
    assert_eq!(taken, vec![dir.path().to_string_lossy().into_owned()]);

    let cancel = AtomicBool::new(false);
    let batch = run_load_files_with_progress(taken, false, &cancel, |_| {});
    let loaded_paths: Vec<String> = batch
        .items
        .into_iter()
        .filter_map(|r| r.ok().map(|f| f.path))
        .collect();
    assert_eq!(
        loaded_paths,
        vec![
            root_txt.to_string_lossy().into_owned(),
            sub_md.to_string_lossy().into_owned(),
        ]
    );
}

#[test]
fn cmd_load_files_expands_folders_and_reports_empty_folder() {
    let dir = tempdir().unwrap();
    let docs_dir = dir.path().join("待脱敏");
    let empty_dir = dir.path().join("空目录");
    std::fs::create_dir_all(&docs_dir).unwrap();
    std::fs::create_dir_all(&empty_dir).unwrap();
    std::fs::write(docs_dir.join("a.txt"), "张三 13800138000").unwrap();
    std::fs::write(docs_dir.join("b.png"), b"img").unwrap();

    let cancel = AtomicBool::new(false);
    let mut progress_stages = Vec::new();
    let batch = run_load_files_with_progress(
        vec![
            docs_dir.to_string_lossy().into_owned(),
            empty_dir.to_string_lossy().into_owned(),
        ],
        false,
        &cancel,
        |p| progress_stages.push(p.stage),
    );
    assert!(!batch.cancelled);
    assert_eq!(batch.items.len(), 2);
    let loaded = batch
        .items
        .iter()
        .find_map(|r| r.as_ref().ok())
        .expect("supported file in folder should load");
    assert_eq!(loaded.name, "a.txt");
    assert!(loaded.content.contains("张三"));
    let err = batch
        .items
        .iter()
        .find_map(|r| r.as_ref().err())
        .expect("empty folder should return friendly error");
    assert!(err.contains("空目录") && err.contains("未找到支持的文档文件"), "got: {err}");
    assert!(progress_stages.iter().any(|s| s == "done"));
}

#[test]
fn command_line_paths_skip_the_program_and_flags() {
    let dir = tempdir().unwrap();
    std::fs::write(dir.path().join("a.txt"), b"x").unwrap();
    let args = ["wuming-redaction.exe", "--flag", "a.txt"];
    let files = OpenedFiles::default();
    files.add(paths_from_args(&args, dir.path()));
    assert_eq!(files.take(), [dir.path().join("a.txt").to_string_lossy()]);
}
