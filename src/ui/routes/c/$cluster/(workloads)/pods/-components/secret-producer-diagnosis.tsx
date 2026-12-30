import { ResourceRef } from "@/components/object/ResourceRef";
import { useSecretProducers } from "@/hooks/useSecretProducers";
import { useT } from "@/i18n/useT";
import { errorToShow } from "@/lib/error-utils";
import type { EventInfo, PodInfo } from "@/generated/types";
import { secretNameFromMissingReference } from "./secret-producer-diagnosis-model";

export function SecretProducerDiagnosis({
  pod,
  events,
}: {
  pod: Pick<PodInfo, "name" | "namespace">;
  events: readonly EventInfo[];
}) {
  const t = useT();
  const secret = secretNameFromMissingReference(events, pod);
  const state = useSecretProducers(
    secret?.namespace ?? pod.namespace,
    secret?.name
  );
  if (!secret || !state.available) return null;

  return (
    <div
      className="mt-2 border-t border-hair pt-2"
      data-testid="secret-producer-diagnosis"
    >
      <p className="text-caption text-fg-fnt">
        {t("empty", "missingSecretProducerFor", { name: secret.name })}
      </p>
      <ResourceRef
        kind="Secret"
        name={secret.name}
        namespace={secret.namespace}
        showKind
        showNamespace
      />
      {state.pending ? (
        <p className="mt-1 text-caption text-fg-mut">
          {t("empty", "readingExternalSecretProducers")}
        </p>
      ) : state.unread ? (
        <p className="mt-1 text-caption text-warn">
          {t("empty", "externalSecretProducerUnknown")}
        </p>
      ) : state.error ? (
        <p className="mt-1 text-caption text-warn">
          {t("empty", "externalSecretProducerUnread", {
            error: errorToShow(state.error),
          })}
        </p>
      ) : state.producers.length === 0 ? (
        <p className="mt-1 text-caption text-fg-mut">
          {t("empty", "noExternalSecretProducer")}
        </p>
      ) : (
        <div className="mt-1 flex flex-col gap-1">
          {state.producers.map((producer) => (
            <div
              key={`${producer.namespace}/${producer.name}`}
              className="flex flex-wrap items-baseline gap-x-2 text-caption"
            >
              <ResourceRef
                kind="ExternalSecret"
                name={producer.name}
                namespace={producer.namespace}
                crd="externalsecrets.external-secrets.io"
                showKind={false}
                showNamespace
              />
              <span
                className={
                  producer.ready?.status === "True"
                    ? "text-ok"
                    : producer.ready?.status === "False"
                      ? "text-err"
                      : "text-warn"
                }
              >
                {producer.ready?.status ?? "Unknown"}
              </span>
              {producer.ready?.reason && (
                <span className="font-mono text-fg-fnt">
                  {producer.ready.reason}
                </span>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
