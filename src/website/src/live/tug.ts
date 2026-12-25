export type Mark = { at: number; value: number; who: "you" | "guard" };

export const SPAN = 15;
const TOP = 6;

const INKS = {
  light: {
    grid: "rgb(23 27 36 / 0.08)",
    faint: "#677085",
    ink: "#171b24",
    line: "#2f63e8",
    area: "rgb(59 124 255 / 0.1)",
    guard: "#c06a00",
  },
  dark: {
    grid: "rgb(255 255 255 / 0.08)",
    faint: "#8b93a0",
    ink: "#eef0f3",
    line: "#8aa6ff",
    area: "rgb(138 166 255 / 0.12)",
    guard: "#f5bd50",
  },
};

export type Scheme = keyof typeof INKS;

export function chart(
  context: CanvasRenderingContext2D,
  size: { width: number; height: number },
  marks: Mark[],
  now: number,
  labels: Record<Mark["who"], string>,
  scheme: Scheme
) {
  const inks = INKS[scheme];
  const { width, height } = size;
  const right = width - 14;
  const x = (at: number) => right - ((now - at) / SPAN) * right;
  const y = (value: number) => height - 26 - (value / TOP) * (height - 60);
  context.clearRect(0, 0, width, height);
  context.font = '12px "JetBrains Mono", monospace';
  context.lineWidth = 1;
  for (let value = 0; value <= TOP; value += 2) {
    context.strokeStyle = inks.grid;
    context.beginPath();
    context.moveTo(0, y(value) + 0.5);
    context.lineTo(width, y(value) + 0.5);
    context.stroke();
    context.fillStyle = inks.faint;
    context.fillText(String(value), 12, y(value) - 6);
  }
  const first = marks.filter((mark) => x(mark.at) <= 0).length - 1;
  const shown = marks.slice(Math.max(0, first));
  if (shown.length === 0) return;
  const line = new Path2D();
  line.moveTo(0, y(shown[0]!.value));
  shown.forEach((mark, index) => {
    if (index === 0) return;
    line.lineTo(x(mark.at), y(shown[index - 1]!.value));
    line.lineTo(x(mark.at), y(mark.value));
  });
  line.lineTo(right, y(shown.at(-1)!.value));
  const area = new Path2D(line);
  area.lineTo(right, y(0));
  area.lineTo(0, y(0));
  area.closePath();
  context.fillStyle = inks.area;
  context.fill(area);
  context.strokeStyle = inks.line;
  context.lineWidth = 3;
  context.lineJoin = "round";
  context.stroke(line);
  shown.forEach((mark, index) => {
    if (index === 0 && first >= 0) return;
    if (mark.at === 0) return;
    const colour = mark.who === "you" ? inks.ink : inks.guard;
    context.fillStyle = colour;
    context.beginPath();
    context.roundRect(x(mark.at) - 5, y(mark.value) - 5, 10, 10, 3);
    context.fill();
    const text = labels[mark.who];
    const room = width - x(mark.at) - 18;
    const wide = context.measureText(text).width;
    const next = shown[index + 1];
    if (next?.who === mark.who && x(next.at) - x(mark.at) < wide + 22) return;
    context.fillText(
      text,
      x(mark.at) + (wide < room ? 11 : -11 - wide),
      y(mark.value) - 9
    );
  });
  context.fillStyle = inks.line;
  context.beginPath();
  context.arc(right, y(shown.at(-1)!.value), 4, 0, Math.PI * 2);
  context.fill();
}
