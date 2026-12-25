const CELLS = [0, 1, 2].flatMap((row) =>
  [0, 1, 2].map((col) => [col, row] as const)
);

export function LogoMark({ className = "" }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 17 17"
      className={className}
      aria-hidden
      focusable="false"
    >
      {CELLS.map(([col, row]) => (
        <rect
          key={`${col}${row}`}
          x={col * 6}
          y={row * 6}
          width="5"
          height="5"
          rx="1.1"
          fill={col === 1 && row === 1 ? "#f8484e" : "#18b26b"}
        />
      ))}
    </svg>
  );
}
