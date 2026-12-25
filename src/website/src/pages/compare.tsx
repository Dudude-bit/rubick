import { ButtonLink } from "../components/button-link";
import { CommandLine } from "../components/command-line";
import { MoreLink } from "../components/more-link";
import { Page } from "../components/page";
import { Quote } from "../components/quote";
import { Sticker } from "../components/sticker";
import { useText } from "../lib/lang";
import { fill, LINKS, RIVALS } from "../lib/site";
import { PROBLEMS, Verdicts, type ProblemId } from "../live/verdicts";

export function ComparePage() {
  const { t, to } = useText();
  const { compare, mistakes } = t;
  return (
    <Page title={compare.title} lead={compare.lead}>
      <div className="mt-10 md:mt-12">
        <Verdicts />
      </div>
      <div className="mt-20 space-y-16 md:mt-28 md:space-y-24">
        {compare.cases.map((item) => (
          <section
            key={item.id}
            id={item.id}
            className="grid scroll-mt-8 gap-x-14 gap-y-6 lg:grid-cols-[minmax(0,22rem)_minmax(0,1fr)]"
          >
            <div>
              <Sticker
                {...PROBLEMS[item.id as ProblemId]}
                size="3rem"
                className="mb-4"
              />
              <h2 className="text-sub">{item.title}</h2>
              <p className="mt-3 text-mute">{item.fact}</p>
              <p className="mt-4">{item.verdict}</p>
            </div>
            <dl className="panel divide-y divide-line self-start">
              {item.answers.map(({ who, quote, line, note }) => (
                <div
                  key={who}
                  className="grid gap-x-6 gap-y-1 px-5 py-4.5 sm:grid-cols-[6rem_1fr] sm:px-7"
                >
                  <dt className="font-medium">{who}</dt>
                  <dd>
                    {quote ? <Quote says={quote} line={line} /> : null}
                    {note ? (
                      <p
                        className={`text-note text-mute ${quote ? "mt-1" : "pt-0.5"}`}
                      >
                        {note}
                      </p>
                    ) : null}
                  </dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </div>
      <div className="mt-20 grid gap-4 md:mt-28 md:grid-cols-2">
        {[compare.better, compare.absent].map(({ title, items }) => (
          <section key={title} className="panel p-6 sm:p-8">
            <h2 className="text-head">{title}</h2>
            <ul className="mt-4 space-y-3.5 text-mute">
              {items.map((text) => (
                <li key={text}>{text}</li>
              ))}
            </ul>
          </section>
        ))}
        <section className="panel p-6 sm:p-8 md:col-span-2">
          <h2 className="text-head">{compare.check.title}</h2>
          <p className="mt-2 max-w-[42rem] text-mute">{compare.check.body}</p>
          <div className="mt-5 grid gap-3 lg:grid-cols-2">
            <CommandLine command={`kubectl apply -f ${LINKS.manifest}`} />
            <CommandLine command={`kubectl delete -f ${LINKS.manifest}`} />
          </div>
          <div className="mt-6 flex flex-wrap items-center gap-x-6 gap-y-4">
            <ButtonLink href={LINKS.report} style="quiet">
              {compare.check.report}
            </ButtonLink>
            <p className="max-w-[34rem] text-note text-mute">
              {compare.check.wrong}
            </p>
          </div>
        </section>
      </div>
      <section className="mt-20 md:mt-28">
        <h2 className="text-title">{mistakes.title}</h2>
        <p className="mt-3 max-w-[42rem] text-lead text-mute">
          {mistakes.lead}
        </p>
        <ol className="mt-8 grid gap-x-14 gap-y-9 md:grid-cols-2">
          {mistakes.rows.map((row) => (
            <li key={row.date}>
              <p className="font-mono text-code text-faint">{row.date}</p>
              <h3 className="mt-1.5 text-head">{row.said}</h3>
              <p className="mt-1.5 text-mute">
                {row.true}
                {row.href ? (
                  <>
                    {" "}
                    <a
                      href={`${LINKS.github}${row.href}`}
                      className="link whitespace-nowrap text-ink"
                    >
                      {row.link}
                    </a>
                  </>
                ) : null}
              </p>
            </li>
          ))}
        </ol>
      </section>
      <nav
        aria-label={compare.pages}
        className="mt-16 flex flex-wrap gap-x-8 gap-y-1"
      >
        {RIVALS.map(({ slug, name }) => (
          <MoreLink key={slug} href={to(`/vs/${slug}`)}>
            {fill(t.footer.vs, { name })}
          </MoreLink>
        ))}
      </nav>
    </Page>
  );
}
