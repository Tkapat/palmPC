use palmpc_core::SafeRel;

#[test]
fn path_vectors_match_spec() {
    let path = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../../protocol/vectors/paths.json"
    );
    let Ok(text) = std::fs::read_to_string(path) else {
        eprintln!("skipping path vectors: {path} not found");
        return;
    };
    let document: serde_json::Value = serde_json::from_str(&text).unwrap();
    let cases = document["cases"].as_array().expect("cases array");
    assert!(!cases.is_empty());
    for case in cases {
        let input = case["input"].as_str().expect("input string");
        let expected = case["valid"].as_bool().expect("valid bool");
        let result = SafeRel::parse(input);
        assert_eq!(
            result.is_ok(),
            expected,
            "path vector {input:?}: expected valid={expected}, got {result:?}"
        );
    }
}
