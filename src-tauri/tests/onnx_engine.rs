use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::Path;
use tempfile::TempDir;
use wuming_redaction_lib::domain::{
    ComputePreference, EntityCategory, ExecutionProviderKind, MatchSource,
};
use wuming_redaction_lib::redactor::hardware::{
    detect_hardware_acceleration, ExecutionContext,
};
use wuming_redaction_lib::redactor::model_adapter::ModelDetector;
use wuming_redaction_lib::redactor::onnx_engine::{
    OnnxEngineError, OnnxInferenceConfig, OnnxTokenClassifier,
};

// Minimal ONNX protobuf wire encoder for constructing valid offline TokenClassification graphs.
mod onnx_proto {
    fn write_varint(buf: &mut Vec<u8>, mut v: u64) {
        loop {
            let mut byte = (v & 0x7f) as u8;
            v >>= 7;
            if v != 0 {
                byte |= 0x80;
            }
            buf.push(byte);
            if v == 0 {
                break;
            }
        }
    }

    fn write_tag(buf: &mut Vec<u8>, field: u32, wire_type: u8) {
        write_varint(buf, ((field as u64) << 3) | (wire_type as u64));
    }

    fn write_int64_field(buf: &mut Vec<u8>, field: u32, v: i64) {
        write_tag(buf, field, 0);
        write_varint(buf, v as u64);
    }

    fn write_bytes_field(buf: &mut Vec<u8>, field: u32, bytes: &[u8]) {
        write_tag(buf, field, 2);
        write_varint(buf, bytes.len() as u64);
        buf.extend_from_slice(bytes);
    }

    fn write_string_field(buf: &mut Vec<u8>, field: u32, s: &str) {
        write_bytes_field(buf, field, s.as_bytes());
    }

    fn encode_dim_param(param: &str) -> Vec<u8> {
        let mut out = Vec::new();
        write_string_field(&mut out, 2, param);
        out
    }

    fn encode_dim_value(val: i64) -> Vec<u8> {
        let mut out = Vec::new();
        write_int64_field(&mut out, 1, val);
        out
    }

    fn encode_value_info(name: &str, elem_type: i32, dims: &[Result<i64, &str>]) -> Vec<u8> {
        let mut shape = Vec::new();
        for dim in dims {
            let d = match dim {
                Ok(v) => encode_dim_value(*v),
                Err(p) => encode_dim_param(p),
            };
            write_bytes_field(&mut shape, 1, &d);
        }

        let mut tensor_type = Vec::new();
        write_int64_field(&mut tensor_type, 1, elem_type as i64);
        write_bytes_field(&mut tensor_type, 2, &shape);

        let mut type_proto = Vec::new();
        write_bytes_field(&mut type_proto, 1, &tensor_type);

        let mut vi = Vec::new();
        write_string_field(&mut vi, 1, name);
        write_bytes_field(&mut vi, 2, &type_proto);
        vi
    }

    fn encode_attr_int(name: &str, val: i64) -> Vec<u8> {
        let mut attr = Vec::new();
        write_string_field(&mut attr, 1, name);
        write_int64_field(&mut attr, 3, val);
        write_int64_field(&mut attr, 20, 2); // AttributeType::INT = 2
        attr
    }

    fn encode_attr_ints(name: &str, vals: &[i64]) -> Vec<u8> {
        let mut attr = Vec::new();
        write_string_field(&mut attr, 1, name);
        for &v in vals {
            write_int64_field(&mut attr, 8, v); // AttributeProto::ints = 8
        }
        write_int64_field(&mut attr, 20, 7); // AttributeType::INTS = 7
        attr
    }

    fn encode_node(
        op_type: &str,
        name: &str,
        inputs: &[&str],
        outputs: &[&str],
        attrs: &[Vec<u8>],
    ) -> Vec<u8> {
        let mut node = Vec::new();
        for inp in inputs {
            write_string_field(&mut node, 1, inp);
        }
        for out in outputs {
            write_string_field(&mut node, 2, out);
        }
        write_string_field(&mut node, 3, name);
        write_string_field(&mut node, 4, op_type);
        for attr in attrs {
            write_bytes_field(&mut node, 5, attr);
        }
        node
    }

