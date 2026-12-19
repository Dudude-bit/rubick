import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { ContextRow } from "./ContextRow";
import type { ContextInfo } from "@/generated/types";
import { useClusterIdentityStore } from "@/stores/clusterIdentityStore";
import { usePrivacyStore } from "@/stores/privacyStore";
import { entryOf, named } from "@/lib/named";

const PROD = "prod-eu-1";

const ctx = (name: string): ContextInfo => ({
  name,
  cluster: name,
  user: "u",
  namespace: null,
  is_current: false,
  server: null,
  exec_command: null,
  auth: { kind: "token", source: null },
});

const row = (name: string) =>
  render(
    <ContextRow
      context={ctx(name)}
      binding={undefined}
      binaries={new Map()}
      connected={false}
      onBind={() => {}}
    />
  );

const criticalBox = () => screen.getByRole("checkbox");

beforeEach(() => {
  useClusterIdentityStore.setState({ marks: {} });
});

afterEach(() => {
  useClusterIdentityStore.setState({ marks: {} });
});

/** Long matching prefixes and whitespace-only differences must not hide which file owns a context. */
it("names the context with the full masked path and keeps its distinct tail visible", () => {
  const identity = usePrivacyStore.getState();
  usePrivacyStore.setState({
    hidePaths: true,
    identity: { roots: [{ root: "/home/lena", standIn: "~" }], user: "lena" },
  });
  const rest = "/" + "x".repeat(200) + "/a  b\nconfig";
  const view = render(
    <ContextRow
      context={ctx(PROD)}
      binding={undefined}
      binaries={new Map()}
      connected={false}
      onBind={() => {}}
      fromFile={"/home/lena" + rest}
    />
  );
  try {
    const file = screen.getByText(/~\/xxx/);
    expect(file.textContent).toBe("~" + rest);
    expect.soft(file).toHaveClass("whitespace-pre-wrap", "wrap-anywhere");
    expect.soft(file).not.toHaveClass("truncate");
    expect(
      screen.getByRole("group", { name: /prod-eu-1.*~\/x{200}.*config$/s })
    ).toBeVisible();
    expect(document.body.innerHTML).not.toContain("/home/lena");
  } finally {
    view.unmount();
    usePrivacyStore.setState(identity);
  }
});

describe("the critical checkbox on a context row", () => {
  /**
   * Unticking has to return the cluster to undecided, not write an explicit
   * `false`: that residue reads as "the person said no", which then suppresses
   * the guessed hint on a `prod`-looking name they only ever glanced at. The
   * mark that no longer says anything is the mark that is gone.
   */
  it("clears the mark on untick rather than leaving a false behind", async () => {
    row(PROD);

    await userEvent.click(criticalBox());
    expect(
      entryOf(useClusterIdentityStore.getState().marks, PROD)?.critical
    ).toBe(true);

    await userEvent.click(criticalBox());
    expect(
      entryOf(useClusterIdentityStore.getState().marks, PROD)
    ).toBeUndefined();
  });
});

describe("the status word on a context row", () => {
  /** A local plugin is not a cloud provider just because a lookup returned a function. */
  it("offers no profile binding for a plugin named constructor", () => {
    render(
      <ContextRow
        context={{
          ...ctx(PROD),
          auth: { kind: "exec" },
          exec_command: "/tools/constructor",
        }}
        binding={null}
        binaries={new Map()}
        connected={false}
        onBind={() => {}}
      />
    );
    expect(screen.queryByRole("button", { name: "Bind one" })).toBeNull();
    expect(screen.getByText("constructor")).toBeInTheDocument();
  });

  /**
   * Nothing in Settings contacts an API server, so a context the app is not
   * connected to has never been shown to answer; calling it "ready" told an
   * on-call reader an unreachable prod cluster was fine.
   */
  it("says not connected, not ready, for a context nobody has tried", () => {
    row(PROD);
    expect(screen.getByText("not connected")).toBeTruthy();
    expect(screen.queryByText("ready")).toBeNull();
  });

  /**
   * The last connect to this context failed: the row has to say so in red,
   * with why on hover, in plain words and then the cluster's own, instead of
   * the neutral word a context nobody tried gets.
   */
  it("says connect failed in red with why on hover when the last connect failed", () => {
    render(
      <ContextRow
        context={{ ...ctx(PROD), server: "https://10.255.255.1:6443" }}
        binding={undefined}
        binaries={new Map()}
        connected={false}
        failure={{
          kind: "timeout",
          error: "dial tcp 10.255.255.1:6443: i/o timeout",
        }}
        onBind={() => {}}
      />
    );
    const word = screen.getByText("connect failed");
    expect(word.className).toContain("text-err");
    const title = word.getAttribute("title") ?? "";
    expect(title).toContain("10.255.255.1:6443 did not answer in time");
    expect(title).toContain("dial tcp 10.255.255.1:6443: i/o timeout");
  });

  /**
   * Dana's acme-prod-eu wore a red name and dot, the colour somebody chose
   * for it, beside "not connected" before any attempt, and read as failing.
   * Fails if the status loses its own mark, or draws it in the cluster's
   * colour instead of a role tone.
   */
  it("marks the status in a role tone of its own, apart from the cluster's colour", () => {
    useClusterIdentityStore.setState({ marks: named({ [PROD]: { hue: 0 } }) });
    row(PROD);
    const status = screen.getByTestId("context-status");
    expect(status.className).toContain("text-fg-fnt");
    expect(status.getAttribute("style")).toBeNull();
    expect(status.querySelector("svg")).not.toBeNull();
  });

  /** Fails if a failed connect keeps the quiet mark of one nobody tried. */
  it("marks a failed connect in red with an icon of its own", () => {
    render(
      <ContextRow
        context={ctx(PROD)}
        binding={undefined}
        binaries={new Map()}
        connected={false}
        failure={{ kind: "timeout", error: "i/o timeout" }}
        onBind={() => {}}
      />
    );
    const status = screen.getByTestId("context-status");
    expect(status.className).toContain("text-err");
    expect(status.querySelector("svg.lucide-circle-x")).not.toBeNull();
  });
});
