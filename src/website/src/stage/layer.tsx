import {
  createContext,
  use,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { Stage } from "./stage";

const Current = createContext<Stage | null | undefined>(undefined);

export const useStage = () => use(Current);

export function StageLayer({ children }: { children: ReactNode }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [stage, setStage] = useState<Stage | null>();

  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      setStage(null);
      return undefined;
    }
    let mounted = true;
    let opened: Stage | null = null;
    const element = canvas.current!;
    const lost = () => setStage(null);
    element.addEventListener("webglcontextlost", lost);
    void import("./stage")
      .then(({ Stage: Opening }) => Opening.open(element))
      .then((made) => {
        opened = made;
        if (mounted) setStage(made);
        else made?.close();
      })
      .catch(lost);
    return () => {
      mounted = false;
      element.removeEventListener("webglcontextlost", lost);
      opened?.close();
    };
  }, []);

  return (
    <Current value={stage}>
      <div className="relative">
        {children}
        <div aria-hidden className="stage">
          <canvas ref={canvas} />
        </div>
      </div>
    </Current>
  );
}

export function useScene(name: "cube" | "run" | "claw" | "logo") {
  const stage = useStage();
  const element = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!stage || !element.current) return undefined;
    return stage.place(stage[name], element.current);
  }, [stage, name]);
  return element;
}