    fn encode_float_tensor(name: &str, dims: &[i64], values: &[f32]) -> Vec<u8> {
        let mut tensor = Vec::new();
        for &d in dims {
            write_int64_field(&mut tensor, 1, d);
        }
        write_int64_field(&mut tensor, 2, 1); // TensorProto::FLOAT = 1
        write_string_field(&mut tensor, 8, name);
        let mut raw = Vec::with_capacity(values.len() * 4);
        for &v in values {
            raw.extend_from_slice(&v.to_le_bytes());
        }
        write_bytes_field(&mut tensor, 9, &raw);
        tensor
    }

    /// Builds a valid ONNX opset 11 TokenClassification model:
    /// inputs: `input_ids` [batch, seq_len] (int64), `attention_mask` [batch, seq_len] (int64),
    ///         optional `token_type_ids` [batch, seq_len] (int64)
    /// output: `logits` [batch, seq_len, num_labels] (float32)
    ///
    /// Graph:
    ///   effective_ids = input_ids (+ token_type_ids if enabled)
    ///   raw_logits    = Gather(embed_table, effective_ids, axis=0)
    ///   mask_f        = Cast(attention_mask, to=FLOAT)
    ///   mask_3d       = Unsqueeze(mask_f, axes=[2])
    ///   logits        = Mul(raw_logits, mask_3d)
    pub fn build_token_classification_onnx(
        vocab_size: usize,
        num_labels: usize,
        embed_logits: &[f32],
        include_token_type_ids: bool,
    ) -> Vec<u8> {
        assert_eq!(embed_logits.len(), vocab_size * num_labels);

        let mut graph = Vec::new();
        let mut nodes = Vec::new();

        let gather_idx_name = if include_token_type_ids {
            nodes.push(encode_node(
                "Add",
                "add_type_ids",
                &["input_ids", "token_type_ids"],
                &["effective_ids"],
                &[],
            ));
            "effective_ids"
        } else {
            "input_ids"
        };

        nodes.push(encode_node(
            "Gather",
            "gather_logits",
            &["embed_table", gather_idx_name],
            &["raw_logits"],
            &[encode_attr_int("axis", 0)],
        ));
        nodes.push(encode_node(
            "Cast",
            "cast_mask",
            &["attention_mask"],
            &["mask_f"],
            &[encode_attr_int("to", 1)], // FLOAT = 1
        ));
        nodes.push(encode_node(
            "Unsqueeze",
            "unsqueeze_mask",
            &["mask_f"],
            &["mask_3d"],
            &[encode_attr_ints("axes", &[2])],
        ));
        nodes.push(encode_node(
            "Mul",
            "apply_mask",
            &["raw_logits", "mask_3d"],
            &["logits"],
            &[],
        ));

        for n in nodes {
            write_bytes_field(&mut graph, 1, &n);
        }
        write_string_field(&mut graph, 2, "synthetic_token_classification");

        let init = encode_float_tensor(
            "embed_table",
            &[vocab_size as i64, num_labels as i64],
            embed_logits,
        );
        write_bytes_field(&mut graph, 5, &init);

        let dyn_2d = [Err("batch"), Err("seq_len")];
        write_bytes_field(&mut graph, 11, &encode_value_info("input_ids", 7, &dyn_2d));
        write_bytes_field(
            &mut graph,
            11,
            &encode_value_info("attention_mask", 7, &dyn_2d),
        );
        if include_token_type_ids {
            write_bytes_field(
                &mut graph,
                11,
                &encode_value_info("token_type_ids", 7, &dyn_2d),
            );
        }

        let dyn_3d = [Err("batch"), Err("seq_len"), Ok(num_labels as i64)];
        write_bytes_field(&mut graph, 12, &encode_value_info("logits", 1, &dyn_3d));

        let mut opset = Vec::new();
        write_string_field(&mut opset, 1, "");
        write_int64_field(&mut opset, 2, 11);

        let mut model = Vec::new();
        write_int64_field(&mut model, 1, 7); // ir_version = 7
        write_bytes_field(&mut model, 7, &graph);
        write_bytes_field(&mut model, 8, &opset);
        model
    }
}

