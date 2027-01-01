"use client";

import { useState, useEffect, useCallback, useDeferredValue, useRef } from "react";
import { useI18n } from "@/hooks/useI18n";
import type {
  SkillInfo as Skill,
  SkillInstallScope,
  SkillSearchResult,
  SkillsResponse,
  SkillToggleResult,
  SkillUpdateResult,
  ProjectTrustStatus,
} from "@/lib/api-types";
import { displayPathWithin, shortenPath } from "@/lib/display-path";
import { formatWorkspaceConfigError } from "@/lib/workspace-error-message";
import {
  getLastSettingsSelection,
  setLastSettingsSelection,
} from "@/lib/settings-navigation";
import {
  fetchCachedSettingsJson,
  invalidateSettingsPrefetch,
  readCachedSettingsJson,
} from "@/lib/settings-tab-prefetch";
import {
  ConfigAddSourceHeading,
  ConfigButton,
  ConfigDetail,
  ConfigDetailActions,
  ConfigDetailHeader,
  ConfigDetailHeaderInfo,
  ConfigDetailStack,
  ConfigEmptyState,
  ConfigField,
  ConfigFooter,
  ConfigPanelShell,
  ConfigSaveTarget,
  ConfigScopeTag,
  ConfigSidebarGroupLabel,
  ConfigSidebarGroupStatus,
  ConfigSidebarGroupSwitch,
  ConfigSplitView,
  ConfigStatusDot,
  ConfigSwitch,
  ConfigTrustNotice,
} from "./SettingsUi";
import { ConfigEntityOption, ConfigEntityPicker } from "./ConfigEntityPicker";
import { itemsToSwitch, projectTrustReloadKey } from "./settings-ui-helpers";

type SkillScope = "global" | "project" | "path";
type Translate = ReturnType<typeof useI18n>["t"];

function sourceLabel(skill: Skill): SkillScope {
  const src = skill.sourceInfo?.source;
  const scope = skill.sourceInfo?.scope;
  if (scope === "user" || src === "user") return "global";
  if (scope === "project" || src === "project") return "project";
  return "path";
}

function scopeLabel(scope: SkillScope, t: Translate): string {
  if (scope === "project") return t("skills.scope.project");
  if (scope === "global") return t("skills.scope.global");
  return t("skills.scope.path");
}

export function orderSkillsByDormancy<
  T extends Pick<Skill, "disableModelInvocation">,
>(skills: T[]): T[] {
  return [
    ...skills.filter((skill) => !skill.disableModelInvocation),
    ...skills.filter((skill) => skill.disableModelInvocation),
  ];
}

/**
 * The skills a group switch would change: those of the group not already in
 * the requested state.
 */
export function skillsToSwitch<
  T extends Pick<Skill, "disableModelInvocation">,
>(skills: T[], enabled: boolean): T[] {
  return itemsToSwitch(skills, enabled, (skill) => !skill.disableModelInvocation);
}

/** Applies a bulk toggle's results; a skill whose file reported an error keeps its state. */
export function applySkillToggleResults<
  T extends Pick<Skill, "filePath" | "disableModelInvocation">,
>(skills: T[], results: SkillToggleResult[], disableModelInvocation: boolean): T[] {
  const changed = new Set(results.filter((result) => !result.error).map((result) => result.filePath));
  return skills.map((skill) =>
    changed.has(skill.filePath) ? { ...skill, disableModelInvocation } : skill,
  );
}

function updateKey(skill: Skill): string | null {
  return skill.install
    ? `${skill.install.scope}\0${skill.install.package}`
    : null;
}

function shortVersion(version: string | undefined, unknown: string): string {
  return version ? version.slice(0, 8) : unknown;
}

