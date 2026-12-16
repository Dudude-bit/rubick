import { flavourOf, type ClusterProvider } from "@/integrations";
import { cn } from "@/lib/utils";

/**
 * The mark identifies the provider. The dot beside it keeps the user's
 * cluster colour. Use the same fallback for unrecognised contexts, k3d and k3s.
 */
const HEPTAGON = (
  <>
    <path d="M12 2.5 20 6.6l-1.9 9.1L12 21.5 5.9 15.7 4 6.6z" />
    <circle cx="12" cy="12" r="2.4" fill="currentColor" stroke="none" />
  </>
);

export interface ProviderMarkProps extends Omit<
  React.SVGProps<SVGSVGElement>,
  "children"
> {
  provider: ClusterProvider;
}

export function ProviderMark({
  provider,
  className,
  ...props
}: ProviderMarkProps) {
  return (
    <svg
      data-provider={provider}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinejoin="round"
      aria-hidden="true"
      className={cn("h-[15px] w-[15px] flex-none", className)}
      {...props}
    >
      {flavourOf(provider)?.mark ?? HEPTAGON}
    </svg>
  );
}

const cloudFlavours = { gcp: "gke", aws: "eks", azure: "aks" } as const;

/** Credential plugins identify their provider even when the context is an alias. */
export function CloudProviderMark({
  vendor,
  className,
}: {
  vendor: keyof typeof cloudFlavours;
  className?: string;
}) {
  return (
    <ProviderMark provider={cloudFlavours[vendor]} className={className} />
  );
}