fn write_wordpiece_tokenizer(path: &Path, vocab: &[(&str, u32)]) {
    let mut vocab_map = serde_json::Map::new();
    for (tok, id) in vocab {
        vocab_map.insert((*tok).to_string(), serde_json::json!(id));
    }

    let tokenizer_json = serde_json::json!({
        "version": "1.0",
        "truncation": null,
        "padding": null,
        "added_tokens": [
            { "id": 0, "content": "[PAD]", "single_word": false, "lstrip": false, "rstrip": false, "normalized": false, "special": true },
            { "id": 1, "content": "[UNK]", "single_word": false, "lstrip": false, "rstrip": false, "normalized": false, "special": true },
            { "id": 2, "content": "[CLS]", "single_word": false, "lstrip": false, "rstrip": false, "normalized": false, "special": true },
            { "id": 3, "content": "[SEP]", "single_word": false, "lstrip": false, "rstrip": false, "normalized": false, "special": true }
        ],
        "normalizer": {
            "type": "BertNormalizer",
            "clean_text": true,
            "handle_chinese_chars": true,
            "strip_accents": false,
            "lowercase": false
        },
        "pre_tokenizer": {
            "type": "BertPreTokenizer"
        },
        "post_processor": {
            "type": "TemplateProcessing",
            "single": [
                { "SpecialToken": { "id": "[CLS]", "type_id": 0 } },
                { "Sequence": { "id": "A", "type_id": 0 } },
                { "SpecialToken": { "id": "[SEP]", "type_id": 0 } }
            ],
            "pair": [
                { "SpecialToken": { "id": "[CLS]", "type_id": 0 } },
                { "Sequence": { "id": "A", "type_id": 0 } },
                { "SpecialToken": { "id": "[SEP]", "type_id": 0 } },
                { "Sequence": { "id": "B", "type_id": 1 } },
                { "SpecialToken": { "id": "[SEP]", "type_id": 1 } }
            ],
            "special_tokens": {
                "[CLS]": { "id": "[CLS]", "ids": [2], "tokens": ["[CLS]"] },
                "[SEP]": { "id": "[SEP]", "ids": [3], "tokens": ["[SEP]"] }
            }
        },
        "decoder": {
            "type": "WordPiece",
            "prefix": "##",
            "cleanup": true
        },
        "model": {
            "type": "WordPiece",
            "unk_token": "[UNK]",
            "continuing_subword_prefix": "##",
            "max_input_chars_per_word": 100,
            "vocab": vocab_map
        }
    });

    fs::write(path, serde_json::to_vec_pretty(&tokenizer_json).unwrap()).unwrap();
}

fn write_config(path: &Path, labels: &[&str]) {
    let mut id2label = HashMap::new();
    for (idx, label) in labels.iter().enumerate() {
        id2label.insert(idx.to_string(), (*label).to_string());
    }
    let cfg = serde_json::json!({
        "model_type": "bert",
        "id2label": id2label
    });
    fs::write(path, serde_json::to_vec_pretty(&cfg).unwrap()).unwrap();
}

