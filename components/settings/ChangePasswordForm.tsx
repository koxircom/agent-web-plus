"use client";

import { useId, useState, type FormEvent } from "react";
import { useI18n } from "@/hooks/useI18n";
import { invalidateAccountModalPayload } from "@/lib/modal-open-controllers";
import { EyeIcon, EyeOffIcon } from "../PasswordIcons";
import { ConfigButton } from "../SettingsUi";

const MIN_PASSWORD_LENGTH = 6;

interface Props {
  onChanged?: () => void;
  className?: string;
}

export function ChangePasswordForm({ onChanged, className }: Props) {
  const { t } = useI18n();
  const baseId = useId();
  const currentId = `${baseId}-current-password`;
  const newId = `${baseId}-new-password`;
  const confirmId = `${baseId}-confirm-password`;

  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showCurrent, setShowCurrent] = useState(false);
  const [showNew, setShowNew] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<{ kind: "error" | "ok"; message: string } | null>(null);

  const canSubmit = !busy
    && currentPassword.length > 0
    && newPassword.length > 0
    && confirmPassword.length > 0;

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) return;
    setStatus(null);

    if (newPassword.length < MIN_PASSWORD_LENGTH) {
      setStatus({ kind: "error", message: t("auth.passwordTooShort") });
      return;
    }
    if (newPassword === currentPassword) {
      setStatus({ kind: "error", message: t("auth.passwordUnchanged") });
      return;
    }
    if (newPassword !== confirmPassword) {
      setStatus({ kind: "error", message: t("auth.passwordMismatch") });
      return;
    }

    setBusy(true);
    try {
      const response = await fetch("/api/web-users", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "change_password",
          currentPassword,
          newPassword,
        }),
      });
      const body = (await response.json().catch(() => null)) as { ok?: boolean; error?: string } | null;
      if (!response.ok || !body?.ok) {
        setStatus({ kind: "error", message: body?.error || t("auth.passwordUpdateFailed") });
        return;
      }
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
      setShowCurrent(false);
      setShowNew(false);
      setShowConfirm(false);
      invalidateAccountModalPayload();
      setStatus({ kind: "ok", message: t("auth.passwordUpdated") });
      onChanged?.();
    } catch {
      setStatus({ kind: "error", message: t("auth.passwordUpdateFailed") });
    } finally {
      setBusy(false);
    }
  };

  const fields = [
    {
      id: currentId,
      name: "currentPassword",
      label: t("auth.currentPassword"),
      placeholder: t("auth.currentPassword"),
      autoComplete: "current-password",
      value: currentPassword,
      setValue: setCurrentPassword,
      visible: showCurrent,
      setVisible: setShowCurrent,
    },
    {
      id: newId,
      name: "newPassword",
      label: t("auth.newPassword"),
      placeholder: t("auth.newPasswordPlaceholder"),
      autoComplete: "new-password",
      value: newPassword,
      setValue: setNewPassword,
      visible: showNew,
      setVisible: setShowNew,
    },
    {
      id: confirmId,
      name: "confirmPassword",
      label: t("auth.confirmNewPassword"),
      placeholder: t("auth.confirmNewPasswordPlaceholder"),
      autoComplete: "new-password",
      value: confirmPassword,
      setValue: setConfirmPassword,
      visible: showConfirm,
      setVisible: setShowConfirm,
    },
  ] as const;

  return (
    <form
      data-web-user-change-password-form="true"
      className={className ? `settings-password-form ${className}` : "settings-password-form"}
      onSubmit={(event) => void handleSubmit(event)}
      noValidate
    >
      <div className="settings-password-fields">
        {fields.map((field) => {
          const toggleLabel = field.visible ? t("auth.hidePassword") : t("auth.showPassword");
          return (
            <div key={field.id} className="settings-password-field">
              <label htmlFor={field.id} className="settings-password-label">
                {field.label}
              </label>
              <div className="settings-password-input-wrap">
                <input
                  id={field.id}
                  name={field.name}
                  type={field.visible ? "text" : "password"}
                  value={field.value}
                  onChange={(event) => {
                    field.setValue(event.target.value);
                    if (!event.target.value) field.setVisible(false);
                    if (status) setStatus(null);
                  }}
                  placeholder={field.placeholder}
                  autoComplete={field.autoComplete}
                  disabled={busy}
                  className="settings-input settings-password-input"
                />
                <button
                  type="button"
                  className="settings-password-toggle"
                  aria-label={toggleLabel}
                  title={toggleLabel}
                  disabled={busy}
                  onPointerDown={(event) => event.preventDefault()}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => field.setVisible((prev) => !prev)}
                >
                  {field.visible ? <EyeOffIcon size={15} /> : <EyeIcon size={15} />}
                </button>
              </div>
            </div>
          );
        })}
      </div>

      <div className="settings-password-footer">
        <div className="settings-password-status-slot">
          {status && (
            <p
              role={status.kind === "error" ? "alert" : "status"}
              className={`settings-password-status ${status.kind === "error" ? "is-error" : "is-ok"}`}
            >
              {status.message}
            </p>
          )}
        </div>
        <ConfigButton
          type="submit"
          variant="primary"
          size="small"
          disabled={!canSubmit}
        >
          {busy ? t("auth.updatingPassword") : t("auth.updatePassword")}
        </ConfigButton>
      </div>
    </form>
  );
}
