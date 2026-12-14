use std::path::PathBuf;
use tempfile::tempdir;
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
    // Repeats, folders and missing files are ignored.
    assert!(!files.add([paths[0].clone(), dir.path().into(), dir.path().join("没有.txt")]));
    let expected: Vec<String> = paths.iter().map(|p| p.to_string_lossy().into()).collect();
    assert_eq!(files.take(), expected);
    assert!(files.take().is_empty());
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
