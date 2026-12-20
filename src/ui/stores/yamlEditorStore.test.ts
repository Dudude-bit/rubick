import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

vi.mock("@/lib/commands", () => ({
  commands: {
    beginYamlEdit: vi.fn(async (context: string) => "client:" + context),
    verifyYamlEdit: vi.fn(async (_id: string) => {}),
    getYamlHistory: vi.fn(async () => ({ entries: [], temporary: false })),
    readYamlRevision: vi.fn(async () => ({ content: "earlier", next: null })),
  },
}));

import { commands } from "@/lib/commands";
import { credentialsRenewed } from "@/lib/credentials";
import { toast } from "@/components/ui/use-toast";
vi.mock("@/components/ui/use-toast", () => ({ toast: vi.fn() }));
import { namesRebound, nameIsAnotherCluster } from "@/lib/kept-by-name";
import { followConnections } from "@/lib/refusals";
import { useClusterStore } from "@/stores/clusterStore";
import { useYamlEditorStore, yamlEditorReady } from "./yamlEditorStore";

beforeEach(() => {
  vi.mocked(commands.verifyYamlEdit).mockReset();
  useClusterStore.setState({ currentContext: "test", isConnected: true });
  useYamlEditorStore.setState({ editedContent: "" });
});

describe("formatting the buffer", () => {
  /** The toast said "formatted" whether or not anything was: a buffer that
   *  does not parse is left alone, and says so by answering false. */
  it("leaves a buffer that does not parse as it is, and says it was not formatted", async () => {
    const broken = "kind: [unclosed\n";
    useYamlEditorStore.setState({ editedContent: broken });

    expect(await useYamlEditorStore.getState().formatYaml()).toBe(false);
    expect(useYamlEditorStore.getState().editedContent).toBe(broken);
  });

  /** The other answer: a buffer that parses is rewritten and says so. */
  it("reformats a buffer that parses", async () => {
    useYamlEditorStore.setState({
      editedContent: "kind:   Pod\nmetadata: {name: web}\n",
    });

    expect(await useYamlEditorStore.getState().formatYaml()).toBe(true);
    expect(useYamlEditorStore.getState().editedContent).toBe(
      "kind: Pod\nmetadata:\n  name: web\n"
    );
  });
});

describe("a manifest still being read when the window moves", () => {
  const open = (fetchYaml: () => Promise<string>) =>
    useYamlEditorStore.getState().openEditor({
      title: "api",
      resourceKey: { kind: "Deployment", name: "api", namespace: "shop" },
      fetchYaml,
    });

  /**
   * The read is sent after the history's, to whichever cluster the window is
   * on by then: Ctrl+Tab in between put prod's manifest in an editor opened
   * on staging, and Apply was live again back on staging. Fails if a manifest
   * that arrives on another connection than the editor opened on is shown.
   */
  it("shows nothing, rather than another cluster's manifest", async () => {
    let connection = 1;
    followConnections(() => connection);

    await open(async () => {
      connection = 2;
      return "kind: Deployment\n";
    });

    expect(useYamlEditorStore.getState()).toMatchObject({
      open: false,
      editedContent: "",
    });
    followConnections(() => 0);
  });

  /** Fails if the guard above closes an editor whose window stayed put. */
  it("shows the manifest when the window stayed", async () => {
    await open(async () => "kind: Deployment\n");

    expect(useYamlEditorStore.getState()).toMatchObject({
      open: true,
      editedContent: "kind: Deployment\n",
    });
    useYamlEditorStore.getState().closeEditor();
  });
});

