import { useEffect, useState, type ComponentType } from "react";
import { tx } from "@/platform/i18n";
import { call, commands, isTauri, onIdeEvent, type ProjectLanguages } from "@/platform/ipc";
import { useProject } from "@/platform/project";
import { Select, type SelectOption } from "@/ui";
import { Row } from "../components/Form";
import { CMakeProfiles } from "../pages/cmake";
import { DotnetPage } from "./DotnetPage";
import {
  FlutterPage,
  GoPage,
  NodePage,
  PhpPage,
  RubyPage,
  RustPage,
  SwiftPage,
  TypeScriptPage,
  ZigPage,
} from "./LanguagePages";
import { PythonInterpreterPage } from "./PythonInterpreterPage";
import type { ManagedSdk } from "./sdkRegistry";
import styles from "./Sdk.module.css";

function TypeScriptProject() {
  return (
    <>
      <NodePage />
      <TypeScriptPage />
    </>
  );
}

interface Provider {
  name: string;
  component?: ComponentType;
  jvm?: boolean;
  sdks?: readonly ManagedSdk[];
  search: string[];
}

const dotnet = {
  sdks: ["dotnetCli"] as const,
  component: DotnetPage,
  search: [".NET", "dotnet executable", "SDK version", "global.json"],
};
const node = {
  sdks: ["node", "packageManager"] as const,
  component: NodePage,
  search: [
    "Node.js",
    "Node interpreter",
    "Package manager",
    "Package manager executable",
    "npm",
    "pnpm",
    "Yarn",
    "Bun",
    "Preferred runtime",
  ],
};
const jvm = {
  jvm: true,
  sdks: ["jdk", "maven"] as const,
  search: ["Project SDK", "SDK", "Language level", "Compiler output", "Language Server", "JDK"],
};
const providers = new Map<string, Provider>([
  ["c", { name: "C", component: CMakeProfiles, search: ["CMake"] }],
  ["cpp", { name: "C++", component: CMakeProfiles, search: ["CMake"] }],
  ["csharp", { name: "C#", ...dotnet }],
  ["dart", { name: "Dart", component: FlutterPage, sdks: ["flutter"], search: ["Flutter SDK path"] }],
  ["fsharp", { name: "F#", ...dotnet }],
  ["go", { name: "Go", component: GoPage, sdks: ["go"], search: ["GOROOT", "Project GOPATH"] }],
  ["java", { name: "Java", ...jvm }],
  ["javascript", { name: "JavaScript", ...node }],
  ["kotlin", { name: "Kotlin", ...jvm }],
  [
    "php",
    {
      name: "PHP",
      component: PhpPage,
      sdks: ["php"],
      search: ["PHP language level", "PHP interpreter", "Composer executable", "PHPStan", "Xdebug", "Run on target"],
    },
  ],
  ["python", { name: "Python", component: PythonInterpreterPage, sdks: ["python"], search: ["Python interpreter"] }],
  ["ruby", { name: "Ruby", component: RubyPage, sdks: ["ruby"], search: ["Ruby interpreter"] }],
  [
    "rust",
    {
      name: "Rust",
      component: RustPage,
      sdks: ["rust"],
      search: ["Toolchain location", "Standard library", "Cargo", "External Linters", "Rustfmt"],
    },
  ],
  ["scala", { name: "Scala", ...jvm }],
  ["swift", { name: "Swift", component: SwiftPage, sdks: ["xcode"], search: ["Xcode"] }],
  [
    "typescript",
    {
      name: "TypeScript",
      component: TypeScriptProject,
      sdks: [...node.sdks, "typeScript"],
      search: [...node.search, "TypeScript version"],
    },
  ],
  ["vb", { name: "VB.NET", ...dotnet }],
  ["zig", { name: "Zig", component: ZigPage, sdks: ["zig"], search: ["Zig toolchain"] }],
]);

const empty: ProjectLanguages = { primary: null, languages: [], evidence: [] };

/** The dialog owns this snapshot. Ignore late answers after switching projects or closing. */
export function useProjectLanguage(selected: string) {
  const root = useProject((s) => s.project?.root);
  const [answer, setAnswer] = useState<{ root: string; data: ProjectLanguages }>();
  useEffect(() => {
    if (!root || !isTauri()) return;
    let sequence = 0;
    let timer: number | undefined;
    const load = async () => {
      const request = ++sequence;
      const data = await call(commands.projectLanguages()).catch(() => empty);
      if (request === sequence) setAnswer({ root, data });
    };
    const refresh = () => {
      clearTimeout(timer);
      timer = window.setTimeout(() => void load(), 300);
    };
    void load();
    let scanning = true;
    const off = [
      onIdeEvent("indexState", (e) => {
        if (scanning && !e.indexing) refresh();
        scanning = e.indexing;
      }),
      onIdeEvent("projectRootsChanged", refresh),
      onIdeEvent("fsChanged", (e) => {
        if (
          e.created.length ||
          e.removed.length ||
          e.modified.some((path) => /\/(composer\.json|pom\.xml|build\.gradle(?:\.kts)?)$/.test(path))
        )
          refresh();
      }),
    ];
    return () => {
      sequence++;
      clearTimeout(timer);
      off.forEach((stop) => stop());
    };
  }, [root]);
  const data = answer && answer.root === root ? answer.data : empty;
  const override = providers.has(selected) ? selected : "";
  const provider = providers.get(override || data.primary || "");
  const loading = !!root && isTauri() && answer?.root !== root;
  return { provider, override, data, loading };
}

export function PrimaryLanguage({
  language,
  onChange,
}: {
  language: ReturnType<typeof useProjectLanguage>;
  onChange: (value: string) => void;
}) {
  const { data, override, loading } = language;
  const detected = providers.get(data.primary ?? "");
  const options: SelectOption[] = [
    { value: "", label: detected ? tx`Auto (${detected.name})` : tx("Auto"), verbatim: true },
  ];
  const entries = [...providers].map(([value, { name: label }]) => ({ value, label, verbatim: true }));
  const found = entries.filter((o) => data.languages.includes(o.value));
  if (found.length) {
    options.push({ value: "detected", label: "Detected languages", section: true }, ...found, {
      value: "other",
      label: "Other languages",
      section: true,
    });
  }
  options.push(...entries.filter((o) => !data.languages.includes(o.value)));
  const hint = override
    ? tx("Applies to this project only.")
    : loading
      ? tx("Detecting project language…")
      : !detected
        ? tx("Choose the primary language to configure this project’s tools.")
        : data.evidence.length
          ? tx`Detected from ${data.evidence.slice(0, 3).join(", ")}`
          : tx("Detected from project files.");
  return (
    <Row label="Primary language" hint={hint}>
      <span className={styles.alignedField}>
        <Select value={override} options={options} onChange={onChange} aria-label="Primary language" />
      </span>
    </Row>
  );
}
