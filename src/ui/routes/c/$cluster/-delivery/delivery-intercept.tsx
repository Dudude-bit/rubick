import type { DeliveryIntercept } from "@/lib/delivery";
import { deliveryWarning } from "@/lib/governance";
import { ActionWarnings } from "../-object/action-warnings";

export function DeliveryInterceptBody({
  intercept,
}: {
  intercept: DeliveryIntercept;
}) {
  return <ActionWarnings warnings={deliveryWarning(intercept)} />;
}
