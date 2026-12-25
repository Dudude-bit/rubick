export function Still() {
  return (
    <picture>
      <source
        media="(prefers-color-scheme: dark)"
        srcSet="/images/cube-dark.avif"
      />
      <img
        src="/images/cube-light.avif"
        alt=""
        width={1122}
        height={1258}
        className="cube-still"
      />
    </picture>
  );
}
