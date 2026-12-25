import { useSyncExternalStore } from "react";
import { FaApple, FaLinux, FaWindows } from "react-icons/fa6";

export const SYSTEMS = {
  macos: { name: "macOS", Icon: FaApple },
  windows: { name: "Windows", Icon: FaWindows },
  linux: { name: "Linux", Icon: FaLinux },
};

export type Os = keyof typeof SYSTEMS;

function detect(): Os {
  const agent = navigator.userAgent;
  if (/Win/i.test(agent)) return "windows";
  if (/Linux/i.test(agent) && !/Android/i.test(agent)) return "linux";
  return "macos";
}

const subscribe = () => () => {};

export const useOs = (): Os =>
  useSyncExternalStore(subscribe, detect, () => "macos");
