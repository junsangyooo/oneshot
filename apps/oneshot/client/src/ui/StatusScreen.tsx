import { useState } from "react";
import { useT } from "../i18n";
import { Button, Icon, IconButton, TopBar } from "./kit";
import type { IconName } from "./kit";
import { SettingsModal } from "./SettingsSheet";

export type StatusAction = { label: string; primary?: boolean; onClick: () => void };
export type StatusTone = "info" | "error" | "warning";

type StatusScreenProps = {
  /** machine code, e.g. ROOM_NOT_FOUND — kept on the page root (`data-code`) for
   * support and tests, never shown: raw English caps mean nothing to a player */
  code?: string;
  tone: StatusTone;
  icon: IconName;
  title: string;
  message: string;
  spinner?: boolean;
  actions?: StatusAction[];
};

/* Shared full-screen status surface (SCR-STATE): icon, title, one-line reason
   and the primary action. */
export const StatusScreen = ({ code, tone, icon, title, message, spinner, actions = [] }: StatusScreenProps) => {
  const t = useT();
  const [settingsOpen, setSettingsOpen] = useState(false);
  return (
    <main className="scr scr--state" data-code={code}>
      <TopBar
        brand
        title="OneShot"
        actions={<IconButton icon="gear" label={t("home.config")} onClick={() => setSettingsOpen(true)} />}
      />
      <div className="state-body">
        <section className="state-card" role={tone === "info" ? "status" : "alert"}>
          <span className={`state-icon state-icon--${tone}`}>
            <Icon name={icon} className={spinner ? "ui-spin" : undefined} />
          </span>
          <h1 className="state-title">{title}</h1>
          {message ? <p className="state-msg">{message}</p> : null}
          {actions.length > 0 ? (
            <div className="state-actions">
              {actions.map((a) => (
                <Button key={a.label} kind={a.primary ? "primary" : "secondary"} onClick={a.onClick}>
                  {a.label}
                </Button>
              ))}
            </div>
          ) : null}
        </section>
      </div>
      <SettingsModal open={settingsOpen} onClose={() => setSettingsOpen(false)} />
    </main>
  );
};