fn build_synthetic_ner_package(
    dir: &Path,
    include_token_type_ids: bool,
) {
    // Labels:
    // 0: O
    // 1: B-PER, 2: I-PER
    // 3: B-ORG, 4: I-ORG
    // 5: B-LOC, 6: I-LOC
    // 7: B-PROJECT, 8: I-PROJECT
    // 9: B-GAME (should be ignored)
    let labels = [
        "O",
        "B-PER",
        "I-PER",
        "B-ORG",
        "I-ORG",
        "B-LOC",
        "I-LOC",
        "B-PROJECT",
        "I-PROJECT",
        "B-GAME",
    ];
    let num_labels = labels.len();

    // Token vocabulary for Chinese NER test sentences
    let tokens = [
        "[PAD]", "[UNK]", "[CLS]", "[SEP]",
        "张", "三", "丰", // PER: 张三丰
        "杭", "州", "市", // LOC: 杭州市
        "星", "河", "科", "技", // ORG: 星河科技
        "天", "穹", "计", "划", // PROJECT: 天穹计划
        "原", "神", // GAME (ignored): 原神
        "低", "置", // Low-confidence PER (below 0.55)
        "在", "参", "与", "并", "玩", "，", "。", "的", "项", "目", "公", "司",
    ];

    let vocab: Vec<(&str, u32)> = tokens
        .iter()
        .enumerate()
        .map(|(i, &t)| (t, i as u32))
        .collect();

    let mut embed = vec![0.0f32; tokens.len() * num_labels];
    let set_logit = |embed: &mut [f32], tok: &str, label_idx: usize, score: f32| {
        let id = tokens.iter().position(|&t| t == tok).unwrap();
        embed[id * num_labels + label_idx] = score;
    };

    // Default every token to strong "O"
    for id in 0..tokens.len() {
        embed[id * num_labels] = 5.0;
    }

    // Override entity tokens with strong logits (>0.99 after softmax)
    let set_strong = |embed: &mut [f32], tok: &str, label_idx: usize| {
        let id = tokens.iter().position(|&t| t == tok).unwrap();
        for l in 0..num_labels {
            embed[id * num_labels + l] = 0.0;
        }
        embed[id * num_labels + label_idx] = 8.0;
    };

    set_strong(&mut embed, "张", 1); // B-PER
    set_strong(&mut embed, "三", 2); // I-PER
    set_strong(&mut embed, "丰", 2); // I-PER

    set_strong(&mut embed, "杭", 5); // B-LOC
    set_strong(&mut embed, "州", 6); // I-LOC
    set_strong(&mut embed, "市", 6); // I-LOC

    set_strong(&mut embed, "星", 3); // B-ORG
    set_strong(&mut embed, "河", 4); // I-ORG
    set_strong(&mut embed, "科", 4); // I-ORG
    set_strong(&mut embed, "技", 4); // I-ORG

    set_strong(&mut embed, "天", 7); // B-PROJECT
    set_strong(&mut embed, "穹", 8); // I-PROJECT
    set_strong(&mut embed, "计", 8); // I-PROJECT
    set_strong(&mut embed, "划", 8); // I-PROJECT

    set_strong(&mut embed, "原", 9); // B-GAME (should be ignored)

    // Low confidence B-PER (~0.18 softmax across 10 classes)
    set_logit(&mut embed, "低", 0, 0.0);
    set_logit(&mut embed, "低", 1, 0.7);
    set_logit(&mut embed, "置", 0, 0.0);
    set_logit(&mut embed, "置", 2, 0.7);

    let onnx_bytes = onnx_proto::build_token_classification_onnx(
        tokens.len(),
        num_labels,
        &embed,
        include_token_type_ids,
    );

    fs::write(dir.join("model.onnx"), onnx_bytes).unwrap();
    write_wordpiece_tokenizer(&dir.join("tokenizer.json"), &vocab);
    write_config(&dir.join("config.json"), &labels);
}

#[test]
fn runs_real_onnx_session_and_returns_accurate_utf8_spans() {
    let tmp = TempDir::new().unwrap();
    build_synthetic_ner_package(tmp.path(), false);

    let cpu_info = detect_hardware_acceleration(ComputePreference::CpuOnly);
    let cpu_ctx = ExecutionContext::from(&cpu_info);

    let classifier = OnnxTokenClassifier::load(tmp.path(), &cpu_ctx)
        .expect("should load synthetic ONNX model package");
    assert_eq!(classifier.active_provider(), ExecutionProviderKind::Cpu);
    assert!(!classifier.fell_back_to_cpu());

    let text = "张三丰在杭州市星河科技参与天穹计划，并玩原。";
    let spans = classifier
        .detect_result(text, &HashSet::new())
        .expect("ONNX inference should succeed");

    // Verify exact UTF-8 byte offsets and categories
    assert_eq!(spans.len(), 4, "expected 4 spans, got: {spans:?}");

    assert_eq!(spans[0].text, "张三丰");
    assert_eq!(&text[spans[0].start..spans[0].end], "张三丰");
    assert_eq!(spans[0].category, EntityCategory::Person);
    assert_eq!(spans[0].source, MatchSource::Model);

    assert_eq!(spans[1].text, "杭州市");
    assert_eq!(&text[spans[1].start..spans[1].end], "杭州市");
    assert_eq!(spans[1].category, EntityCategory::Address);

    assert_eq!(spans[2].text, "星河科技");
    assert_eq!(&text[spans[2].start..spans[2].end], "星河科技");
    assert_eq!(spans[2].category, EntityCategory::Org);

    assert_eq!(spans[3].text, "天穹计划");
    assert_eq!(&text[spans[3].start..spans[3].end], "天穹计划");
    assert_eq!(spans[3].category, EntityCategory::Project);
}

