import { Section, SectionHeader } from "@/components/ui/section";
import { ResourceRef } from "@/components/object/ResourceRef";
import { errorToShow } from "@/lib/error-utils";
import { useT } from "@/i18n/useT";
import type { SecretProducersState } from "@/hooks/useSecretProducers";
import type { SecretProducer } from "@/integrations";

const tone = (status: string | undefined) =>
  status === "True" ? "text-ok" : status === "False" ? "text-err" : "text-warn";

function ProducerRow({
  producer,
  none,
}: {
  producer: SecretProducer;
  none: string;
}) {
  return (
    <div className="flex flex-col gap-1 border-b border-hair py-2 last:border-b-0">
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
        <ResourceRef
          kind="ExternalSecret"
          name={producer.name}
          namespace={producer.namespace}
          crd="externalsecrets.external-secrets.io"
          showKind={false}
          showNamespace
        />
        <span className={tone(producer.ready?.status)}>
          {producer.ready?.status ?? "Unknown"}
        </span>
      </div>
      <div className="flex flex-wrap items-baseline gap-x-2 text-caption text-fg-mut">
        <span>
          {producer.storeName
            ? `${producer.storeKind}/${producer.storeName}`
            : none}
        </span>
        {producer.creationPolicy && <span>· {producer.creationPolicy}</span>}
      </div>
      {producer.ready?.reason && (
        <p className="font-mono text-caption text-fg-fnt">
          {producer.ready.reason}
        </p>
      )}
      {producer.ready?.message && (
        <p className="font-mono text-caption text-fg-mut wrap-break-word">
          {producer.ready.message}
        </p>
      )}
    </div>
  );
}

export function SecretProducers({
  state,
}: {
  state: SecretProducersState;
  namespace: string | undefined;
  secretName: string | undefined;
}) {
  const t = useT();
  if (!state.available) return null;
  return (
    <Section>
      <SectionHeader title={t("nav", "secretProducers")} />
      {state.pending ? (
        <p className="text-xs text-fg-mut">
          {t("empty", "readingExternalSecretProducers")}
        </p>
      ) : state.unread ? (
        <p className="text-xs text-warn">
          {t("empty", "externalSecretProducerUnknown")}
        </p>
      ) : state.error ? (
        <p className="text-xs text-warn">
          {t("empty", "externalSecretProducerUnread", {
            error: errorToShow(state.error),
          })}
        </p>
      ) : state.producers.length === 0 ? (
        <p className="text-xs text-fg-mut">
          {t("empty", "noExternalSecretProducer")}
        </p>
      ) : (
        <div className="flex flex-col">
          {state.producers.map((producer) => (
            <ProducerRow
              key={`${producer.namespace}/${producer.name}`}
              producer={producer}
              none={t("empty", "noneLower")}
            />
          ))}
        </div>
      )}
    </Section>
  );
}
