import { useEffect, useRef, useState } from "react";
import { DownloadButtons } from "../components/download-buttons";
import { Sticker } from "../components/sticker";
import { Tab, TabList } from "../components/tabs";
import { WindowStack } from "../components/window";
import { useText } from "../lib/lang";
import { fill } from "../lib/site";
import { CASES, type CaseId } from "../live/cases";
import { Bubble } from "../stage/bubble";
import { Controls } from "../stage/controls";
import type { News } from "../stage/cube";
import { useScene, useStage } from "../stage/layer";
import { Still } from "../stage/still";
import { Nav } from "./nav";

export function Hero() {
  const { t } = useText();
  const { hero } = t;
  const [picked, setPicked] = useState<CaseId>("crash");
  const [warm, setWarm] = useState(false);
  const [news, setNews] = useState<{ kind: News | "hint"; about: string }>({
    kind: "hint",
    about: "",
  });
  const stage = useStage();
  const scene = useScene("cube");
  const tag = useRef<HTMLDivElement>(null);
  useEffect(() => setWarm(true), []);

  const pick = (id: CaseId) => {
    setPicked(id);
    stage?.cube.pick(id);
    stage?.stir();
  };

  useEffect(() => {
    if (!stage) return;
    if (stage.hands) stage.hands.onPick = pick;
    stage.cube.onNews = (kind, about) => setNews({ kind, about });
    stage.bubble = tag.current;
  });

  return (
    <section className="overflow-x-clip">
      <div className="mx-auto w-full max-w-[80rem] px-5 sm:px-8">
        <Nav />
        <div className="grid items-center gap-x-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.24fr)]">
          <div className="pt-8 lg:pt-0 lg:pb-14">
            <h1 className="text-hero">{hero.title}</h1>
            <p className="mt-5 max-w-[30rem] text-lead text-balance text-mute">
              {hero.lead}
            </p>
            <div className="mt-8">
              <DownloadButtons />
            </div>
          </div>
          <div className="relative">
            <div aria-hidden ref={scene} className="cube cube-large">
              {stage === null ? <Still /> : null}
              {stage === undefined ? (
                <noscript>
                  <Still />
                </noscript>
              ) : null}
              {stage || (stage === null && picked === "crash") ? (
                <Bubble ref={tag} key={picked} text={hero.cases[picked].line} />
              ) : null}
              {stage ? (
                <p key={`${news.kind}-${news.about}`} className="cube-news">
                  {fill(hero.news[news.kind], { about: news.about })}
                </p>
              ) : null}
            </div>
            <Controls className="absolute right-0 bottom-0 z-3 flex max-sm:-bottom-2" />
          </div>
        </div>
        <TabList
          label={hero.pick}
          ids={CASES.map((item) => item.id)}
          active={picked}
          onPick={(id) => pick(id as CaseId)}
          className="-mx-5 flex gap-1.5 px-5 pb-4 sm:mx-0 sm:px-0"
        >
          {CASES.map(({ id, name, Icon, colour }) => (
            <Tab key={id} id={id} group="case" className="py-1.5 pl-2">
              <Sticker Icon={Icon} colour={colour} size="2rem" />
              <span className="text-left">
                <span className="block leading-tight text-ink">{name}</span>
                <span className="block font-mono text-[0.75rem] leading-tight">
                  {hero.cases[id].status}
                </span>
              </span>
            </Tab>
          ))}
        </TabList>
        <WindowStack
          group="case"
          active={picked}
          warm={warm}
          items={CASES.map(({ id }) => ({
            id,
            shot: id,
            alt: hero.cases[id].shot,
          }))}
        />
      </div>
    </section>
  );
}