describe("a manifest open when the kubeconfig files change", () => {
  /** A replacement client cannot own a draft read on its predecessor. */
  it("keeps the original and the edited text until an explicit close, even if another open arrives", async () => {
    const editor = useYamlEditorStore.getState;
    const resourceKey = {
      kind: "ConfigMap",
      name: "shop",
      namespace: "default",
    };
    useClusterStore.setState({ currentContext: "prod" });
    await editor().openEditor({
      title: "shop",
      resourceKey,
      fetchYaml: async () => "original",
    });
    editor().setEditedContent("unfinished\n");
    const replacement = vi.fn(async () => "new client");
    try {
      namesRebound();
      expect.soft(editor()).toMatchObject({
        open: true,
        originalContent: "original",
        editedContent: "unfinished\n",
        openedOn: "prod",
        openedConnection: null,
      });
      await editor().openEditor({
        title: "next",
        resourceKey,
        fetchYaml: replacement,
      });
      expect.soft(replacement).not.toHaveBeenCalled();
      expect.soft(editor().editedContent).toBe("unfinished\n");
      editor().closeEditor();
      expect(editor()).toMatchObject({
        open: false,
        editedContent: "",
        originalContent: "",
      });
      await editor().openEditor({
        title: "next",
        resourceKey,
        fetchYaml: replacement,
      });
      expect(editor().editedContent).toBe("new client");
    } finally {
      editor().closeEditor();
    }
  });

  /**
   * Apply goes to the window's cluster, and the editor lets it through while
   * the name it opened on is the name on screen. After the files change that
   * name can be another cluster. Fails if the manifest read before stays
   * open to be applied there.
   */
  it("is closed, rather than left to be applied to whatever the name is now", async () => {
    await useYamlEditorStore.getState().openEditor({
      title: "api",
      resourceKey: { kind: "Deployment", name: "api", namespace: "shop" },
      fetchYaml: async () => "kind: Deployment\n",
    });
    expect(useYamlEditorStore.getState().open).toBe(true);

    namesRebound();

    expect(useYamlEditorStore.getState()).toMatchObject({
      open: false,
      openedOn: null,
      editedContent: "",
    });
  });
});

