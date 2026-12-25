import { ButtonLink } from "./button-link";
import { useText } from "../lib/lang";
import { fill } from "../lib/site";
import { SYSTEMS, useOs } from "../lib/use-os";

export function DownloadButtons() {
  const { t, to } = useText();
  const { Icon, name } = SYSTEMS[useOs()];
  return (
    <div className="flex flex-wrap gap-2.5">
      <ButtonLink href={to("/#install")}>
        <Icon aria-hidden className="size-4.5" />
        {fill(t.hero.download, { os: name })}
      </ButtonLink>
      <ButtonLink href={to("/#install")} style="quiet">
        {t.hero.others}
      </ButtonLink>
    </div>
  );
}
