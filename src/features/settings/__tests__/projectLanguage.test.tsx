import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { commands, type ProjectLanguages, type Settings } from "@/platform/ipc";
import { useContextMenuStore } from "@/ui/Menu";
import { useSdks } from "../languages/api";
import { useProject } from "@/platform/project";
import { DEFAULT_SETTINGS } from "../model/schema";
import { applySettings, closeProjectStructure, openProjectStructure } from "../model/staging";
import { ProjectStructureDialog } from "../languages/ProjectStructurePage";

const pickPath = vi.hoisted(() => vi.fn());
vi.mock("@/platform/choosePath", () => ({ choosePath: pickPath }));

vi.mock("@/platform/ipc", async (original) => {
  const actual = await original<typeof import("@/platform/ipc")>();
  return {
    ...actual,
    isTauri: () => true,
    commands: {
      ...actual.commands,
      projectLanguages: vi.fn(),
      settingsGetGlobal: vi.fn(async () => DEFAULT_SETTINGS),
      settingsGet: vi.fn(async () => DEFAULT_SETTINGS),
      settingsSet: vi.fn(async () => ({ status: "ok", data: DEFAULT_SETTINGS })),
      sdkInspect: vi.fn(async (kind: string, path: string) => ({
        status: "ok",
        data: {
          name: kind + " " + path,
          path,
          version: "8.4.28",
          home: null,
          extra: kind === "rust" ? "/stdlib" : null,
          source: "added",
        },
      })),
      sdkPhpXdebug: vi.fn(async () => ({ status: "ok", data: { xdebug: "3.4.0" } })),
      sdkDetect: vi.fn(async () => ({ status: "ok", data: [] })),
      sdkDotnetStatus: vi.fn(async () => ({
        status: "ok",
        data: {
          found: true,
          sdks: [{ path: "/sdk/10.0.100", version: "10.0.100" }],
          effective: "10.0.100",
          globalJson: null,
        },
      })),
      sdkDotnetPin: vi.fn(async () => ({ status: "ok", data: null })),
    },
  };
});

beforeEach(() => {
  vi.clearAllMocks();
  useSdks.setState({ byKind: {}, loading: {}, errors: {} });
  useProject.setState({
    project: { name: "example", root: "/work/example" } as never,
    settings: structuredClone(DEFAULT_SETTINGS) as Settings,
  });
});
afterEach(() => {
  act(closeProjectStructure);
  useProject.setState({ project: null, settings: null });
});

async function open(data: ProjectLanguages) {
  vi.mocked(commands.projectLanguages).mockResolvedValue({ status: "ok", data });
  render(<ProjectStructureDialog />);
  await act(async () => openProjectStructure());
}
async function choose(name: string) {
  fireEvent.click(screen.getByRole("button", { name: "Primary language" }));
  fireEvent.click(await screen.findByRole("option", { name }));
}

it("shows PHP fields, filters JVM navigation and retains drafts when previewing Java", async () => {
  await open({ primary: "php", languages: ["php", "javascript"], evidence: ["composer.json"] });
  expect(screen.getByText("Detected from composer.json")).toBeVisible();
  expect(screen.getByLabelText("PHP interpreter")).toBeVisible();
  expect(screen.getByText("PHPStan")).toBeVisible();
  expect(screen.getByText("CLI Interpreter")).toBeVisible();
  expect(screen.getByLabelText("PHP language level")).toBeVisible();
  expect(screen.queryByLabelText("Project SDK")).toBeNull();
  const nav = screen.getByRole("navigation");
  expect(within(nav).queryByText("Artifacts")).toBeNull();
  fireEvent.change(screen.getByLabelText("Composer executable"), { target: { value: "bin/composer" } });
  await choose("Java");
  expect(screen.getByLabelText("Compiler output")).toBeVisible();
  expect(within(nav).getByText("Artifacts")).toBeVisible();
  await choose("Auto (PHP)");
  expect(screen.getByLabelText("Composer executable")).toHaveValue("bin/composer");
  await act(async () => {
    await applySettings();
  });
  expect(commands.settingsSet).toHaveBeenCalledTimes(1);
  expect(commands.settingsSet).toHaveBeenCalledWith("project", "tools.composer.path", JSON.stringify("bin/composer"));
});

