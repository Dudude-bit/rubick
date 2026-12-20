import type { ReactNode } from "react";

import type { Diagnostics } from "@/generated/types";
import { Skeleton } from "@/components/ui/skeleton";
import { T } from "@/i18n/T";
import { useT } from "@/i18n/useT";
import { formatDate } from "@/lib/utils";
import { shellEnvSentence, shellEnvTone } from "./shell-env";

const moment = (at: string) =>
  formatDate(at.replace(/(\.\d{3})\d+/, "$1")) ?? at;

function Block({
  title,
  children,
}: {
  title: ReactNode;
  children?: ReactNode;
}) {
  return (
    <details className="border-t border-hair py-3">
      <summary className="cursor-pointer text-xs font-medium text-fg">
        {title}
      </summary>
      <div className="mt-2">{children}</div>
    </details>
  );
}

/** One per block {@link EnvironmentBlocks} draws. */
export const ENVIRONMENT_BLOCKS = 7;

/** The blocks' rows before the machine is read, drawn by the same element so they take the same room to the pixel. */
export function EnvironmentBlocksReading() {
  return (
    <div className="mt-6" aria-hidden="true" inert>
      {Array.from({ length: ENVIRONMENT_BLOCKS }, (_, index) => (
        <Block
          key={index}
          title={<Skeleton className="inline-block h-2.5 w-36 align-middle" />}
        />
      ))}
    </div>
  );
}

/** The one mark that changes what a reader does: this is not where you think. */
function Missing({ label }: { label: string }) {
  return <span className="ml-2 text-err">{label}</span>;
}

/**
 * The environment, one block per question.
 *
 * Collapsed by default. Somebody who came for the findings should not have to
 * scroll past six lists to leave, and somebody who came for the lists knows
 * which one they want.
 */
