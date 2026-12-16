import { useQuery } from "@tanstack/react-query";
import { commands } from "@/lib/commands";

export function useCloudLogin(context: string | null) {
  return useQuery({
    queryKey: ["cloud-login-target", context],
    queryFn: () => (context ? commands.cloudLoginTarget(context) : null),
    enabled: !!context,
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: false,
  });
}