function SkillDetail({
  skill,
  cwd,
  onToggle,
  toggling,
  saveError,
  updateStatus,
  checkingUpdate,
  updating,
  updateError,
  onCheckUpdate,
  onUpdate,
}: {
  skill: Skill;
  cwd: string;
  onToggle: (skill: Skill) => void;
  toggling: boolean;
  saveError: string | null;
  updateStatus?: SkillUpdateResult;
  checkingUpdate: boolean;
  updating: boolean;
  updateError: string | null;
  onCheckUpdate: () => void;
  onUpdate: () => void;
}) {
  const { t } = useI18n();
  const label = sourceLabel(skill);
  const enabled = !skill.disableModelInvocation;

  return (
    <ConfigDetailStack>
      {/* Path + tag + toggle, with a stable status row below. */}
      <div className="skill-detail-heading">
        <ConfigDetailHeader>
          <ConfigDetailHeaderInfo>
            <ConfigScopeTag scope={label}>{scopeLabel(label, t)}</ConfigScopeTag>
            <span className="config-detail-path" title={skill.filePath}>
              {label === "project" ? displayPathWithin(skill.filePath, cwd) : shortenPath(skill.filePath)}
            </span>
          </ConfigDetailHeaderInfo>
          <ConfigDetailActions>
            <ConfigSwitch
              checked={enabled}
              loading={toggling}
              label={enabled ? t("i18n.visibleInPrompt") : t("i18n.hiddenFromPrompt")}
              onChange={() => onToggle(skill)}
            />
          </ConfigDetailActions>
        </ConfigDetailHeader>
        <div className="skill-detail-status-row">
          {!enabled && (
            <span style={{ fontSize: 11, color: "var(--text-dim)" }}>
              {t("i18n.hiddenButInvocable")}
            </span>
          )}
          {saveError && (
            <span style={{ fontSize: 12, color: "#f87171", overflowWrap: "anywhere" }}>
              {saveError}
            </span>
          )}
        </div>
      </div>

      {skill.install?.skillsShUrl && (
        <ConfigField label={t("config.source")}>
          <a
            href={skill.install.skillsShUrl}
            target="_blank"
            rel="noreferrer"
            title={skill.install.skillsShUrl}
            className="skill-source-link"
          >
            <span className="skill-source-link-text">
              {skill.install.skillsShUrl.replace(/^https?:\/\//, "")} ↗
            </span>
          </a>
        </ConfigField>
      )}

      {skill.install && (
        <ConfigField label={t("i18n.version")}>
          <div className="skill-version-row">
            <span className="skill-version-value">
              {shortVersion(updateStatus?.currentVersion ?? skill.install.versionHash, t("i18n.unknown"))}
            </span>
            {skill.install.canCheckForUpdates && (
              <ConfigButton
                size="small"
                onClick={onCheckUpdate}
                disabled={checkingUpdate || updating}
              >
                 {t("i18n.check")}
              </ConfigButton>
            )}
            {updateStatus?.state === "update-available" && (
              <span className="skill-version-value is-update">
                {shortVersion(updateStatus.latestVersion, t("i18n.unknown"))}
              </span>
            )}
            {(checkingUpdate ||
              (updateStatus && updateStatus.state !== "update-available")) && (
              <span
                className={`skill-update-status ${checkingUpdate
                  ? "is-checking"
                  : updateStatus?.state === "up-to-date"
                    ? "is-success"
                    : updateStatus?.state === "error"
                      ? "is-error"
                      : "is-muted"}`}
              >
                {checkingUpdate
                   ? t("i18n.checking")
                  : updateStatus?.state === "up-to-date"
                     ? t("i18n.upToDate")
                    : updateStatus?.state === "unsupported"
                         ? t("i18n.automaticChecksUnavailable")
                         : updateStatus?.message || t("i18n.checkFailed")}
              </span>
            )}
            {updateStatus?.state === "update-available" && (
              <ConfigButton
                variant="primary"
                size="small"
                onClick={onUpdate}
                disabled={updating || checkingUpdate}
              >
                 {updating ? t("i18n.updating") : t("i18n.update")}
              </ConfigButton>
            )}
          </div>
          {updateError && (
            <span style={{ fontSize: 12, color: "#ef4444" }}>{updateError}</span>
          )}
        </ConfigField>
      )}

      <ConfigField label={t("config.name")}>
        <span className="skill-name-value">
          {skill.name}
        </span>
      </ConfigField>

      <ConfigField label={t("i18n.description")}>
        <span className="skill-description">
          {skill.description}
        </span>
      </ConfigField>
    </ConfigDetailStack>
  );
}

function AddSkillPanel({
  cwd,
  installedPackages,
  projectResourcesLoaded,
  onInstalled,
}: {
  cwd: string;
  installedPackages: Record<SkillInstallScope, ReadonlySet<string>>;
  projectResourcesLoaded: boolean;
  onInstalled: () => void;
}) {
  const { t } = useI18n();
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<SkillSearchResult[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [installing, setInstalling] = useState<string | null>(null);
  const [installError, setInstallError] = useState<string | null>(null);
  const [newlyInstalledPkgs, setNewlyInstalledPkgs] = useState<Set<string>>(
    new Set(),
  );
  const [scope, setScope] = useState<"global" | "project">("global");
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const search = useCallback(async (q: string) => {
    if (!q.trim()) return;
    setSearching(true);
    setSearchError(null);
    setResults([]);
    try {
      const res = await fetch("/api/skills/search", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query: q.trim() }),
      });
      const d = (await res.json()) as {
        results?: SkillSearchResult[];
        error?: string;
      };
      if (d.error) {
        setSearchError(d.error);
        return;
      }
      setResults(d.results ?? []);
      if ((d.results ?? []).length === 0) setSearchError(t("i18n.noSkills"));
    } catch (e) {
      setSearchError(String(e));
    } finally {
      setSearching(false);
    }
  }, [t]);

  const installLockRef = useRef(false);
  const install = useCallback(
    async (pkg: string) => {
      if (installLockRef.current) return;
      installLockRef.current = true;
      setInstalling(pkg);
      setInstallError(null);
      try {
        invalidateSettingsPrefetch("/api/skills"); const res = await fetch("/api/skills/install", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ package: pkg, scope, cwd }),
        });
        const d = (await res.json()) as { success?: boolean; error?: string };
        if (!res.ok || d.error) {
          setInstallError(d.error ?? `HTTP ${res.status}`);
          return;
        }
        setNewlyInstalledPkgs((prev) =>
          new Set(prev).add(`${scope}:${pkg}`),
        );
        onInstalled();
      } catch (e) {
        setInstallError(String(e));
      } finally {
        invalidateSettingsPrefetch("/api/skills");
        invalidateSettingsPrefetch("/api/plugins");
        installLockRef.current = false;
        setInstalling(null);
      }
    },
    [onInstalled, scope, cwd],
  );

  const installPath =
    scope === "global"
      ? "~/.pi/agent/skills/"
      : `${shortenPath(cwd)}/.pi/skills/`;

  return (
    <ConfigDetailStack className="is-full-height">
      {/* ── Header area ── */}
      <div
        style={{
          display: "flex",
          flexDirection: "column",
          gap: 12,
          marginBottom: 20,
        }}
      >
        <ConfigAddSourceHeading
          title={t("i18n.addSkill")}
          catalogs={[{ href: "https://skills.sh", label: "skills.sh" }]}
          target={
            <ConfigSaveTarget
              value={scope}
              label={t("config.saveTo")}
              options={[
                { value: "global", label: scopeLabel("global", t) },
                { value: "project", label: scopeLabel("project", t), disabled: !projectResourcesLoaded },
              ]}
              path={installPath}
              disabledReason={t("trust.projectScopeUnavailable")}
              onChange={setScope}
            />
          }
        />

        {/* Search row */}
        <div style={{ display: "flex", gap: 8 }}>
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") search(query);
            }}
             placeholder={t("i18n.skillSearchPlaceholder")}
            style={{
              flex: 1,
              padding: "7px 10px",
              fontSize: 12,
              background: "var(--bg-panel)",
              border: "1px solid var(--border)",
              borderRadius: 6,
              color: "var(--text)",
              outline: "none",
            }}
          />
          <ConfigButton
            variant="primary"
            onClick={() => search(query)}
            disabled={searching || !query.trim()}
          >
             {searching ? t("i18n.searching") : t("i18n.search")}
          </ConfigButton>
        </div>

        {/* Errors */}
        {searchError && (
          <div style={{ fontSize: 12, color: "#f87171" }}>{searchError}</div>
        )}
        {installError && (
          <div
            style={{ fontSize: 12, color: "#f87171", wordBreak: "break-word" }}
          >
            {installError}
          </div>
        )}
      </div>

      {/* ── Results list ── */}
      {results.length > 0 && (
        <div style={{ flex: 1, overflowY: "auto" }}>
          {results.map((r) => {
            const isInstalled =
              installedPackages[scope].has(r.package) ||
              newlyInstalledPkgs.has(`${scope}:${r.package}`);
            const isInstalling = installing === r.package;
            // split "owner/repo@skill" for cleaner display
            const atIdx = r.package.indexOf("@");
            const repopart = atIdx > -1 ? r.package.slice(0, atIdx) : r.package;
            const skillpart = atIdx > -1 ? r.package.slice(atIdx + 1) : null;
            return (
              <div
                key={r.package}
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 14,
                  padding: "12px 0",
                  borderBottom: "1px solid var(--border)",
                }}
              >
                <div style={{ flex: 1, minWidth: 0 }}>
                  {/* skill name prominent */}
                  <div
                    style={{
                      fontSize: 13,
                      fontWeight: 600,
                      color: "var(--text)",
                      marginBottom: 3,
                    }}
                  >
                    {skillpart ?? repopart}
                  </div>
                  {/* repo + installs + link row */}
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: 10,
                      flexWrap: "wrap",
                    }}
                  >
                    <span
                      style={{
                        fontFamily: "var(--font-mono)",
                        fontSize: 11,
                        color: "var(--text-dim)",
                      }}
                    >
                      {repopart}
                    </span>
                    <span
                      style={{
                        fontSize: 12,
                        color: "var(--text-muted)",
                        fontWeight: 500,
                      }}
                    >
                      {r.installs}
                    </span>
                    {r.url && (
                      <a
                        href={r.url}
                        target="_blank"
                        rel="noreferrer"
                        style={{
                          fontSize: 12,
                          color: "var(--accent)",
                          textDecoration: "none",
                        }}
                      >
                        skills.sh ↗
                      </a>
                    )}
                  </div>
                </div>
                <ConfigButton
                  size="small"
                  onClick={() =>
                    !isInstalled && !isInstalling && install(r.package)
                  }
                  disabled={isInstalled || isInstalling || installing !== null}
                  style={{
                    flexShrink: 0,
                    background: isInstalled ? "rgba(34,197,94,0.1)" : "none",
                    color: isInstalled
                      ? "#16a34a"
                      : isInstalling
                        ? "var(--accent)"
                        : "var(--text-muted)",
                  }}
                >
                  {isInstalled
                     ? `✓ ${t("i18n.installed")}`
                    : isInstalling
                       ? t("i18n.installing")
                       : t("i18n.install")}
                </ConfigButton>
              </div>
            );
          })}
        </div>
      )}
    </ConfigDetailStack>
  );
}

