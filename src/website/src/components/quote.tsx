export function Quote({ says, line }: { says: string; line?: string }) {
  return (
    <span className="font-mono text-[0.94em] leading-relaxed wrap-anywhere">
      {says}
      {line ? (
        <>
          {" "}
          <mark className="rounded-chip bg-bad/10 box-decoration-clone px-1.5 py-0.5 text-bad">
            {line}
          </mark>
        </>
      ) : null}
    </span>
  );
}
