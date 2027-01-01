import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { WITHHELD_MARKER } from "@/lib/withheld";
import { useLocaleStore } from "@/stores/localeStore";
import { KeyValueList } from "./detail-kv";

const manifest = JSON.stringify({ data: "x".repeat(31439) });

describe("a folded document", () => {
  afterEach(() => useLocaleStore.setState({ choice: null }));

  /**
   * "JSON · 31450 chars" was English on every screen and the one count in
   * the app that skipped the translator, so a Russian reader got no group
   * space. Fails if the size line stops going through the catalogue.
   */
  it("says its size in the reader's language, grouped", () => {
    useLocaleStore.setState({ choice: "ru" });
    render(
      <KeyValueList
        items={[{ label: "last-applied", value: manifest, document: manifest }]}
      />
    );
    expect(screen.getByText(/^JSON · 31\s450 символов$/)).toBeInTheDocument();
  });

  /** Fails if a document that is not JSON stops being named in the reader's language. */
  it("names plain text in the reader's language", () => {
    useLocaleStore.setState({ choice: "ru" });
    const text = "line\n".repeat(30);
    render(
      <KeyValueList items={[{ label: "note", value: text, document: text }]} />
    );
    expect(screen.getByText(/^текст · 150 символов$/)).toBeInTheDocument();
  });

  /**
   * The Metadata tab and the peek draw the record kubectl keeps with its
   * private key blanked by the backend. Fails if the row stops saying the
   * placeholder inside is the app's, or says so of a record with none.
   */
  it("says the app withheld a key inside the record, and which", async () => {
    const record = JSON.stringify({
      kind: "ConfigMap",
      data: {
        "nginx.conf": "worker_processes 2;",
        "server.key": WITHHELD_MARKER,
      },
    });
    const { unmount } = render(
      <KeyValueList
        items={[{ label: "last-applied", value: record, document: record }]}
      />
    );
    expect(
      await screen.findByText(
        /^JSON · \d+ chars · withheld by the app: server\.key$/
      )
    ).toBeInTheDocument();
    unmount();

    render(
      <KeyValueList
        items={[{ label: "last-applied", value: manifest, document: manifest }]}
      />
    );
    expect(screen.getByText(/^JSON · [\d,\s]+ chars$/)).toBeInTheDocument();
  });

  /** A provider input in a last-applied record is not a private key. */
  it("explains a hidden value in a folded file and keeps the original marker on copy", async () => {
    const user = userEvent.setup();
    const record = JSON.stringify({
      kind: "ConfigMap",
      data: { "values.yaml": "password: '" + WITHHELD_MARKER + "'" },
    });
    const { container } = render(
      <KeyValueList
        items={[{ label: "last-applied", value: record, document: record }]}
      />
    );
    expect(
      await screen.findByText(/withheld by the app: values\.yaml/)
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Show" }));
    expect(container.querySelector("pre")).toHaveTextContent("text hidden");
    expect(container.textContent).not.toContain(WITHHELD_MARKER);
    await user.click(screen.getByRole("button", { name: "Copy" }));
    expect(await navigator.clipboard.readText()).toBe(record);
  });
});

describe("a key's wrapping points", () => {
  /**
   * `app.kubernetes.io/component` has no break opportunity before the slash,
   * so the browser cut it inside "component". Fails if a label stops offering
   * a break after `.`, `/` and `-`.
   */
  it("offers a break after each dot, slash and hyphen of a key", () => {
    const { container } = render(
      <KeyValueList
        items={[{ label: "app.kubernetes.io/pod-template-hash", value: "x" }]}
      />
    );
    const key = container.querySelector("dt") as HTMLElement;
    expect(key.querySelectorAll("wbr")).toHaveLength(5);
    expect(key).toHaveTextContent("app.kubernetes.io/pod-template-hash");
  });

  /** Fails if a long plain value loses its full-text tooltip. */
  it("gives a plain value its full text as a tooltip", () => {
    const { container } = render(
      <KeyValueList
        items={[{ label: "node", value: "ip-10-0-1-2.internal" }]}
      />
    );
    expect(container.querySelector("dd")).toHaveAttribute(
      "title",
      "ip-10-0-1-2.internal"
    );
  });
});

describe("a key-value row", () => {
  /**
   * A label stacked over its value doubled the height of the Rollout and
   * Placement blocks. Fails if the key column stops being a fixed track beside the value.
   */
  it("keeps key and value on one row at the canonical key width", () => {
    render(
      <KeyValueList items={[{ label: "Ready", value: "5 of 5 ready" }]} />
    );
    const row = screen.getByText("5 of 5 ready").parentElement!;
    expect(row.className).toContain("grid-cols-[132px_minmax(0,1fr)]");
    expect(row.className).not.toContain("min-content");
  });

  /**
   * "blueGreen.prePromotionAnalysisRu / nStatus.name", a key
   * cut inside a word because its one dotted segment was wider than the
   * track. Fails if a camelCase key offers no break between its words, or
   * if a word wider than the track is broken inside rather than cut whole
   * with the key as its tooltip.
   */
  it("breaks a camelCase key between its words and never inside one", () => {
    const key = "blueGreen.prePromotionAnalysisRunStatus.name";
    const { container } = render(
      <KeyValueList items={[{ label: key, value: "x" }]} />
    );
    const dt = container.querySelector("dt") as HTMLElement;
    const parts = [...dt.childNodes]
      .filter((node) => node.nodeName !== "WBR")
      .map((node) => node.textContent);
    expect(parts).toEqual([
      "blue",
      "Green.",
      "pre",
      "Promotion",
      "Analysis",
      "Run",
      "Status.",
      "name",
    ]);
    expect(dt.className).not.toMatch(/wrap-break-word|break-all|wrap-anywhere/);
    expect(dt.className).toContain("text-ellipsis");
    expect(dt).toHaveAttribute("title", key);
  });

  /** Fails if a long key loses its break opportunities after `.`, `/` and `-`. */
  it("offers a break after the separators of a long key", () => {
    const { container } = render(
      <KeyValueList
        items={[{ label: "app.kubernetes.io/component", value: "api" }]}
      />
    );
    expect(container.querySelectorAll("dt wbr")).toHaveLength(3);
  });
});
