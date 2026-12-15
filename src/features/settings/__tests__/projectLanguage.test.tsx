import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { commands, type ProjectLanguages, type Settings } from "@/platform/ipc";
import { useProject } from "@/platform/project";
import { DEFAULT_SETTINGS } from "../model/schema";
import { applySettings, closeProjectStructure, openProjectStructure } from "../model/staging";
import { ProjectStructureDialog } from "../languages/ProjectStructurePage";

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
