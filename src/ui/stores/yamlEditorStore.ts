import { create } from "zustand";
import { commands } from "@/lib/commands";
import { onOrigin, type Origin } from "@/lib/command-origin";
import { keptByName, persistedByName, type Released } from "@/lib/kept-by-name";
import { subscribeToRenewals } from "@/lib/credentials";
import { currentConnection } from "@/lib/refusals";
import { getApiVersion } from "@/lib/resource-registry";
import { useClusterStore } from "@/stores/clusterStore";
import type {
  Applied,
  ManifestResult,
  YamlRevision,
  YamlSubject,
} from "@/generated/types";
import { toast } from "@/components/ui/use-toast";
import { translate } from "@/i18n";
import {
  ERROR_CODES,
  errorCode,
  errorToShow,
  structuredErrorCode,
} from "@/lib/error-utils";
import { currentLocale } from "@/stores/localeStore";

export type HistoryEntry = YamlRevision;

/**
 * How a validate or an apply ended, for the result block. `unanswered` is an
 * answer of its own: the server may have stored what nobody confirmed.
 */
export interface ResultShown {
  verdict: "ok" | "failed" | "unanswered";
  stdout: string;
  stderr: string;
  receipt?: Applied;
}

export interface ResourceKey {
  kind: string;
  name: string;
  namespace?: string;
}

interface YamlEditorState {
  // Dialog state
  open: boolean;
  title: string;
  resourceKey: ResourceKey | null;
  /** The cluster the manifest was read from, the only one it may be applied to. */
  openedOn: string | null;
  openedConnection: number | null;
  approval: symbol;
  readOnly: boolean;
  localDraft: "proxy" | { reason: string } | null;

  // Content
  originalContent: string;
  editedContent: string;
  appliedContent: string | null;

  // UI state
  isLoading: boolean;
  isValidating: boolean;
  isApplying: boolean;
  showDiff: boolean;

  // Validation/Apply results
  validationResult: ManifestResult | null;
  applyResult: ResultShown | null;

  // History (per resource, stored by key)
  editorId: string | null;
  bindingCheck:
    | { status: "waiting" | "checking" }
    | { status: "failed"; reason: string }
    | null;
  pendingManifest: string | null;
  history: HistoryEntry[];
  historyTemporary: boolean;
  historyLoading: boolean;
  restoring: boolean;
  historyError: string | null;

  // Actions
  openEditor: (params: {
    title: string;
    resourceKey: ResourceKey;
    fetchYaml: (editorId: string | null) => Promise<string>;
    readOnly?: boolean;
  }) => Promise<void>;
  closeEditor: () => void;
  setEditedContent: (content: string) => void;
  setShowDiff: (show: boolean) => void;
  setValidationResult: (result: ManifestResult | null) => void;
  setApplyResult: (result: ResultShown | null, submitted?: string) => void;
  setIsValidating: (validating: boolean) => void;
  setIsApplying: (applying: boolean) => void;
  verifyBinding: (watch?: Origin) => Promise<void>;
  refreshHistory: (editorId: string) => Promise<void>;
  restoreFromHistory: (
    timestamp: number,
    temporary: boolean
  ) => Promise<boolean>;
  getResourceHistory: () => HistoryEntry[];
  resetToOriginal: () => void;
  /** Whether the buffer parsed and was reformatted. */
  formatYaml: () => Promise<boolean>;
}

function subject(key: ResourceKey): YamlSubject {
  const version = getApiVersion(key.kind);
  const group = version.includes("/") ? version.split("/")[0] : "";
  return {
    group,
    kind: key.kind,
    name: key.name,
    namespace: key.namespace ?? null,
  };
}

const emptyHistory = {
  editorId: null,
  bindingCheck: null,
  pendingManifest: null,
  history: [],
  historyTemporary: false,
  historyLoading: false,
  historyError: null,
  restoring: false,
};
let listing = 0;
let restoring = 0;

/** Moves on every open and every close, so a read can tell whether the editor
 *  on screen is still the one that asked for it. */
let opening = 0;

/**
 * Which opening of the editor is on screen. An apply or a validate answers
 * after a wait, and the editor may have been closed or opened on another
 * object since: the answer belongs to the opening that asked.
 */
export const editorSession = (): number => opening;

