import type { ReactNode } from "react";
import { ResourceRef } from "@/components/object/ResourceRef";
import { Section, SectionHeader } from "@/components/ui/section";
import { Unknown } from "@/components/ui/unknown";
import { useT } from "@/i18n/useT";
import type { WorkloadScaleStory } from "@/integrations";
import type { WorkloadScalerState } from "@/hooks/useWorkloadScaler";

export interface WorkloadScalerProps {
  subject: { kind: string; namespace: string; name: string };
  state: WorkloadScalerState;
}

function toneOf(
  story: WorkloadScaleStory
): "text-ok" | "text-warn" | "text-err" | "text-fg-mut" {
  if (story.paused === true) return "text-warn";
  if (
    story.conditions.some(
      (condition) =>
        (condition.type === "Ready" && condition.status === "False") ||
        (condition.type === "Active" && condition.status === "Unknown") ||
        (condition.type === "Fallback" && condition.status === "True")
    )
  )
    return "text-err";
  if (
    story.conditions.length === 0 ||
    story.conditions.some((condition) => condition.status === "Unknown") ||
    story.hpa?.metrics.some((metric) => metric.current === null) === true
  )
    return "text-fg-mut";
  return "text-ok";
}

function conditionText(story: WorkloadScaleStory, t: ReturnType<typeof useT>) {
  const conditions = story.conditions.filter((condition) =>
    ["Ready", "Active", "Fallback"].includes(condition.type)
  );
  return conditions.length > 0
    ? conditions
        .map(
          (condition) =>
            `${condition.type}: ${condition.status}${condition.reason ? ` · ${condition.reason}` : ""}${condition.message ? ` · ${condition.message}` : ""}`
        )
        .join(" · ")
    : t("share", "notWrittenYet");
}

export function WorkloadScaler({ subject, state }: WorkloadScalerProps) {
  const t = useT();
  if (!state.available) return null;
  if (
    state.unread &&
    state.stories.length === 0 &&
    !state.pending &&
    !state.error
  ) {
    return (
      <Section>
        <SectionHeader title={t("nav", "autoscaling")} />
        <p className="text-xs text-warn">{t("nav", "notLookedAt")}</p>
      </Section>
    );
  }
  if (state.pending)
    return (
      <Section>
        <SectionHeader title={t("nav", "autoscaling")} />
        <p className="text-xs text-fg-fnt">{t("empty", "readingScaler")}</p>
      </Section>
    );
  if (state.error && state.stories.length === 0)
    return (
      <Section>
        <Unknown
          question={t("empty", "scalerCouldNotRead")}
          error={state.error}
        />
      </Section>
    );
  if (state.stories.length === 0)
    return (
      <Section>
        <SectionHeader title={t("nav", "autoscaling")} />
        <p className="text-xs text-fg-mut">{t("empty", "noScalers")}</p>
      </Section>
    );
  return (
    <Section>
      <SectionHeader
        title={t("nav", "autoscaling")}
        count={String(state.stories.length)}
      />
      {(state.unread || state.error) && (
        <p className="mb-3 text-xs text-warn">
          {state.error
            ? t("empty", "scalerCouldNotRead")
            : t("nav", "notLookedAt")}
        </p>
      )}
      <div className="flex flex-col gap-3">
        {state.stories.map((story) => (
          <div
            key={`${story.sourceNamespace}/${story.sourceKind}/${story.sourceName}`}
            className="flex flex-wrap items-baseline gap-x-3 gap-y-1"
          >
            <ResourceRef
              kind={story.sourceKind}
              name={story.sourceName}
              namespace={story.sourceNamespace}
              crd={story.sourceCrd}
              showKind
              showNamespace
            />
            <span className={toneOf(story)}>
              {conditionText(story, t)}
              {story.paused === true ? ` · ${t("columns", "paused")}` : ""}
              {story.triggers.length > 0
                ? ` · ${story.triggers.map((trigger) => (trigger.name ? `${trigger.type}/${trigger.name}` : trigger.type)).join(", ")}`
                : ""}
              {story.hpa || story.hpaName
                ? ` · HPA ${story.hpa?.name ?? story.hpaName} · ${story.hpa ? "" : story.hpaUnread ? t("nav", "notLookedAt") : t("share", "notWrittenYet")}`
                : ""}
              {story.hpa?.metrics
                .map(
                  (metric) =>
                    ` · ${metric.name}: ${metric.current ?? t("share", "notWrittenYet")}/${metric.target ?? t("share", "notWrittenYet")}`
                )
                .join("") ?? ""}
            </span>
            {story.targetName !== subject.name && (
              <span className="text-fg-mut">{subject.name}</span>
            )}
          </div>
        ))}
      </div>
    </Section>
  );
}

export type WorkloadScalerNode = ReactNode;