it("starts with common settings for ambiguous projects and saves an explicit choice only on Apply", async () => {
  await open({ primary: null, languages: ["rust", "typescript"], evidence: ["Cargo.toml", "package.json"] });
  expect(screen.queryByLabelText("Compiler output")).toBeNull();
  await choose("Rust");
  expect(screen.getByLabelText("Toolchain location")).toBeVisible();
  expect(screen.getByLabelText("Standard library")).toBeVisible();
  expect(screen.getByText("External Linters")).toBeVisible();
  expect(screen.getByText("Rustfmt")).toBeVisible();
  expect(commands.settingsSet).not.toHaveBeenCalled();
  await act(async () => {
    await applySettings();
  });
  expect(commands.settingsSet).toHaveBeenCalledWith(
    "project",
    "projectStructure.primaryLanguage",
    JSON.stringify("rust"),
  );
});

it("keeps manual C# ahead of detection and does not write global.json on Cancel", async () => {
  useProject.setState({
    settings: { ...DEFAULT_SETTINGS, projectStructure: { primaryLanguage: "csharp" } } as Settings,
  });
  await open({ primary: "php", languages: ["php"], evidence: ["composer.json"] });
  expect(screen.getByLabelText("dotnet executable")).toBeVisible();
  const sdk = screen.getByRole("button", { name: "SDK version" });
  await waitFor(() => expect(sdk).toBeEnabled());
  fireEvent.click(sdk);
  fireEvent.click(await screen.findByRole("option", { name: /10\.0\.100/ }));
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(commands.sdkDotnetPin).not.toHaveBeenCalled();
  expect(commands.settingsSet).not.toHaveBeenCalled();
});

it("shares multiple package manager installs between JavaScript, TypeScript and the SDK list", async () => {
  const installed = [
    { name: "pnpm", version: "10.1", path: "/opt/10/pnpm" },
    { name: "pnpm", version: "9.2", path: "/opt/9/pnpm" },
    { name: "npm", version: "11.1", path: "/opt/11/npm" },
  ].map((s) => ({ ...s, source: "path", home: null, extra: null }));
  vi.mocked(commands.sdkDetect).mockImplementation(async (kind) => ({
    status: "ok",
    data: kind === "packageManager" ? installed : [],
  }));
  await open({ primary: "javascript", languages: ["javascript"], evidence: ["package.json"] });
  expect(screen.getByLabelText("Package manager")).toHaveTextContent("Auto");
  nav("SDKs");
  fireEvent.click(await screen.findByRole("option", { name: /pnpm 9.2/ }));
  fireEvent.click(screen.getByRole("button", { name: "Use as Project SDK" }));
  nav("Project");
  expect(screen.getByLabelText("Package manager")).toHaveTextContent("pnpm");
  expect(screen.getByLabelText("Package manager executable")).toHaveTextContent("pnpm 9.2");
  await choose("TypeScript");
  fireEvent.click(screen.getByLabelText("Package manager executable"));
  expect(screen.queryByRole("option", { name: /npm 11.1/ })).toBeNull();
  fireEvent.click(await screen.findByRole("option", { name: /pnpm 10.1/ }));
  fireEvent.click(screen.getByLabelText("Package manager"));
  fireEvent.click(within(await screen.findByRole("listbox")).getByText("npm"));
  fireEvent.click(screen.getByLabelText("Package manager executable"));
  fireEvent.click(await screen.findByRole("option", { name: /npm 11.1/ }));
  await act(async () => {
    await applySettings();
  });
  expect(commands.settingsSet).toHaveBeenCalledWith("project", "tools.pnpm.path", JSON.stringify("/opt/10/pnpm"));
  expect(commands.settingsSet).toHaveBeenCalledWith("project", "tools.npm.path", JSON.stringify("/opt/11/npm"));
  expect(commands.settingsSet).toHaveBeenCalledWith("project", "languages.node.packageManager", JSON.stringify("npm"));
});