function onCurrentConnection({
  open,
  openedConnection,
  openedOn,
}: YamlEditorState) {
  const cluster = useClusterStore.getState();
  return (
    open &&
    cluster.isConnected &&
    openedOn !== null &&
    !cluster.checkingEntries.includes(openedOn) &&
    openedConnection === currentConnection() &&
    openedOn === cluster.currentContext
  );
}

export function yamlEditorReady(session = editorSession()): boolean {
  const editor = useYamlEditorStore.getState();
  return (
    session === editorSession() &&
    !editor.isLoading &&
    !editor.bindingCheck &&
    onCurrentConnection(editor)
  );
}

const loaded = (content: string) => ({
  originalContent: content,
  editedContent: content,
  isLoading: false,
  pendingManifest: null,
});

export const hasUnsavedYaml = (state: YamlEditorState) =>
  state.editedContent !== (state.appliedContent ?? state.originalContent);

export const useYamlEditorStore = create<YamlEditorState>((set, get) => ({
  // Initial state
  open: false,
  title: "",
  resourceKey: null,
  openedOn: null,
  openedConnection: null,
  approval: Symbol(),
  readOnly: false,
  localDraft: null,
  originalContent: "",
  editedContent: "",
  appliedContent: null,
  isLoading: false,
  isValidating: false,
  isApplying: false,
  showDiff: false,
  validationResult: null,
  applyResult: null,
  ...emptyHistory,

  openEditor: async ({ title, resourceKey, fetchYaml, readOnly = false }) => {
    const previous = get();
    if (previous.open && hasUnsavedYaml(previous)) return;
    const connection = currentConnection();
    const {
      currentContext: openedOn,
      checkingEntries,
      connectedThrough,
    } = useClusterStore.getState();
    const localDraft =
      !readOnly && connectedThrough === "kubectl_proxy" ? "proxy" : null;
    ++listing;
    const mine = ++opening;
    const stillOpen = () => {
      if (mine !== opening) return false;
      if (
        connection === currentConnection() &&
        openedOn === useClusterStore.getState().currentContext
      )
        return true;
      lostOpening();
      return false;
    };
    set({
      open: true,
      title,
      resourceKey,
      openedOn,
      openedConnection: connection,
      approval: Symbol(),
      readOnly,
      localDraft,
      ...emptyHistory,
      bindingCheck:
        !readOnly &&
        !localDraft &&
        openedOn &&
        checkingEntries.includes(openedOn)
          ? { status: "waiting" }
          : null,
      originalContent: "",
      editedContent: "",
      appliedContent: null,
      isLoading: true,
      isValidating: false,
      isApplying: false,
      validationResult: null,
      applyResult: null,
      showDiff: false,
    });

    try {
      let editorId: string | null = null;
      if (openedOn && !readOnly && !localDraft) {
        try {
          editorId = await commands.beginYamlEdit(openedOn);
        } catch (error) {
          if (!stillOpen()) return;
          const code = structuredErrorCode(error);
          if (
            (code !== ERROR_CODES.PERMISSION &&
              code !== ERROR_CODES.NOT_FOUND &&
              code !== ERROR_CODES.AUTH) ||
            get().bindingCheck ||
            !onCurrentConnection(get())
          )
            throw error;
          set({ localDraft: { reason: errorToShow(error) } });
        }
        if (!stillOpen()) return;
        if (editorId !== null) {
          set({ editorId });
          void get().refreshHistory(editorId);
        }
      }
      const content = await fetchYaml(editorId);
      if (!stillOpen()) return;
      if (get().bindingCheck) {
        set({ pendingManifest: content });
        void get().verifyBinding();
      } else set(loaded(content));
    } catch (error) {
      if (!stillOpen()) return;
      get().closeEditor();
      throw error;
    }
  },

  closeEditor: () => {
    opening++;
    listing++;
    restoring++;
    set({
      open: false,
      title: "",
      resourceKey: null,
      openedOn: null,
      openedConnection: null,
      readOnly: false,
      localDraft: null,
      ...emptyHistory,
      originalContent: "",
      editedContent: "",
      appliedContent: null,
      isLoading: false,
      isValidating: false,
      isApplying: false,
      validationResult: null,
      applyResult: null,
      showDiff: false,
    });
  },

  setEditedContent: (content) => {
    restoring++;
    set({
      restoring: false,
      editedContent: content,
      validationResult: null,
      applyResult: null,
    });
  },

  setShowDiff: (show) => {
    set({ showDiff: show });
  },

  setValidationResult: (result) => {
    set({ validationResult: result, applyResult: null });
  },

  setApplyResult: (result, submitted) => {
    set((state) => ({
      validationResult: null,
      applyResult:
        submitted === undefined || state.editedContent === submitted
          ? result
          : null,
      appliedContent:
        result?.verdict === "ok" && submitted !== undefined
          ? submitted
          : state.appliedContent,
    }));
  },

  setIsValidating: (validating) => {
    set({ isValidating: validating });
  },

  setIsApplying: (applying) => {
    set({ isApplying: applying });
    if (!applying && get().bindingCheck?.status === "waiting")
      void get().verifyBinding();
  },

  verifyBinding: async (watch) => {
    const editor = get();
    const { editorId, bindingCheck, isLoading, pendingManifest } = editor;
    if (
      !editorId ||
      (!watch && (!bindingCheck || editor.isApplying)) ||
      bindingCheck?.status === "checking" ||
      (isLoading && pendingManifest === null) ||
      !editor.openedOn ||
      useClusterStore.getState().checkingEntries.includes(editor.openedOn)
    )
      return;
    if (!onCurrentConnection(editor)) return lostBinding();
    // A new gap or opening replaces this token, even when it reuses the same client.
    const checking = { status: "checking" } as const;
    set({ bindingCheck: checking });
    try {
      if (watch)
        await onOrigin(watch, () =>
          commands.verifyYamlEdit(editorId, watch.context)
        );
      else await commands.verifyYamlEdit(editorId, null);
    } catch (error) {
      if (get().bindingCheck !== checking) return;
      if (errorCode(error) === "NOT_CONNECTED" || !onCurrentConnection(get()))
        lostBinding();
      else
        set({ bindingCheck: { status: "failed", reason: errorToShow(error) } });
      return;
    }
    if (get().bindingCheck !== checking) return;
    if (!onCurrentConnection(get())) return lostBinding();
    // The same client can regain or lose access to the cluster UID between reads.
    set({
      bindingCheck: null,
      history: [],
      historyTemporary: false,
      historyLoading: true,
      ...(pendingManifest === null ? {} : loaded(pendingManifest)),
    });
    void get().refreshHistory(editorId);
  },

  refreshHistory: async (editorId) => {
    const { open, resourceKey, editorId: active, bindingCheck } = get();
    if (!open || editorId !== active || !resourceKey || bindingCheck) return;
    const ticket = ++listing;
    set({ historyLoading: true });
    try {
      const result = await commands.getYamlHistory(
        editorId,
        subject(resourceKey)
      );
      if (listing !== ticket) return;
      set({
        history: result.entries,
        historyTemporary: result.temporary,
        historyLoading: false,
        historyError: null,
      });
    } catch (error) {
      if (listing !== ticket) return;
      if (errorCode(error) === "NOT_CONNECTED") {
        lostBinding();
        return;
      }
      set({
        historyLoading: false,
        historyError: errorToShow(error),
        history: [],
        historyTemporary: false,
      });
    }
  },

  restoreFromHistory: async (timestamp, temporary) => {
    const { editorId, resourceKey, editedContent, isApplying, isValidating } =
      get();
    if (
      !editorId ||
      !resourceKey ||
      isApplying ||
      isValidating ||
      !get()
        .getResourceHistory()
        .some(
          (row) => row.timestamp === timestamp && row.temporary === temporary
        )
    )
      return false;
    const session = editorSession();
    const ticket = ++restoring;
    const current = () =>
      restoring === ticket &&
      yamlEditorReady(session) &&
      get().editedContent === editedContent;
    set({ restoring: true });
    try {
      const chunks: string[] = [];
      let offset: number | null = 0;
      while (offset !== null) {
        const part = await commands.readYamlRevision(
          editorId,
          subject(resourceKey),
          timestamp,
          temporary,
          offset
        );
        if (!current()) return false;
        chunks.push(part.content);
        offset = part.next;
      }
      get().setEditedContent(chunks.join(""));
      return true;
    } catch (error) {
      if (!current()) return false;
      if (errorCode(error) === "NOT_CONNECTED") releaseEditor(() => true);
      else {
        toast({
          title: translate(currentLocale(), "action", "historyRevisionUnread"),
          description: errorToShow(error),
        });
        void get().refreshHistory(editorId);
      }
      return false;
    } finally {
      if (restoring === ticket) set({ restoring: false });
    }
  },

  getResourceHistory: () => {
    const state = get();
    return yamlEditorReady() &&
      !state.historyLoading &&
      !state.isApplying &&
      !state.isValidating
      ? state.history
      : [];
  },

  resetToOriginal: () => {
    restoring++;
    const { originalContent } = get();
    set({
      restoring: false,
      editedContent: originalContent,
      validationResult: null,
      applyResult: null,
    });
  },

  formatYaml: async () => {
    const { editedContent } = get();
    const session = editorSession();
    try {
      const { dump, load } = await import("js-yaml");
      if (session !== editorSession() || get().editedContent !== editedContent)
        return false;
      const parsed = load(editedContent);
      const formatted = dump(parsed, {
        indent: 2,
        lineWidth: -1, // No line wrapping
        noRefs: true,
        sortKeys: false,
      });
      restoring++;
      set({
        restoring: false,
        editedContent: formatted,
        validationResult: null,
        applyResult: null,
      });
      return true;
    } catch {
      // A buffer that does not parse is left as it is.
      return false;
    }
  },
}));

