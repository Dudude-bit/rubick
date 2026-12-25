import { useState } from "react";
import {
  LuCalendarClock,
  LuFileWarning,
  LuKeyRound,
  LuTimer,
  LuWaypoints,
} from "react-icons/lu";
import { ButtonLink } from "../components/button-link";
import { Fact } from "../components/fact";
import { Option } from "../components/option";
import { Page } from "../components/page";
import { Quote } from "../components/quote";
import { Sticker } from "../components/sticker";
import { judge } from "../lib/covers";
import { useText } from "../lib/lang";
import { fill } from "../lib/site";

const CERTIFICATES = [
  { name: "shop-tls", names: ["shop.example.test", "www.shop.example.test"] },
  { name: "wildcard-tls", names: ["*.example.test"] },
] as const;

const LOOKS = [
  { Icon: LuCalendarClock, colour: "blue" },
  { Icon: LuWaypoints, colour: "orange" },
  { Icon: LuTimer, colour: "green" },
  { Icon: LuKeyRound, colour: "yellow" },
] as const;

const HOSTS = [
  "shop.example.test",
  "www.shop.example.test",
  "api.shop.example.test",
  "checkout.example.test",
];

export function CertificatesPage() {
  const { t, to } = useText();
  const { certificates: text } = t;
  const [certificate, setCertificate] = useState<(typeof CERTIFICATES)[number]>(
    CERTIFICATES[0]
  );
  const [host, setHost] = useState(HOSTS[2]!);
  const { covers, reason, wild } = judge(certificate.names, host);

  return (
    <Page title={text.title} lead={text.lead}>
      <section className="panel mt-10 p-5 sm:p-8 md:mt-12">
        <h2 className="text-head">{text.try}</h2>
        <div className="mt-6 grid gap-x-14 gap-y-8 lg:grid-cols-2">
          <div role="group" aria-labelledby="pick-certificate">
            <h3 id="pick-certificate" className="text-note text-mute">
              {text.certificate}
            </h3>
            <div className="mt-2.5 flex flex-wrap gap-2">
              {CERTIFICATES.map((item) => (
                <Option
                  key={item.name}
                  active={item === certificate}
                  onClick={() => setCertificate(item)}
                >
                  {item.name}
                </Option>
              ))}
            </div>
            <p className="mt-3 font-mono text-code wrap-anywhere text-mute">
              dnsNames: {certificate.names.join(", ")}
            </p>
          </div>
          <div role="group" aria-labelledby="pick-host">
            <h3 id="pick-host" className="text-note text-mute">
              {text.host}
            </h3>
            <div className="mt-2.5 flex flex-wrap gap-2">
              {HOSTS.map((item) => (
                <Option
                  key={item}
                  active={item === host}
                  onClick={() => setHost(item)}
                >
                  {item}
                </Option>
              ))}
            </div>
          </div>
        </div>
        <div
          aria-live="polite"
          className={`mt-6 min-h-44 rounded-panel p-6 shadow-[inset_0_0_0_1.5px_currentColor] transition-colors duration-200 sm:p-8 ${covers ? "bg-ok/8 text-ok" : "bg-bad/8 text-bad"}`}
        >
          <p className="text-title">{covers ? text.covers : text.refuses}</p>
          <p className="mt-3 max-w-[56ch] text-lead text-ink">
            {fill(text[reason], {
              host,
              wild,
              names: certificate.names.join(", "),
            })}
          </p>
          {covers ? null : (
            <p className="mt-1.5 max-w-[56ch] text-mute">{text.says}</p>
          )}
        </div>
      </section>
      <section className="mt-20 md:mt-28">
        <h2 className="text-title">{text.also}</h2>
        <dl className="mt-8 grid gap-4 md:grid-cols-2">
          {text.rows.map(({ name, says }, order) => (
            <Fact key={name} look={LOOKS[order]!} name={name} says={says} />
          ))}
        </dl>
        <div className="panel mt-4 p-6 sm:p-8">
          <h3 className="flex items-center gap-4 text-head">
            <Sticker Icon={LuFileWarning} colour="red" size="2.75rem" />
            {text.error.title}
          </h3>
          <p className="mt-4 max-w-[42rem] text-mute">{text.error.body}</p>
          <p className="mt-5 max-w-[60rem]">
            <Quote says={text.error.quote} />
          </p>
        </div>
        <div className="mt-10">
          <ButtonLink href={to("/#install")}>{t.nav.download}</ButtonLink>
        </div>
      </section>
    </Page>
  );
}
