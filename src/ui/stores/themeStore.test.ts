// @vitest-environment jsdom
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";

const getThemeConfig = vi.fn(() =>
  Promise.resolve({
    theme: "dark",
    accentColor: "#3b82f6",
    fontSize: 16,
    compact: false,
  })
);
const saveThemeConfig = vi.fn((_config: { theme: string }) =>
  Promise.resolve()
);
vi.mock("@/lib/commands", () => ({
  commands: {
    getThemeConfig: () => getThemeConfig(),
    saveThemeConfig: (config: { theme: string }) => saveThemeConfig(config),
  },
}));
const toastError = vi.fn();
vi.mock("@/lib/toast-error", () => ({
  toastError: (title: string, error: unknown) => toastError(title, error),
}));

const { followTheme, useThemeStore } = await import("./themeStore");

beforeEach(async () => {
  await vi.waitFor(() => expect(useThemeStore.getState().loading).toBe(false));
});

afterEach(() => {
  useThemeStore.setState({
    theme: "dark",
    fontSize: 16,
    accentColor: "#3b82f6",
    compact: false,
  });
  document.documentElement.style.fontSize = "";
  saveThemeConfig.mockReset();
  saveThemeConfig.mockImplementation(() => Promise.resolve());
  toastError.mockReset();
});

describe("a text size chosen from Appearance", () => {
  it("paints the root immediately and saves the bounded value", async () => {
    await useThemeStore.getState().setFontSize(20);

    expect(useThemeStore.getState().fontSize).toBe(20);
    expect(document.documentElement.style.fontSize).toBe("20px");
    expect(saveThemeConfig).toHaveBeenCalledWith(
      expect.objectContaining({ fontSize: 20 })
    );
  });

  it("sends only the changed field so an unread config cannot lose data", async () => {
    useThemeStore.setState({ accentColor: "#ef4444", compact: true });

    await useThemeStore.getState().setFontSize(20);

    expect(saveThemeConfig).toHaveBeenCalledWith({
      theme: null,
      accentColor: null,
      fontSize: 20,
      compact: null,
    });
  });

  /**
   * A reader can click twice before the config write answers. The last size
   * must be the one saved, just like the last theme choice.
   */
  it("saves the last size after an earlier write finishes", async () => {
    const answers: Array<() => void> = [];
    saveThemeConfig.mockImplementation(
      () => new Promise<void>((resolve) => answers.push(resolve))
    );

    const done = useThemeStore.getState().setFontSize(18);
    void useThemeStore.getState().setFontSize(22);
    expect(saveThemeConfig.mock.calls).toHaveLength(1);
    expect(saveThemeConfig.mock.calls[0][0]).toMatchObject({ fontSize: 18 });

    answers[0]();
    await vi.waitFor(() => expect(answers).toHaveLength(2));
    answers[1]();
    await done;
    expect(saveThemeConfig.mock.calls[1][0]).toMatchObject({ fontSize: 22 });
    expect(document.documentElement.style.fontSize).toBe("22px");
  });

  it("keeps the setter promise pending through a trailing write", async () => {
    const answers: Array<() => void> = [];
    saveThemeConfig.mockImplementation(
      () => new Promise<void>((resolve) => answers.push(resolve))
    );

    const first = useThemeStore.getState().setFontSize(18);
    answers[0]!();
    const second = useThemeStore.getState().setFontSize(22);
    let settled = false;
    void second.then(() => {
      settled = true;
    });

    await vi.waitFor(() => expect(answers).toHaveLength(2));
    expect(settled).toBe(false);
    answers[1]!();
    await second;
    await first;
  });

  it("keeps every rapid setter promise pending until the final write", async () => {
    const answers: Array<() => void> = [];
    saveThemeConfig.mockImplementation(
      () => new Promise<void>((resolve) => answers.push(resolve))
    );

    const first = useThemeStore.getState().setFontSize(18);
    const second = useThemeStore.getState().setFontSize(20);
    const third = useThemeStore.getState().setFontSize(22);
    answers[0]!();
    await vi.waitFor(() => expect(answers).toHaveLength(2));

    let secondSettled = false;
    let thirdSettled = false;
    void second.then(() => {
      secondSettled = true;
    });
    void third.then(() => {
      thirdSettled = true;
    });
    await Promise.resolve();
    expect(secondSettled).toBe(false);
    expect(thirdSettled).toBe(false);

    answers[1]!();
    await Promise.all([first, second, third]);
  });
});

describe("a theme chosen from the menu", () => {
  /**
   * Dana's switch landed about 1.2 s after the click: the window was
   * repainted from an effect, after the whole app rendered again. Fails if
   * the click that chose a theme returns with the window still in the old one.
   */
  it("is painted in the click that chose it", async () => {
    vi.stubGlobal("requestAnimationFrame", () => 0);
    const stop = followTheme();
    const saved = useThemeStore.getState().setTheme("light");
    expect(document.documentElement.classList.contains("light")).toBe(true);
    stop();
    void useThemeStore.getState().setTheme("dark");
    expect(document.documentElement.classList.contains("light")).toBe(true);
    await saved;
    vi.unstubAllGlobals();
  });

  /**
   * The window is in the new theme before the disk has it, so a save that
   * fails would otherwise only show at the next start, in the old one.
   * Fails if a failed save says nothing.
   */
  it("says so when its save fails", async () => {
    saveThemeConfig.mockRejectedValue({ code: "CONFIG", message: "disk full" });
    await useThemeStore.getState().setTheme("light");
    expect(toastError).toHaveBeenCalledOnce();
    expect(toastError.mock.calls[0][0]).toBe(
      "Theme not saved, so the next start opens in the previous one"
    );
    expect(useThemeStore.getState().theme).toBe("light");
  });

  /**
   * Saves run in the background now, and two that ran side by side could
   * land in either order. Fails if a second switch is written before the
   * first save answers, or the disk ends on any theme but the last chosen.
   */
  it("is saved after the one before it, and the last choice last", async () => {
    const answers: Array<() => void> = [];
    saveThemeConfig.mockImplementation(
      () => new Promise<void>((resolve) => answers.push(resolve))
    );
    const done = useThemeStore.getState().setTheme("light");
    void useThemeStore.getState().setTheme("system");
    void useThemeStore.getState().setTheme("dark");
    expect(saveThemeConfig.mock.calls.map(([config]) => config.theme)).toEqual([
      "light",
    ]);
    answers[0]();
    await vi.waitFor(() => expect(answers).toHaveLength(2));
    answers[1]();
    await done;
    expect(saveThemeConfig.mock.calls.map(([config]) => config.theme)).toEqual([
      "light",
      "dark",
    ]);
  });
});
