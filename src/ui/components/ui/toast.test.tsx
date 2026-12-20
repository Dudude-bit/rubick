import { act, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vite-plus/test";

import { Toast, ToastDescription, ToastProvider, ToastViewport } from "./toast";

import { Toaster } from "./toaster";
import { toast } from "./use-toast";
import { usePrivacyStore } from "@/stores/privacyStore";

describe("ToastDescription", () => {
  /** A registry organisation can spell the local login exactly. Recovery must not rewrite its URL. */
  it("preserves the offered web address while still hiding local paths around it", () => {
    const original = usePrivacyStore.getState();
    const webAddress = "https://hub.docker.com/r/marco/api";
    const local = "/home/marco/notes";
    usePrivacyStore.setState({ hidePaths: true, identity: "unavailable" });
    const page = render(<Toaster />);
    try {
      act(() => {
        toast({
          title: "Could not open your browser",
          description: `See ${webAddress}.`,
          webAddress,
        });
      });
      expect(document.body).toHaveTextContent(webAddress);
      act(() =>
        usePrivacyStore.setState({
          identity: {
            user: "marco",
            roots: [{ root: "/home/marco", standIn: "~" }],
          },
        })
      );
      expect(document.body).toHaveTextContent(`See ${webAddress}.`);
      act(() => {
        toast({
          title: local,
          description: `${local} — ${webAddress} — ${local}`,
          webAddress,
        });
      });
      expect(document.body).toHaveTextContent(
        `~/notes — ${webAddress} — ~/notes`
      );
      expect(document.body).not.toHaveTextContent(local);
      act(() => usePrivacyStore.setState({ identity: "unavailable" }));
      expect(document.body).toHaveTextContent(webAddress);
      expect(document.body).not.toHaveTextContent(local);
      expect(document.body).toHaveTextContent("Path hidden");
    } finally {
      page.unmount();
      usePrivacyStore.setState(original);
    }
  });

  /** A URL hint only exempts that whole address, never a path, a prefix or a different URL. */
  it.each([
    ["file:///home/marco", "file:///home/marco"],
    ["rubick://open/c/marco", "rubick://open/c/marco"],
    ["https:///home/marco", "https:///home/marco"],
    ["https://example.org/marco", "https://example.org/marco/project"],
    ["https://example.org/marco", "https://other.invalid/marco"],
  ])(
    "redacts %s when its hint does not establish a complete website address",
    (webAddress, description) => {
      const original = usePrivacyStore.getState();
      usePrivacyStore.setState({ hidePaths: true, identity: "unavailable" });
      const page = render(<Toaster />);
      try {
        act(() => {
          toast({
            title: "Could not open your browser",
            description,
            webAddress,
          });
        });
        expect(document.body).not.toHaveTextContent("/marco");
        act(() =>
          usePrivacyStore.setState({ identity: { user: "marco", roots: [] } })
        );
        expect(document.body).not.toHaveTextContent("/marco");
      } finally {
        page.unmount();
        usePrivacyStore.setState(original);
      }
    }
  );
  /** An open Undo prompt can outlive the reader turning privacy on. */
  it("hides local paths in a toast already on screen when redaction is enabled", () => {
    const previous = usePrivacyStore.getState();
    usePrivacyStore.setState({
      hidePaths: false,
      identity: { user: "lena", roots: [{ root: "/home/lena", standIn: "~" }] },
    });
    const page = render(<Toaster />);
    try {
      act(() => {
        toast({
          title: "Saved /home/lena/work",
          description: "Was /home/lena/old",
        });
      });
      expect(document.body).toHaveTextContent("Saved /home/lena/work");
      act(() => usePrivacyStore.setState({ hidePaths: true }));
      expect(document.body).not.toHaveTextContent("/home/lena");
      expect(document.body).toHaveTextContent("Saved ~/work");
      expect(document.body).toHaveTextContent("Was ~/old");
    } finally {
      page.unmount();
      usePrivacyStore.setState(previous);
    }
  });
  /**
   * Descriptions are built as lines joined with "\n" — saved paths, several
   * answers at once. Without a white-space rule that keeps them, the lines ran
   * together and a path with a space in it could not be told from the next.
   */
  it("keeps the line breaks a description is written with", () => {
    render(
      <ToastProvider>
        <Toast open>
          <ToastDescription>{"/a/one.log\n/b/two.log"}</ToastDescription>
        </Toast>
        <ToastViewport />
      </ToastProvider>
    );
    const description = screen.getByText(/one\.log/);
    expect(description.className.split(/\s+/)).toContain("whitespace-pre-line");
  });
});
