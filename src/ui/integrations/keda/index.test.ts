import { describe, expect, it } from "vite-plus/test";
import {
  CLUSTER_TRIGGER_AUTHENTICATIONS_CRD,
  SCALED_JOBS_CRD,
  SCALED_OBJECTS_CRD,
  TRIGGER_AUTHENTICATIONS_CRD,
} from "./data";
import { selectKedaCount } from "./index";

const picture = (unread: string[] = []) =>
  ({
    scaledObjects: [{ name: "a" }],
    scaledJobs: [{ name: "b" }, { name: "c" }],
    triggerAuthentications: [],
    clusterTriggerAuthentications: [],
    unread: unread.map((crd) => ({ kind: "KEDA", crd, reason: "forbidden" })),
  }) as unknown as Parameters<typeof selectKedaCount>[0];

describe("KEDA page count", () => {
  /** A refused scaler list never becomes a zero or partial count. */
  it("keeps scaler counts unknown while either scaler list is unread", () => {
    expect(selectKedaCount(picture([SCALED_OBJECTS_CRD]))).toBeNull();
    expect(selectKedaCount(picture([SCALED_JOBS_CRD]))).toBeNull();
  });

  /** Authentication refusals do not hide a known scaler count. */
  it("keeps a known scaler count when only authentication lists are unread", () => {
    expect(
      selectKedaCount(
        picture([
          TRIGGER_AUTHENTICATIONS_CRD,
          CLUSTER_TRIGGER_AUTHENTICATIONS_CRD,
        ])
      )
    ).toBe(3);
  });
});
