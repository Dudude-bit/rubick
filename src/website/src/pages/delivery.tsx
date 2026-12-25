import { LuGauge } from "react-icons/lu";
import { SiArgo, SiFlux } from "react-icons/si";
import { ButtonLink } from "../components/button-link";
import { Fact } from "../components/fact";
import { Page } from "../components/page";
import type { Look } from "../components/sticker";
import { useText } from "../lib/lang";
import { TugOfWar } from "../live/tug-of-war";
import { StageLayer } from "../stage/layer";

const FATE = { undone: "text-warn", stands: "text-ok" };

const lookOf = (who: string): Look => {
  if (who.includes("Argo")) return { Icon: SiArgo, fill: "#ef7b4d" };
  if (who.includes("Flux")) return { Icon: SiFlux, fill: "#5468ff" };
  return { Icon: LuGauge, colour: "yellow" };
};

export function DeliveryPage() {
  const { t, to } = useText();
  const { delivery } = t;
  return (
    <StageLayer>
      <Page title={delivery.title} lead={delivery.lead}>
        <div className="mt-10 md:mt-12">
          <TugOfWar more={false} />
        </div>
        <dl className="mt-16 grid gap-4 md:mt-24 md:grid-cols-2">
          {delivery.rows.map(({ who, fate, says }) => {
            const known = fate === "undone" ? "undone" : "stands";
            return (
              <Fact
                key={who}
                look={lookOf(who)}
                name={who}
                note={
                  <span className={`text-note ${FATE[known]}`}>
                    {delivery[known]}
                  </span>
                }
                says={says}
              />
            );
          })}
        </dl>
        <div className="mt-14 grid gap-x-14 gap-y-8 md:mt-20 md:grid-cols-2">
          <section>
            <h2 className="text-head">{delivery.trap.title}</h2>
            <p className="mt-2 text-mute">{delivery.trap.body}</p>
          </section>
          <div>
            <p className="text-mute">{delivery.more}</p>
            <div className="mt-6">
              <ButtonLink href={to("/#install")}>{t.nav.download}</ButtonLink>
            </div>
          </div>
        </div>
      </Page>
    </StageLayer>
  );
}
