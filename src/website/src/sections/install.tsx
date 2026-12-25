import { useState, type ReactNode } from "react";
import type { IconType } from "react-icons";
import { FaApple, FaWindows } from "react-icons/fa6";
import { LuDownload } from "react-icons/lu";
import {
  SiAppimage,
  SiDebian,
  SiFedora,
  SiFlatpak,
  SiIntel,
} from "react-icons/si";
import { CommandLine } from "../components/command-line";
import { MoreLink } from "../components/more-link";
import { Pops } from "../components/pops";
import { Sticker } from "../components/sticker";
import { Tab, TabList } from "../components/tabs";
import { useText } from "../lib/lang";
import { fill, LINKS } from "../lib/site";
import {
  megabytes,
  useLatestRelease,
  type Asset,
} from "../lib/use-latest-release";
import { SYSTEMS, useOs, type Os } from "../lib/use-os";
import { useScene, useStage } from "../stage/layer";

const ORDER = Object.keys(SYSTEMS) as Os[];

function Package({
  Icon,
  fill: tint,
  asset,
  name,
  about,
}: {
  Icon: IconType;
  fill: string;
  asset: Asset | undefined;
  name: string;
  about: string;
}) {
  const { t, lang } = useText();
  const size = asset
    ? megabytes(asset.size).replace(".", lang === "ru" ? "," : ".")
    : null;
  return (
    <a
      href={asset?.url ?? LINKS.releases}
      className="group flex min-h-17 min-w-0 items-center gap-4 rounded-control bg-raise px-3.5 py-3 transition-[background-color,color] duration-150 hover:bg-[#3b7cff] hover:text-white"
    >
      <Sticker Icon={Icon} fill={tint} size="2.5rem" />
      <span className="min-w-0 flex-1">
        <span className="block font-medium">{name}</span>
        <span className="block text-note text-mute group-hover:text-inherit">
          {about}
          {size ? `, ${fill(t.install.size, { n: size })}` : ""}
        </span>
      </span>
      <LuDownload
        aria-hidden
        className="size-5 shrink-0 text-faint transition-transform duration-150 group-hover:translate-y-0.5 group-hover:text-inherit motion-reduce:transition-none"
      />
    </a>
  );
}

function split(text: string, nodes: Record<string, ReactNode>) {
  return text
    .split(/(\{\w+\})/)
    .map((part) => nodes[part.slice(1, -1)] ?? part);
}

export function Install() {
  const { t } = useText();
  const { install } = t;
  const { version, assets } = useLatestRelease();
  const mine = useOs();
  const stage = useStage();
  const scene = useScene("logo");
  const [picked, setPicked] = useState<Os | null>(null);
  const active = picked ?? mine;

  const panels: Record<Os, ReactNode> = {
    macos: (
      <>
        <CommandLine command={LINKS.brew} />
        <div className="grid gap-3 sm:grid-cols-2">
          <Package
            Icon={FaApple}
            fill="#1d2430"
            asset={assets.dmgArm}
            name={install.macos.arm}
            about=".dmg"
          />
          <Package
            Icon={SiIntel}
            fill="#0071c5"
            asset={assets.dmgIntel}
            name={install.macos.intel}
            about=".dmg"
          />
        </div>
        <p className="text-note text-mute">{install.macos.note}</p>
      </>
    ),
    windows: (
      <>
        <Package
          Icon={FaWindows}
          fill="#0f7bd8"
          asset={assets.exe}
          name={install.windows.installer}
          about=".exe"
        />
        <p className="text-note text-mute">{install.windows.note}</p>
      </>
    ),
    linux: (
      <>
        <div className="grid gap-3 sm:grid-cols-2">
          <Package
            Icon={SiAppimage}
            fill="#4e6f8f"
            asset={assets.appimage}
            name="AppImage"
            about={install.linux.appimage}
          />
          <Package
            Icon={SiDebian}
            fill="#c4164a"
            asset={assets.deb}
            name=".deb"
            about={install.linux.deb}
          />
          <Package
            Icon={SiFedora}
            fill="#3c6eb4"
            asset={assets.rpm}
            name=".rpm"
            about={install.linux.rpm}
          />
          <Package
            Icon={SiFlatpak}
            fill="#4a90d9"
            asset={assets.flatpak}
            name="Flatpak"
            about={install.linux.flatpak}
          />
        </div>
        <p className="text-note text-mute">
          {split(install.linux.arch, {
            package: (
              <a key="package" href={LINKS.aur} className="link text-ink">
                rubick-kubernetes-bin
              </a>
            ),
            who: (
              <a key="who" href={LINKS.aurKeeper} className="link text-ink">
                @Prototik
              </a>
            ),
          })}{" "}
          {install.linux.old}
        </p>
      </>
    ),
  };

  return (
    <section
      id="install"
      aria-labelledby="install-title"
      className="mx-auto w-full max-w-[80rem] px-5 pt-24 pb-24 sm:px-8 md:pt-36 md:pb-36"
    >
      <div className="grid items-start gap-x-14 gap-y-9 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
        <Pops>
          <div
            aria-hidden
            ref={scene}
            className={stage === null ? "" : "cube cube-small"}
          >
            {stage === null ? (
              <Sticker
                Icon={LuDownload}
                colour="green"
                size="clamp(3rem, 2.4rem + 1.8vw, 4rem)"
                className="mb-5"
              />
            ) : null}
          </div>
          <h2 id="install-title" className="text-title">
            {install.title}
          </h2>
          <p className="mt-4 max-w-[26rem] text-lead text-mute">
            {install.lead}
          </p>
          <div className="mt-4">
            <MoreLink href={LINKS.releases}>{install.releases}</MoreLink>
          </div>
        </Pops>
        <div className="panel min-w-0 p-3 sm:p-4">
          <div className="flex items-center justify-between gap-4">
            <TabList
              label={install.systems}
              ids={ORDER}
              active={active}
              onPick={(id) => setPicked(id as Os)}
              className="flex gap-1"
            >
              {ORDER.map((os) => {
                const { Icon, name } = SYSTEMS[os];
                return (
                  <Tab key={os} id={os} group="install">
                    <Icon aria-hidden className="size-4 max-sm:hidden" />
                    {name}
                  </Tab>
                );
              })}
            </TabList>
            <span className="pr-3 font-mono text-code text-faint max-[27rem]:hidden">
              {version ?? install.latest}
            </span>
          </div>
          <div className="panels mt-3 grid">
            {ORDER.map((os) => (
              <div
                key={os}
                id={`install-${os}-panel`}
                role="tabpanel"
                aria-labelledby={`install-${os}`}
                inert={active !== os}
                className="min-w-0 space-y-4 p-1 sm:p-2"
              >
                {panels[os]}
              </div>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}
