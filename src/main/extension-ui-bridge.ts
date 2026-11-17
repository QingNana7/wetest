import crypto from "node:crypto";
import type { ExtensionUIContext } from "@earendil-works/pi-coding-agent";
import type {
  ExtensionDialogRequest,
  ExtensionDialogResponse,
  ToastNotice,
} from "../shared/ipc-types.js";

export class ExtensionUiBridgeManager {
  private readonly pendingDialogs = new Map<
    string,
    (response: ExtensionDialogResponse) => void
  >();

  constructor(
    private readonly onExtensionDialog: (req: ExtensionDialogRequest) => void,
    private readonly onToast: (toast: ToastNotice) => void
  ) {}

  respond(res: ExtensionDialogResponse): void {
    this.pendingDialogs.get(res.requestId)?.(res);
  }

  createContextForSession(
    getSessionId: () => string,
    onStatusChanged: (key: string, text: string | undefined) => void
  ): ExtensionUIContext {
    const noopUnsub = () => () => {};
    const requestDialog = <T>(
      req: Omit<ExtensionDialogRequest, "requestId" | "sessionId">,
      mapRes: (r: ExtensionDialogResponse) => T,
      signal?: AbortSignal,
      timeout?: number
    ): Promise<T> => {
      const requestId = crypto.randomUUID();
      const sessionId = getSessionId();
      return new Promise<T>((resolve) => {
        let timer: NodeJS.Timeout | undefined;
        const finish = (res: ExtensionDialogResponse) => {
          if (timer) clearTimeout(timer);
          this.pendingDialogs.delete(requestId);
          resolve(mapRes(res));
        };
        this.pendingDialogs.set(requestId, finish);
        if (signal) {
          signal.addEventListener(
            "abort",
            () => finish({ requestId, cancelled: true }),
            { once: true }
          );
        }
        if (timeout && timeout > 0) {
          timer = setTimeout(() => finish({ requestId, cancelled: true }), timeout);
        }
        this.onExtensionDialog({ ...req, requestId, sessionId });
      });
    };

    const dummyTheme = {} as ExtensionUIContext["theme"];

    return {
      select: (title, options, opts) =>
        requestDialog(
          { kind: "select", title, options },
          (r) => (r.cancelled || typeof r.value !== "string" ? undefined : r.value),
          opts?.signal,
          opts?.timeout
        ),
      confirm: (title, message, opts) =>
        requestDialog(
          { kind: "confirm", title, message },
          (r) => (!r.cancelled && Boolean(r.value)),
          opts?.signal,
          opts?.timeout
        ),
      input: (title, placeholder, opts) =>
        requestDialog(
          { kind: "input", title, placeholder },
          (r) => (r.cancelled || typeof r.value !== "string" ? undefined : r.value),
          opts?.signal,
          opts?.timeout
        ),
      notify: (message, type = "info") => {
        this.onToast({ id: crypto.randomUUID(), level: type, message });
      },
      onTerminalInput: noopUnsub,
      setStatus: onStatusChanged,
      setWorkingMessage: () => {},
      setWorkingVisible: () => {},
      setWorkingIndicator: () => {},
      setHiddenThinkingLabel: () => {},
      setWidget: () => {},
      setFooter: () => {},
      setHeader: () => {},
      setTitle: () => {},
      custom: async () => undefined as never,
      pasteToEditor: () => {},
      setEditorText: () => {},
      getEditorText: () => "",
      editor: (title, prefill) =>
        requestDialog(
          { kind: "input", title, placeholder: prefill },
          (r) => (r.cancelled || typeof r.value !== "string" ? undefined : r.value)
        ),
      addAutocompleteProvider: () => {},
      setEditorComponent: () => {},
      getEditorComponent: () => undefined,
      theme: dummyTheme,
      getAllThemes: () => [],
      getTheme: () => undefined,
      setTheme: () => ({ success: true }),
      getToolsExpanded: () => false,
      setToolsExpanded: () => {},
    };
  }
}
