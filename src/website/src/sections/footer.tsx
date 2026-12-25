import { LogoMark } from "../components/logo-mark";
import { useText } from "../lib/lang";
import { fill, LINKS, RIVALS, SITE } from "../lib/site";

export function Footer() {
  const { lang, t, to } = useText();
  const { footer } = t;
  const columns = [
    {
      title: footer.compare,
      links: [
        { label: footer.all, href: to("/compare") },
        ...RIVALS.map(({ slug, name }) => ({
          label: fill(footer.vs, { name }),
          href: to(`/vs/${slug}`),
        })),
      ],
    },
    {
      title: footer.integrations,
      links: [
        { label: footer.delivery, href: to("/delivery") },
        { label: footer.certificates, href: to("/certificates") },
        { label: footer.add, href: LINKS.contributing },
      ],
    },
    {
      title: footer.project,
      links: [
        { label: "GitHub", href: LINKS.github },
        { label: footer.releases, href: LINKS.releases },
        { label: footer.security, href: LINKS.security },
        { label: "GPL-3.0-or-later", href: LINKS.license },
      ],
    },
  ];
  return (
    <footer className="border-t border-line">
      <div className="mx-auto w-full max-w-[80rem] px-5 py-14 sm:px-8">
        <div className="grid grid-cols-2 gap-x-6 gap-y-10 lg:grid-cols-[1.4fr_repeat(3,1fr)]">
          <p className="col-span-2 flex items-center gap-2.5 self-start text-[1.25rem] font-semibold tracking-[-0.02em] lg:col-span-1">
            <LogoMark className="size-6.5" />
            {SITE.name}
          </p>
          {columns.map((column) => (
            <nav key={column.title} aria-label={column.title}>
              <h2 className="text-note font-medium">{column.title}</h2>
              <ul className="mt-2">
                {column.links.map((link) => (
                  <li key={link.href}>
                    <a
                      href={link.href}
                      className="inline-flex min-h-9 items-center text-note text-mute transition-colors duration-150 hover:text-ink pointer-coarse:min-h-11"
                    >
                      {link.label}
                    </a>
                  </li>
                ))}
              </ul>
            </nav>
          ))}
        </div>
        <div className="mt-12 border-t border-line pt-6">
          <p className="max-w-[80ch] text-note text-mute">
            <span data-receipt={lang} suppressHydrationWarning>
              {footer.receipt.pending}
            </span>
          </p>
        </div>
      </div>
    </footer>
  );
}