describe("a manifest read that answers after its editor is gone", () => {
  const other = { kind: "Deployment", name: "cart", namespace: "shop" };
  const openOn = (name: string, fetchYaml: () => Promise<string>) =>
    useYamlEditorStore.getState().openEditor({
      title: name,
      resourceKey: { kind: "Deployment", name, namespace: "shop" },
      fetchYaml,
    });
  /** A read the test answers when it chooses. */
  const slow = () => {
    let answer!: (yaml: string) => void;
    let fail!: (error: Error) => void;
    const read = new Promise<string>((resolve, reject) => {
      answer = resolve;
      fail = reject;
    });
    return { read, answer, fail };
  };
  const readingManifest = async (read: Promise<string>) => {
    let started!: () => void;
    const waiting = new Promise<void>((resolve) => {
      started = resolve;
    });
    const finished = openOn("api", () => {
      started();
      return read;
    });
    await waiting;
    return { finished };
  };
  const editing = async () => {
    await openOn("cart", async () => "kind: Deployment\n");
    useYamlEditorStore.getState().setEditedContent("replicas: 3\n");
  };
  const stillEditing = () =>
    expect(useYamlEditorStore.getState()).toMatchObject({
      open: true,
      resourceKey: other,
      originalContent: "kind: Deployment\n",
      editedContent: "replicas: 3\n",
    });

  beforeEach(() => useYamlEditorStore.getState().closeEditor());

  /** An obsolete history response cannot displace the manifest error or repopulate its closed editor. */
  it.each(["success", "failure"])(
    "discards a late history %s after the manifest read failed",
    async (outcome) => {
      let finish!: () => void;
      vi.mocked(commands.getYamlHistory).mockReturnValueOnce(
        new Promise((resolve, reject) => {
          finish = () =>
            outcome === "failure"
              ? reject(new Error("late history failure"))
              : resolve({
                  entries: [{ timestamp: 8, temporary: true }],
                  temporary: true,
                });
        })
      );
      vi.mocked(toast).mockClear();
      const manifest = slow();
      const { finished } = await readingManifest(manifest.read);
      manifest.fail(new Error("manifest unreadable"));
      await expect(finished).rejects.toThrow("manifest unreadable");
      finish();
      await Promise.resolve();
      expect(useYamlEditorStore.getState()).toMatchObject({
        open: false,
        isLoading: false,
        editorId: null,
        resourceKey: null,
        history: [],
        historyError: null,
        historyLoading: false,
        historyTemporary: false,
      });
      expect(toast).not.toHaveBeenCalled();
    }
  );

  /** A verified GET can reach the window after a bridge gap hid a client replacement. */
  it.each(["during GET", "after GET", "during binding"])(
    "withholds the manifest until its own binding is verified after a gap %s",
    async (when) => {
      const editor = useYamlEditorStore.getState;
      const manifest = slow();
      const binding = slow();
      if (when === "during binding")
        vi.mocked(commands.beginYamlEdit).mockReturnValueOnce(binding.read);
      let verify!: () => void;
      vi.mocked(commands.verifyYamlEdit).mockReturnValueOnce(
        new Promise<void>((resolve) => {
          verify = resolve;
        })
      );
      const loading = openOn("api", () => manifest.read);
      try {
        if (when !== "during binding")
          await vi.waitFor(() => expect(editor().editorId).toBe("client:test"));
        useClusterStore.setState({ checkingEntries: ["test"] });
        if (when === "after GET") {
          manifest.answer("from the original client");
          await Promise.resolve();
        }
        useClusterStore.setState({ checkingEntries: [] });
        binding.answer("client:test");
        manifest.answer("from the original client");
        await vi.waitFor(() =>
          expect(commands.verifyYamlEdit).toHaveBeenCalledExactlyOnceWith(
            "client:test",
            null
          )
        );
        expect(yamlEditorReady()).toBe(false);
        expect(editor().editedContent).toBe("");
        expect(editor().getResourceHistory()).toEqual([]);
        verify();
        await loading;
        await vi.waitFor(() => expect(yamlEditorReady()).toBe(true));
        expect(editor().editedContent).toBe("from the original client");
      } finally {
        verify();
        binding.answer("client:test");
        manifest.answer("done");
        editor().closeEditor();
        useClusterStore.setState({ checkingEntries: [] });
        await loading;
      }
    }
  );

  /** Opening during a gap must not expose the unverified response, even across a temporary error. */
  it.each(["current", "replaced"])(
    "keeps a pending manifest private until a retry finds its client %s",
    async (client) => {
      const editor = useYamlEditorStore.getState;
      vi.mocked(toast).mockClear();
      useClusterStore.setState({ checkingEntries: ["test"] });
      try {
        vi.mocked(commands.verifyYamlEdit).mockRejectedValueOnce(
          new Error("could not check")
        );
        await openOn("api", async () => "held");
        expect(editor().editedContent).toBe("");
        expect(commands.verifyYamlEdit).not.toHaveBeenCalled();
        useClusterStore.setState({ checkingEntries: [] });
        await vi.waitFor(() =>
          expect(editor().bindingCheck?.status).toBe("failed")
        );
        expect(editor().isLoading).toBe(true);
        expect(editor().editedContent).toBe("");
        if (client === "replaced")
          vi.mocked(commands.verifyYamlEdit).mockRejectedValueOnce(
            new Error("client changed", { cause: { code: "NOT_CONNECTED" } })
          );
        await editor().verifyBinding();
        expect(editor().isLoading).toBe(false);
        expect(editor().open).toBe(client === "current");
        expect(editor().editedContent).toBe(client === "current" ? "held" : "");
        expect(toast).toHaveBeenCalledTimes(client === "current" ? 0 : 1);
      } finally {
        editor().closeEditor();
        useClusterStore.setState({ checkingEntries: [] });
      }
    }
  );

  /** The same id may have been reused by a newer opening or be undergoing a newer check. */
  it.each(["another opening", "another gap"])(
    "ignores an old verification after %s",
    async (next) => {
      const editor = useYamlEditorStore.getState;
      let refuse!: (error: Error) => void;
      vi.mocked(commands.verifyYamlEdit).mockReturnValueOnce(
        new Promise<void>((_, no) => {
          refuse = no;
        })
      );
      try {
        await editing();
        useClusterStore.setState({ checkingEntries: ["test"] });
        useClusterStore.setState({ checkingEntries: [] });
        expect(commands.verifyYamlEdit).toHaveBeenCalledOnce();
        if (next === "another opening") {
          editor().closeEditor();
          await editing();
        } else {
          useClusterStore.setState({ checkingEntries: ["test"] });
          useClusterStore.setState({ checkingEntries: [] });
        }
        await vi.waitFor(() => expect(yamlEditorReady()).toBe(true));
        refuse(
          Object.assign(new Error("not current"), { code: "NOT_CONNECTED" })
        );
        await Promise.resolve();
        expect(yamlEditorReady()).toBe(true);
        expect(editor().editorId).toBe("client:test");
        stillEditing();
      } finally {
        editor().closeEditor();
        useClusterStore.setState({ checkingEntries: [] });
      }
    }
  );

  /** A delayed success must not publish the previous opening's held manifest into a new draft. */
  it("does not publish a verified manifest after its opening was replaced", async () => {
    const editor = useYamlEditorStore.getState;
    let finish!: () => void;
    vi.mocked(commands.verifyYamlEdit).mockReturnValueOnce(
      new Promise<void>((yes) => {
        finish = yes;
      })
    );
    try {
      useClusterStore.setState({ checkingEntries: ["test"] });
      await openOn("api", async () => "old text");
      useClusterStore.setState({ checkingEntries: [] });
      expect(commands.verifyYamlEdit).toHaveBeenCalledOnce();
      editor().closeEditor();
      await editing();
      finish();
      await Promise.resolve();
      stillEditing();
    } finally {
      finish();
      editor().closeEditor();
      useClusterStore.setState({ checkingEntries: [] });
    }
  });

  /** Even for the same resource an old history must not replace a newer edit or speak over it. */
  it.each(["resolve", "reject"])(
    "ignores a stale editor binding %s before fetching its manifest",
    async (outcome) => {
      let finish!: () => void;
      vi.mocked(toast).mockClear();
      vi.mocked(commands.beginYamlEdit)
        .mockReturnValueOnce(
          new Promise((resolve, reject) => {
            finish = () =>
              outcome === "reject"
                ? reject(new Error("old read"))
                : resolve("prior");
          })
        )
        .mockResolvedValueOnce("current");
      vi.mocked(commands.getYamlHistory).mockResolvedValueOnce({
        entries: [{ timestamp: 2, temporary: false }],
        temporary: false,
      });
      const read = vi.fn(async () => "old manifest");
      const first = openOn("cart", read);
      await editing();
      finish();
      await first;
      expect(
        useYamlEditorStore
          .getState()
          .getResourceHistory()
          .map((e) => e.timestamp)
      ).toEqual([2]);
      expect(toast).not.toHaveBeenCalled();
      expect(read).not.toHaveBeenCalled();
      stillEditing();
    }
  );

  /** A switch while reading history must not ask the new connection for the old object. */
  it("closes its own editor without fetching a manifest on another connection", async () => {
    let connection = 1;
    followConnections(() => connection);
    const read = vi.fn(async () => "from the next cluster");
    try {
      const first = openOn("api", read);
      connection++;
      await first;
      expect(read).not.toHaveBeenCalled();
      expect(useYamlEditorStore.getState().open).toBe(false);
    } finally {
      followConnections(() => 0);
    }
  });

  /** A context switch can precede its connection attempt. */
  it("never fetches a manifest after the active context moved during its history read", async () => {
    useClusterStore.setState({ currentContext: "staging" });
    const fetch = vi.fn(async () => "another cluster");
    const loading = openOn("api", fetch);
    useClusterStore.setState({ currentContext: "prod" });
    await loading;
    expect(fetch).not.toHaveBeenCalled();
    expect(useYamlEditorStore.getState().open).toBe(false);
  });

  /**
   * The guard against another cluster's manifest closed the store, and the
   * store is whatever editor is open by then: a slow read from the cluster
   * left behind closed the editor being typed into on the next one. Fails if
   * a read on a stale connection touches an editor it did not open.
   */
  it("leaves the editor opened since on another cluster open, edits included", async () => {
    let connection = 1;
    followConnections(() => connection);
    const { read, answer } = slow();
    const { finished: first } = await readingManifest(read);

    useYamlEditorStore.getState().closeEditor();
    connection = 2;
    await editing();
    answer("kind: Deployment\nmetadata: {name: api}\n");
    await first;

    stillEditing();
    followConnections(() => 0);
  });

  /** The same read on one cluster: fails if the first object's manifest
   *  replaces the buffer of the editor opened after it. */
  it("does not put its manifest into the editor opened after it", async () => {
    const { read, answer } = slow();
    const { finished: first } = await readingManifest(read);

    await editing();
    answer("kind: Deployment\nmetadata: {name: api}\n");
    await first;

    stillEditing();
  });

  /** Fails if a read that failed late closes the editor opened after it, or
   *  raises its toast over it. */
  it("keeps its failure to itself", async () => {
    const { read, fail } = slow();
    const { finished: first } = await readingManifest(read);

    await editing();
    fail(new Error("timed out"));

    await expect(first).resolves.toBeUndefined();
    stillEditing();
  });

  /** Fails if a read that fails after Close raises "could not read the
   *  manifest" over a screen that no longer asks for it. */
  it("says nothing of a failure once its own editor was closed", async () => {
    const { read, fail } = slow();
    const { finished: first } = await readingManifest(read);

    useYamlEditorStore.getState().closeEditor();
    fail(new Error("timed out"));

    await expect(first).resolves.toBeUndefined();
    expect(useYamlEditorStore.getState().open).toBe(false);
  });
});

