import { act, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vite-plus/test";

import { Toast, ToastDescription, ToastProvider, ToastViewport } from "./toast";

import { Toaster } from "./toaster";
import { toast } from "./use-toast";
import { usePrivacyStore } from "@/stores/privacyStore";
import { toastError, toastWriteError } from "@/lib/toast-error";
import { useWriteLog } from "@/stores/writeLogStore";
import { WriteFailure } from "./write-failure";

describe("ToastDescription", () => {
  /** A drain can finish after a switch, with the original context in either line of its notice. */
  it("masks a signed context on the initial notice and a later update", () => {
    const original = usePrivacyStore.getState();
    const context = "https://demo.invalid/shop?signature=example";
    const expected = "https://demo.invalid/shop?signature=…";
    usePrivacyStore.setState({ hidePaths: false });
    const page = render(<Toaster />);
    try {
      let notice!: ReturnType<typeof toast>;
      act(() => {
        notice = toast({
          title: "Drain on " + context,
          description: "Started",
        });
      });
      expect.soft(document.body).toHaveTextContent("Drain on " + expected);
      act(() => {
        notice.update({
          id: notice.id,
          title: "Drained",
          description: "Result on " + context,
        });
      });
      expect.soft(document.body).toHaveTextContent("Drained");
      expect.soft(document.body).toHaveTextContent("Result on " + expected);
      expect(document.body).not.toHaveTextContent("signature=example");
    } finally {
      page.unmount();
      usePrivacyStore.setState(original);
    }
  });

  /** The verb and subresource explain the refusal even if the local path lookup failed. */
  it.each(["read", "write", "dialog"] as const)(
    "keeps the denied API operation while masking the rest of the diagnostic, %s",
    (kind) => {
      const before = usePrivacyStore.getState();
      const message =
        'at /home/log/config User "assumed-role/readonly/session" cannot get resource "pods/log" in API group "" in the namespace "shop"';
      const error = Object.assign(new Error(message), {
        code: "PERMISSION_DENIED",
      });
      usePrivacyStore.setState({ hidePaths: true, identity: "unavailable" });
      const page = render(
        kind === "dialog" ? <WriteFailure error={error} /> : <Toaster />
      );
      try {
        if (kind !== "dialog")
          act(() => {
            if (kind === "read") toastError("Events", error);
            else toastWriteError("Edit", error);
          });
        const action =
          'cannot get resource "pods/log" in API group "" in the namespace "shop"';
        expect(document.body).toHaveTextContent(action);
        expect(document.body).toHaveTextContent("Path hidden");
        expect(document.body).not.toHaveTextContent("/home/log");
        expect(document.body).not.toHaveTextContent("assumed-role/");
        if (kind === "write") {
          const row = useWriteLog.getState().records[0];
          expect(row.said).toContain(action);
          expect(row.said).not.toContain("/home/log");
        }
        act(() =>
          usePrivacyStore.setState({
            identity: {
              user: "log",
              roots: [{ root: "/home/log", standIn: "~" }],
            },
          })
        );
        expect(document.body).toHaveTextContent(action);
        expect(document.body).not.toHaveTextContent("Try again in Diagnostics");
        expect(document.body).not.toHaveTextContent("/home/log");
      } finally {
        page.unmount();
        usePrivacyStore.setState(before);
        useWriteLog.setState({ records: [], pending: [], previous: [] });
      }
    }
  );

  /** Only a typed refusal can preserve an API address when privacy is enabled while the message is open. */
  it.each(["PERMISSION_DENIED", "CONFIG_ERROR"])(
    "rechecks the original cause of an already visible notification, %s",
    (code) => {
      const before = usePrivacyStore.getState();
      usePrivacyStore.setState({ hidePaths: false, identity: "unavailable" });
      const page = render(<Toaster />);
      try {
        const error = Object.assign(
          new Error(
            'at /home/log/config User "reader" cannot get resource "pods/log" in API group "" at the cluster scope'
          ),
          { code }
        );
        act(() => {
          toastError("/home/log/title", error);
        });
        expect(document.body).toHaveTextContent("/home/log/config");
        act(() => usePrivacyStore.setState({ hidePaths: true }));
        expect(document.body).not.toHaveTextContent("/home/log");
        if (code === "PERMISSION_DENIED")
          expect(document.body).toHaveTextContent(
            'cannot get resource "pods/log" in API group "" at the cluster scope'
          );
        else expect(document.body).not.toHaveTextContent("pods/log");
      } finally {
        page.unmount();
        usePrivacyStore.setState(before);
      }
    }
  );

  /** A file check can remain open for hours, but its notice can already be gone. */
  it.each(["dismiss", "replace"] as const)(
    "releases the pending notice on %s even if the file is still unavailable",
    (end) => {
      const closed = vi.fn();
      const notice = toast({ title: "Waiting", onDismiss: closed });
      expect(closed).not.toHaveBeenCalled();
      if (end === "replace") toast({ title: "Next" });
      else notice.dismiss();
      expect(closed).toHaveBeenCalledOnce();
      notice.dismiss();
      expect(closed).toHaveBeenCalledOnce();
    }
  );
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
