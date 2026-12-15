import { expect, stubDesktop, test } from "./fixtures";

const JDK_PATH = "/opt/jdks/corretto-21.0.8";
const LONG_NAME = "AmazonCorretto21".repeat(6);

test("Project Structure SDKs keeps selection and selected details usable in a compact dialog", async ({
  workbench: page,
}) => {
  await stubDesktop(page);
  await page.setViewportSize({ width: 520, height: 720 });
  await page.evaluate(
    async ({ path, name }) => {
      const sdk = { path, name, version: "21.0.8", source: "system", home: path, extra: null };
      window.__ipc.handlers.sdk_detect = ({ kind }) =>
        kind === "jdk"
          ? [sdk]
          : kind === "python"
            ? [{ ...sdk, path: "/usr/bin/python3", home: "/usr/bin", name: "Python 3.12", version: "3.12.2" }]
            : [];
      const actions = "/src/platform/actions.ts";
      const { executeAction } = await import(/* @vite-ignore */ actions);
      await executeAction("file.projectStructure", "sdks");
    },
    { path: JDK_PATH, name: LONG_NAME },
  );

  const dialog = page.getByRole("dialog", { name: "Project Structure" });
  const list = dialog.getByRole("listbox", { name: "SDKs" });
  const details = dialog.getByRole("region", { name: "SDK Details" });
  await expect(list.getByRole("option", { name: /Python 3.12/ })).toBeVisible();
  await expect(details.getByText(LONG_NAME, { exact: true })).toBeVisible();
  const content = dialog.locator("[class*='psDialogBody']");
  expect(await content.evaluate((el) => el.scrollWidth)).toBe(await content.evaluate((el) => el.clientWidth));

  const path = details.getByRole("textbox", { name: "SDK home path" });
  await expect(path).toHaveValue(JDK_PATH);
  await expect(details.getByText("21.0.8", { exact: true })).toBeVisible();
  const useSdk = details.getByRole("button", { name: "Use as Project SDK" });
  await useSdk.click();
  await expect(useSdk).toBeDisabled();
  await expect(dialog.getByRole("button", { name: "Apply", exact: true })).toBeEnabled();

  await list.getByRole("option", { name: /Python 3.12/ }).click();
  await expect(path).toHaveValue("/usr/bin/python3");
  await expect(details.getByText("3.12.2", { exact: true })).toBeVisible();
  await expect(useSdk).toBeEnabled();
  await useSdk.click();
  await expect(useSdk).toBeDisabled();
});

test("JavaScript package managers follow the project SDK and keep separate executable choices", async ({
  workbench: page,
}) => {
  await stubDesktop(page);
  await page.setViewportSize({ width: 540, height: 720 });
  await page.evaluate(async () => {
    window.__ipc.handlers.project_languages = () => ({
      primary: "javascript",
      languages: ["javascript"],
      evidence: ["package.json"],
    });
    window.__ipc.handlers.sdk_detect = ({ kind }) =>
      kind === "packageManager"
        ? ["npm", "pnpm"].map((name) => ({
            name,
            path: `/tools/${name}`,
            version: "10.0.0",
            home: null,
            extra: null,
            source: "path",
          }))
        : [];
    const path = "/src/platform/actions.ts";
    await (await import(/* @vite-ignore */ path)).executeAction("file.projectStructure");
  });
  const dialog = page.getByRole("dialog", { name: "Project Structure" });
  await expect(dialog.getByRole("button", { name: "Package manager", exact: true })).toHaveText(/Auto/);
  await dialog.getByRole("navigation").getByText("SDKs", { exact: true }).click();
  await dialog.getByRole("option", { name: /pnpm 10/ }).click();
  await dialog.getByRole("button", { name: "Use as Project SDK" }).click();
  await dialog.getByRole("navigation").getByText("Project", { exact: true }).click();
  const executable = dialog.getByRole("button", { name: "Package manager executable" });
  await expect(executable).toContainText("pnpm 10.0.0");
  await dialog.getByRole("button", { name: "Package manager", exact: true }).click();
  await page.getByRole("listbox").getByText("npm", { exact: true }).click();
  await expect(executable).toContainText("Default");
  await executable.click();
  await expect(page.getByRole("option", { name: /pnpm/ })).toHaveCount(0);
  await page.getByRole("option", { name: /npm 10/ }).click();
  await expect(executable).toContainText("npm 10.0.0");
});
