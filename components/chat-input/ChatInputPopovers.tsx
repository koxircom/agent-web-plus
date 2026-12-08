"use client";

import React from "react";
import { FolderIcon, getFileIcon } from "../FileIcons";
import { formatShortRelativeTime } from "@/lib/i18n/format";
import {
  SLASH_SOURCES,
  SLASH_SOURCE_GROUP_LABEL_KEYS,
  paletteShellStyle,
  paletteHeaderStyle,
  paletteCardStyle,
  buildSlashCommandLayout,
  getSlashDescription,
  isDormantSkillCommand,
  offersBuiltinSlashCommandWhileStreaming,
} from "./chat-input-helpers";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function ChatInputPopovers({ ctx }: { ctx: any }) {
  const {
    applyAtCompletion,
    applyAtPluginCompletion,
    applyArgumentCompletion,
    applyHistoryInput,
    applySlashCommand,
    argumentCompletionIndex,
    argumentCompletionItemRefs,
    argumentCompletionMaxHeight,
    argumentCompletionMenuRef,
    argumentCompletions,
    argumentCompletionVisible,
    extensionUiOpen,
    atActiveIndex,
    atItemRefs,
    atMatches,
    atMenuMaxHeight,
    atMenuOpen,
    atMenuRef,
    atPluginActiveIndex,
    atPluginContextIdentity,
    atPluginEnabled,
    atPluginItemRefs,
    atPluginMatch,
    atPluginMatches,
    atPluginMenuOpen,
    atPluginMenuRef,
    atPluginSkillState,
    atQuery,
    cwd,
    executionEngine,
    fileIndex,
    fileIndexLoading,
    filteredSlashCommands,
    fontSize,
    groupedSlashCommands,
    applyHashCompletion,
    hashActiveIndex,
    hashItemRefs,
    hashLoading,
    hashMatches,
    hashMenuMaxHeight,
    hashMenuOpen,
    hashMenuRef,
    hashQuery,
    hashSessions,
    locale,
    setHashActiveIndex,
    historyActiveIndex,
    historyItemRefs,
    historyMenuOpen,
    historyMenuRef,
    inputHistory,
    needsServerSearch,
    serverResultInUse,
    setArgumentCompletionIndex,
    setAtActiveIndex,
    setAtPluginActiveIndex,
    setHistoryActiveIndex,
    setSlashActiveIndex,
    skillDormancy,
    slashActiveIndex,
    slashCommandCountLabel,
    slashCommandsLoading,
    slashItemRefs,
    slashMenuMaxHeight,
    slashMenuOpen,
    slashMenuRef,
    slashQuery,
    t
  } = ctx;
  return (
    <>
          {hashMenuOpen && hashQuery !== null && !extensionUiOpen && (() => {
            const loading = hashLoading && hashSessions === null;
            const matchCountLabel = hashMatches.length === 1 ? t("chat.match") : t("chat.matches", { count: hashMatches.length });
            return (
              <div
                ref={hashMenuRef}
                data-pi-session-picker="true"
                style={{
                  position: "absolute",
                  left: 0,
                  right: 0,
                  bottom: "calc(100% + 8px)",
                  zIndex: 120,
                  background: "var(--ow-menu-bg, var(--bg))",
                  border: "1px solid var(--ow-menu-border, var(--border))",
                  borderRadius: 13,
                  boxShadow: "var(--ow-menu-shadow, 0 -6px 20px rgba(0,0,0,0.18))",
                  overflow: "hidden",
                  boxSizing: "border-box",
                  display: "flex",
                  flexDirection: "column",
                  maxHeight: hashMenuMaxHeight === null
                    ? "min(48vh, 400px)"
                    : `min(48vh, 400px, ${hashMenuMaxHeight}px)`,
                }}
              >
                <div
                  style={{
                    padding: "8px 10px",
                    borderBottom: "1px solid var(--border)",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                    fontSize: 11,
                    color: "var(--text-dim)",
                    flexShrink: 0,
                  }}
                >
                  <span>
                    {loading
                      ? t("chat.loadingSessions")
                      : t("chat.sessions", { label: matchCountLabel })}
                  </span>
                  <span style={{ fontFamily: "var(--font-mono)" }}>{t("chat.tabEnter")}</span>
                </div>
                <div style={{ flex: "1 1 auto", minHeight: 0, overflowY: "auto", padding: 4 }}>
                  {!loading && hashMatches.length === 0 ? (
                    <div style={{ padding: "6px 8px", fontSize: 12, color: "var(--text-dim)" }}>
                      {t("chat.noMatchingSessions")}
                    </div>
                  ) : (
                    hashMatches.map((session: any, index: number) => {
                      const active = index === hashActiveIndex;
                      const title = session.name || session.firstMessage || session.id;
                      const cwdBase = (session.cwd || "").split(/[\\/]/).pop() || session.cwd || "";
                      return (
                        <button
                          key={session.id}
                          ref={(node) => {
                            hashItemRefs.current[index] = node;
                          }}
                          type="button"
                          onMouseDown={(e) => {
                            e.preventDefault();
                            void applyHashCompletion(session);
                          }}
                          onMouseEnter={() => setHashActiveIndex(index)}
                          style={{
                            width: "100%",
                            display: "flex",
                            flexDirection: "column",
                            gap: 2,
                            padding: "6px 8px",
                            border: "none",
                            borderRadius: 6,
                            background: active ? "var(--bg-selected)" : "none",
                            color: "var(--text)",
                            cursor: "pointer",
                            textAlign: "left",
                            fontSize: 12.5,
                          }}
                        >
                          <span style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                            {title}
                          </span>
                          <span style={{
                            minWidth: 0,
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                            fontSize: 11,
                            color: "var(--text-dim)",
                            fontFamily: "var(--font-mono)",
                          }}>
                            {cwdBase} · {formatShortRelativeTime(session.modified, locale)}
                          </span>
                        </button>
                      );
                    })
                  )}
                </div>
              </div>
            );
          })()}
          {historyMenuOpen && inputHistory.length > 0 && (
            <div
              ref={historyMenuRef}
              style={{
                position: "absolute",
                left: 0,
                right: 0,
                bottom: "calc(100% + 8px)",
                zIndex: 120,
                background: "var(--ow-menu-bg, var(--bg))",
                border: "1px solid var(--ow-menu-border, var(--border))",
                borderRadius: 13,
                boxShadow: "var(--ow-menu-shadow, 0 -6px 20px rgba(0,0,0,0.18))",
                overflow: "hidden",
                maxHeight: "min(44vh, 360px)",
              }}
            >
              <div
                title={t("chat.inputHistory")}
                style={{
                  height: 30,
                  padding: "0 10px",
                  borderBottom: "1px solid var(--border)",
                  display: "flex",
                  alignItems: "center",
                  color: "var(--text-dim)",
                }}
              >
                <svg
                  width="14"
                  height="14"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M3 12a9 9 0 1 0 3-6.7" />
                  <path d="M3 4v5h5" />
                  <path d="M12 7v5l3 2" />
                </svg>
              </div>
              <div style={{ maxHeight: "calc(min(44vh, 360px) - 31px)", overflowY: "auto", padding: 4 }}>
                {inputHistory.map((item: any, index: number) => {
                  const active = index === historyActiveIndex;
                  return (
                    <button
                      key={`${index}:${item}`}
                      ref={(node) => {
                        historyItemRefs.current[index] = node;
                      }}
                      type="button"
                      onMouseDown={(e) => {
                        e.preventDefault();
                        applyHistoryInput(item);
                      }}
                      onMouseEnter={() => setHistoryActiveIndex(index)}
                      style={{
                        width: "100%",
                        display: "flex",
                        alignItems: "flex-start",
                        gap: 8,
                        padding: "7px 8px",
                        border: "none",
                        borderRadius: 6,
                        background: active ? "var(--bg-selected)" : "none",
                        color: "var(--text)",
                        cursor: "pointer",
                        textAlign: "left",
                        fontSize: 12.5,
                        lineHeight: 1.45,
                      }}
                    >
                      <span style={{ flexShrink: 0, fontFamily: "var(--font-mono)", fontSize: 11, color: "var(--text-dim)", paddingTop: 1 }}>
                        {index + 1}
                      </span>
                      <span style={{ minWidth: 0, display: "-webkit-box", WebkitBoxOrient: "vertical", WebkitLineClamp: 2, overflow: "hidden", overflowWrap: "anywhere" }}>
                        {item}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
          {argumentCompletionVisible && !extensionUiOpen && (
            <div
              ref={argumentCompletionMenuRef}
              role="listbox"
              aria-label={t("chat.slashCommands", { label: argumentCompletions.length === 1 ? t("chat.match") : t("chat.matches", { count: argumentCompletions.length }) })}
              style={{
                ...paletteShellStyle(argumentCompletionMaxHeight === null ? "min(48vh, 360px)" : `min(48vh, 360px, ${argumentCompletionMaxHeight}px)`),
                zIndex: 121,
              }}
            >
              <div style={paletteHeaderStyle()}>
                <span>{t("chat.slashCommands", { label: argumentCompletions.length === 1 ? t("chat.match") : t("chat.matches", { count: argumentCompletions.length }) })}</span>
                <span style={{ fontFamily: "var(--font-mono)" }}>{t("chat.tabEnter")}</span>
              </div>
              <div style={{ flex: "1 1 auto", minHeight: 0, overflowY: "auto", padding: 8, display: "flex", flexDirection: "column", gap: 6 }}>
                {argumentCompletions.map((item: { value: string; label: string; description?: string }, index: number) => (
                  <button
                    key={`${item.value}:${index}`}
                    ref={(node) => { argumentCompletionItemRefs.current[index] = node; }}
                    type="button"
                    role="option"
                    aria-selected={index === argumentCompletionIndex}
                    onMouseDown={(event) => {
                      event.preventDefault();
                      applyArgumentCompletion(item);
                    }}
                    onMouseEnter={() => setArgumentCompletionIndex(index)}
                    style={paletteCardStyle(index === argumentCompletionIndex)}
                  >
                    <span style={{ fontSize: 13, overflowWrap: "anywhere", wordBreak: "break-word" }}>{item.label}</span>
                    {item.description && (
                      <span style={{ color: "var(--text-dim)", fontSize: 11, lineHeight: 1.35 }}>{item.description}</span>
                    )}
                  </button>
                ))}
              </div>
            </div>
          )}
          {slashMenuOpen && slashQuery !== null && !extensionUiOpen && (
            <div
              ref={slashMenuRef}
              style={{
                position: "absolute",
                left: 0,
                right: 0,
                bottom: "calc(100% + 8px)",
                zIndex: 120,
                background: "var(--ow-menu-bg, var(--bg))",
                border: "1px solid var(--ow-menu-border, var(--border))",
                borderRadius: 13,
                boxShadow: "var(--ow-menu-shadow, 0 -6px 20px rgba(0,0,0,0.18))",
                overflow: "hidden",
                boxSizing: "border-box",
                display: "flex",
                flexDirection: "column",
                maxHeight: slashMenuMaxHeight === null
                  ? "min(72.8vh, 598px)"
                  : `min(72.8vh, 598px, ${slashMenuMaxHeight}px)`,
              }}
            >
              <div
                style={{
                  padding: "8px 10px",
                  borderBottom: "1px solid var(--border)",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 8,
                  fontSize: 11,
                  color: "var(--text-dim)",
                  flexShrink: 0,
                }}
              >
                 <span>{slashCommandsLoading ? t("chat.loadingCommands") : t("chat.slashCommands", { label: slashCommandCountLabel })}</span>
                 <span style={{ fontFamily: "var(--font-mono)" }}>{t("chat.tabEnter")}</span>
              </div>
              <div style={{ flex: "1 1 auto", minHeight: 0, overflowY: "auto", padding: 10 }}>
                {!slashCommandsLoading && filteredSlashCommands.length === 0 ? (
                  <div style={{ padding: "2px 2px 4px", fontSize: 12, color: "var(--text-dim)" }}>
                     {t("chat.noCommands")}
                  </div>
                ) : (
                  groupedSlashCommands.map((group: any) => (
                    <section key={group.source} style={{ marginBottom: 12 }}>
                      <div
                        style={{
                          position: "sticky",
                          top: -10,
                          zIndex: 1,
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: 8,
                          padding: "4px 0 6px",
                          background: "var(--bg)",
                          color: "var(--text-dim)",
                          fontSize: 10,
                          fontWeight: 600,
                          textTransform: "uppercase",
                        }}
                      >
                           <span>{t(SLASH_SOURCE_GROUP_LABEL_KEYS[group.source as keyof typeof SLASH_SOURCE_GROUP_LABEL_KEYS])}</span>
                        <span style={{ fontFamily: "var(--font-mono)", fontWeight: 500 }}>{group.items.length}</span>
                      </div>
                      <div
                        style={{
                          display: "grid",
                          gridTemplateColumns: "repeat(auto-fit, minmax(min(200px, 100%), 1fr))",
                          gap: 8,
                        }}
                      >
                        {group.items.map(({ command, index }: { command: any; index: number }) => {
                          const active = index === slashActiveIndex;
                          const dormant = isDormantSkillCommand(command, skillDormancy);
                          return (
                            <button
                              key={`${command.source}:${command.name}`}
                              ref={(node) => {
                                slashItemRefs.current[index] = node;
                              }}
                              type="button"
                              onMouseDown={(e) => e.preventDefault()}
                              onClick={() => applySlashCommand(command)}
                              onMouseEnter={() => setSlashActiveIndex(index)}
                              style={{
                                width: "100%",
                                minWidth: 0,
                                minHeight: 58,
                                display: "flex",
                                flexDirection: "column",
                                gap: 4,
                                justifyContent: "center",
                                padding: "9px 10px",
                                border: `1px solid ${active ? "var(--accent)" : "var(--border)"}`,
                                borderRadius: 7,
                                background: active ? "var(--bg-selected)" : "var(--bg-panel)",
                                color: "var(--text)",
                                cursor: "pointer",
                                textAlign: "left",
                                boxShadow: active ? "0 0 0 1px color-mix(in srgb, var(--accent) 28%, transparent)" : "none",
                              }}
                            >
                              <span style={{
                                fontSize: 13,
                                fontFamily: "var(--font-mono)",
                                overflowWrap: "anywhere",
                                wordBreak: "break-word",
                                color: dormant ? "var(--text-dim)" : undefined,
                              }}>
                                /{command.name}
                                {dormant && (
                                  <span style={{
                                    marginLeft: 6,
                                    padding: "0 4px",
                                    border: "1px solid var(--border)",
                                    borderRadius: 3,
                                    fontSize: 9,
                                    color: "var(--text-dim)",
                                    whiteSpace: "nowrap",
                                  }}>
                                    {t("chat.dormant")}
                                  </span>
                                )}
                              </span>
                               {command.description && (
                                <span style={{
                                  display: "-webkit-box",
                                  WebkitBoxOrient: "vertical",
                                  WebkitLineClamp: 2,
                                  overflow: "hidden",
                                  fontSize: 11,
                                  lineHeight: 1.35,
                                  color: "var(--text-dim)",
                                }}>
                                   {getSlashDescription(command, t)}
                                </span>
                              )}
                            </button>
                          );
                        })}
                      </div>
                    </section>
                  ))
                )}
              </div>
            </div>
          )}
          {atPluginEnabled && atPluginMenuOpen && atPluginMatch !== null && (() => {
            const skillsLoading = atPluginSkillState?.identity === atPluginContextIdentity && atPluginSkillState.loading;
            return (
              <div
                ref={atPluginMenuRef}
                data-pi-at-mention-plugin-menu="true"
                role="listbox"
                aria-label="@ 插件功能与指令"
                style={{
                  position: "absolute",
                  left: 0,
                  right: 0,
                  bottom: "calc(100% + 8px)",
                  zIndex: 130,
                  background: "var(--ow-menu-bg, var(--bg))",
                  border: "1px solid var(--ow-menu-border, var(--border))",
                  borderRadius: 13,
                  boxShadow: "var(--ow-menu-shadow, 0 -8px 24px rgba(0, 0, 0, 0.22))",
                  overflow: "hidden",
                  boxSizing: "border-box",
                  display: "flex",
                  flexDirection: "column",
                  maxHeight: "min(48vh, 420px)",
                }}
              >
                <div
                  style={{
                    padding: "8px 12px",
                    borderBottom: "1px solid var(--border)",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                    fontSize: 11,
                    color: "var(--text-dim)",
                    flexShrink: 0,
                  }}
                >
                  <span style={{ display: "flex", alignItems: "center", gap: 5 }}>
                    <span>@ 插件功能与指令</span>
                    <span style={{ opacity: 0.6 }}>·</span>
                    <span>{skillsLoading ? "加载会话技能…" : `${atPluginMatches.length} 个匹配项`}</span>
                  </span>
                  <span style={{ fontFamily: "var(--font-mono)", fontSize: 10 }}>Tab / Enter · ↑↓ 选择 · Esc</span>
                </div>
                <div style={{ flex: "1 1 auto", minHeight: 0, overflowY: "auto", padding: 4 }}>
                  {atPluginMatches.length === 0 ? (
                    <div style={{ padding: "16px 12px", fontSize: 12, color: "var(--text-dim)", textAlign: "center" }}>
                      未找到匹配的插件功能或指令
                    </div>
                  ) : (
                    <>
                      {atPluginMatches.map((item: any, index: number) => {
                        const active = index === atPluginActiveIndex;
                        const startsCategory = !atPluginMatch.query
                          && (index === 0 || atPluginMatches[index - 1].categoryLabel !== item.categoryLabel);
                        return (
                          <React.Fragment key={item.id}>
                            {startsCategory && (
                              <div style={{ padding: "6px 8px 3px", fontSize: 10, fontWeight: 600, textTransform: "uppercase", color: "var(--text-dim)", letterSpacing: "0.03em" }}>
                                {item.categoryLabel}
                              </div>
                            )}
                            <button
                              ref={(node) => { atPluginItemRefs.current[index] = node; }}
                              type="button"
                              role="option"
                              aria-selected={active}
                              data-at-mention-id={item.id}
                              onMouseDown={(event) => event.preventDefault()}
                              onClick={() => applyAtPluginCompletion(item)}
                              onMouseEnter={() => setAtPluginActiveIndex(index)}
                              style={{
                                width: "100%",
                                display: "flex",
                                alignItems: "center",
                                justifyContent: "space-between",
                                gap: 8,
                                padding: "7px 10px",
                                border: "none",
                                borderRadius: 8,
                                background: active ? "var(--bg-selected)" : "transparent",
                                color: "var(--text)",
                                cursor: "pointer",
                                textAlign: "left",
                                boxSizing: "border-box",
                              }}
                            >
                              <span style={{ display: "flex", alignItems: "center", gap: 9, minWidth: 0, flex: "1 1 auto" }}>
                                <span aria-hidden="true" style={{ fontSize: 16, flexShrink: 0, lineHeight: 1, display: "inline-flex", alignItems: "center", justifyContent: "center", width: 22, height: 22, borderRadius: 6, background: "var(--bg-panel)", border: "1px solid var(--border)" }}>
                                  {item.icon}
                                </span>
                                <span style={{ minWidth: 0, flex: "1 1 auto" }}>
                                  <span style={{ display: "flex", alignItems: "center", lineHeight: 1.2 }}>
                                    <span style={{ fontSize: 13, fontWeight: 600, fontFamily: "var(--font-mono)", color: "var(--text)" }}>{item.title}</span>
                                    <span style={{ display: "inline-block", fontSize: 9.5, padding: "1px 5px", borderRadius: 4, background: "color-mix(in srgb, var(--accent) 15%, transparent)", color: "var(--accent)", fontWeight: 500, marginLeft: 6, verticalAlign: "middle" }}>{item.badge}</span>
                                  </span>
                                  <span style={{ display: "block", fontSize: 11, color: "var(--text-dim)", marginTop: 3, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                                    {item.subtitle}
                                  </span>
                                </span>
                              </span>
                              <span style={{ flexShrink: 1, maxWidth: "35%", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontFamily: "var(--font-mono)", fontSize: 11, color: "var(--text-dim)", background: "var(--bg-panel)", padding: "2px 6px", borderRadius: 4, border: "1px solid var(--border)" }}>
                                {item.insertText.trim()}
                              </span>
                            </button>
                          </React.Fragment>
                        );
                      })}
                    </>
                  )}
                </div>
              </div>
            );
          })()}
          {!atPluginEnabled && atMenuOpen && atQuery !== null && (() => {
            const indexLoading = fileIndexLoading && (!fileIndex || fileIndex.cwd !== cwd || fileIndex.executionEngine !== executionEngine);
             const matchCountLabel = atMatches.length === 1 ? t("chat.match") : t("chat.matches", { count: atMatches.length });
            // With a truncated index, local results are provisional — the
            // debounced server search over the full listing replaces them.
            const truncatedHint = fileIndex?.truncated && !serverResultInUse
               ? (atQuery.query ? t("chat.searchingAll") : t("chat.indexTruncated"))
              : "";
            return (
              <div
                ref={atMenuRef}
                style={{
                  position: "absolute",
                  left: 0,
                  right: 0,
                  bottom: "calc(100% + 8px)",
                  zIndex: 120,
                  background: "var(--ow-menu-bg, var(--bg))",
                  border: "1px solid var(--ow-menu-border, var(--border))",
                  borderRadius: 13,
                  boxShadow: "var(--ow-menu-shadow, 0 -6px 20px rgba(0,0,0,0.18))",
                  overflow: "hidden",
                  boxSizing: "border-box",
                  display: "flex",
                  flexDirection: "column",
                  maxHeight: atMenuMaxHeight === null
                    ? "min(48vh, 400px)"
                    : `min(48vh, 400px, ${atMenuMaxHeight}px)`,
                }}
              >
                <div
                  style={{
                    padding: "8px 10px",
                    borderBottom: "1px solid var(--border)",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                    fontSize: 11,
                    color: "var(--text-dim)",
                    flexShrink: 0,
                  }}
                >
                  <span>
                    {indexLoading
                       ? t("chat.loadingFiles")
                       : t("chat.files", { label: matchCountLabel, hint: truncatedHint })}
                  </span>
                   <span style={{ fontFamily: "var(--font-mono)" }}>{t("chat.tabEnter")}</span>
                </div>
                <div style={{ flex: "1 1 auto", minHeight: 0, overflowY: "auto", padding: 4 }}>
                  {!indexLoading && atMatches.length === 0 ? (
                    <div style={{ padding: "6px 8px", fontSize: 12, color: "var(--text-dim)" }}>
                       {needsServerSearch && !serverResultInUse ? t("chat.searching") : t("chat.noMatchingFiles")}
                    </div>
                  ) : (
                    atMatches.map((entry: any, index: number) => {
                      const active = index === atActiveIndex;
                      const name = entry.path.split("/").pop() ?? entry.path;
                      const dirPrefix = entry.path.slice(0, entry.path.length - name.length);
                      return (
                        <button
                          key={`${entry.isDir ? "d" : "f"}:${entry.path}`}
                          ref={(node) => {
                            atItemRefs.current[index] = node;
                          }}
                          type="button"
                          onMouseDown={(e) => {
                            e.preventDefault();
                            applyAtCompletion(entry);
                          }}
                          onMouseEnter={() => setAtActiveIndex(index)}
                          style={{
                            width: "100%",
                            display: "flex",
                            alignItems: "center",
                            gap: 8,
                            padding: "6px 8px",
                            border: "none",
                            borderRadius: 6,
                            background: active ? "var(--bg-selected)" : "none",
                            color: "var(--text)",
                            cursor: "pointer",
                            textAlign: "left",
                            fontSize: 12.5,
                            fontFamily: "var(--font-mono)",
                          }}
                        >
                          <span style={{ flexShrink: 0, display: "flex", alignItems: "center" }}>
                            {entry.isDir ? <FolderIcon size={14} /> : getFileIcon(name, 14)}
                          </span>
                          <span style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                            {dirPrefix && <span style={{ color: "var(--text-dim)" }}>{dirPrefix}</span>}
                            {name}
                            {entry.isDir && <span style={{ color: "var(--text-dim)" }}>/</span>}
                          </span>
                        </button>
                      );
                    })
                  )}
                </div>
              </div>
            );
          })()}
    </>
  );
}