it("stages the SDK pin and applies it through the .NET command", async () => {
  await open({ primary: "csharp", languages: ["csharp"], evidence: ["Orders.csproj"] });
  fireEvent.click(screen.getByRole("button", { name: "SDK version" }));
  fireEvent.click(await screen.findByRole("option", { name: /10\.0\.100/ }));
  expect(commands.sdkDotnetPin).not.toHaveBeenCalled();
  await act(async () => {
    await applySettings();
  });
  expect(commands.sdkDotnetPin).toHaveBeenCalledWith("10.0.100");
});

function nav(label: string) {
  fireEvent.click(within(screen.getByRole("navigation")).getByText(label));
}

async function addPhp(path: string) {
  pickPath.mockResolvedValueOnce(path);
  fireEvent.click(screen.getByRole("button", { name: "Add SDK" }));
  const menu = useContextMenuStore.getState().menu!;
  expect(menu.items).toHaveLength(1);
  const item = menu.items[0]!;
  if (!("run" in item)) throw Error("Expected Add PHP");
  await act(async () => {
    item.run?.();
  });
  expect(pickPath).toHaveBeenLastCalledWith(expect.objectContaining({ directory: false }));
}

it("shares added PHP installations, follows edits and keeps the selected interpreter project-local", async () => {
  await open({ primary: "php", languages: ["php"], evidence: ["composer.json"] });
  nav("SDKs");
  await addPhp("/php81");
  await addPhp("/php82");
  fireEvent.click(screen.getByRole("button", { name: "Use as Project SDK" }));
  pickPath.mockResolvedValueOnce("/php84");
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Edit SDK…" })));
  nav("Project");
  const php = screen.getByLabelText("PHP interpreter");
  expect(php).toHaveTextContent("php /php84");
  expect(await screen.findByText("3.4.0")).toBeVisible();
  expect(screen.getByText("8.4.28")).toBeVisible();
  fireEvent.click(php);
  expect(await screen.findByRole("option", { name: /php81/ })).toBeVisible();
  expect(screen.queryByRole("option", { name: /php82/ })).toBeNull();
  fireEvent.click(screen.getByRole("option", { name: /php84/ }));
  await act(async () => {
    await applySettings();
  });
  expect(commands.settingsSet).toHaveBeenCalledWith(
    "global",
    "languages.addedSdks.php",
    JSON.stringify(["/php81", "/php84"]),
  );
  expect(commands.settingsSet).toHaveBeenCalledWith("project", "languages.php.interpreter", JSON.stringify("/php84"));
});

it("registers a browsed Rust toolchain, removes it without deleting files and discards cancelled changes", async () => {
  await open({ primary: "rust", languages: ["rust"], evidence: ["Cargo.toml"] });
  pickPath.mockResolvedValueOnce("/nightly/bin");
  await act(async () => fireEvent.click(screen.getAllByRole("button", { name: "Browse…" })[0]!));
  expect(commands.sdkInspect).toHaveBeenCalledWith("rust", "/nightly/bin");
  expect(screen.getByLabelText("Standard library")).toHaveAttribute("placeholder", "/stdlib");
  nav("SDKs");
  expect(screen.getByRole("option", { name: /nightly/ })).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Remove SDK" }));
  expect(screen.queryByRole("option", { name: /nightly/ })).toBeNull();
  nav("Project");
  expect(screen.getByLabelText("Toolchain location")).toHaveTextContent("Default");
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  await act(async () => openProjectStructure());
  nav("SDKs");
  expect(screen.queryByRole("option", { name: /nightly/ })).toBeNull();
  expect(commands.settingsSet).not.toHaveBeenCalled();
});
