import { linkifyMessage, type ResourceMention } from "@/lib/message-refs";
import type { EventInfo, PodInfo } from "@/generated/types";

export function secretNameFromMissingReference(
  events: readonly EventInfo[],
  subject: Pick<PodInfo, "name" | "namespace">
): ResourceMention | null {
  for (const event of events) {
    const message = event.message ?? "";
    if (!/\bsecret\s+"[^"\n]+"\s+not found\b/i.test(message)) continue;
    const segment = linkifyMessage(message, {
      kind: "Pod",
      name: subject.name,
      namespace: subject.namespace,
    }).find(
      (entry) => entry.kind === "resource" && entry.ref.kind === "Secret"
    );
    if (segment?.kind === "resource") return segment.ref;
  }
  return null;
}