#[test]
fn auto_and_cpu_only_record_active_provider_and_handle_fallback() {
    let tmp = TempDir::new().unwrap();
    build_synthetic_ner_package(tmp.path(), false);

    // 1. Auto compute preference on current host
    let auto_info = detect_hardware_acceleration(ComputePreference::Auto);
    let auto_ctx = ExecutionContext::from(&auto_info);
    let auto_classifier = OnnxTokenClassifier::load(tmp.path(), &auto_ctx)
        .expect("Auto mode should load synthetic ONNX package");

    let text = "张三丰在杭州市星河科技参与天穹计划。";
    let spans = auto_classifier
        .detect_result(text, &HashSet::new())
        .expect("Auto mode inference should succeed");
    assert_eq!(spans.len(), 4);

    if auto_classifier.fell_back_to_cpu() {
        assert_eq!(auto_classifier.active_provider(), ExecutionProviderKind::Cpu);
        assert!(
            auto_classifier.fallback_reason().is_some(),
            "fallback_reason must be recorded when falling back to CPU"
        );
    } else {
        assert_eq!(
            auto_classifier.active_provider(),
            auto_ctx
                .onnx_providers
                .first()
                .copied()
                .unwrap_or(ExecutionProviderKind::Cpu)
        );
    }

    // 2. Explicit unsupported provider on host falls back cleanly to CPU with reason
    let unsupported_provider = if cfg!(target_os = "macos") {
        ExecutionProviderKind::Directml
    } else {
        ExecutionProviderKind::Coreml
    };
    let fallback_ctx = ExecutionContext {
        compute_preference: ComputePreference::Auto,
        onnx_providers: vec![unsupported_provider, ExecutionProviderKind::Cpu],
        gguf_providers: vec![ExecutionProviderKind::Cpu],
    };
    let fb_classifier = OnnxTokenClassifier::load(tmp.path(), &fallback_ctx)
        .expect("unsupported provider should fall back to CPU");
    assert_eq!(fb_classifier.active_provider(), ExecutionProviderKind::Cpu);
    assert!(fb_classifier.fell_back_to_cpu());
    assert!(fb_classifier.fallback_reason().is_some());
}

