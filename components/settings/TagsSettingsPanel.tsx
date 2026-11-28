"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  SESSION_TAG_PALETTE,
  SESSION_TAGS_CHANGE_EVENT,
  SESSION_TAGS_STORAGE_KEY,
  SESSION_TAG_MAPPING_STORAGE_KEY,
  countSessionTagUsage,
  createSessionTag,
  deleteSessionTag,
  getRecommendedTagColor,
  readSessionTagMappings,
  readSessionTags,
  updateSessionTag,
  type SessionTagDefinition,
  type SessionTagMappings,
} from "@/lib/session-tags";
import { ConfigButton } from "../SettingsUi";

function TagColorSwatchStyle(color: string) {
  return {
    backgroundColor: `color-mix(in srgb, ${color} 15%, transparent)`,
    borderColor: `color-mix(in srgb, ${color} 42%, var(--border))`,
  };
}

export function TagsSettingsPanel() {
  const [tags, setTags] = useState<SessionTagDefinition[]>(() => readSessionTags());
  const [mappings, setMappings] = useState<SessionTagMappings>(() => readSessionTagMappings());
  const [newName, setNewName] = useState("");
  const [selectedColor, setSelectedColor] = useState<string>(() => getRecommendedTagColor().color);
  const [notice, setNotice] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingName, setEditingName] = useState("");
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [pickerState, setPickerState] = useState<{ tagId: string; left: number; top: number } | null>(null);

  const pickerRef = useRef<HTMLDivElement>(null);
  const nameInputRef = useRef<HTMLInputElement>(null);

  const refresh = useCallback(() => {
    setTags(readSessionTags());
    setMappings(readSessionTagMappings());
  }, []);

  useEffect(() => {
    refresh();
    const onTagChange = () => refresh();
    const onStorage = (event: StorageEvent) => {
      if (
        event.key === null ||
        event.key === SESSION_TAGS_STORAGE_KEY ||
        event.key === SESSION_TAG_MAPPING_STORAGE_KEY
      ) {
        refresh();
      }
    };
    window.addEventListener(SESSION_TAGS_CHANGE_EVENT, onTagChange);
    window.addEventListener("pi:session-tag-filter-change", onTagChange);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener(SESSION_TAGS_CHANGE_EVENT, onTagChange);
      window.removeEventListener("pi:session-tag-filter-change", onTagChange);
      window.removeEventListener("storage", onStorage);
    };
  }, [refresh]);

  useEffect(() => {
    if (!confirmDeleteId) return;
    const timer = window.setTimeout(() => setConfirmDeleteId(null), 3500);
    return () => window.clearTimeout(timer);
  }, [confirmDeleteId]);

  useEffect(() => {
    if (!pickerState) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null;
      if (pickerRef.current?.contains(target)) return;
      if (target?.closest("[data-tag-color-trigger]")) return;
      setPickerState(null);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        setPickerState(null);
      }
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [pickerState]);

  const handleAdd = () => {
    const trimmed = newName.trim();
    if (!trimmed) {
      setNotice({ kind: "error", text: "标签名称不能为空。" });
      nameInputRef.current?.focus();
      return;
    }
    if (tags.some((t) => t.name.toLowerCase() === trimmed.toLowerCase())) {
      setNotice({ kind: "error", text: "已存在同名标签。" });
      nameInputRef.current?.focus();
      return;
    }
    const created = createSessionTag(trimmed, selectedColor);
    if (created) {
      const nextTags = readSessionTags();
      setTags(nextTags);
      setNewName("");
      setSelectedColor(getRecommendedTagColor(nextTags).color);
      setNotice({ kind: "ok", text: `已创建标签「${created.name}」` });
    }
  };

  const handlePickRandomColor = () => {
    const pool = SESSION_TAG_PALETTE.filter((item) => item.color.toLowerCase() !== selectedColor.toLowerCase());
    const rec = getRecommendedTagColor(tags);
    const chosen =
      rec.color.toLowerCase() !== selectedColor.toLowerCase()
        ? rec
        : (pool[Math.floor(Math.random() * pool.length)] ?? SESSION_TAG_PALETTE[0]);
    setSelectedColor(chosen.color);
  };

  const saveRename = (tag: SessionTagDefinition) => {
    const trimmed = editingName.trim();
    if (!trimmed) {
      setNotice({ kind: "error", text: "标签名称不能为空。" });
      return;
    }
    if (trimmed !== tag.name && tags.some((t) => t.id !== tag.id && t.name.toLowerCase() === trimmed.toLowerCase())) {
      setNotice({ kind: "error", text: "已存在同名标签。" });
      return;
    }
    updateSessionTag(tag.id, { name: trimmed });
    setEditingId(null);
    refresh();
    setNotice({ kind: "ok", text: `已重命名标签为「${trimmed}」` });
  };

  const handleDeleteClick = (tag: SessionTagDefinition) => {
    if (confirmDeleteId !== tag.id) {
      setConfirmDeleteId(tag.id);
      return;
    }
    deleteSessionTag(tag.id);
    setConfirmDeleteId(null);
    refresh();
    setNotice({ kind: "ok", text: `已删除标签「${tag.name}」及其会话关联` });
  };

  const openColorPicker = (tagId: string, anchor: HTMLButtonElement) => {
    if (pickerState?.tagId === tagId) {
      setPickerState(null);
      return;
    }
    const rect = anchor.getBoundingClientRect();
    const popupWidth = 176;
    const popupHeight = 76;
    const maxLeft = Math.max(8, window.innerWidth - popupWidth - 12);
    const left = Math.min(Math.max(8, rect.left), maxLeft);
    const preferTop = rect.bottom + 6 + popupHeight <= window.innerHeight - 8 ? rect.bottom + 6 : Math.max(8, rect.top - popupHeight - 6);
    setPickerState({ tagId, left, top: preferTop });
  };

  return (
    <section className="settings-general settings-tags-page" aria-label="会话标签">
      <div className="settings-tags-header">
        <div className="settings-tags-title-row">
          <h2 className="settings-general-title">会话标签</h2>
          <span className="settings-pill-badge">{tags.length} 个标签</span>
        </div>
        <p className="settings-row-description">
          为对话添加自定义标签并配置独立颜色，便于在侧边栏按标签快速筛选、分组归类。
        </p>
      </div>

      <section className="settings-card settings-tags-create-card" aria-label="新增自定义标签">
        <div className="settings-card-header">
          <h3 className="settings-card-title">新增自定义标签</h3>
        </div>
        <div className="settings-card-body settings-tags-create-body">
          <div className="settings-tags-create-row">
            <input
              ref={nameInputRef}
              type="text"
              className="settings-tags-input"
              aria-label="新标签名称"
              placeholder="输入新标签名称..."
              maxLength={40}
              value={newName}
              onChange={(event) => {
                setNewName(event.target.value);
                if (notice) setNotice(null);
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  handleAdd();
                }
              }}
            />
            <ConfigButton variant="primary" onClick={handleAdd}>
              添加标签
            </ConfigButton>
          </div>

          <div className="settings-tags-palette-row">
            <span className="settings-tags-palette-label">标签色彩</span>
            <div className="settings-tags-palette-grid" role="radiogroup" aria-label="标签色彩">
              {SESSION_TAG_PALETTE.map((item) => {
                const active = item.color.toLowerCase() === selectedColor.toLowerCase();
                return (
                  <button
                    key={item.color}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    aria-label={item.name}
                    title={item.name}
                    className={`settings-tags-color-dot${active ? " is-active" : ""}`}
                    style={{ backgroundColor: item.color }}
                    onClick={() => setSelectedColor(item.color)}
                  />
                );
              })}
            </div>
            <ConfigButton size="small" variant="secondary" onClick={handlePickRandomColor}>
              换随机色
            </ConfigButton>
          </div>

          {notice && (
            <div
              role={notice.kind === "error" ? "alert" : "status"}
              className={`settings-tags-notice${notice.kind === "error" ? " is-error" : " is-ok"}`}
            >
              {notice.text}
            </div>
          )}
        </div>
      </section>

      <section className="settings-card settings-tags-list-card" aria-label="已有标签列表">
        <div className="settings-card-header settings-tags-list-header">
          <h3 className="settings-card-title">已有标签列表（{tags.length}）</h3>
        </div>
        {tags.length === 0 ? (
          <div className="settings-tags-empty">
            暂无自定义标签。在上方输入名称并点击「添加标签」即可创建。
          </div>
        ) : (
          <div className="settings-tags-table-wrap">
            <table className="settings-tags-table">
              <thead>
                <tr>
                  <th className="col-color">颜色</th>
                  <th className="col-name">标签名称</th>
                  <th className="col-usage">标记会话数</th>
                  <th className="col-actions">操作</th>
                </tr>
              </thead>
              <tbody>
                {tags.map((tag) => {
                  const usage = countSessionTagUsage(tag.id, mappings);
                  const isEditing = editingId === tag.id;
                  const isConfirmingDelete = confirmDeleteId === tag.id;
                  return (
                    <tr key={tag.id} data-tag-row-id={tag.id}>
                      <td className="col-color" data-label="颜色">
                        <button
                          type="button"
                          data-tag-color-trigger={tag.id}
                          className="settings-tags-row-color-btn"
                          style={{ backgroundColor: tag.color }}
                          aria-label={`修改标签「${tag.name}」颜色`}
                          title="点击修改颜色"
                          onClick={(event) => openColorPicker(tag.id, event.currentTarget)}
                        />
                      </td>
                      <td className="col-name" data-label="标签名称">
                        {isEditing ? (
                          <div className="settings-tags-rename-box">
                            <input
                              type="text"
                              autoFocus
                              maxLength={40}
                              aria-label="重命名标签"
                              className="settings-tags-rename-input"
                              value={editingName}
                              onChange={(event) => setEditingName(event.target.value)}
                              onKeyDown={(event) => {
                                if (event.key === "Enter") {
                                  event.preventDefault();
                                  saveRename(tag);
                                } else if (event.key === "Escape") {
                                  event.stopPropagation();
                                  setEditingId(null);
                                }
                              }}
                            />
                            <ConfigButton size="small" variant="primary" onClick={() => saveRename(tag)}>
                              保存
                            </ConfigButton>
                            <ConfigButton size="small" variant="ghost" onClick={() => setEditingId(null)}>
                              取消
                            </ConfigButton>
                          </div>
                        ) : (
                          <div className="settings-tags-name-cell">
                            <span className="settings-tags-pill" style={TagColorSwatchStyle(tag.color)}>
                              <span className="settings-tags-dot" style={{ backgroundColor: tag.color }} aria-hidden="true" />
                              <span className="settings-tags-pill-name">{tag.name}</span>
                            </span>
                            <button
                              type="button"
                              className="settings-tags-rename-btn"
                              aria-label={`重命名标签「${tag.name}」`}
                              title="修改名称"
                              onClick={() => {
                                setEditingId(tag.id);
                                setEditingName(tag.name);
                                setNotice(null);
                              }}
                            >
                              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                <path d="M17 3a2.828 2.828 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5L17 3z" />
                              </svg>
                            </button>
                          </div>
                        )}
                      </td>
                      <td className="col-usage" data-label="标记会话数">
                        <span className="settings-tags-usage">{usage} 个会话</span>
                      </td>
                      <td className="col-actions" data-label="操作">
                        <button
                          type="button"
                          className={`config-button config-button-small ${isConfirmingDelete ? "config-button-danger is-confirming" : "config-button-danger"}`}
                          onClick={() => handleDeleteClick(tag)}
                        >
                          {isConfirmingDelete ? "确认删除？" : "删除"}
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {pickerState && (
        <div
          ref={pickerRef}
          className="settings-tags-color-popover"
          role="dialog"
          aria-label="选择标签颜色"
          style={{ left: pickerState.left, top: pickerState.top }}
        >
          {SESSION_TAG_PALETTE.map((item) => (
            <button
              key={item.color}
              type="button"
              aria-label={item.name}
              title={item.name}
              className="settings-tags-popover-dot"
              style={{ backgroundColor: item.color }}
              onClick={() => {
                updateSessionTag(pickerState.tagId, { color: item.color });
                setPickerState(null);
                refresh();
              }}
            />
          ))}
        </div>
      )}
    </section>
  );
}
