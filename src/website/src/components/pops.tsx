import { useEffect, useRef, useState, type ReactNode } from "react";

export function Pops({
  className = "",
  children,
}: {
  className?: string;
  children: ReactNode;
}) {
  const host = useRef<HTMLDivElement>(null);
  const [seen, setSeen] = useState<boolean>();

  useEffect(() => {
    const element = host.current;
    if (!element) return;
    if (element.getBoundingClientRect().top < window.innerHeight) return;
    setSeen(false);
    const watcher = new IntersectionObserver(
      ([entry]) => {
        if (!entry?.isIntersecting) return;
        setSeen(true);
        watcher.disconnect();
      },
      { rootMargin: "0px 0px -12% 0px" }
    );
    watcher.observe(element);
    return () => watcher.disconnect();
  }, []);

  return (
    <div ref={host} data-seen={seen} className={`pops ${className}`}>
      {children}
    </div>
  );
}
