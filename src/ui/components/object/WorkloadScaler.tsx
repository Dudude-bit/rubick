import type { ReactNode } from "react";
import { ResourceRef } from "@/components/object/ResourceRef";
import { Section, SectionHeader } from "@/components/ui/section";
import { Unknown } from "@/components/ui/unknown";
import { useT } from "@/i18n/useT";
import { WITHHELD_MARKER } from "@/lib/withheld";
import { toneOf, type WorkloadScaleStory } from "@/integrations";
import type { WorkloadScalerState } from "@/hooks/useWorkloadScaler";

export interface WorkloadScalerProps {
  subject: { kind: string; namespace: string; name: string };
  state: WorkloadScalerState;
}

function conditionText(story: WorkloadScaleStory, t: ReturnType<typeof useT>) {
  const conditions = story.conditions.filter((condition) =>
    ["Ready", "Active", "Fallback"].includes(condition.type)
  );
  return conditions.length > 0
    ? conditions
        .map(
          (condition) =>
            `${condition.type}: ${condition.status}${condition.reason ? ` · ${condition.reason}` : ""}${condition.message ? ` · ${condition.message === WITHHELD_MARKER ? t("share", "textHidden") : condition.message}` : ""}`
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
            <span
              className={
                state.error &&
                toneOf({ ...story, kind: story.sourceKind }) === "text-ok"
                  ? "text-warn"
                  : toneOf({ ...story, kind: story.sourceKind })
              }
            >
              {conditionText(story, t)}
              {` · ${t("columns", "lastActive")}: ${story.lastActiveTime ?? t("share", "notWrittenYet")}`}
              {story.paused === true || story.pausedDirection
                ? ` · ${t("columns", "paused")}${story.pausedDirection ? ` (${story.pausedDirection})` : ""}`
                : ""}
              {story.triggers.length > 0
                ? ` · ${story.triggers.map((trigger) => `${trigger.name ? `${trigger.type}/${trigger.name}` : trigger.type} · ${trigger.failures === null ? t("share", "notWrittenYet") : t("count", "failures", { n: trigger.failures })} · ${trigger.status ?? t("share", "notWrittenYet")}`).join(", ")}`
                : ""}
              {story.hpaApplicable
                ? ` · HPA ${story.hpa?.name ?? story.hpaName ?? t("share", "notWrittenYet")}${story.hpa ? "" : ` · ${story.hpaUnread ? t("nav", "notLookedAt") : t("share", "notWrittenYet")}`}`
                : ""}
              {story.hpa?.metrics
                .map(
                  (metric) =>
                    ` · ${metric.name}${metric.container ? `/${metric.container}` : ""}: ${metric.current ?? t("share", "notWrittenYet")}/${metric.target ?? t("share", "notWrittenYet")}`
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
