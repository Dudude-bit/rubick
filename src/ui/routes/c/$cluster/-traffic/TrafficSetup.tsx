import { useId, useState } from "react";
import { Link } from "@tanstack/react-router";
import {
  Activity,
  ArrowRight,
  Boxes,
  ChevronRight,
  Network,
  Radio,
  Route,
  Waypoints,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { CopyButton } from "@/components/ui/copyable-value";
import { OutLink } from "@/components/ui/out-link";
import { useT } from "@/i18n/useT";
import { connectionFor } from "@/integrations";
import type { FlowSource } from "@/lib/traffic";

type Requirement = FlowSource["need"];

const guides = {
  needIstio: {
    name: "Istio",
    icon: Waypoints,
    url: "https://istio.io/latest/docs/reference/config/metrics/",
  },
  needHubble: {
    name: "Hubble",
    icon: Route,
    url: "https://docs.cilium.io/en/stable/observability/metrics/",
  },
  needBeyla: {
    name: "Beyla",
    icon: Network,
    url: "https://grafana.com/docs/beyla/latest/network/",
  },
  needCaretta: {
    name: "Caretta",
    icon: Boxes,
    url: "https://github.com/groundcover-com/caretta",
  },
  needRelay: {
    name: "Hubble Relay",
    icon: Radio,
    url: "https://docs.cilium.io/en/stable/observability/hubble/setup/",
  },
} as const;

const labels = [
  "source_namespace",
  "source_workload",
  "source_workload_kind",
  "destination_namespace",
  "destination_workload",
  "destination_workload_kind",
  "traffic_direction",
];
const labelSetting = `labelsContext=${labels.join(",")}`;

function Setting({
  name,
  value,
  separator = "=",
}: {
  name: string;
  value: string;
  separator?: string;
}) {
  return (
    <code className="text-info">
      {name}
      <span className="text-fg-mut">{separator}</span>
      <span className="text-syn-scalar">{value}</span>
    </code>
  );
}

function HubbleLabels() {
  const t = useT();
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <>
      <div className="flex items-center gap-1">
        <button
          type="button"
          className="group flex items-center gap-1 text-fg-mid hover:text-fg"
          aria-controls={id}
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          <ChevronRight
            className="size-3 flex-none group-aria-expanded:rotate-90"
            aria-hidden
          />
          <code>labelsContext</code>
          <span className="text-caption text-fg-mut">{labels.length}</span>
        </button>
        <CopyButton
          value={labelSetting}
          label={t("action", "copyValue", { value: "labelsContext" })}
          className="size-5 text-fg-mid opacity-100 hover:bg-hover [&_svg]:size-3"
        />
      </div>
      <code
        id={id}
        hidden={!open}
        className="basis-full leading-relaxed text-fg-mut"
      >
        <span className="text-info">labelsContext</span>=
        {labels.map((label, i) => (
          <span key={label}>
            {i > 0 && (
              <>
                ,<wbr />
              </>
            )}
            <span className="inline-block max-w-full pl-1 text-syn-scalar">
              {label}
            </span>
          </span>
        ))}
      </code>
    </>
  );
}

function Requirements({ need }: { need: Requirement }) {
  switch (need) {
    case "needIstio":
      return (
        <>
          <code className="text-syn-scalar">istio_requests_total</code>
          <code className="text-syn-scalar">istio_tcp_sent_bytes_total</code>
        </>
      );
    case "needHubble":
      return (
        <>
          <code className="text-info">hubble.metrics.enabled</code>
          <HubbleLabels />
        </>
      );
    case "needBeyla":
      return <Setting name="features" separator=": " value="network" />;
    case "needCaretta":
      return <code className="text-syn-scalar">DaemonSet</code>;
    case "needRelay":
      return <Setting name="hubble.relay.enabled" value="true" />;
  }
}

export function SourceName({ need }: { need: Requirement }) {
  const { name, url, icon: Icon } = guides[need];
  return (
    <span className="flex min-w-0 items-center gap-2 font-medium">
      <Icon className="size-3.5 flex-none text-fg-mut" aria-hidden />
      <OutLink href={url} site={name} className="gap-1">
        {name}
      </OutLink>
    </span>
  );
}

export function SourceGuide({ need }: { need: Requirement }) {
  const t = useT();
  return (
    <div
      className="min-w-0 wrap-anywhere text-fg-mid select-text"
      data-testid="source-need"
    >
      <p>{t("traffic", need)}</p>
      <div className="mt-0.5 flex flex-wrap items-baseline gap-x-3 gap-y-1 text-caption leading-5">
        <Requirements need={need} />
      </div>
    </div>
  );
}

function GuideRow({ need }: { need: Requirement }) {
  return (
    <div className="grid items-start gap-x-3 gap-y-1 py-2.5 @md:grid-cols-[9rem_1fr]">
      <SourceName need={need} />
      <SourceGuide need={need} />
    </div>
  );
}

export function TrafficSetup() {
  const t = useT();
  return (
    <div
      className="@container min-h-0 min-w-0 flex-1 overflow-y-auto px-1 pb-4 text-xs"
      data-testid="traffic-stopped"
    >
      <section>
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-hair py-3">
          <div className="min-w-0">
            <h2 className="flex items-center gap-2 font-medium text-fg">
              <Activity className="size-3.5 text-info" aria-hidden />
              {t("traffic", "setupWindow")}
            </h2>
            <p className="mt-1 text-fg-mut">{t("traffic", "absent")}</p>
          </div>
          <Button asChild className="gap-1.5">
            <Link {...connectionFor("traffic.flows")}>
              {t("traffic", "integrationsLink")}
              <ArrowRight className="size-3.5" aria-hidden />
            </Link>
          </Button>
        </div>
        <div className="divide-y divide-hair">
          {(
            ["needIstio", "needHubble", "needBeyla", "needCaretta"] as const
          ).map((need) => (
            <GuideRow key={need} need={need} />
          ))}
        </div>
      </section>
      <section className="mt-4">
        <h2 className="border-b border-hair pb-2 font-medium text-fg">
          {t("traffic", "setupLive")}
        </h2>
        <GuideRow need="needRelay" />
      </section>
    </div>
  );
}
