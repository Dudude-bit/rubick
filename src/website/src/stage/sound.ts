type Noise = "click" | "pop" | "note" | "knock" | "land" | "grab";

const SCALE = [523.25, 659.25, 783.99, 880, 1046.5];

let context: AudioContext | null = null;
let out: GainNode;
let hiss: AudioBuffer;

function open() {
  context = new AudioContext();
  out = context.createGain();
  out.gain.value = 0.22;
  out.connect(context.destination);
  hiss = context.createBuffer(1, context.sampleRate / 4, context.sampleRate);
  const samples = hiss.getChannelData(0);
  for (let at = 0; at < samples.length; at += 1)
    samples[at] = Math.random() * 2 - 1;
}

function tone(from: number, to: number, long: number, loud: number) {
  const now = context!.currentTime;
  const voice = context!.createOscillator();
  const level = context!.createGain();
  voice.frequency.setValueAtTime(from, now);
  voice.frequency.exponentialRampToValueAtTime(to, now + long);
  level.gain.setValueAtTime(loud, now);
  level.gain.exponentialRampToValueAtTime(0.001, now + long);
  voice.connect(level).connect(out);
  voice.start(now);
  voice.stop(now + long);
}

function rustle(pitch: number, long: number, loud: number) {
  const now = context!.currentTime;
  const source = context!.createBufferSource();
  const filter = context!.createBiquadFilter();
  const level = context!.createGain();
  source.buffer = hiss;
  filter.type = "bandpass";
  filter.frequency.value = pitch;
  level.gain.setValueAtTime(loud, now);
  level.gain.exponentialRampToValueAtTime(0.001, now + long);
  source.connect(filter).connect(level).connect(out);
  source.start(now, 0, long);
}

const SOUNDS: Record<Noise, (step: number) => void> = {
  click: () => {
    rustle(2400, 0.03, 0.9);
    tone(210, 95, 0.05, 0.6);
  },
  pop: () => {
    tone(520, 90, 0.14, 0.8);
    rustle(900, 0.1, 0.7);
  },
  note: (step) => {
    const pitch = SCALE[step % SCALE.length]!;
    tone(pitch, pitch, 0.55, 0.5);
    tone(pitch * 4, pitch * 4, 0.12, 0.12);
  },
  knock: () => tone(260, 130, 0.08, 0.5),
  land: () => tone(150, 60, 0.12, 0.8),
  grab: () => {
    rustle(3200, 0.025, 0.6);
    tone(440, 330, 0.06, 0.3);
  },
};

export const play = (noise: Noise, step = 0) => {
  if (context?.state === "running") SOUNDS[noise](step);
};

export function listen(on: boolean) {
  if (!context) open();
  void (on ? context!.resume() : context!.suspend());
}
