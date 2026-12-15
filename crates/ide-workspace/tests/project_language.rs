use ide_workspace::{
    SettingsScope, SettingsStore,
    project_language::{detect, relevant},
};
use serde_json::json;
use std::path::{Path, PathBuf};

fn files(dir: &Path, root: &Path, paths: &mut Vec<PathBuf>) {
    for entry in std::fs::read_dir(dir).unwrap().flatten() {
        let path = entry.path();
        if entry.file_type().unwrap().is_dir() {
            files(&path, root, paths);
        } else if relevant(path.strip_prefix(root).unwrap()) {
            paths.push(path);
        }
    }
}

#[test]
fn fixture_projects() {
    for (fixture, expected) in [
        ("csharp-app", Some("csharp")),
        ("aspnet-app", Some("csharp")),
        ("unity-app", Some("csharp")),
        ("php-app", Some("php")),
        ("java-app", Some("java")),
        ("kotlin-gradle", Some("kotlin")),
        ("rust-app", Some("rust")),
        ("ts-app", Some("typescript")),
        ("go-app", Some("go")),
        ("python-app", Some("python")),
        ("polyglot", None),
    ] {
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../fixtures").join(fixture);
        let mut paths = Vec::new();
        files(&root, &root, &mut paths);
        let answer = detect(&root, &paths);
        assert_eq!(answer.primary.as_deref(), expected, "{fixture}: {answer:?}");
    }
}

#[test]
fn empty_ambiguous_and_source_only_projects() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    assert!(detect(root, &[]).primary.is_none());
    let mut paths = vec![root.join("a.py"), root.join("b.cs")];
    assert!(detect(root, &paths).primary.is_none());
    paths.push(root.join("c.py"));
    assert_eq!(detect(root, &paths).primary.as_deref(), Some("python"));
    for ignored in ["vendor/a.php", "target/foo.rs", "www/app.min.js", "obj/test.cs", "node_modules/a.ts", "index.d.ts"]
    {
        assert!(!relevant(Path::new(ignored)));
    }
}

#[test]
fn laravel_uses_node_without_becoming_a_node_project() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    std::fs::write(root.join("package.json"), "{}").unwrap();
    std::fs::write(root.join("composer.json"), "{}").unwrap();
    assert!(detect(root, &[]).primary.is_none());
    std::fs::write(root.join("composer.json"), r#"{"require":{"laravel/framework":"*"}}"#).unwrap();
    let answer = detect(root, &[]);
    assert_eq!(answer.primary.as_deref(), Some("php"));
    assert_eq!(answer.languages, ["javascript", "php"]);
}

#[test]
fn overrides_roundtrip_in_the_project_layer_without_replacing_existing_settings() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("project");
    let config = tmp.path().join("config");
    std::fs::create_dir_all(root.join(".openidea")).unwrap();
    let file = root.join(".openidea/settings.toml");
    std::fs::write(&file, "[projectStructure]\ncompilerOutput = 'classes'\n").unwrap();
    let load = || SettingsStore::load(&config, Some(&root));
    let store = load();
    assert!(store.effective().project_structure.primary_language.is_empty());
    let key = "projectStructure.primaryLanguage";
    store.set(SettingsScope::Project, key, json!("php")).unwrap();
    store.set(SettingsScope::Project, "tools.composer.path", json!("bin/composer")).unwrap();
    let saved = load().effective();
    assert_eq!(saved.project_structure.primary_language, "php");
    assert_eq!(saved.tool_path("composer"), Some("bin/composer"));
    assert_eq!(saved.project_structure.compiler_output, "classes");
    assert!(std::fs::read_to_string(file).unwrap().contains("primaryLanguage"));
    assert!(!config.join("settings.toml").exists());
    store.set(SettingsScope::Project, key, json!("")).unwrap();
    assert!(load().effective().project_structure.primary_language.is_empty());
}

#[test]
fn installations_are_shared_but_active_toolchains_are_project_specific() {
    let tmp = tempfile::tempdir().unwrap();
    let config = tmp.path().join("config");
    let root = tmp.path().join("first");
    let other = tmp.path().join("second");
    std::fs::create_dir_all(root.join(".openidea")).unwrap();
    std::fs::create_dir_all(other.join(".openidea")).unwrap();
    let store = SettingsStore::load(&config, Some(&root));
    let installs = ["/opt/stable/bin", "/opt/nightly/bin"];
    store.set(SettingsScope::Global, "languages.addedSdks.rust", json!(installs)).unwrap();
    store.set(SettingsScope::Project, "languages.rust.toolchain", json!(installs[1])).unwrap();
    let loaded = SettingsStore::load(&config, Some(&root)).effective();
    assert_eq!(loaded.languages.rust.toolchain, installs[1]);
    assert_eq!(loaded.languages.added_sdks["rust"], installs);
    std::fs::write(other.join(".openidea/settings.toml"), "[languages.addedSdks]\nrust = ['fake']\n").unwrap();
    let second = SettingsStore::load(&config, Some(&other)).effective();
    assert_eq!(second.languages.added_sdks["rust"], installs);
    assert!(second.languages.rust.toolchain.is_empty());
}