function lostOpening() {
  useYamlEditorStore.getState().closeEditor();
  toast({
    title: translate(currentLocale(), "empty", "couldNotReadManifest"),
    description: translate(currentLocale(), "action", "yamlOpeningChanged"),
    variant: "destructive",
  });
}

function lostBinding() {
  if (useYamlEditorStore.getState().isLoading) lostOpening();
  else detachDraft();
}

function releaseEditor(released: Released) {
  const editor = useYamlEditorStore.getState();
  if (!editor.open || !released(editor.openedOn)) return;
  if (editor.isLoading) return lostOpening();
  if (!editor.isApplying && !editor.applyResult && !hasUnsavedYaml(editor)) {
    editor.closeEditor();
    return;
  }
  detachDraft();
}

/** Reopening on the same client can reuse its id but never its opening. */
export function rejectYamlBinding(session: number, editorId: string) {
  const editor = useYamlEditorStore.getState();
  if (editor.open && session === opening && editor.editorId === editorId)
    detachDraft();
}

function detachDraft() {
  listing++;
  restoring++;
  useYamlEditorStore.setState({
    ...emptyHistory,
    approval: Symbol(),
    openedConnection: null,
    isValidating: false,
    validationResult: null,
  });
}

subscribeToRenewals(() => releaseEditor(() => true));
// A bridge gap can hide a renewal even when the file check finds no changes.
useClusterStore.subscribe((now, before) => {
  const namespaceChanged = now.currentNamespace !== before.currentNamespace;
  if (!namespaceChanged && now.checkingEntries === before.checkingEntries)
    return;
  const editor = useYamlEditorStore.getState();
  const { openedOn } = editor;
  if (
    !editor.open ||
    editor.readOnly ||
    editor.localDraft ||
    !openedOn ||
    editor.openedConnection === null
  )
    return;
  if (namespaceChanged && !editor.resourceKey?.namespace)
    useYamlEditorStore.setState({ approval: Symbol(), validationResult: null });
  if (now.checkingEntries === before.checkingEntries) return;
  if (now.checkingEntries.includes(openedOn)) {
    restoring++;
    useYamlEditorStore.setState({
      bindingCheck: { status: "waiting" },
      restoring: false,
    });
  } else if (before.checkingEntries.includes(openedOn))
    void editor.verifyBinding();
});
persistedByName((context) => releaseEditor((name) => name === context));
keptByName(releaseEditor, {
  checking(names) {
    const { open, openedOn, isApplying, isLoading } =
      useYamlEditorStore.getState();
    if (
      !open ||
      isApplying ||
      isLoading ||
      !openedOn ||
      !names.includes(openedOn)
    )
      return;
    // A changed file retires approval, not the buffer a validation or write describes.
    useYamlEditorStore.setState({ approval: Symbol() });
  },
});