export function SkillsConfig({
  cwd,
  onClose,
  embedded = false,
  trust,
}: {
  cwd: string;
  onClose: () => void;
  embedded?: boolean;
  /** The page's trust status for `cwd`; a new decision loads the list again. */
  trust?: ProjectTrustStatus | null;
}) {
  const { locale, t } = useI18n();
  const [initialCachedSkills] = useState(() =>
    cwd ? readCachedSettingsJson<Partial<SkillsResponse>>(`/api/skills?cwd=${encodeURIComponent(cwd)}`) : null,
  );
  const [skills, setSkills] = useState<Skill[]>(() => initialCachedSkills?.skills ?? []);
  const [pickerQuery, setPickerQuery] = useState("");
  const deferredPickerQuery = useDeferredValue(pickerQuery);
  const [loading, setLoading] = useState(() => !initialCachedSkills);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(() => {
    const remembered = getLastSettingsSelection("skills", cwd);
    const list = initialCachedSkills?.skills;
    if (!list || list.length === 0) return remembered;
    if (remembered && list.some((skill) => skill.filePath === remembered)) return remembered;
    const initialSkill = list.find((skill) => !skill.disableModelInvocation) ?? list[0];
    return initialSkill?.filePath ?? null;
  });
  const [toggling, setToggling] = useState<Set<string>>(new Set());
  const [saveError, setSaveError] = useState<string | null>(null);
  // The group switch that is running, and what the last one left undone.
  const [bulkGroup, setBulkGroup] = useState<string | null>(null);
  const [groupStatus, setGroupStatus] = useState<{ group: string; error: string } | null>(null);
  const [addMode, setAddMode] = useState(false);
  const [updateStatuses, setUpdateStatuses] = useState<Record<string, SkillUpdateResult>>({});
  const [checkingUpdates, setCheckingUpdates] = useState<Set<string>>(new Set());
  const [checkingAll, setCheckingAll] = useState(false);
  const [updatingSkill, setUpdatingSkill] = useState<string | null>(null);
  const [updateError, setUpdateError] = useState<string | null>(null);
  const [projectResourcesLoaded, setProjectResourcesLoaded] = useState(() => initialCachedSkills?.projectResourcesLoaded ?? true);

  const loadSkills = useCallback(async (bypassCache = true) => {
    if (bypassCache || !readCachedSettingsJson(`/api/skills?cwd=${encodeURIComponent(cwd)}`)) {
      setLoading(true);
    }
    setError(null);
    try {
      const url = `/api/skills?cwd=${encodeURIComponent(cwd)}`;
      const d = await fetchCachedSettingsJson<Partial<SkillsResponse>>(url, { bypassCache });
      const list = d.skills ?? [];
      setSkills(list);
      setProjectResourcesLoaded(d.projectResourcesLoaded ?? true);
      setSelected((current) => {
        if (current && list.some((skill) => skill.filePath === current)) return current;
        const initialSkill = list.find((skill) => !skill.disableModelInvocation) ?? list[0];
        return initialSkill?.filePath ?? null;
      });
      return list;
    } catch (e) {
      setError(formatWorkspaceConfigError(e));
      return [];
    } finally {
      setLoading(false);
    }
  }, [cwd]);

  useEffect(() => {
    setUpdateStatuses({});
    setUpdateError(null);
    void loadSkills(false);
  }, [cwd]); // eslint-disable-line react-hooks/exhaustive-deps

  // Whether the project's skills load follows its trust, which can change while
  // this section stays mounted (hidden) in Settings: trusting from Settings ›
  // MCP. A new decision loads the list again in place, keeping the selection and
  // any update checks; the first load is the effect above.
  const trustKey = projectTrustReloadKey(trust);
  const loadedTrustKeyRef = useRef(trustKey);
  useEffect(() => {
    if (loadedTrustKeyRef.current === trustKey) return;
    loadedTrustKeyRef.current = trustKey;
    void loadSkills();
  }, [trustKey, loadSkills]);

  useEffect(() => {
    if (selected) setLastSettingsSelection("skills", selected, cwd);
  }, [cwd, selected]);

  const checkForUpdates = useCallback(async (skill?: Skill) => {
    const targets = skill
      ? [skill]
      : skills.filter((item) => Boolean(item.install));
    const keys = targets
      .map(updateKey)
      .filter((key): key is string => Boolean(key));
    if (keys.length === 0) return;

    setUpdateError(null);
    setCheckingUpdates((current) => new Set([...current, ...keys]));
    if (!skill) setCheckingAll(true);
    try {
      const res = await fetch("/api/skills/check", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          cwd,
          package: skill?.install?.package,
          scope: skill?.install?.scope,
        }),
      });
      const data = (await res.json()) as {
        updates?: SkillUpdateResult[];
        error?: string;
      };
      if (!res.ok || data.error) throw new Error(data.error ?? `HTTP ${res.status}`);
      setUpdateStatuses((current) => {
        const next = { ...current };
        for (const update of data.updates ?? []) {
          next[`${update.scope}\0${update.package}`] = update;
        }
        return next;
      });
    } catch (e) {
      setUpdateError(e instanceof Error ? e.message : String(e));
    } finally {
      setCheckingUpdates((current) => {
        const next = new Set(current);
        for (const key of keys) next.delete(key);
        return next;
      });
      if (!skill) setCheckingAll(false);
    }
  }, [cwd, skills]);

  const updateInstalledSkill = useCallback(async (skill: Skill) => {
    if (!skill.install) return;
    const key = updateKey(skill)!;
    setUpdatingSkill(key);
    setUpdateError(null);
    try {
      invalidateSettingsPrefetch("/api/skills"); const res = await fetch("/api/skills/update", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          cwd,
          package: skill.install.package,
          scope: skill.install.scope,
        }),
      });
      const data = (await res.json()) as {
        success?: boolean;
        skill?: Skill;
        error?: string;
      };
      if (!res.ok || data.error || !data.success) {
        throw new Error(data.error ?? `HTTP ${res.status}`);
      }
      await loadSkills();
      const versionHash = data.skill?.install?.versionHash;
      setUpdateStatuses((current) => ({
        ...current,
        [key]: {
          package: skill.install!.package,
          scope: skill.install!.scope,
          state: "up-to-date",
          currentVersion: versionHash,
          latestVersion: versionHash,
        },
      }));
    } catch (e) {
      setUpdateError(e instanceof Error ? e.message : String(e));
    } finally {
      invalidateSettingsPrefetch("/api/skills");
      invalidateSettingsPrefetch("/api/plugins");
      setUpdatingSkill(null);
    }
  }, [cwd, loadSkills]);

  const toggle = useCallback(async (skill: Skill) => {
    const next = !skill.disableModelInvocation;
    setToggling((s) => new Set(s).add(skill.filePath));
    setSaveError(null);
    setGroupStatus(null);
    try {
      invalidateSettingsPrefetch("/api/skills"); const res = await fetch("/api/skills", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          filePath: skill.filePath,
          disableModelInvocation: next,
        }),
      });
      const d = (await res.json()) as { success?: boolean; error?: string };
      if (!res.ok || d.error) {
        setSaveError(d.error ?? `HTTP ${res.status}`);
        return;
      }
      setSkills((prev) =>
        prev.map((s) =>
          s.filePath === skill.filePath
            ? { ...s, disableModelInvocation: next }
            : s,
        ),
      );
    } catch (e) {
      setSaveError(String(e));
    } finally {
      invalidateSettingsPrefetch("/api/skills");
      invalidateSettingsPrefetch("/api/plugins");
      setToggling((s) => {
        const n = new Set(s);
        n.delete(skill.filePath);
        return n;
      });
    }
  }, []);

  // One PATCH for the whole group: each file is edited on its own and
  // reported separately, so the skills the route refuses keep their state and
  // are named under the group heading while the rest switch.
  const setGroupSkills = useCallback(async (group: string, groupSkills: Skill[], enabled: boolean) => {
    const targets = skillsToSwitch(groupSkills, enabled);
    if (targets.length === 0) return;
    const filePaths = targets.map((skill) => skill.filePath);
    const disableModelInvocation = !enabled;
    setToggling((current) => new Set([...current, ...filePaths]));
    setBulkGroup(group);
    setSaveError(null);
    setGroupStatus(null);
    try {
      invalidateSettingsPrefetch("/api/skills"); const res = await fetch("/api/skills", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ filePaths, disableModelInvocation }),
      });
      const d = (await res.json()) as { results?: SkillToggleResult[]; error?: string };
      if (!res.ok || d.error || !d.results) throw new Error(d.error ?? `HTTP ${res.status}`);
      const results = d.results;
      setSkills((prev) => applySkillToggleResults(prev, results, disableModelInvocation));
      const failures = results.filter((result) => result.error);
      if (failures.length > 0) {
        const names = new Map(targets.map((skill) => [skill.filePath, skill.name]));
        setGroupStatus({
          group,
          error: [
            t("skills.bulkFailed", { count: failures.length, total: results.length }),
            ...failures.map((failure) => `${names.get(failure.filePath) ?? failure.filePath}: ${failure.error}`),
          ].join("\n"),
        });
      }
    } catch (e) {
      setGroupStatus({ group, error: e instanceof Error ? e.message : String(e) });
    } finally {
      invalidateSettingsPrefetch("/api/skills");
      invalidateSettingsPrefetch("/api/plugins");
      setBulkGroup(null);
      setToggling((current) => {
        const next = new Set(current);
        for (const filePath of filePaths) next.delete(filePath);
        return next;
      });
    }
  }, [t]);

  const selectedSkill = skills.find((s) => s.filePath === selected) ?? null;
  const bulkBusy = loading || toggling.size > 0 || updatingSkill !== null;

  return (
    <ConfigPanelShell embedded={embedded} title={t("common.skills")} subtitle={shortenPath(cwd)} closeLabel={t("i18n.close")} onClose={onClose}>

        {!projectResourcesLoaded && <ConfigTrustNotice message={t("trust.skillsNotLoaded")} />}

        {/* Body */}
        <ConfigSplitView className="has-entity-picker">
          {/* Top skill dropdown picker */}
          <ConfigEntityPicker
            pickerId="skills"
            ariaLabel={t("common.skills")}
            triggerLeading={!addMode && selectedSkill ? <ConfigStatusDot active={!selectedSkill.disableModelInvocation} /> : undefined}
            triggerLabel={addMode ? t("i18n.addSkill") : selectedSkill?.name}
            triggerBadge={!loading && skills.length > 0
              ? `${skills.filter((s) => !s.disableModelInvocation).length}/${skills.length}`
              : undefined}
            placeholder={loading ? t("i18n.loading") : t("i18n.selectSkill")}
            searchable
            searchValue={pickerQuery}
            onSearchChange={setPickerQuery}
            searchPlaceholder={locale.startsWith("zh") ? "筛选技能…" : "Filter skills…"}
            actions={
              <button
                type="button"
                className={`config-entity-picker-action${addMode ? " is-active" : ""}`}
                onClick={() => setAddMode(true)}
              >
                {t("i18n.addSkill")}
              </button>
            }
          >
            {({ close }) => {
              if (loading) {
                return <div className="config-entity-picker-empty">{t("i18n.loading")}</div>;
              }
              if (error) {
                return <div className="config-sidebar-message is-error">{error}</div>;
              }
              if (skills.length === 0) {
                return <div className="config-entity-picker-empty">{t("i18n.noSkills")}</div>;
              }
              const needle = deferredPickerQuery.trim().toLowerCase();
              const visiblePool = needle
                ? skills.filter(
                    (skill) =>
                      skill.name.toLowerCase().includes(needle)
                      || skill.description.toLowerCase().includes(needle),
                  )
                : skills;
              if (visiblePool.length === 0) {
                return (
                  <div className="config-entity-picker-empty">
                    {locale.startsWith("zh") ? "无匹配技能" : "No matching skills"}
                  </div>
                );
              }
              const groups: { label: string; skills: typeof skills }[] = [];
              const scopeLabels = {
                project: t("skills.scope.project"),
                global: t("skills.scope.global"),
                path: t("skills.scope.path"),
              };
              const groupDefinitions = [
                {
                  label: `${scopeLabels.project} / skills.sh`,
                  matches: (skill: Skill) =>
                    sourceLabel(skill) === "project" &&
                    Boolean(skill.install?.skillsShUrl),
                },
                {
                  label: scopeLabels.project,
                  matches: (skill: Skill) =>
                    sourceLabel(skill) === "project" &&
                    !skill.install?.skillsShUrl,
                },
                {
                  label: `${scopeLabels.global} / skills.sh`,
                  matches: (skill: Skill) =>
                    sourceLabel(skill) === "global" &&
                    Boolean(skill.install?.skillsShUrl),
                },
                {
                  label: scopeLabels.global,
                  matches: (skill: Skill) =>
                    sourceLabel(skill) === "global" &&
                    !skill.install?.skillsShUrl,
                },
                {
                  label: scopeLabels.path,
                  matches: (skill: Skill) => sourceLabel(skill) === "path",
                },
              ];
              for (const { label, matches } of groupDefinitions) {
                const grpSkills = visiblePool.filter(matches);
                if (grpSkills.length > 0) groups.push({ label, skills: grpSkills });
              }
              const renderSkillRow = (skill: Skill) => {
                const isSelected = !addMode && selected === skill.filePath;
                const disabled = skill.disableModelInvocation;
                const key = updateKey(skill);
                const status = key ? updateStatuses[key] : undefined;
                return (
                  <ConfigEntityOption
                    key={skill.filePath}
                    active={isSelected}
                    muted={disabled}
                    leading={<ConfigStatusDot active={!disabled} />}
                    label={skill.name}
                    badge={status?.state === "update-available" ? (
                      <span title={t("i18n.updateAvailable")} className="skill-update-indicator">
                        ↑
                      </span>
                    ) : undefined}
                    aside={
                      <ConfigSwitch
                        checked={!disabled}
                        disabled={bulkBusy}
                        loading={toggling.has(skill.filePath)}
                        label={skill.name}
                        onChange={() => void toggle(skill)}
                      />
                    }
                    onSelect={() => {
                      setSelected(skill.filePath);
                      setAddMode(false);
                      close();
                    }}
                  />
                );
              };
              return groups.map(({ label: grpLabel, skills: grpSkills }) => {
                const visible = grpSkills.filter((skill) => !skill.disableModelInvocation).length;
                const allVisible = visible === grpSkills.length;
                return (
                  <div key={grpLabel} className="config-sidebar-group">
                    <ConfigSidebarGroupLabel
                      aside={
                        <ConfigSidebarGroupSwitch
                          enabled={visible}
                          total={grpSkills.length}
                          disabled={bulkBusy}
                          loading={bulkGroup === grpLabel}
                          label={t(allVisible ? "skills.groupSwitchOn" : "skills.groupSwitchOff", { group: grpLabel })}
                          onChange={(enabled) => void setGroupSkills(grpLabel, grpSkills, enabled)}
                        />
                      }
                    >
                      {grpLabel}
                    </ConfigSidebarGroupLabel>
                    {groupStatus?.group === grpLabel && <ConfigSidebarGroupStatus error={groupStatus.error} />}
                    {orderSkillsByDormancy(grpSkills).map(renderSkillRow)}
                  </div>
                );
              });
            }}
          </ConfigEntityPicker>

          {/* Right: detail or add panel */}
          <ConfigDetail>
            <ConfigDetailStack className="is-fill">
              {addMode ? (
              <AddSkillPanel
                cwd={cwd}
                projectResourcesLoaded={projectResourcesLoaded}
                installedPackages={{
                  global: new Set(
                    skills
                      .filter((skill) => skill.install?.scope === "global")
                      .map((skill) => skill.install!.package),
                  ),
                  project: new Set(
                    skills
                      .filter((skill) => skill.install?.scope === "project")
                      .map((skill) => skill.install!.package),
                  ),
                }}
                onInstalled={() => {
                  void loadSkills();
                }}
              />
            ) : loading ? null : selectedSkill ? (
              <SkillDetail
                key={selectedSkill.filePath}
                skill={selectedSkill}
                cwd={cwd}
                onToggle={toggle}
                toggling={toggling.has(selectedSkill.filePath)}
                saveError={saveError}
                updateStatus={
                  updateKey(selectedSkill)
                    ? updateStatuses[updateKey(selectedSkill)!]
                    : undefined
                }
                checkingUpdate={
                  updateKey(selectedSkill)
                    ? checkingUpdates.has(updateKey(selectedSkill)!)
                    : false
                }
                updating={updatingSkill === updateKey(selectedSkill)}
                updateError={updateError}
                onCheckUpdate={() => void checkForUpdates(selectedSkill)}
                onUpdate={() => void updateInstalledSkill(selectedSkill)}
              />
              ) : (
                <ConfigEmptyState>{t("i18n.selectSkill")}</ConfigEmptyState>
              )}
            </ConfigDetailStack>
          </ConfigDetail>
        </ConfigSplitView>

        {/* Footer */}
        <ConfigFooter status={
            Object.values(updateStatuses).filter(
              (status) => status.state === "update-available",
            ).length > 0 && (
              <span style={{ fontSize: 12, color: "#d97706" }}>
                {
                  Object.values(updateStatuses).filter(
                    (status) => status.state === "update-available",
                  ).length
                }{" "}
                {Object.values(updateStatuses).filter(
                  (status) => status.state === "update-available",
                ).length === 1
                   ? t("i18n.update")
                   : t("i18n.updates")}
              </span>
            )}
        >
          {!embedded && <ConfigButton onClick={onClose}>{t("i18n.close")}</ConfigButton>}
          {skills.some((skill) => Boolean(skill.install)) && (
            <ConfigButton variant="secondary" onClick={() => void checkForUpdates()} disabled={checkingAll || updatingSkill !== null}>
              {checkingAll ? t("i18n.checking") : t("i18n.checkUpdates")}
            </ConfigButton>
          )}
        </ConfigFooter>
    </ConfigPanelShell>
  );
}
