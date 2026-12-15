/**
 * Settings › Languages & Frameworks › .NET: the SDK `dotnet` uses for the project, and the
 * `sdk.version` pin in its `global.json`. Project Structure stages the pin until Apply.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { useProject } from "@/platform/project";
import { call, commands, isTauri, type DotnetStatus } from "@/platform/ipc";
import { tx } from "@/platform/i18n";
import { IconButton, Select, Spinner, T } from "@/ui";
import { Row, Section } from "../components/Form";
import { useSetting, useExternalValue, usePageContext } from "../components/context";
import { SdkField, tildify } from "./components";
import styles from "./Sdk.module.css";

/** The folder an SDK is installed in: `…/sdk/10.0.100` → `…/sdk`. */
const sdkRoot = (path: string) => tildify(path.replace(/[\\/][^\\/]*$/, ""));

const message = (e: unknown) => String((e as Error)?.message ?? e);

interface Answer {
  root: string;
  status: DotnetStatus | null;
  error: string | null;
}

export function DotnetPage() {
  const { pageId } = usePageContext();
  const staged = pageId === "projectStructure";
  const [executable, setExecutable] = useSetting<string>("tools.dotnet.path");
  const root = useProject((s) => s.project?.root ?? null);
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [busy, setBusy] = useState(false);
  const latest = useRef(0);

  /** Asks `dotnet` again, after `change` when given; only the newest answer is shown. */
  const load = useCallback(
    async (change?: () => Promise<unknown>) => {
      if (!root) return;
      const request = ++latest.current;
      let status: DotnetStatus | null = null;
      let error: string | null = null;
      try {
        await change?.();
      } catch (e) {
        error = message(e);
      }
      try {
        if (isTauri()) status = await call(commands.sdkDotnetStatus(executable ?? null));
      } catch (e) {
        error = message(e);
      }
      if (request === latest.current) setAnswer({ root, status, error });
    },
    [root, executable],
  );
  const pin = useExternalValue(pageId, "dotnetPin", answer?.status?.globalJson?.version ?? "", async (version) => {
    await call(commands.sdkDotnetPin(version));
    return version;
  });
  useEffect(() => {
    void load();
  }, [load, pin.current]);
  const run = (change?: () => Promise<unknown>) => {
    setBusy(true);
    void load(change).finally(() => setBusy(false));
  };

  if (!root)
    return (
      <div className={styles.page}>
        <T>Open a project to see its .NET SDK.</T>
      </div>
    );

  // An answer about the project that was open before is not this one's.
  const current = answer?.root === root ? answer : null;
  const status = current?.status ?? null;
  const error = current?.error ?? null;
  const file = status?.globalJson ?? null;
  const pinned = file?.version ?? null;
  const effective = status?.effective ?? null;
  const sdks = status?.sdks ?? [];
  const missing = !!pinned && sdks.length > 0 && !sdks.some((sdk) => sdk.version === pinned);
  // The first root listing a version is the one `dotnet` takes it from.
  const installed = sdks.filter((sdk, i) => sdks.findIndex((other) => other.version === sdk.version) === i);
  const options = installed.map((sdk) => ({
    value: sdk.version!,
    label: sdk.version!,
    verbatim: true,
    detail: sdkRoot(sdk.path),
  }));
  if (missing) options.push({ value: pinned, label: tx`${pinned} (not installed)`, verbatim: true, detail: "" });

  const problems: string[] = [];
  if (status && !status.found)
    problems.push(
      executable ? tx("The selected dotnet executable was not found.") : tx("dotnet was not found on PATH."),
    );
  else if (status) {
    if (file?.error)
      problems.push(tx`global.json is not valid JSON, so dotnet ignores it or fails to start: ${file.error}`);
    if (missing) problems.push(tx`global.json asks for ${pinned}, which is not installed.`);
    if (missing && effective) problems.push(tx`dotnet rolls forward to ${effective}.`);
    // An unreadable global.json is the reason already given.
    if (!effective && !file?.error)
      problems.push(
        sdks.length ? tx("No installed SDK satisfies global.json.") : tx("dotnet lists no SDK. Install the .NET SDK."),
      );
  }
  const used = installed.find((sdk) => sdk.version === effective);

  return (
    <div className={styles.page}>
      {[...problems, ...(error ? [error] : [])].map((problem) => (
        <div key={problem} className={styles.error} role="alert">
          {problem}
        </div>
      ))}
      <Section>
        <Row label="dotnet executable">
          <SdkField
            kind="dotnetCli"
            value={executable ?? ""}
            onChange={setExecutable}
            emptyLabel="Default"
            emptyDetail="dotnet on PATH"
            browseTitle="Select dotnet executable"
            aria-label="dotnet executable"
          />
        </Row>
        <Row label="SDK in use" hint={used && <div className={styles.path}>{sdkRoot(used.path)}</div>}>
          {current ? <span className={styles.path}>{effective ?? "—"}</span> : <Spinner size={14} />}
        </Row>
        <Row
          label="global.json file"
          hint={
            file && (
              <>
                {file.rollForward && <div className={styles.path}>{`rollForward: ${file.rollForward}`}</div>}
                {!file.inProject && (
                  <T>
                    From a parent folder. Choosing a version creates global.json in the project folder, which replaces
                    it.
                  </T>
                )}
              </>
            )
          }
        >
          <span className={styles.path} title={file?.path}>
            {file ? tildify(file.path) : "—"}
          </span>
        </Row>
        <Row
          label="SDK version"
          hint="Written to sdk.version in the project's global.json; other settings are kept. dotnet applies the file's rollForward to it."
        >
          <span className={styles.sdkField}>
            <Select
              className={styles.sdkSelect}
              value={staged ? pin.value : (pinned ?? "")}
              options={options}
              onChange={(version) => (staged ? pin.set(version) : run(() => call(commands.sdkDotnetPin(version))))}
              disabled={busy || !status?.found || !!file?.error || !options.length}
              placeholder={tx("Not pinned")}
              aria-label={tx("SDK version")}
            />
            {busy || !current ? (
              <Spinner size={14} label="Detecting installations" />
            ) : (
              <IconButton icon="refresh" size="small" title="Detect again" onClick={() => run()} />
            )}
          </span>
        </Row>
        <Row label="Installed SDKs">
          {sdks.length ? (
            <ul className={styles.dotnetSdks}>
              {sdks.map((sdk) => (
                <li key={sdk.path} className={styles.path} title={sdk.path}>
                  {sdk.version} · {sdkRoot(sdk.path)}
                </li>
              ))}
            </ul>
          ) : (
            <span className={styles.path}>—</span>
          )}
        </Row>
      </Section>
    </div>
  );
}
