import { useEffect, useState, type CSSProperties, type Ref } from "react";

function useTyped(text: string) {
  const [shown, setShown] = useState(text);
  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      setShown(text);
      return;
    }
    let length = 0;
    setShown("");
    const timer = setInterval(() => {
      length += 1;
      setShown(text.slice(0, length));
      if (length >= text.length) clearInterval(timer);
    }, 24);
    return () => clearInterval(timer);
  }, [text]);
  return shown;
}

export function Bubble({
  ref,
  text,
}: {
  ref: Ref<HTMLDivElement>;
  text: string;
}) {
  const typed = useTyped(text);
  return (
    <div
      ref={ref}
      className="bubble"
      style={{ "--letters": text.length } as CSSProperties}
    >
      <p>
        <span className="invisible">{text}</span>
        <span className="absolute inset-0 px-3.75 py-2.5">{typed}</span>
      </p>
    </div>
  );
}
