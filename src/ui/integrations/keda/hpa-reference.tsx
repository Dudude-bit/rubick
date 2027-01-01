import { lazy, Suspense } from "react";

const HpaReferenceContent = lazy(async () => {
  const module = await import("./hpa-reference-content");
  return { default: module.HpaReferenceContent };
});

export function HpaReference({
  name,
  namespace,
}: {
  name: string;
  namespace: string | null;
}) {
  return (
    <Suspense fallback={<span>{name}</span>}>
      <HpaReferenceContent name={name} namespace={namespace} />
    </Suspense>
  );
}
