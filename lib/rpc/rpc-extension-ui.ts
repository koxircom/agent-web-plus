import { randomUUID } from "crypto";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import type { ExtensionUiContextLike } from "../pi-types";
import type { ExtensionUiRequest, ExtensionUiResponse, ExtensionWidgetItem } from "../types";
import { findAskUserQuestion } from "../ask-user";
import { createHeadlessCustomUiTui, DEFAULT_CUSTOM_UI_COLUMNS } from "../custom-ui-terminal";
import { notifyAskUserInteractive } from "../feishu-webhook-notifier";
import {
  EXTENSION_MODE,
  PLAIN_TEXT_THEME,
  CUSTOM_UI_KEYBINDINGS,
  type AgentEvent,
  type ActiveExtensionWidget,
  type ActiveCustomUi,
  type ExtensionWidgetComponent,
  type CustomUiComponent,
  type ExtensionUiRequestBody,
  type ExtensionWidgetFactory,
  type ExtensionCommandContextActionsLike,
} from "./rpc-types";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type RpcExtensionUiHost = any;

export function createRpcExtensionUi(host: RpcExtensionUiHost) {
  const notifiedAskUserIds = new Set<string>();
  const actions = {
    resolveExtensionUiResponse(response: ExtensionUiResponse): void {
      const pending = host.pendingUiResponses.get(response.id);
      if (!pending) return;
      pending.resolve(response);
    },
  
    getExtensionStatuses(): Array<{ key: string; text: string }> {
      return Array.from(host.extensionStatuses, ([key, text]) => ({ key, text }));
    },
  
    getExtensionWidgets(): ExtensionWidgetItem[] {
      return Array.from(host.extensionWidgets.values());
    },
  
    nextExtensionWidgetGeneration(key: string): number {
      const generation = (host.extensionWidgetGenerations.get(key) ?? 0) + 1;
      host.extensionWidgetGenerations.set(key, generation);
      return generation;
    },
  
    disposeExtensionWidgetComponent(component: unknown): void {
      if (!component || (typeof component !== "object" && typeof component !== "function")) return;
      const dispose = (component as { dispose?: unknown }).dispose;
      if (typeof dispose !== "function") return;
      try {
        dispose.call(component);
      } catch {
        // Ignore dispose errors from extension widgets.
      }
    },
  
    emitExtensionWidgetClear(key: string): void {
      host.emit({
        type: "extension_ui_request",
        id: randomUUID(),
        method: "setWidget",
        widgetKey: key,
        widgetLines: undefined,
        widgetPlacement: undefined,
      } as ExtensionUiRequest as AgentEvent);
    },
  
    clearExtensionWidget(key: string, emitClear = true): number {
      const generation = actions.nextExtensionWidgetGeneration(key);
  
      const active = host.activeExtensionWidgets.get(key);
      host.activeExtensionWidgets.delete(key);
      host.extensionWidgets.delete(key);
      if (active) actions.disposeExtensionWidgetComponent(active.component);
      if (host.extensionWidgetGenerations.get(key) !== generation) return generation;
      if (emitClear) actions.emitExtensionWidgetClear(key);
      return generation;
    },
  
    clearExtensionWidgets(emitClear: boolean): void {
      const keys = new Set([
        ...host.extensionWidgets.keys(),
        ...host.activeExtensionWidgets.keys(),
      ]);
      for (const key of keys) actions.clearExtensionWidget(key, emitClear);
    },
  
    resetExtensionWidgetsForReload(): void {
      host.extensionWidgetsResetting = true;
      try {
        const factoryKeys = [...host.activeExtensionWidgets.keys()];
        for (const key of factoryKeys) actions.clearExtensionWidget(key);
        // Keep the existing array-widget reload behavior: snapshots are reset and
        // the next extension session_start repopulates them.
        host.extensionWidgets.clear();
      } finally {
        host.extensionWidgetsResetting = false;
      }
    },
  
    emitExtensionWidgetError(key: string, error: unknown): void {
      host.emit({
        type: "extension_error",
        extensionPath: `extension-widget:${key}`,
        event: "setWidget",
        error: error instanceof Error ? error.message : String(error),
      });
    },
  
    failExtensionWidget(
      key: string,
      generation: number,
      error: unknown,
      clearEmitted: boolean,
      component?: unknown,
    ): void {
      if (host.extensionWidgetGenerations.get(key) !== generation) {
        actions.disposeExtensionWidgetComponent(component);
        return;
      }
  
      const active = host.activeExtensionWidgets.get(key);
      let shouldEmitClear = !clearEmitted;
      if (active?.generation === generation) {
        shouldEmitClear = active.rendered || !active.clearEmitted;
        host.activeExtensionWidgets.delete(key);
        actions.disposeExtensionWidgetComponent(active.component);
      } else {
        actions.disposeExtensionWidgetComponent(component);
      }
      if (host.extensionWidgetGenerations.get(key) !== generation) {
        actions.emitExtensionWidgetError(key, error);
        return;
      }
      host.extensionWidgets.delete(key);
      if (shouldEmitClear) actions.emitExtensionWidgetClear(key);
      actions.emitExtensionWidgetError(key, error);
    },
  
    renderExtensionWidget(active: ActiveExtensionWidget): void {
      if (
        host.activeExtensionWidgets.get(active.key) !== active
        || host.extensionWidgetGenerations.get(active.key) !== active.generation
      ) return;
  
      let lines: unknown;
      try {
        lines = active.component.render(DEFAULT_CUSTOM_UI_COLUMNS);
      } catch (error) {
        actions.failExtensionWidget(active.key, active.generation, error, active.clearEmitted);
        return;
      }
      if (!Array.isArray(lines) || !lines.every((line) => typeof line === "string")) {
        actions.failExtensionWidget(
          active.key,
          active.generation,
          new Error("Extension widget render must return string[]"),
          active.clearEmitted,
        );
        return;
      }
      if (
        host.activeExtensionWidgets.get(active.key) !== active
        || host.extensionWidgetGenerations.get(active.key) !== active.generation
      ) return;
  
      const widgetLines = lines as string[];
      host.extensionWidgets.set(active.key, {
        key: active.key,
        lines: widgetLines,
        placement: active.placement,
      });
      active.rendered = true;
      host.emit({
        type: "extension_ui_request",
        id: randomUUID(),
        method: "setWidget",
        widgetKey: active.key,
        widgetLines,
        widgetPlacement: active.placement,
      } as ExtensionUiRequest as AgentEvent);
    },
  
    setExtensionWidgetFactory(
      key: string,
      factory: ExtensionWidgetFactory,
      options?: { placement?: "aboveEditor" | "belowEditor" },
    ): void {
      const hadPrevious = host.extensionWidgets.has(key) || host.activeExtensionWidgets.has(key);
      const generation = actions.clearExtensionWidget(key, hadPrevious);
      if (host.extensionWidgetGenerations.get(key) !== generation) return;
      const tui = createHeadlessCustomUiTui(() => {
        const active = host.activeExtensionWidgets.get(key);
        if (active?.generation === generation) actions.renderExtensionWidget(active);
      }, DEFAULT_CUSTOM_UI_COLUMNS);
  
      let component: unknown;
      try {
        component = factory(tui, PLAIN_TEXT_THEME);
      } catch (error) {
        actions.failExtensionWidget(key, generation, error, hadPrevious);
        return;
      }
      if (host.extensionWidgetGenerations.get(key) !== generation) {
        actions.disposeExtensionWidgetComponent(component);
        return;
      }
      if (
        !component
        || (typeof component !== "object" && typeof component !== "function")
        || typeof (component as { render?: unknown }).render !== "function"
      ) {
        actions.failExtensionWidget(
          key,
          generation,
          new Error("Extension widget factory must return a component with render(width)"),
          hadPrevious,
          component,
        );
        return;
      }
  
      const active: ActiveExtensionWidget = {
        key,
        component: component as ExtensionWidgetComponent,
        placement: options?.placement ?? "aboveEditor",
        generation,
        clearEmitted: hadPrevious,
        rendered: false,
      };
      host.activeExtensionWidgets.set(key, active);
      actions.renderExtensionWidget(active);
    },
  
    getCustomUiWidth(options: unknown): number {
      if (!options || typeof options !== "object") return DEFAULT_CUSTOM_UI_COLUMNS;
      const overlayOptions = (options as { overlayOptions?: unknown }).overlayOptions;
      const resolved = typeof overlayOptions === "function" ? overlayOptions() : overlayOptions;
      if (!resolved || typeof resolved !== "object") return DEFAULT_CUSTOM_UI_COLUMNS;
      const width = (resolved as { width?: unknown }).width;
      return typeof width === "number" && Number.isFinite(width)
        ? Math.max(40, Math.min(140, Math.round(width)))
        : 92;
    },
  
    emitCustomUiRender(id: string, custom: ActiveCustomUi): void {
      if (custom.inputBatch) return;
      let lines: string[];
      try {
        lines = custom.component.render(custom.width);
      } catch (error) {
        lines = [`Extension custom UI render failed: ${error instanceof Error ? error.message : String(error)}`];
      }
      if (!custom.askUser) custom.askUser = findAskUserQuestion(lines, host.inner.agent.state?.messages,
        ["1", "true", "yes", "on"].includes(String(process.env.PI_ASK_USER_ALLOW_COMMENT).toLowerCase()));
      // A claimed request still renders: its lines are the page's fallback when the card fails.
      const claimedBy = host.claimedCustomUis?.get(id);
      const event = {
        type: "extension_ui_request",
        id,
        method: "custom",
        lines,
        ...(custom.askUser ? { askUser: custom.askUser } : {}),
        ...(claimedBy ? { webCard: { toolCallId: claimedBy } } : {}),
      } as ExtensionUiRequest as AgentEvent;
      host.pendingUiRequests.set(id, event);
      host.emit(event);
      if (custom.askUser && host.sessionId && !notifiedAskUserIds.has(id)) {
        notifiedAskUserIds.add(id);
        try {
          notifyAskUserInteractive({
            sessionId: host.sessionId,
            requestId: id,
            question: custom.askUser.question,
            method: "custom",
            options: custom.askUser.options.map((opt) => opt.title),
          });
        } catch {
          // Never allow optional Feishu notifications to disrupt extension UI delivery.
        }
      }
    },
  
    closeCustomUi(id: string, value: unknown): void {
      const custom = host.activeCustomUis.get(id);
      if (!custom || custom.settled) return;
      custom.settled = true;
      host.activeCustomUis.delete(id);
      host.pendingUiRequests.delete(id);
      host.claimedCustomUis?.delete(id);
      try {
        custom.component.dispose?.();
      } catch {
        // Ignore dispose errors from extension UI components.
      }
      host.emit({
        type: "extension_ui_request",
        id,
        method: "custom",
        lines: [],
        closed: true,
      } as ExtensionUiRequest as AgentEvent);
      custom.resolve(value);
    },
  
    handleExtensionUiInput(id: string, data: string, render = true): void {
      const custom = host.activeCustomUis.get(id);
      if (!custom || typeof data !== "string") return;
      try {
        custom.component.handleInput?.(data);
        if (render && host.activeCustomUis.has(id)) actions.emitCustomUiRender(id, custom);
      } catch (error) {
        actions.closeCustomUi(id, undefined);
        host.emit({
          type: "extension_error",
          extensionPath: `custom-ui:${id}`,
          event: "custom_ui_input",
          error: error instanceof Error ? error.message : String(error),
        });
      }
    },
  
    requestExtensionCustomUi<T>(
      factory: unknown,
      options?: unknown,
    ): Promise<T> {
      if (typeof factory !== "function") return Promise.resolve(undefined as T);
  
      const stopSignal = host.extensionUiAbortController.signal;
      if (stopSignal.aborted) return Promise.reject(stopSignal.reason);
  
      const id = randomUUID();
      const width = actions.getCustomUiWidth(options);
  
      return new Promise<T>((resolve, reject) => {
        let completed = false;
        const tui = createHeadlessCustomUiTui(
          () => {
            const custom = host.activeCustomUis.get(id);
            if (custom) actions.emitCustomUiRender(id, custom);
          },
          width,
        );
        const finish = (value: T) => {
          if (completed) return;
          completed = true;
          host.claimedCustomUis?.delete(id);
          stopSignal.removeEventListener("abort", onStop);
          if (stopSignal.aborted) reject(stopSignal.reason);
          else resolve(value);
        };
        const done = (value: T) => {
          if (host.activeCustomUis.has(id)) {
            actions.closeCustomUi(id, value);
          } else {
            finish(value);
          }
        };
        const onStop = () => done(undefined as T);
        stopSignal.addEventListener("abort", onStop, { once: true });
  
        Promise.resolve()
          .then(() => {
            if (completed) return undefined;
            // A web card's claim is emitted from the factory's synchronous part (ADR 0008).
            host.claimingCustomUiId = id;
            try {
              return factory(tui, PLAIN_TEXT_THEME, CUSTOM_UI_KEYBINDINGS, done);
            } finally {
              host.claimingCustomUiId = null;
            }
          })
          .then((component) => {
            if (completed) {
              try {
                (component as CustomUiComponent | undefined)?.dispose?.();
              } catch {
                // Ignore dispose errors from a component completed before mounting.
              }
              return;
            }
            if (!component || typeof component !== "object" || typeof (component as CustomUiComponent).render !== "function") {
              finish(undefined as T);
              return;
            }
            const custom: ActiveCustomUi = {
              component: component as CustomUiComponent,
              width,
              resolve: (value) => finish(value as T),
              settled: false,
            };
            host.activeCustomUis.set(id, custom);
            actions.emitCustomUiRender(id, custom);
          })
          .catch((error) => {
            if (completed) return;
            host.emit({
              type: "extension_error",
              extensionPath: `custom-ui:${id}`,
              event: "custom_ui",
              error: error instanceof Error ? error.message : String(error),
            });
            finish(undefined as T);
          });
      });
    },
  
    requestExtensionUi<T>(
      request: ExtensionUiRequestBody,
      defaultValue: T,
      parseResponse: (response: ExtensionUiResponse) => T,
      timeout?: number,
      signal?: AbortSignal,
    ): Promise<T> {
      if (signal?.aborted) return Promise.resolve(defaultValue);
      const stopSignal = host.extensionUiAbortController.signal;
      if (stopSignal.aborted) return Promise.reject(stopSignal.reason);
      const abortSignal = signal ? AbortSignal.any([signal, stopSignal]) : stopSignal;
  
      const id = randomUUID();
      const fullRequest = {
        type: "extension_ui_request",
        id,
        ...request,
        ...(timeout ? { timeout, expiresAt: Date.now() + timeout } : {}),
      };
  
      return new Promise((resolve, reject) => {
        let settled = false;
        let timeoutId: ReturnType<typeof setTimeout> | undefined;
        const cleanup = () => {
          if (timeoutId) clearTimeout(timeoutId);
          abortSignal.removeEventListener("abort", onAbort);
          host.pendingUiRequests.delete(id);
          host.pendingUiResponses.delete(id);
          host.emit({ type: "extension_ui_closed", id });
        };
        const settle = (value: T) => {
          if (settled) return;
          settled = true;
          cleanup();
          if (stopSignal.aborted) reject(stopSignal.reason);
          else resolve(value);
        };
        const onAbort = () => settle(defaultValue);
  
        if (timeout) timeoutId = setTimeout(() => settle(defaultValue), timeout);
        abortSignal.addEventListener("abort", onAbort, { once: true });
  
        host.pendingUiRequests.set(id, fullRequest as AgentEvent);
        host.pendingUiResponses.set(id, {
          resolve: (response: ExtensionUiResponse) => settle(parseResponse(response)),
          cancel: () => settle(defaultValue),
        });
        host.emit(fullRequest as AgentEvent);
        if (
          host.sessionId &&
          !notifiedAskUserIds.has(id) &&
          (request.method === "confirm" || request.method === "select" || request.method === "input")
        ) {
          notifiedAskUserIds.add(id);
          try {
            const titleText = "title" in request && typeof request.title === "string" ? request.title : "";
            const messageText = "message" in request && typeof request.message === "string" ? request.message : "";
            const optionsList =
              request.method === "confirm"
                ? ["确认", "取消"]
                : "options" in request && Array.isArray(request.options)
                  ? request.options.filter((opt): opt is string => typeof opt === "string")
                  : [];
            notifyAskUserInteractive({
              sessionId: host.sessionId,
              requestId: id,
              question: [titleText, messageText].filter(Boolean).join(" — ") || "Pi Agent 需要你的确认",
              method: request.method,
              options: optionsList,
            });
          } catch {
            // Ignore notification errors cleanly.
          }
        }
      });
    },
  
    createExtensionUiContext(): ExtensionUiContextLike {
      return {
        select: (title, options, opts) => actions.requestExtensionUi(
          { method: "select", title, options, ...(opts?.timeout ? { timeout: opts.timeout } : {}) },
          undefined,
          (response) => "value" in response ? response.value : undefined,
          opts?.timeout,
          opts?.signal,
        ),
        confirm: (title, message, opts) => actions.requestExtensionUi(
          { method: "confirm", title, message, ...(opts?.timeout ? { timeout: opts.timeout } : {}) },
          false,
          (response) => "confirmed" in response ? response.confirmed : false,
          opts?.timeout,
          opts?.signal,
        ),
        input: (title, placeholder, opts) => actions.requestExtensionUi(
          { method: "input", title, ...(placeholder !== undefined ? { placeholder } : {}), ...(opts?.timeout ? { timeout: opts.timeout } : {}) },
          undefined,
          (response) => "value" in response ? response.value : undefined,
          opts?.timeout,
          opts?.signal,
        ),
        editor: (title, prefill, opts) => actions.requestExtensionUi(
          { method: "editor", title, ...(prefill !== undefined ? { prefill } : {}), ...(opts?.timeout ? { timeout: opts.timeout } : {}) },
          undefined,
          (response) => "value" in response ? response.value : undefined,
          opts?.timeout,
          opts?.signal,
        ),
        notify: (message, type) => {
          // Routine Pi-Droid startup metadata belongs in its status, not a toast.
          // Match only the known info banner; warnings and errors still reach users.
          if (type === "info" && /^Pi-Droid ready — \d+ tools registered, (?:no app adaptors|\d+ app adaptor\(s\): [^\r\n]+)$/.test(message)) return;
          // Compatibility for older Pi Mail producers: optional discovery only.
          if (type === "warning" && message === "Pi Mail presence could not start; peer discovery may be unavailable.") {
            console.warn("[agent-web] optional mail discovery unavailable:", message);
            return;
          }
          host.emit({
            type: "extension_ui_request",
            id: randomUUID(),
            method: "notify",
            message,
            notifyType: type,
          } as ExtensionUiRequest as AgentEvent);
        },
        onTerminalInput: () => () => {},
        setStatus: (key, text) => {
          if (text === undefined) host.extensionStatuses.delete(key);
          else host.extensionStatuses.set(key, text);
          host.emit({
            type: "extension_ui_request",
            id: randomUUID(),
            method: "setStatus",
            statusKey: key,
            statusText: text,
          } as ExtensionUiRequest as AgentEvent);
        },
        setWorkingMessage: () => {},
        setWorkingVisible: () => {},
        setWorkingIndicator: () => {},
        setHiddenThinkingLabel: () => {},
        setWidget: (key, content, options) => {
          if (!host._alive || host.extensionWidgetsResetting) return;
          if (typeof content === "function") {
            actions.setExtensionWidgetFactory(
              key,
              content as unknown as ExtensionWidgetFactory,
              options,
            );
            return;
          }
          if (content !== undefined && !Array.isArray(content)) return;
          if (content === undefined) {
            actions.clearExtensionWidget(key);
            return;
          }
          const generation = host.activeExtensionWidgets.has(key)
            ? actions.clearExtensionWidget(key)
            : actions.nextExtensionWidgetGeneration(key);
          if (host.extensionWidgetGenerations.get(key) !== generation) return;
          host.extensionWidgets.set(key, {
            key,
            lines: content,
            placement: options?.placement ?? "aboveEditor",
          });
          host.emit({
            type: "extension_ui_request",
            id: randomUUID(),
            method: "setWidget",
            widgetKey: key,
            widgetLines: content,
            widgetPlacement: options?.placement,
          } as ExtensionUiRequest as AgentEvent);
        },
        setFooter: () => {},
        setHeader: () => {},
        setTitle: (title) => {
          host.emit({
            type: "extension_ui_request",
            id: randomUUID(),
            method: "setTitle",
            title,
          } as ExtensionUiRequest as AgentEvent);
        },
        custom: <T = unknown>(factory: unknown, options?: unknown) => actions.requestExtensionCustomUi<T>(factory, options),
        pasteToEditor: (text) => {
          host.emit({
            type: "extension_ui_request",
            id: randomUUID(),
            method: "set_editor_text",
            text,
          } as ExtensionUiRequest as AgentEvent);
        },
        setEditorText: (text) => {
          host.emit({
            type: "extension_ui_request",
            id: randomUUID(),
            method: "set_editor_text",
            text,
          } as ExtensionUiRequest as AgentEvent);
        },
        getEditorText: () => "",
        addAutocompleteProvider: () => {},
        setEditorComponent: () => {},
        getEditorComponent: () => undefined,
        get theme() { return PLAIN_TEXT_THEME; },
        getAllThemes: () => [],
        getTheme: () => undefined,
        setTheme: () => ({ success: false, error: "Theme switching is not supported in Agent Web Plus extension UI yet" }),
        getToolsExpanded: () => false,
        setToolsExpanded: () => {},
      };
    },
  
    createExtensionCommandContextActions(): ExtensionCommandContextActionsLike {
      return {
        waitForIdle: async () => {
          const agent = host.inner.agent as { waitForIdle?: () => Promise<void> };
          await agent.waitForIdle?.();
        },
        newSession: async () => ({ cancelled: true }),
        fork: async () => ({ cancelled: true }),
        navigateTree: (targetId, options) =>
          host.navigateTreeKeepingToolSelection(targetId, { summarize: options?.summarize }),
        switchSession: async () => ({ cancelled: true }),
        reload: async () => {
          host.extensionStatuses.clear();
          actions.resetExtensionWidgetsForReload();
          host.syncProjectTrust();
          await host.inner.reload({
            beforeSessionStart: () => {
              host.inner.extensionRunner.setUIContext?.(actions.createExtensionUiContext(), EXTENSION_MODE);
            },
          });
          host.rememberCwdWebCards?.();
        },
      };
    },
  };
  return actions;
}
