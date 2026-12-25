import { useEffect, useState } from "react";
import { DownloadButtons } from "../components/download-buttons";
import { Sticker } from "../components/sticker";
import { Tab, TabList } from "../components/tabs";
import { WindowStack } from "../components/window";
import { useText } from "../lib/lang";
import { CASES, type CaseId } from "../live/cases";
import { Shop } from "../live/shop";
import { Nav } from "./nav";

export function Hero() {
  const { t } = useText();
  const { hero } = t;
  const [picked, setPicked] = useState<CaseId>("crash");
  const [warm, setWarm] = useState(false);
  useEffect(() => setWarm(true), []);

  return (
    <section className="overflow-clip">
      <div className="mx-auto w-full max-w-[80rem] px-5 sm:px-8">
        <Nav />
        <div className="grid items-center gap-x-12 gap-y-12 pt-8 pb-12 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)] lg:pt-12 lg:pb-16">
          <div>
            <h1 className="text-hero">{hero.title}</h1>
            <p className="mt-5 max-w-[30rem] text-lead text-balance text-mute">
              {hero.lead}
            </p>
            <div className="mt-8">
              <DownloadButtons />
            </div>
          </div>
          <Shop
            picked={picked}
            onPick={setPicked}
            line={hero.cases[picked].line}
          />
        </div>
        <TabList
          label={hero.pick}
          ids={CASES.map((item) => item.id)}
          active={picked}
          onPick={(id) => setPicked(id as CaseId)}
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