describe("the history of an object's edits", () => {
  /** The bridge can drop a renewal without any change to the files or the active tab. */
  it("rechecks the editor when a file check finishes without a reconnect", async () => {
    const editor = useYamlEditorStore.getState;
    const read = vi.mocked(commands.getYamlHistory).mockResolvedValueOnce({
      entries: [{ timestamp: 14, temporary: false }],
      temporary: false,
    });
    try {
      await openOn("same-name");
      editor().setEditedContent("unfinished");
      expect(editor().getResourceHistory()).toHaveLength(1);
      useClusterStore.setState({ checkingEntries: ["same-name"] });
      expect(editor().getResourceHistory()).toHaveLength(0);
      vi.mocked(commands.verifyYamlEdit).mockRejectedValueOnce(
        Object.assign(new Error("replaced"), { code: "NOT_CONNECTED" })
      );
      useClusterStore.setState({ checkingEntries: [] });
      expect(commands.verifyYamlEdit).toHaveBeenCalledExactlyOnceWith(
        "client:same-name",
        null
      );
      expect.soft(editor().getResourceHistory()).toHaveLength(0);
      await vi.waitFor(() => expect(editor().editorId).toBeNull());
      expect(editor().editedContent).toBe("unfinished");
      expect(editor().openedConnection).toBeNull();
    } finally {
      useClusterStore.setState({ checkingEntries: [] });
      editor().closeEditor();
      read.mockReset().mockResolvedValue({ entries: [], temporary: false });
    }
  });
  /** Opening a manifest can otherwise combine one client's YAML with another's list of revisions. */
  it("requests the manifest on the same editor and API group as the revision list", async () => {
    const fetchYaml = vi.fn(async () => "kind: Gateway\n");
    try {
      await useYamlEditorStore.getState().openEditor({
        title: "gateway",
        resourceKey: { kind: "Gateway", name: "ingress", namespace: "shop" },
        fetchYaml,
      });
      expect.soft(fetchYaml).toHaveBeenCalledExactlyOnceWith("client:test");
      expect(commands.getYamlHistory).toHaveBeenLastCalledWith("client:test", {
        group: "gateway.networking.k8s.io",
        kind: "Gateway",
        name: "ingress",
        namespace: "shop",
      });
    } finally {
      useYamlEditorStore.getState().closeEditor();
    }
  });
  const web = { kind: "Deployment", name: "web", namespace: "shop" };
  const webSubject = { ...web, group: "apps" };
  const openOn = async (context: string) => {
    useClusterStore.setState({ currentContext: context });
    await useYamlEditorStore.getState().openEditor({
      title: "web",
      resourceKey: web,
      fetchYaml: async () => "kind: Deployment\n",
    });
  };

  /** An unread history must not fall back to the last client that had this name. */
  it("reports a failed history read without offering a cached revision", async () => {
    const editor = useYamlEditorStore.getState;
    vi.mocked(commands.getYamlHistory)
      .mockResolvedValueOnce({
        entries: [{ timestamp: 7, temporary: false }],
        temporary: false,
      })
      .mockRejectedValueOnce(new Error("history unavailable"));
    vi.mocked(toast).mockClear();
    try {
      await openOn("prod");
      expect(editor().getResourceHistory()).toHaveLength(1);
      editor().closeEditor();
      await openOn("prod");
      expect(editor().historyError).toBe("history unavailable");
      expect(toast).not.toHaveBeenCalled();
      expect(editor().getResourceHistory()).toEqual([]);
      expect(editor().editedContent).toBe("kind: Deployment\n");
    } finally {
      editor().closeEditor();
    }
  });

  /** Reusing a timestamp in another source must never read a revision outside the selected list. */
  it.each([true, false])(
    "rejects a matching timestamp from the wrong history when temporary is %s",
    async (temporary) => {
      const editor = useYamlEditorStore.getState;
      vi.mocked(commands.readYamlRevision).mockClear();
      vi.mocked(commands.getYamlHistory).mockResolvedValueOnce({
        entries: [{ timestamp: 7, temporary }],
        temporary,
      });
      try {
        await openOn("prod");
        expect(await editor().restoreFromHistory(7, !temporary)).toBe(false);
        expect(commands.readYamlRevision).not.toHaveBeenCalled();
        expect(editor().editedContent).toBe("kind: Deployment\n");
      } finally {
        editor().closeEditor();
      }
    }
  );

  /** A delayed manifest must never overwrite a history selection that claimed success. */
  it("blocks restoration until the manifest arrives, even if the history was already read", async () => {
    const editor = useYamlEditorStore.getState;
    vi.mocked(commands.getYamlHistory).mockResolvedValueOnce({
      entries: [{ timestamp: 7, temporary: false }],
      temporary: false,
    });
    useClusterStore.setState({ currentContext: "prod" });
    let finish!: (value: string) => void;
    const waiting = new Promise<string>((resolve) => {
      finish = resolve;
    });
    const fetch = vi.fn(() => waiting);
    const load = editor().openEditor({
      title: "web",
      resourceKey: web,
      fetchYaml: fetch,
    });
    try {
      await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce());
      expect.soft(editor().getResourceHistory()).toEqual([]);
      await editor().restoreFromHistory(7, false);
      expect.soft(editor().editedContent).toBe("");
      finish("current");
      await load;
      await editor().restoreFromHistory(7, false);
      expect(editor().editedContent).toBe("earlier");
      expect(editor().originalContent).toBe("current");
    } finally {
      finish("current");
      await load;
      editor().closeEditor();
    }
  });

  /**
   * The history was filed by kind, namespace and name alone, so the edits of
   * `shop/web` on staging were offered, one click from Apply, on `shop/web`
   * in prod. Fails if a cluster is shown or asked for another's history, or
   * if an object's own history is lost between two openings on its cluster.
   */
  it("is its cluster's own, never offered on a namesake in another cluster", async () => {
    const get = vi.mocked(commands.getYamlHistory);
    get.mockImplementation(async (id, resource) => ({
      entries:
        id === "client:staging" &&
        resource.name === "web" &&
        resource.namespace === "shop"
          ? [{ timestamp: 7, temporary: false }]
          : [],
      temporary: false,
    }));
    const editor = useYamlEditorStore.getState;
    try {
      await openOn("staging");
      expect(editor().getResourceHistory()).toHaveLength(1);
      editor().closeEditor();
      await openOn("prod");
      expect(editor().getResourceHistory()).toEqual([]);
      expect(await editor().restoreFromHistory(7, false)).toBe(false);
      editor().closeEditor();
      await openOn("staging");
      vi.mocked(commands.readYamlRevision).mockResolvedValueOnce({
        content: "replicas: 3\n",
        next: null,
      });
      expect(await editor().restoreFromHistory(7, false)).toBe(true);
      expect(editor().editedContent).toBe("replicas: 3\n");
      expect(commands.readYamlRevision).toHaveBeenLastCalledWith(
        "client:staging",
        webSubject,
        7,
        false,
        0
      );
    } finally {
      editor().closeEditor();
      get.mockImplementation(async () => ({ entries: [], temporary: false }));
    }
  });

  /** The API can confirm a new account while the context name and open draft stay the same. */
  it.each(["renewal", "cluster"])(
    "withdraws an open restore menu on a confirmed %s change",
    async (change) => {
      const editor = useYamlEditorStore.getState;
      vi.mocked(commands.getYamlHistory).mockResolvedValueOnce({
        entries: [{ timestamp: 7, temporary: true }],
        temporary: true,
      });
      try {
        await openOn("default");
        expect(editor().getResourceHistory()).toHaveLength(1);
        editor().setEditedContent("held draft");
        if (change === "renewal") credentialsRenewed();
        else nameIsAnotherCluster("default");
        expect(editor().getResourceHistory()).toEqual([]);
        expect(await editor().restoreFromHistory(7, true)).toBe(false);
        expect(editor().editedContent).toBe("held draft");
        expect(editor().openedConnection).toBeNull();
        editor().closeEditor();
        vi.mocked(commands.beginYamlEdit).mockResolvedValueOnce("second");
        await openOn("default");
        expect(editor().getResourceHistory()).toEqual([]);
        expect(commands.getYamlHistory).toHaveBeenLastCalledWith(
          "second",
          webSubject
        );
      } finally {
        editor().closeEditor();
      }
    }
  );

  /** The manifest is useful while a permission check is in flight, even when it later fails. */
  it.each(["renewal", "resolve", "reject"])(
    "ignores an obsolete history after %s without delaying the manifest",
    async (outcome) => {
      const editor = useYamlEditorStore.getState;
      let finish!: () => void;
      vi.mocked(toast).mockClear();
      vi.mocked(commands.getYamlHistory).mockReturnValueOnce(
        new Promise((resolve, reject) => {
          finish = () =>
            outcome === "reject"
              ? reject(new Error("old read"))
              : resolve({
                  entries: [{ timestamp: 22, temporary: false }],
                  temporary: false,
                });
        })
      );
      try {
        await openOn("default");
        expect(editor().editedContent).toContain("Deployment");
        expect(editor().historyLoading).toBe(true);
        editor().setEditedContent("new draft");
        if (outcome === "renewal") credentialsRenewed();
        else {
          vi.mocked(commands.getYamlHistory).mockResolvedValueOnce({
            entries: [{ timestamp: 33, temporary: false }],
            temporary: false,
          });
          await editor().refreshHistory("client:default");
        }
        finish();
        await Promise.resolve();
        expect(editor().getResourceHistory()).toEqual(
          outcome === "renewal" ? [] : [{ timestamp: 33, temporary: false }]
        );
        expect(editor().editedContent).toBe("new draft");
        expect(toast).not.toHaveBeenCalled();
      } finally {
        editor().closeEditor();
      }
    }
  );

  /** A real namespace named cluster used to collide with the absence of a namespace. */
  it("keeps the namespace distinct from a cluster scoped lookup", async () => {
    const editor = useYamlEditorStore.getState;
    const read = vi.mocked(commands.getYamlHistory);
    read.mockClear();
    for (const namespace of ["cluster", undefined]) {
      await editor().openEditor({
        title: "web",
        resourceKey: { kind: "Widget", name: "web", namespace },
        fetchYaml: async () => "kind: Widget\n",
      });
      editor().closeEditor();
    }
    expect(read).toHaveBeenCalledTimes(2);
    expect(read.mock.calls[0][1].namespace).toBe("cluster");
    expect(read.mock.calls[1][1].namespace).toBeNull();
  });

  /** The editor can receive pages after another selection, new typing or a renewal. */
  it.each(["load", "edit", "renew", "close", "reject"])(
    "reads a chosen revision on demand and guards a late page after %s",
    async (outcome) => {
      const editor = useYamlEditorStore.getState;
      vi.mocked(commands.getYamlHistory).mockResolvedValueOnce({
        entries: [{ timestamp: 7, temporary: true }],
        temporary: true,
      });
      const read = vi.mocked(commands.readYamlRevision);
      read.mockClear();
      let finish!: () => void;
      read
        .mockResolvedValueOnce({ content: "first", next: 5 })
        .mockReturnValueOnce(
          new Promise((resolve, reject) => {
            finish = () =>
              outcome === "reject"
                ? reject(new Error("unread page"))
                : resolve({ content: " last", next: null });
          })
        );
      try {
        await openOn("default");
        expect(editor().historyTemporary).toBe(true);
        expect(read).not.toHaveBeenCalled();
        editor().setEditedContent("draft");
        const loading = editor().restoreFromHistory(7, true);
        await vi.waitFor(() =>
          expect(read).toHaveBeenLastCalledWith(
            "client:default",
            webSubject,
            7,
            true,
            5
          )
        );
        expect(editor().editedContent).toBe("draft");
        if (outcome === "edit") editor().setEditedContent("typing");
        if (outcome === "renew") credentialsRenewed();
        if (outcome === "close") editor().closeEditor();
        finish();
        expect(await loading).toBe(outcome === "load");
        expect(editor().editedContent).toBe(
          outcome === "load"
            ? "first last"
            : outcome === "edit"
              ? "typing"
              : outcome === "close"
                ? ""
                : "draft"
        );
        if (outcome === "reject")
          expect(toast).toHaveBeenCalledWith(
            expect.objectContaining({ description: "unread page" })
          );
      } finally {
        editor().closeEditor();
      }
    }
  );
});