#[test]
fn supports_bioes_tags_confidence_threshold_label_aliases_and_whitelist() {
    let tmp = TempDir::new().unwrap();

    // Test BIOES + CLUENER/MSRA aliases + unrelated labels
    let labels = [
        "O",
        "S-NAME",
        "B-COMPANY",
        "I-COMPANY",
        "E-COMPANY",
        "B-GOVERNMENT",
        "E-GOVERNMENT",
        "B-ADDRESS",
        "E-ADDRESS",
        "S-PRODUCT",
        "S-MOVIE", // ignored
    ];
    let num_labels = labels.len();
    let tokens = [
        "[PAD]", "[UNK]", "[CLS]", "[SEP]",
        "李", // S-NAME -> Person
        "星", "辰", "厂", // B/I/E-COMPANY -> Org
        "海", "关", // B/E-GOVERNMENT -> Org
        "西", "湖", // B/E-ADDRESS -> Address
        "盾", // S-PRODUCT -> Project
        "影", // S-MOVIE -> ignored
        "弱", // low-confidence S-NAME (< 0.55) -> filtered
        "在", "去", "用", "看", "，", "。",
    ];
    let vocab: Vec<(&str, u32)> = tokens
        .iter()
        .enumerate()
        .map(|(i, &t)| (t, i as u32))
        .collect();

    let mut embed = vec![0.0f32; tokens.len() * num_labels];
    for id in 0..tokens.len() {
        embed[id * num_labels] = 5.0; // O
    }
    let set_strong = |embed: &mut [f32], tok: &str, label_idx: usize| {
        let id = tokens.iter().position(|&t| t == tok).unwrap();
        for l in 0..num_labels {
            embed[id * num_labels + l] = 0.0;
        }
        embed[id * num_labels + label_idx] = 8.0;
    };

    set_strong(&mut embed, "李", 1); // S-NAME
    set_strong(&mut embed, "星", 2); // B-COMPANY
    set_strong(&mut embed, "辰", 3); // I-COMPANY
    set_strong(&mut embed, "厂", 4); // E-COMPANY
    set_strong(&mut embed, "海", 5); // B-GOVERNMENT
    set_strong(&mut embed, "关", 6); // E-GOVERNMENT
    set_strong(&mut embed, "西", 7); // B-ADDRESS
    set_strong(&mut embed, "湖", 8); // E-ADDRESS
    set_strong(&mut embed, "盾", 9); // S-PRODUCT
    set_strong(&mut embed, "影", 10); // S-MOVIE (ignored)

    // Low confidence S-NAME: logits 0.0 everywhere except S-NAME = 0.5 -> softmax < 0.2
    let weak_id = tokens.iter().position(|&t| t == "弱").unwrap();
    for l in 0..num_labels {
        embed[weak_id * num_labels + l] = 0.0;
    }
    embed[weak_id * num_labels + 1] = 0.5;

    let onnx_bytes = onnx_proto::build_token_classification_onnx(
        tokens.len(),
        num_labels,
        &embed,
        false,
    );
    fs::write(tmp.path().join("model.onnx"), onnx_bytes).unwrap();
    write_wordpiece_tokenizer(&tmp.path().join("tokenizer.json"), &vocab);
    write_config(&tmp.path().join("config.json"), &labels);

    let cpu_ctx = ExecutionContext::from(&detect_hardware_acceleration(ComputePreference::CpuOnly));
    let classifier = OnnxTokenClassifier::load(tmp.path(), &cpu_ctx).unwrap();

    let text = "李在星辰厂，去西湖海关用盾看影弱。";
    let mut whitelist = HashSet::new();
    whitelist.insert("星辰厂".to_string());

    // Also exercise ModelDetector trait
    let spans = classifier.detect(text, &whitelist);

    let summary: Vec<(&str, EntityCategory)> = spans
        .iter()
        .map(|s| (s.text.as_str(), s.category))
        .collect();
    assert_eq!(
        summary,
        vec![
            ("李", EntityCategory::Person),
            ("西湖", EntityCategory::Address),
            ("海关", EntityCategory::Org),
            ("盾", EntityCategory::Project),
        ],
        "expected whitelisted 星辰厂, ignored 影, and low-confidence 弱 to be excluded"
    );
}

#[test]
fn long_chinese_document_sliding_window_preserves_utf8_boundaries_and_deduplicates() {
    let tmp = TempDir::new().unwrap();
    build_synthetic_ner_package(tmp.path(), false);

    let cpu_ctx = ExecutionContext::from(&detect_hardware_acceleration(ComputePreference::CpuOnly));
    // Use small window to force multiple overlapping boundaries right across entities,
    // plus test default 380/60 window on a 900+ char document.
    let small_cfg = OnnxInferenceConfig {
        chunk_chars: 28,
        overlap_chars: 10,
        max_sequence_length: 512,
        confidence_threshold: 0.55,
    };
    let classifier = OnnxTokenClassifier::load_with_config(tmp.path(), &cpu_ctx, small_cfg)
        .expect("should load with custom sliding window config");

    // Construct a long multi-byte Chinese text where entities appear in overlap regions
    // and across > 10 sliding windows.
    let filler = "的项目公司并参与的，"; // 10 Chinese chars (30 UTF-8 bytes), all O
    let mut long_text = String::new();
    for _ in 0..8 {
        long_text.push_str(filler);
        long_text.push_str("张三丰在杭州市星河科技参与天穹计划。");
    }
    assert!(long_text.chars().count() > 200);

    let spans = classifier
        .detect_result(&long_text, &HashSet::new())
        .expect("sliding window inference should succeed");

    // Each of the 8 repetitions has 4 entities = 32 unique spans, with zero duplicates!
    assert_eq!(spans.len(), 32, "expected 32 deduplicated spans, got {}", spans.len());
    for pair in spans.windows(2) {
        assert!(
            pair[0].end <= pair[1].start,
            "spans must be strictly non-overlapping and sorted: {:?} vs {:?}",
            pair[0],
            pair[1]
        );
    }
    for span in &spans {
        assert!(long_text.is_char_boundary(span.start));
        assert!(long_text.is_char_boundary(span.end));
        assert_eq!(&long_text[span.start..span.end], span.text);
    }

    // Also verify default config (380/60) on a > 900-char Chinese document
    let default_classifier = OnnxTokenClassifier::load(tmp.path(), &cpu_ctx).unwrap();
    let mut huge_text = String::new();
    for _ in 0..35 {
        huge_text.push_str("的项目公司并参与的，张三丰在杭州市星河科技。");
    }
    assert!(huge_text.chars().count() > 750);
    let huge_spans = default_classifier
        .detect_result(&huge_text, &HashSet::new())
        .unwrap();
    assert_eq!(huge_spans.len(), 35 * 3);
    for span in &huge_spans {
        assert_eq!(&huge_text[span.start..span.end], span.text);
    }
}

