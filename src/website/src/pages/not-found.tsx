import { useEffect, useState } from "react";
import { buttonClass, ButtonLink } from "../components/button-link";
import { Page } from "../components/page";
import { useText } from "../lib/lang";
import { fill, LINKS, RIVALS } from "../lib/site";

export function NotFoundPage() {
  const { t, to } = useText();
  const { notFound, footer } = t;
  const [path, setPath] = useState(notFound.path);
  useEffect(() => setPath(location.pathname), []);
  const pages = [
    { label: footer.all, href: to("/compare") },
    ...RIVALS.map(({ slug, name }) => ({
      label: fill(footer.vs, { name }),
      href: to(`/vs/${slug}`),
    })),
    { label: footer.delivery, href: to("/delivery") },
    { label: footer.certificates, href: to("/certificates") },
    { label: "GitHub", href: LINKS.github },
  ];
  return (
    <Page title={notFound.title} lead={fill(notFound.lead, { path })}>
      <div className="mt-9 flex flex-wrap gap-2.5">
        <button
          type="button"
          onClick={() => history.back()}
          className={buttonClass()}
        >
          {notFound.back}
        </button>
        <ButtonLink href={to("/")} style="quiet">
          {notFound.home}
        </ButtonLink>
      </div>
      <h2 className="mt-16 text-head">{notFound.exist}</h2>
      <ul className="mt-2">
        {pages.map(({ label, href }) => (
          <li key={href}>
            <a href={href} className="link inline-flex min-h-11 items-center">
              {label}
            </a>
          </li>
        ))}
      </ul>
    </Page>
  );
}
