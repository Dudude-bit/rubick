import { ResourceRef } from "@/components/object/ResourceRef";

export function HpaReferenceContent({
  name,
  namespace,
}: {
  name: string;
  namespace: string | null;
}) {
  return (
    <ResourceRef
      kind="HorizontalPodAutoscaler"
      name={name}
      namespace={namespace}
      showKind={false}
    />
  );
}