#[test]
fn dynamically_matches_token_type_ids_and_subdirectory_package() {
    let tmp = TempDir::new().unwrap();
    let nested = tmp.path().join("onnx");
    fs::create_dir_all(&nested).unwrap();
    build_synthetic_ner_package(&nested, true);

    let cpu_ctx = ExecutionContext::from(&detect_hardware_acceleration(ComputePreference::CpuOnly));
    let classifier = OnnxTokenClassifier::load(tmp.path(), &cpu_ctx)
        .expect("should resolve single-level subdirectory package and bind token_type_ids");

    let text = "张三丰在星河科技。";
    let spans = classifier.detect_result(text, &HashSet::new()).unwrap();
    assert_eq!(spans.len(), 2);
    assert_eq!(spans[0].text, "张三丰");
    assert_eq!(spans[1].text, "星河科技");
}

#[test]
fn returns_clear_errors_for_missing_or_corrupt_package_files() {
    let cpu_ctx = ExecutionContext::from(&detect_hardware_acceleration(ComputePreference::CpuOnly));

    // 1. Missing tokenizer.json
    let missing_tok = TempDir::new().unwrap();
    build_synthetic_ner_package(missing_tok.path(), false);
    fs::remove_file(missing_tok.path().join("tokenizer.json")).unwrap();
    let err = OnnxTokenClassifier::load(missing_tok.path(), &cpu_ctx)
        .err()
        .expect("missing tokenizer.json must fail");
    assert!(matches!(err, OnnxEngineError::MissingPackageFile { .. }));
    let msg = err.to_string();
    assert!(msg.contains("tokenizer.json"));
    assert!(!msg.contains("权重文件"));

    // 2. Missing config.json
    let missing_cfg = TempDir::new().unwrap();
    build_synthetic_ner_package(missing_cfg.path(), false);
    fs::remove_file(missing_cfg.path().join("config.json")).unwrap();
    let err = OnnxTokenClassifier::load(missing_cfg.path(), &cpu_ctx)
        .err()
        .expect("missing config.json must fail");
    assert!(matches!(err, OnnxEngineError::MissingPackageFile { .. }));
    assert!(!err.to_string().contains("权重文件"));

    // 3. Invalid config.json (no id2label)
    let bad_cfg = TempDir::new().unwrap();
    build_synthetic_ner_package(bad_cfg.path(), false);
    fs::write(bad_cfg.path().join("config.json"), r#"{"model_type":"bert"}"#).unwrap();
    let err = OnnxTokenClassifier::load(bad_cfg.path(), &cpu_ctx)
        .err()
        .expect("config.json without id2label must fail");
    assert!(matches!(err, OnnxEngineError::InvalidConfig(_)));
    assert!(!err.to_string().contains("权重文件"));

    // 4. Corrupt .onnx bytes
    let corrupt_onnx = TempDir::new().unwrap();
    build_synthetic_ner_package(corrupt_onnx.path(), false);
    fs::write(corrupt_onnx.path().join("model.onnx"), b"not-a-valid-onnx-protobuf").unwrap();
    let err = OnnxTokenClassifier::load(corrupt_onnx.path(), &cpu_ctx)
        .err()
        .expect("corrupt model.onnx must fail");
    assert!(matches!(err, OnnxEngineError::SessionInit(_)));
    assert!(!err.to_string().contains("权重文件"));
}
