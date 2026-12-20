"use client";

import { useMemo, useState } from "react";
import { ConfigButton } from "../SettingsUi";
import { resolveSkillCatalogItems, type SkillCategory } from "@/lib/skill-presets";
import {
  parseMultilineList,
  type PermissionGroupRecord,
  type SelectableSkillOption,
} from "./types";

type SkillFilterKey = "all" | "enabled" | "inherited" | "extra" | SkillCategory;

interface Props {
  mode: "user" | "group";
  availableSkills: readonly SelectableSkillOption[];
  assignedGroups?: readonly PermissionGroupRecord[];
  selectedSkills: string[];
  onChangeSelectedSkills: (next: string[]) => void;
  disabled?: boolean;
}

export function SkillsCardPicker({
  mode,
  availableSkills,
  assignedGroups = [],
  selectedSkills,
  onChangeSelectedSkills,
  disabled = false,
}: Props) {
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<SkillFilterKey>("all");
  const [showManualInput, setShowManualInput] = useState(false);
  const [manualDraft, setManualDraft] = useState("");

  const catalog = useMemo(
    () =>
      resolveSkillCatalogItems({
        availableSkills,
        assignedGroups: mode === "user" ? assignedGroups : [],
        selectedSkills,
      }),
    [availableSkills, assignedGroups, selectedSkills, mode],
  );

  const stats = useMemo(() => {
    let enabled = 0;
    let inherited = 0;
    let extra = 0;
    let odoo = 0;
    let rule = 0;
    let dev = 0;
    for (const item of catalog) {
      if (item.effectiveEnabled) enabled += 1;
      if (item.inheritedFromGroups.length > 0) inherited += 1;
      if (item.personalSelected) extra += 1;
      if (item.category === "odoo") odoo += 1;
      else if (item.category === "rule") rule += 1;
      else dev += 1;
    }
    return { total: catalog.length, enabled, inherited, extra, odoo, rule, dev };
  }, [catalog]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return catalog.filter((item) => {
      if (filter === "enabled" && !item.effectiveEnabled) return false;
      if (filter === "inherited" && item.inheritedFromGroups.length === 0) return false;
      if (filter === "extra" && !item.personalSelected) return false;
      if ((filter === "odoo" || filter === "rule" || filter === "dev") && item.category !== filter) {
        return false;
      }
      if (!q) return true;
      return (
        item.name.toLowerCase().includes(q)
        || item.description.toLowerCase().includes(q)
        || item.inheritedFromGroups.some((g) => g.toLowerCase().includes(q))
      );
    });
  }, [catalog, filter, search]);

  const toggleSkill = (name: string, checked: boolean) => {
    const set = new Set(selectedSkills);
    if (checked) set.add(name);
    else set.delete(name);
    onChangeSelectedSkills(Array.from(set));
  };

  const handleAddManualIds = () => {
    const parsed = parseMultilineList(manualDraft);
    if (parsed.length === 0) return;
    const merged = Array.from(new Set([...selectedSkills, ...parsed]));
    onChangeSelectedSkills(merged);
    setManualDraft("");
    setShowManualInput(false);
  };

  const filterOptions: Array<{ key: SkillFilterKey; label: string; count: number }> =
    mode === "user"
      ? [
          { key: "all", label: "全部", count: stats.total },
          { key: "enabled", label: "仅看已授权", count: stats.enabled },
          { key: "inherited", label: "权限组继承", count: stats.inherited },
          { key: "extra", label: "个人额外勾选", count: stats.extra },
          { key: "odoo", label: "Odoo 业务", count: stats.odoo },
          { key: "rule", label: "规范与经验", count: stats.rule },
          { key: "dev", label: "研发与运维", count: stats.dev },
        ]
      : [
          { key: "all", label: "全部", count: stats.total },
          { key: "enabled", label: "仅看已勾选", count: stats.enabled },
          { key: "odoo", label: "Odoo 业务", count: stats.odoo },
          { key: "rule", label: "规范与经验", count: stats.rule },
          { key: "dev", label: "研发与运维", count: stats.dev },
        ];

  return (
    <div className="account-skill-picker-wrap">
      <div className="account-skill-toolbar">
        <div className="account-search-input-wrap account-skill-search">
          <svg className="account-search-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <circle cx="11" cy="11" r="8" />
            <path d="m21 21-4.3-4.3" />
          </svg>
          <input
            type="search"
            className="settings-input has-search-icon"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="搜索技能名称或简介（如 odoo / 报价 / 仓库 / 安全规则）..."
            aria-label="搜索 Skills"
          />
        </div>
        <div className="account-skill-toolbar-actions">
          <ConfigButton
            type="button"
            size="small"
            disabled={disabled}
            onClick={() => setShowManualInput((v) => !v)}
          >
            {showManualInput ? "收起手动输入" : "+ 手动添加 ID"}
          </ConfigButton>
          <ConfigButton
            type="button"
            size="small"
            disabled={disabled || selectedSkills.length === 0}
            onClick={() => onChangeSelectedSkills([])}
          >
            {mode === "user" ? "清空个人勾选" : "清空岗位白名单"}
          </ConfigButton>
        </div>
      </div>

      {showManualInput && (
        <div className="account-skill-manual-bar">
          <input
            type="text"
            className="settings-input account-mono-input"
            value={manualDraft}
            disabled={disabled}
            onChange={(e) => setManualDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                handleAddManualIds();
              }
            }}
            placeholder="输入尚未安装或自定义的 Skill ID，多个请用逗号分隔..."
          />
          <ConfigButton
            type="button"
            size="small"
            variant="primary"
            disabled={disabled || !manualDraft.trim()}
            onClick={handleAddManualIds}
          >
            添加
          </ConfigButton>
        </div>
      )}

      <div className="account-skill-filter-row" role="tablist" aria-label="技能分类筛选">
        {filterOptions.map((opt) => (
          <button
            key={opt.key}
            type="button"
            className={`account-skill-filter-pill${filter === opt.key ? " is-active" : ""}`}
            onClick={() => setFilter(opt.key)}
          >
            <span>{opt.label}</span>
            <span className="account-skill-filter-count">{opt.count}</span>
          </button>
        ))}
      </div>

      <div className="account-skill-summary-bar">
        {mode === "user" ? (
          <span>
            已生效 <strong>{stats.enabled}</strong> 项（权限组继承 {stats.inherited} 项 · 个人额外勾选 {stats.extra} 项）。
            当个人勾选与所有权限组白名单均为空时，表示不限制可用 Skills。
          </span>
        ) : (
          <span>
            当前岗位已选 <strong>{stats.enabled}</strong> 项白名单（共收录 {stats.total} 项可用技能/规则 ID）；留空代表该岗位不限制 Skills。
          </span>
        )}
      </div>

      {filtered.length === 0 ? (
        <div className="account-empty-hint">没有匹配「{search}」的技能，请更换关键词或点击上方「+ 手动添加 ID」补充规则 ID。</div>
      ) : (
        <div className="account-skill-grid">
          {filtered.map((item) => {
            const isInheritedOnly = mode === "user" && item.inheritedFromGroups.length > 0 && !item.personalSelected;
            const checked = mode === "user" ? item.effectiveEnabled : item.personalSelected;
            const cardClasses = [
              "account-skill-card",
              checked ? "is-checked" : "",
              item.inheritedFromGroups.length > 0 ? "is-inherited" : "",
              item.personalSelected ? "is-personal" : "",
              disabled ? "is-disabled" : "",
            ]
              .filter(Boolean)
              .join(" ");

            return (
              <label
                key={item.name}
                data-skill-card={item.name}
                className={cardClasses}
                title={
                  isInheritedOnly
                    ? `${item.description}\n\n来源权限组：${item.inheritedFromGroups.join("、")}（请在「权限组与岗位」调整）`
                    : item.description
                }
              >
                <div className="account-skill-card-head">
                  <div className="account-skill-card-title-wrap">
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={disabled || isInheritedOnly}
                      onChange={(e) => toggleSkill(item.name, e.target.checked)}
                    />
                    <span className="account-skill-card-name">{item.name}</span>
                  </div>
                  <div className="account-skill-card-badges">
                    {mode === "user" && item.inheritedFromGroups.length > 0 && (
                      <span
                        className="account-skill-badge is-inherited"
                        title={`来自权限组：${item.inheritedFromGroups.join("、")}`}
                      >
                        权限组继承
                      </span>
                    )}
                    {item.personalSelected && (
                      <span className="account-skill-badge is-personal">
                        {mode === "user" ? "个人勾选" : "已选"}
                      </span>
                    )}
                    <span className={`account-skill-badge ${item.installed ? "is-installed" : "is-preset"}`}>
                      {item.installed ? "已安装" : "规则ID"}
                    </span>
                  </div>
                </div>
                <p className="account-skill-card-desc">{item.description}</p>
              </label>
            );
          })}
        </div>
      )}
    </div>
  );
}
