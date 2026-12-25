import type { IconType } from "react-icons";
import {
  LuAppWindow,
  LuBomb,
  LuBot,
  LuChartLine,
  LuCheck,
  LuGauge,
  LuHammer,
  LuLifeBuoy,
  LuPuzzle,
  LuScale,
  LuSend,
  LuSquareTerminal,
  LuTag,
  LuUserRound,
  LuUsers,
} from "react-icons/lu";
import { ButtonLink } from "../components/button-link";
import { MoreLink } from "../components/more-link";
import { Page } from "../components/page";
import { Sticker } from "../components/sticker";
import { useText } from "../lib/lang";
import { fill, SITE, type Rival } from "../lib/site";

const TERMS = [LuScale, LuTag, LuUserRound];
const ASKED: Record<Rival["slug"], IconType[]> = {
  lens: [...TERMS, LuHammer, LuLifeBuoy],
  k9s: [...TERMS, LuAppWindow, LuChartLine, LuSquareTerminal],
  headlamp: [...TERMS, LuAppWindow, LuLifeBuoy, LuPuzzle, LuUsers],
  radar: [...TERMS, LuAppWindow, LuUsers, LuBot, LuBomb, LuGauge, LuSend],
};

export function RivalPage({ rival }: { rival: Rival }) {
  const { t, to } = useText();
  const { rivals } = t;
  const text = rivals[rival.slug];
  const { name } = rival;

  const reasons = (title: string, items: string[], tick: "green" | "blue") => (
    <section className="panel p-6 sm:p-8">
      <h2 className="text-head">{title}</h2>
      <ul className="mt-5 space-y-4">
        {items.map((item) => (
          <li key={item} className="flex gap-3.5">
            <Sticker Icon={LuCheck} colour={tick} size="1.625rem" />
            <span className="text-mute">{item}</span>
          </li>
        ))}
      </ul>
    </section>
  );

  return (
    <Page title={fill(rivals.title, { name })} lead={text.lead}>
      <div className="mt-10 grid gap-4 md:mt-12 md:grid-cols-2">
        {reasons(rivals.pickUs, text.us, "green")}
        {reasons(fill(rivals.pickThem, { name }), text.them, "blue")}
      </div>
      <div className="panel mt-4 px-5 sm:px-8">
        <table className="w-full border-collapse text-left">
          <thead className="max-md:sr-only">
            <tr>
              <th className="w-1/4 py-4 pr-6">
                <span className="sr-only">{rivals.question}</span>
              </th>
              <th className="w-[34%] py-4 pr-6 font-medium">{SITE.name}</th>
              <th className="py-4 font-medium">{name}</th>
            </tr>
          </thead>
          <tbody>
            {text.rows.map(([question, ours, theirs], index) => {
              const Icon = ASKED[rival.slug][index]!;
              return (
                <tr
                  key={question}
                  className={`border-t border-line max-md:grid max-md:gap-1 max-md:py-4 md:[&>*]:py-4 ${index === 0 ? "max-md:border-t-0" : ""}`}
                >
                  <th
                    scope="row"
                    className="align-top font-normal max-md:text-note md:pr-6 text-faint"
                  >
                    <span className="flex gap-3">
                      <Icon
                        aria-hidden
                        className="mt-0.75 size-4.5 flex-none"
                      />
                      {question}
                    </span>
                  </th>
                  <td className="align-top md:pr-6">
                    <span className="text-faint md:hidden">{SITE.name}: </span>
                    {ours}
                  </td>
                  <td className="align-top text-mute">
                    <span className="text-faint md:hidden">{name}: </span>
                    {theirs}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="mt-10 max-w-[42rem] text-lead">{text.note}</p>
      <p className="mt-2 text-note text-faint">{rivals.verified}</p>
      <div className="mt-8 flex flex-wrap items-center gap-x-8 gap-y-4">
        <ButtonLink href={to("/#install")}>{t.nav.download}</ButtonLink>
        <MoreLink href={to("/compare")}>{t.footer.all}</MoreLink>
      </div>
    </Page>
  );
}
