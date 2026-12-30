// @vitest-environment jsdom

import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vite-plus/test";

import type { EventInfo } from "@/generated/types";

import { SecretProducerDiagnosis } from "./secret-producer-diagnosis";
import { secretNameFromMissingReference } from "./secret-producer-diagnosis-model";

vi.mock("@/hooks/useSecretProducers", () => ({
  useSecretProducers: () => ({
    available: true,
    error: null,
    producers: [
      {
        name: "payments-sync",
        namespace: "shop",
        targetName: "payments",
        storeName: "vault",
        storeKind: "SecretStore",
        ready: {
          status: "False",
          reason: "SecretSyncedError",
          message: "remote key missing",
          lastTransitionTime: null,
        },
        refreshTime: null,
        creationPolicy: "Owner",
        store: null,
      },
    ],
  }),
}));
vi.mock("@/components/object/ResourceRef", () => ({
  ResourceRef: ({ name }: { name: string }) => <span>{name}</span>,
}));

const event = (message: string): EventInfo => ({
  name: "event",
  namespace: "shop",
  uid: "event-1",
  type: "Warning",
  reason: "FailedMount",
  message,
  source: "kubelet",
  involvedObject: {
    kind: "Pod",
    name: "worker",
    namespace: "shop",
    uid: "pod-1",
  },
  count: 1,
  firstTimestamp: null,
  lastTimestamp: null,
});

describe("SecretProducerDiagnosis", () => {
  /** A Secret name is trusted only when the kubelet's known sentence states its kind. */
  it("extracts a missing Secret from the kubelet anchor", () => {
    expect(
      secretNameFromMissingReference(
        [
          event(
            'MountVolume.SetUp failed for volume "cfg" : secret "payments" not found'
          ),
        ],
        { name: "worker", namespace: "shop" }
      )
    ).toEqual({ kind: "Secret", name: "payments", namespace: "shop" });
    expect(
      secretNameFromMissingReference(
        [
          event(
            'MountVolume.SetUp failed for volume "cfg" : configmap "payments" not found'
          ),
        ],
        { name: "worker", namespace: "shop" }
      )
    ).toBeNull();
  });

  /** The waiting Pod names the producer and its operator state, without values. */
  it("names the producer under the missing Secret diagnosis", () => {
    render(
      <SecretProducerDiagnosis
        pod={{ name: "worker", namespace: "shop" }}
        events={[event('Error: secret "payments" not found')]}
      />
    );
    expect(screen.getByTestId("secret-producer-diagnosis")).toBeInTheDocument();
    expect(screen.getByText("payments-sync")).toBeInTheDocument();
    expect(screen.getByText("SecretSyncedError")).toBeInTheDocument();
    expect(screen.queryByText("remote key missing")).not.toBeInTheDocument();
  });
});