export function EnvironmentBlocks({
  diagnostics,
}: {
  diagnostics: Diagnostics;
}) {
  const {
    shell,
    searchPathIsReal,
    searchPath,
    tools,
    plugins,
    contexts,
    kubeconfig,
    app,
    connections,
  } = diagnostics;
  const t = useT();

  return (
    <div className="mt-6">
      <Block title={t("settings", "searchPathBlock", { n: searchPath.length })}>
        {/* Where the list came from, before the list: a search path that
            is a guess has to say so above the directories, or a reader
            checking them one by one is checking the wrong thing. */}
        <p className={`mb-2 text-xs ${shellEnvTone(shell)}`}>
          {shellEnvSentence(shell, t)}
        </p>
        <ul className="space-y-1">
          {searchPath.map((entry) => (
            <li key={entry.path} className="font-mono text-xs text-fg-mut">
              {entry.path}
              {!entry.exists && (
                <span className="ml-2 text-warn">
                  {t("settings", "notThere")}
                </span>
              )}
            </li>
          ))}
        </ul>
      </Block>

      <Block
        title={t("settings", "toolsBlock", {
          found: tools.filter((tool) => tool.path).length,
          total: tools.length,
        })}
      >
        {/* The same sentence the search-path block above puts over its own
            list, for the same reason: every "not found" below rests on
            that path, and without the shell's answer it is the well-known
            directories and nothing a profile adds. The same words, not a
            second phrasing of them — a reader scanning tools will not scroll
            up for it, and a wording fixed in one place has to be one place. */}
        {!searchPathIsReal && (
          <p className={`mb-2 text-xs ${shellEnvTone(shell)}`}>
            {shellEnvSentence(shell, t)}
          </p>
        )}
        <ul className="space-y-1">
          {tools.map((tool) => (
            <li key={tool.name} className="text-xs text-fg-mut">
              <span className="font-mono text-fg">{tool.name}</span>
              {tool.path ? (
                // With paths hidden the path is the bare name again: "kubectl kubectl".
                tool.path !== tool.name && (
                  <span className="ml-2 font-mono">{tool.path}</span>
                )
              ) : (
                // Muted, not red. Nothing here is required: somebody who never
                // touches Azure is not missing `az`, and painting six absent
                // cloud CLIs as faults would bury the one that matters.
                <span className="ml-2">{t("settings", "notFoundInline")}</span>
              )}
              {tool.version && (
                <span className="ml-2 font-mono text-fg">{tool.version}</span>
              )}
              {/* Present and silent is the state worth a colour: the file is
                  there, so nobody will think to install it, and whatever
                  wanted it will fail later saying something else. */}
              {tool.path && !tool.version && (
                <span className="ml-2 text-warn">
                  {t("settings", "answeredNothing")}
                </span>
              )}
            </li>
          ))}
        </ul>
      </Block>

      <Block title={t("settings", "pluginsBlock", { n: plugins.length })}>
        {plugins.length === 0 ? (
          <p className="text-xs text-fg-mut">
            <T section="empty" k="noContextNeedsPlugin" />
          </p>
        ) : (
          <ul className="space-y-1">
            {plugins.map((plugin) => (
              <li
                key={JSON.stringify([plugin.name, plugin.path])}
                className="text-xs text-fg-mut"
              >
                <span className="font-mono text-fg">{plugin.name}</span>
                {plugin.path ? (
                  <span className="ml-2 font-mono">{plugin.path}</span>
                ) : (
                  <Missing label={t("settings", "notFoundInline")} />
                )}
                <span className="ml-2">
                  {t("settings", "neededBy", {
                    list: plugin.requiredBy.join(", "),
                  })}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Block>

      <Block title={t("settings", "contextsBlock", { n: contexts.length })}>
        {contexts.length === 0 ? (
          <p className="text-xs text-fg-mut">
            <T section="empty" k="noneRead" />
          </p>
        ) : (
          <ul className="space-y-1">
            {contexts.map((ctx) => (
              <li key={ctx.context} className="text-xs text-fg-mut">
                <span className="font-mono text-fg">{ctx.context}</span>
                <span className="ml-2">{ctx.method}</span>
                {ctx.command && (
                  <span className="ml-2 font-mono">{ctx.command}</span>
                )}
                {ctx.command && !ctx.commandPath && (
                  <Missing label={t("settings", "notFoundInline")} />
                )}
              </li>
            ))}
          </ul>
        )}
      </Block>

      <Block title="Kubeconfig">
        {kubeconfig ? (
          <p className="font-mono text-xs text-fg-mut">
            {kubeconfig.path}
            {kubeconfig.parseError ? (
              <Missing label={kubeconfig.parseError} />
            ) : (
              <span className="ml-2">
                ·{" "}
                {t("settings", "contextCount", {
                  n: kubeconfig.contextCount,
                })}
              </span>
            )}
          </p>
        ) : (
          <p className="text-xs text-fg-mut">
            {t("settings", "noKubeconfigLoaded")}
          </p>
        )}
      </Block>

      <Block
        title={t("settings", "connectionsBlock", { n: connections.length })}
      >
        {connections.length === 0 ? (
          <p className="text-xs text-fg-mut">
            {t("settings", "noConnectionsYet")}
          </p>
        ) : (
          <ul className="space-y-2 text-xs text-fg-mut">
            {connections.map((attempt) => (
              <li key={attempt.context}>
                <span className="font-mono text-fg">{attempt.context}</span>
                <span className="ml-2 text-fg-fnt">{moment(attempt.at)}</span>
                <div className="mt-0.5">
                  {t("settings", "pathDirect")}:{" "}
                  {attempt.direct.state === "ok" ? (
                    t("settings", "pathOk")
                  ) : (
                    <Missing label={attempt.direct.error} />
                  )}
                </div>
                <div>
                  {t("settings", "pathProxy")}:{" "}
                  {attempt.proxy.state === "ok" ? (
                    <span className="font-mono">
                      {t("settings", "pathProxyOk", {
                        port: attempt.proxy.port,
                        kubectl: attempt.proxy.kubectl,
                      })}
                    </span>
                  ) : attempt.proxy.state === "notTried" ? (
                    t("settings", "pathNotTried")
                  ) : attempt.proxy.state === "noKubectl" ? (
                    <Missing label={t("settings", "pathNoKubectl")} />
                  ) : (
                    <>
                      <Missing label={attempt.proxy.error} />
                      {attempt.proxy.stderr && (
                        <pre className="mt-1 whitespace-pre-wrap font-mono text-caption text-fg-fnt">
                          {attempt.proxy.stderr}
                        </pre>
                      )}
                    </>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </Block>

      <Block title={t("settings", "applicationBlock")}>
        <ul className="space-y-1 text-xs text-fg-mut">
          <li>{t("settings", "appVersion", { version: app.version })}</li>
          <li>{app.os}</li>
          {app.configPath && <li className="font-mono">{app.configPath}</li>}
          {app.logDestination ? (
            <li className="font-mono break-all">
              {t("settings", "logsTo", { destination: app.logDestination })}
            </li>
          ) : (
            <li>{t("settings", "logsNowhere")}</li>
          )}
          <li>{t("settings", "logsMoreDetail")}</li>
        </ul>
      </Block>
    </div>
  );
}
