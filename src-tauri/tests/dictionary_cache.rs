//! 词库匹配器只缓存最近一份词库，全进程共用。
//! 这个测试单独成一个文件，才不会被同时运行的其他脱敏测试挤掉缓存。
use std::collections::HashSet;
use std::sync::Arc;
use wuming_redaction_lib::domain::{DictGroup, EntityCategory};
use wuming_redaction_lib::redactor::dictionary::DictionaryMatcher;

#[test]
fn caches_dictionary_matcher_for_identical_large_inputs() {
    let groups: Vec<DictGroup> = (0..5_000)
        .map(|i| DictGroup {
            primary: format!("临沂市兰山区测试村{:05}", i),
            aliases: vec![],
            category: EntityCategory::Address,
            custom_code: None,
            custom_replacement: None,
            auto_added: false,
        })
        .collect();
    let wl = HashSet::new();
    let m1 = DictionaryMatcher::get_or_build(&groups, &wl);
    let m2 = DictionaryMatcher::get_or_build(&groups, &wl);
    assert!(Arc::ptr_eq(&m1, &m2));

    let spans = m2.find_spans("地址位于临沂市兰山区测试村04321附近。");
    assert_eq!(spans.len(), 1);
    assert_eq!(spans[0].text, "临沂市兰山区测试村04321");

    let mut wl2 = HashSet::new();
    wl2.insert("临沂市兰山区测试村04321".to_string());
    let m3 = DictionaryMatcher::get_or_build(&groups, &wl2);
    assert!(!Arc::ptr_eq(&m1, &m3));
    assert!(m3.find_spans("地址位于临沂市兰山区测试村04321附近。").is_empty());
}
