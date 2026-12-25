import { createFileRoute } from "@tanstack/react-router";
import {
  LuAppWindow,
  LuHand,
  LuPuzzle,
  LuRoute,
  LuScale,
} from "react-icons/lu";
import { MoreLink } from "../../components/more-link";
import { Section } from "../../components/section";
import { useText } from "../../lib/lang";
import { pageHead } from "../../lib/site";
import { StageLayer } from "../../stage/layer";
import { Abilities } from "../../live/abilities";
import { RouteMap } from "../../live/route-map";
import { TugOfWar } from "../../live/tug-of-war";
import { Verdicts } from "../../live/verdicts";
import { Windows } from "../../live/windows";
import { Footer } from "../../sections/footer";
import { Hero } from "../../sections/hero";
import { Install } from "../../sections/install";

export const Route = createFileRoute("/{-$lang}/")({
  head: ({ params }) => pageHead(params.lang, "/"),
  component: Landing,
});

function Landing() {
  const { t, to } = useText();
  const { paths, guard, matrix, views, more } = t;
  return (
    <StageLayer>
      <main>
        <Hero />
        <Section
          id="paths"
          Icon={LuRoute}
          colour="blue"
          title={paths.title}
          lead={paths.lead}
        >
          <RouteMap />
        </Section>
        <Section
          id="guard"
          Icon={LuHand}
          colour="yellow"
          title={guard.title}
          lead={guard.lead}
        >
          <TugOfWar />
        </Section>
        <Section
          id="clients"
          Icon={LuScale}
          colour="orange"
          title={matrix.title}
          lead={matrix.lead}
        >
          <Verdicts />
          <div className="mt-5">
            <MoreLink href={to("/compare")}>{matrix.link}</MoreLink>
          </div>
        </Section>
        <Section
          id="views"
          Icon={LuAppWindow}
          colour="green"
          title={views.title}
        >
          <Windows />
        </Section>
        <Section id="more" Icon={LuPuzzle} colour="blue" title={more.title}>
          <Abilities />
        </Section>
        <Install />
      </main>
      <Footer />
    </StageLayer>
  );
}
