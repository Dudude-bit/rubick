import { useState } from "react";
import { LuPause, LuPlay, LuVolume2, LuVolumeX } from "react-icons/lu";
import { useText } from "../lib/lang";
import { useStage } from "./layer";
import { listen } from "./sound";

const button =
  "grid size-11 place-items-center rounded-control text-faint transition-colors duration-150 hover:text-ink";

export function Controls({ className }: { className: string }) {
  const { t } = useText();
  const { stage: words } = t;
  const stage = useStage();
  const [paused, setPaused] = useState(false);
  const [loud, setLoud] = useState(false);
  if (!stage) return null;
  const Motion = paused ? LuPlay : LuPause;
  const Sound = loud ? LuVolume2 : LuVolumeX;
  return (
    <div className={className}>
      <button
        type="button"
        aria-label={words.sound}
        aria-pressed={loud}
        title={words.sound}
        onClick={() => {
          listen(!loud);
          setLoud(!loud);
        }}
        className={button}
      >
        <Sound aria-hidden className="size-5" />
      </button>
      <button
        type="button"
        aria-label={words.pause}
        aria-pressed={paused}
        title={words.pause}
        onClick={() => {
          stage.pause(!paused);
          setPaused(!paused);
        }}
        className={button}
      >
        <Motion aria-hidden className="size-5" />
      </button>
    </div>
  );
}
