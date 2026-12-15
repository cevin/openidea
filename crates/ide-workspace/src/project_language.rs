//! Read-only evidence for Project Structure. A build manifest belongs to its directory:
//! an example or linked project must not overrule the opened project's own build.
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;

#[derive(Debug, Default, Serialize, Deserialize, specta::Type)]
pub struct ProjectLanguages {
    pub primary: Option<String>,
    pub languages: Vec<String>,
    pub evidence: Vec<String>,
}

fn source(ext: &str) -> Option<&'static str> {
    Some(match ext {
        "java" => "java",
        "kt" => "kotlin",
        "scala" => "scala",
        "cs" => "csharp",
        "fs" | "fsi" => "fsharp",
        "vb" => "vb",
        "php" | "phtml" => "php",
        "py" | "pyw" => "python",
        "rs" => "rust",
        "go" => "go",
        "js" | "jsx" | "mjs" | "cjs" => "javascript",
        "ts" | "tsx" | "mts" | "cts" => "typescript",
        "rb" => "ruby",
        "dart" => "dart",
        "zig" => "zig",
        "swift" => "swift",
        "c" => "c",
        "cpp" | "cxx" | "cc" => "cpp",
        _ => return None,
    })
}

fn manifest(name: &str) -> Option<&'static str> {
    Some(match name {
        "pom.xml" | "build.gradle" | "build.gradle.kts" => "jvm",
        "build.sbt" => "scala",
        "composer.json" => "php",
        "Cargo.toml" => "rust",
        "go.mod" | "go.work" => "go",
        "pyproject.toml" | "setup.py" | "Pipfile" => "python",
        "package.json" => "node",
        "tsconfig.json" => "typescript",
        "Gemfile" => "ruby",
        "pubspec.yaml" => "dart",
        "build.zig" => "zig",
        "Package.swift" => "swift",
        "CMakeLists.txt" => "cmake",
        _ => match name.rsplit_once('.')?.1.to_ascii_lowercase().as_str() {
            "csproj" => "csharp",
            "fsproj" => "fsharp",
            "vbproj" => "vb",
            "sln" | "slnx" => "solution",
            _ => return None,
        },
    })
}

/// Called on paths relative to the opened project, after the index's own exclusions.
pub fn relevant(path: &Path) -> bool {
    let Some(name) = path.file_name().and_then(|n| n.to_str()) else { return false };
    (manifest(name).is_some() || source_of(name).is_some())
        && !path.parent().unwrap_or(Path::new("")).iter().any(|part| {
            matches!(
                part.to_str(),
                Some(
                    "node_modules"
                        | "vendor"
                        | "target"
                        | "build"
                        | "dist"
                        | ".venv"
                        | ".git"
                        | "obj"
                        | "generated"
                        | ".next"
                )
            )
        })
}

fn source_of(name: &str) -> Option<&'static str> {
    if name.ends_with(".d.ts") || name.ends_with(".min.js") || name.ends_with(".g.cs") {
        return None;
    }
    source(&name.rsplit_once('.')?.1.to_ascii_lowercase())
}

fn read_manifest(path: &Path) -> String {
    // Only root-level regular files. Never start a build tool to identify a project.
    if std::fs::symlink_metadata(path).is_ok_and(|m| m.is_file() && m.len() <= 256 * 1024) {
        return std::fs::read_to_string(path).unwrap_or_default();
    }
    String::new()
}

pub fn detect(root: &Path, indexed: &[std::path::PathBuf]) -> ProjectLanguages {
    let mut counts = BTreeMap::<&str, usize>::new();
    let mut nested = BTreeSet::new();
    for path in indexed {
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else { continue };
        if let Some(kind) = manifest(name) {
            if path.parent() != Some(root) {
                nested.insert(kind);
            }
        } else if let Some(lang) = source_of(name) {
            *counts.entry(lang).or_default() += 1;
        }
    }

    let mut evidence = Vec::new();
    let mut direct = BTreeSet::new();
    let mut kotlin = false;
    let mut laravel = false;
    // Root files are available even while the initial index is still being built.
    for entry in std::fs::read_dir(root).into_iter().flatten().flatten() {
        let Ok(name) = entry.file_name().into_string() else { continue };
        let Some(kind) = manifest(&name) else { continue };
        if !entry.file_type().is_ok_and(|ty| ty.is_file()) {
            continue;
        }
        if kind == "jvm" {
            let text = read_manifest(&entry.path());
            kotlin |= ["kotlin(\"jvm\")", "org.jetbrains.kotlin.jvm", "kotlin-maven-plugin", "kotlin(\"android\")"]
                .iter()
                .any(|marker| text.contains(marker));
        }
        if kind == "php" {
            laravel = serde_json::from_str::<serde_json::Value>(&read_manifest(&entry.path()))
                .is_ok_and(|v| v["require"].get("laravel/framework").is_some());
        }
        evidence.push(name);
        direct.insert(kind);
    }
    evidence.sort();

    let count = |lang: &str| counts.get(lang).copied().unwrap_or_default();
    let resolve = |kind: &'static str| match kind {
        "jvm" if kotlin || count("kotlin") > count("java") => Some("kotlin"),
        "jvm" if count("scala") > count("java") => Some("scala"),
        "jvm" => Some("java"),
        "node" if direct.contains("typescript") || count("typescript") > count("javascript") => Some("typescript"),
        "node" => Some("javascript"),
        "cmake" if count("cpp") > 0 => Some("cpp"),
        "cmake" if count("c") > 0 => Some("c"),
        "cmake" | "solution" => None,
        _ => Some(kind),
    };
    let mut candidates: BTreeSet<_> = direct.iter().filter_map(|&kind| resolve(kind)).collect();
    let modules: BTreeSet<_> = nested.iter().filter_map(|&kind| resolve(kind)).collect();
    let mut languages = candidates.clone();
    languages.extend(&modules);
    languages.extend(counts.keys().copied());

    if laravel {
        candidates.remove("javascript");
        candidates.remove("typescript");
    }
    if candidates.is_empty() {
        candidates = modules;
        if direct.contains("solution") {
            candidates.retain(|lang| matches!(*lang, "csharp" | "fsharp" | "vb" | "cpp"));
        }
    }
    let primary = match candidates.len() {
        1 => candidates.first().copied(),
        0 => {
            let total: usize = counts.values().sum();
            counts.iter().find_map(|(&lang, &n)| (n * 5 >= total * 3).then_some(lang))
        }
        _ => None,
    };
    ProjectLanguages {
        primary: primary.map(str::to_owned),
        languages: languages.into_iter().map(str::to_owned).collect(),
        evidence,
    }
}
