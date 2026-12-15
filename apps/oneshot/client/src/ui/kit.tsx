import { memo, useEffect, useId, useRef, useState } from "react";
import type { ButtonHTMLAttributes, ReactNode, Ref } from "react";
import type { GameId } from "@oneshot/shared";
import { avatarSrc, EMPTY_SEAT_ID, resolveAvatar } from "../design/avatars";
import { GAME_THUMB_IDS, gameMeta, gameThumb } from "../design/games";
import { useT } from "../i18n";
import { useTheme } from "../theme";
import { GAME_GLYPHS, UI_ICONS } from "./icons.generated";
import type { IconName } from "./icons.generated";
import { useLatest } from "./useLatest";

/* =========================================================
   UI kit — the shared primitives of the pop/arcade design.
   Styled only with the generated tokens (design/kit.css).
   Names follow the Figma component names (product/인계.md §4).
   Both themes render the same DOM; only tokens and the icon
   set differ.
   ========================================================= */

const cx = (...parts: Array<string | false | null | undefined>): string =>
  parts.filter(Boolean).join(" ");

/* ---------- Icon (Phosphor in pop, Pixelarticons in arcade) ---------- */
export type { IconName };

export const Icon = ({ name, className }: { name: IconName; className?: string }) => {
  const theme = useTheme((s) => s.theme);
  const src = UI_ICONS[name][theme];
  return (
    <svg
      className={cx("ui-icon", className)}
      viewBox={src.viewBox}
      fill="currentColor"
      aria-hidden="true"
      focusable="false"
      dangerouslySetInnerHTML={{ __html: src.inner }}
    />
  );
};

/* ---------- Button ---------- */
export type ButtonKind = "primary" | "secondary" | "ghost" | "danger" | "danger-outline";
export type ButtonSize = "sm" | "md" | "lg";

type ButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, "type"> & {
  kind?: ButtonKind;
  size?: ButtonSize;
  icon?: IconName;
  /** in-flight: shows a spinner and ignores presses */
  loading?: boolean;
  block?: boolean;
  type?: "button" | "submit";
};

export const Button = ({
  kind = "secondary",
  size = "md",
  icon,
  loading = false,
  block = false,
  type = "button",
  className,
  disabled,
  children,
  ...rest
}: ButtonProps) => (
  <button
    {...rest}
    type={type}
    className={cx(
      "ui-btn",
      `ui-btn--${kind}`,
      `ui-btn--${size}`,
      block && "ui-btn--block",
      className,
    )}
    disabled={disabled || loading}
    aria-busy={loading || undefined}
  >
    {loading ? <Icon name="spinner" className="ui-spin" /> : icon ? <Icon name={icon} /> : null}
    <span className="ui-btn__label">{children}</span>
  </button>
);

/* Icon-only button. `label` is required: it is the accessible name and tooltip. */
export const IconButton = ({
  icon,
  label,
  className,
  ...rest
}: Omit<ButtonHTMLAttributes<HTMLButtonElement>, "type" | "children"> & {
  icon: IconName;
  label: string;
}) => (
  <button
    {...rest}
    type="button"
    className={cx("ui-iconbtn", className)}
    aria-label={label}
    title={label}
  >
    <Icon name={icon} />
  </button>
);

/* ---------- Chip ---------- */
export type ChipKind =
  | "info"
  | "turn"
  | "adult"
  | "skip"
  | "timer"
  | "progress"
  | "vote"
  | "warning"
  | "me"
  | "last";

/** a link that leaves the app (opens a new tab), with the "external" mark after the text */
export const ExternalLink = ({
  href,
  children,
  className,
}: {
  href: string;
  children: ReactNode;
  className?: string;
}) => (
  <a className={cx("ui-extlink", className)} href={href} target="_blank" rel="noopener noreferrer">
    <span>{children}</span>
    <Icon name="external" />
  </a>
);

export const Chip = ({
  kind = "info",
  icon,
  className,
  children,
}: {
  kind?: ChipKind;
  icon?: IconName;
  className?: string;
  children: ReactNode;
}) => (
  <span className={cx("ui-chip", `ui-chip--${kind}`, className)}>
    {icon ? <Icon name={icon} /> : null}
    <span>{children}</span>
  </span>
);

/* ---------- TextField ---------- */
export const TextField = ({
  label,
  value,
  onChange,
  onBlur,
  error,
  hint,
  maxLength,
  placeholder,
  autoFocus,
  inputRef,
  className,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  onBlur?: () => void;
  error?: string | null;
  hint?: string;
  maxLength?: number;
  placeholder?: string;
  autoFocus?: boolean;
  inputRef?: Ref<HTMLInputElement>;
  className?: string;
}) => {
  const id = useId();
  const noteId = `${id}-note`;
  return (
    <div className={cx("ui-field", error && "is-error", className)}>
      <label className="ui-field__label" htmlFor={id}>
        {label}
      </label>
      <input
        id={id}
        ref={inputRef}
        className="ui-input"
        type="text"
        value={value}
        maxLength={maxLength}
        placeholder={placeholder}
        autoFocus={autoFocus}
        autoComplete="off"
        aria-invalid={error ? true : undefined}
        aria-describedby={error || hint ? noteId : undefined}
        onChange={(e) => onChange(e.currentTarget.value)}
        onBlur={onBlur}
      />
      {error ? (
        <span id={noteId} className="ui-field__error" role="alert">
          {error}
        </span>
      ) : hint ? (
        <span id={noteId} className="ui-field__hint">
          {hint}
        </span>
      ) : null}
    </div>
  );
};

/* Room-code variant: N visual cells over ONE real input, so paste, IME,
   backspace and Enter behave like any text field. */
export const CodeField = ({
  label,
  value,
  onChange,
  length,
  error,
  hint,
  inputRef,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  length: number;
  error?: string | null;
  hint?: string;
  inputRef?: Ref<HTMLInputElement>;
}) => {
  const id = useId();
  const noteId = `${id}-note`;
  const [focused, setFocused] = useState(false);
  return (
    <div className={cx("ui-field ui-code", error && "is-error")}>
      <label className="ui-field__label" htmlFor={id}>
        {label}
      </label>
      <div className={cx("ui-code__cells", focused && "is-focused")}>
        {Array.from({ length }, (_, i) => (
          <span
            key={i}
            aria-hidden="true"
            className={cx(
              "ui-code__cell",
              value[i] ? "is-filled" : null,
              focused && i === Math.min(value.length, length - 1) ? "is-caret" : null,
            )}
          >
            {/* empty: a CSS dot, so the numeral face is not fetched for a placeholder */}
            {value[i] ?? null}
          </span>
        ))}
        <input
          id={id}
          ref={inputRef}
          className="ui-code__input"
          type="text"
          value={value}
          /* no maxLength: a pasted invite link must reach onChange whole,
             the screen takes the code out of it */
          autoComplete="off"
          enterKeyHint="go"
          autoCapitalize="characters"
          autoCorrect="off"
          spellCheck={false}
          aria-invalid={error ? true : undefined}
          aria-describedby={error || hint ? noteId : undefined}
          onChange={(e) => onChange(e.currentTarget.value)}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
        />
      </div>
      {error ? (
        <span id={noteId} className="ui-field__error" role="alert">
          {error}
        </span>
      ) : hint ? (
        <span id={noteId} className="ui-field__hint">
          {hint}
        </span>
      ) : null}
    </div>
  );
};

/* ---------- Stepper ---------- */
export const Stepper = ({
  label,
  value,
  min,
  max,
  onChange,
  decreaseLabel,
  increaseLabel,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  onChange: (value: number) => void;
  decreaseLabel: string;
  increaseLabel: string;
}) => (
  <div className="ui-stepper" role="group" aria-label={label}>
    <IconButton
      icon="minus"
      label={decreaseLabel}
      disabled={value <= min}
      onClick={() => onChange(value - 1)}
    />
    <output className="ui-stepper__value" aria-live="polite">
      {value}
    </output>
    <IconButton
      icon="plus"
      label={increaseLabel}
      disabled={value >= max}
      onClick={() => onChange(value + 1)}
    />
  </div>
);

/* ---------- Segmented ---------- */
export const Segmented = <T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: Array<{ value: T; label: ReactNode }>;
  value: T;
  onChange: (value: T) => void;
}) => (
  <div className="ui-seg" role="radiogroup" aria-label={label}>
    {options.map((o) => (
      <button
        key={o.value}
        type="button"
        role="radio"
        aria-checked={o.value === value}
        className={cx("ui-seg__opt", o.value === value && "is-on")}
        onClick={() => onChange(o.value)}
      >
        {o.label}
      </button>
    ))}
  </div>
);

/* ---------- Toggle ---------- */
export const Toggle = ({
  label,
  checked,
  onChange,
  onLabel,
  offLabel,
}: {
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  onLabel: string;
  offLabel: string;
}) => (
  <button
    type="button"
    role="switch"
    aria-checked={checked}
    aria-label={label}
    className={cx("ui-toggle", checked && "is-on")}
    onClick={() => onChange(!checked)}
  >
    <span className="ui-toggle__track" aria-hidden="true">
      <span className="ui-toggle__knob" />
    </span>
    <span className="ui-toggle__state">{checked ? onLabel : offLabel}</span>
  </button>
);

/* ---------- Avatar (character) ----------
   Always drawn in the VIEWER's theme: sticker art in pop, pixel art in arcade.
   The backing stays neutral; the character's colour is the player's colour. */
export type AvatarSize = "sm" | "md" | "lg";

export const Avatar = ({
  avatarKey,
  size = "md",
  empty = false,
  className,
}: {
  avatarKey?: string | null;
  size?: AvatarSize;
  /** the empty-seat placeholder art */
  empty?: boolean;
  className?: string;
}) => {
  const theme = useTheme((s) => s.theme);
  const t = useT();
  const id = empty ? EMPTY_SEAT_ID : resolveAvatar(avatarKey).id;
  return (
    <span className={cx("ui-avatar", `ui-avatar--${size}`, empty && "is-empty", className)}>
      <img
        src={avatarSrc(id, theme)}
        alt={empty ? "" : t(`avatar.${id}`)}
        width={AVATAR_ART_PX}
        height={AVATAR_ART_PX}
        decoding="async"
        draggable={false}
      />
    </span>
  );
};

/* ---------- NickText ----------
   A nickname that must fit one line. Two people in a room can differ only by the
   number the server appends to a repeated name ("민수" and "민수2", however long
   the name is), so a long name that ends in digits keeps those digits and is cut
   before them: "가나다라마…2". Any other name gets a plain end ellipsis. */
const NICK_SPLIT_FROM = 5;
const NICK_SUFFIX = /\d{1,3}$/;

export const NickText = ({ name, className }: { name: string; className?: string }) => {
  const suffix = name.length >= NICK_SPLIT_FROM ? NICK_SUFFIX.exec(name)?.[0] : undefined;
  if (!suffix || suffix.length === name.length) {
    return <span className={cx("ui-nick", className)}>{name}</span>;
  }
  return (
    <span className={cx("ui-nick ui-nick--split", className)}>
      <span className="ui-nick__head">{name.slice(0, -suffix.length)}</span>
      <span className="ui-nick__tail">{suffix}</span>
    </span>
  );
};

/* ---------- PlayerSeat ---------- */
export type SeatLayout = "card" | "tile" | "compact";

export const PlayerSeat = ({
  nickname,
  avatarKey,
  layout = "card",
  me = false,
  host = false,
  tempHost = false,
  offline = false,
  watching = false,
  status,
  onPress,
  pressLabel,
}: {
  nickname: string;
  avatarKey: string;
  layout?: SeatLayout;
  me?: boolean;
  /** room host: a flag. (The crown is reserved for the king game.) */
  host?: boolean;
  tempHost?: boolean;
  offline?: boolean;
  /** sitting the next game out: an eye on the avatar (visible in every layout) */
  watching?: boolean;
  status?: string;
  /** makes the seat a button (e.g. host opening the kick confirm) */
  onPress?: () => void;
  pressLabel?: string;
}) => {
  const t = useT();
  const flagged = host || tempHost;
  // cards: the "me" chip sits on the status line, so the name keeps the whole
  // width (a 4-letter name next to the chip was cut on a phone)
  const meOnStatus = me && layout === "card" && !!status;
  const body = (
    <>
      <span className="ui-seat__face">
        <Avatar avatarKey={avatarKey} size={layout === "card" ? "md" : "sm"} />
        {flagged ? (
          <span className="ui-seat__flag" title={t(tempHost && !host ? "role.temp" : "role.host")}>
            <Icon name="flag" />
          </span>
        ) : null}
        {offline ? (
          <span className="ui-seat__off" title={t("status.offline")}>
            <Icon name="offline" />
          </span>
        ) : watching ? (
          <span className="ui-seat__off ui-seat__watch" title={t("lobby.sitOut.status")}>
            <Icon name="eye" />
          </span>
        ) : null}
      </span>
      <span className="ui-seat__body">
        <span className="ui-seat__name">
          {me && !meOnStatus ? <Chip kind="me">{t("seat.me")}</Chip> : null}
          <NickText className="ui-seat__nick" name={nickname} />
        </span>
        {status ? (
          <span className="ui-seat__status">
            {meOnStatus ? <Chip kind="me">{t("seat.me")}</Chip> : null}
            <span>{status}</span>
          </span>
        ) : null}
      </span>
    </>
  );
  const className = cx(
    "ui-seat",
    `ui-seat--${layout}`,
    me && "is-me",
    flagged && "is-host",
    offline && "is-off",
    watching && "is-watching",
  );
  return onPress ? (
    <button
      type="button"
      className={cx(className, "is-pressable")}
      onClick={onPress}
      aria-label={pressLabel}
    >
      {body}
    </button>
  ) : (
    <div className={className}>{body}</div>
  );
};

/* ---------- TopBar ---------- */
export const TopBar = ({
  title,
  sub,
  brand = false,
  actions,
}: {
  title: ReactNode;
  sub?: ReactNode;
  /** the product wordmark instead of a screen title */
  brand?: boolean;
  actions?: ReactNode;
}) => (
  <header className="ui-topbar">
    <div className="ui-topbar__text">
      <span className={cx("ui-topbar__title", brand && "ui-topbar__title--brand")}>{title}</span>
      {sub ? <span className="ui-topbar__sub">{sub}</span> : null}
    </div>
    {actions ? <div className="ui-topbar__actions">{actions}</div> : null}
  </header>
);

/* Intrinsic sizes of the theme art (scripts/optimize-images.mjs). Given as
   width/height so the box is reserved before the file arrives; CSS sets the
   drawn size. */
const AVATAR_ART_PX = 192;
const THUMB_ART_PX = 256;

/* ---------- Game art ---------- */
/* Thumbnail for 48px and up. Only games listed in GAME_THUMB_IDS have a PNG;
   the rest draw their inline glyph (or the glyph character) and request nothing. */
export const GameThumb = ({
  id,
  className,
  lazy = false,
}: {
  id: GameId;
  className?: string;
  /** below the fold (game lists): fetch only when it scrolls near */
  lazy?: boolean;
}) => {
  const theme = useTheme((s) => s.theme);
  const hasArt = GAME_THUMB_IDS.has(id);
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [id, theme]);
  return (
    <span className={cx("ui-thumb", className)} data-art={hasArt && !failed ? "png" : "glyph"}>
      {failed || !hasArt ? (
        <GameGlyph id={id} className="ui-thumb__glyph" />
      ) : (
        <img
          src={gameThumb(id, theme)}
          alt=""
          width={THUMB_ART_PX}
          height={THUMB_ART_PX}
          loading={lazy ? "lazy" : undefined}
          decoding="async"
          draggable={false}
          onError={() => setFailed(true)}
        />
      )}
    </span>
  );
};

/* Inline glyph for small spots (inherits text colour). */
export const GameGlyph = ({ id, className }: { id: GameId; className?: string }) => {
  const theme = useTheme((s) => s.theme);
  const src = GAME_GLYPHS[id]?.[theme];
  if (!src) {
    return (
      // a character glyph drawn inside an svg so it scales with its box like the drawn glyphs do
      <svg
        className={cx("ui-icon ui-icon--char", className)}
        viewBox="0 0 24 24"
        aria-hidden="true"
        focusable="false"
      >
        <text
          x="12"
          y="12.5"
          textAnchor="middle"
          dominantBaseline="central"
          fontSize="21"
          fill="currentColor"
        >
          {gameMeta(id).glyph}
        </text>
      </svg>
    );
  }
  return (
    <svg
      className={cx("ui-icon", className)}
      viewBox={src.viewBox}
      fill="currentColor"
      aria-hidden="true"
      focusable="false"
      dangerouslySetInnerHTML={{ __html: src.inner }}
    />
  );
};

/* ---------- GameCard ---------- */
export const GameCard = ({
  id,
  title,
  meta,
  adult = false,
  selected = false,
  onPress,
}: {
  id: GameId;
  title: string;
  /** "2명~ · 10~30분" */
  meta: string;
  adult?: boolean;
  selected?: boolean;
  onPress?: () => void;
}) => {
  const body = (
    <>
      <span className="ui-gamecard__art">
        <GameThumb id={id} lazy />
        {selected ? (
          <span className="ui-gamecard__check">
            <Icon name="check" />
          </span>
        ) : null}
      </span>
      {/* fixed-height title row: the 19+ chip must not make its card taller */}
      <span className="ui-gamecard__head">
        <span className="ui-gamecard__name">{title}</span>
        {adult ? <Chip kind="adult">19+</Chip> : null}
      </span>
      <span className="ui-gamecard__meta">
        <Icon name="users" />
        <span>{meta}</span>
      </span>
    </>
  );
  const className = cx("ui-gamecard", selected && "is-selected");
  return onPress ? (
    <button type="button" className={className} aria-pressed={selected} onClick={onPress}>
      {body}
    </button>
  ) : (
    <div className={className}>{body}</div>
  );
};

/* ---------- Sheet / Modal ----------
   One overlay primitive: a bottom sheet on phones, a centred modal from 600px,
   and (variant "side") a right-hand panel from 1180px. Head and foot stay
   fixed; only the body scrolls, so the confirm button never leaves the screen.
   Use it for ONE person's decision — never to wait on other players. */
const FOCUSABLE =
  'button:not([disabled]), [href], input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

const SheetView = ({
  open,
  onClose,
  title,
  variant = "auto",
  foot,
  className,
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  variant?: "auto" | "side" | "dialog";
  foot?: ReactNode;
  className?: string;
  children: ReactNode;
}) => {
  const t = useT();
  const titleId = useId();
  const panelRef = useRef<HTMLDivElement | null>(null);
  // The listener is bound once per open, but Esc must call the onClose of the
  // CURRENT render: the one from the opening render closes over old state
  // (the settings sheet saved the nickname as it was when it opened).
  const onCloseRef = useLatest(onClose);

  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement as HTMLElement | null;
    panelRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onCloseRef.current();
        return;
      }
      // Tab stays inside the open sheet (the page behind it is inert to the keyboard)
      const panel = panelRef.current;
      if (e.key !== "Tab" || !panel) return;
      const stops = [...panel.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
        (el) => el.offsetParent !== null,
      );
      const first = stops[0];
      const last = stops[stops.length - 1];
      if (!first || !last) {
        e.preventDefault();
        return;
      }
      const active = document.activeElement;
      const inside = active instanceof Node && panel.contains(active) && active !== panel;
      if (e.shiftKey && (!inside || active === first)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && (!inside || active === last)) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      previous?.focus?.();
    };
  }, [open, onCloseRef]);

  if (!open) return null;
  return (
    <div
      className={cx("ui-scrim", `ui-scrim--${variant}`)}
      role="presentation"
      onMouseDown={onClose}
    >
      <div
        ref={panelRef}
        className={cx("ui-sheet", `ui-sheet--${variant}`, className)}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <span className="ui-sheet__grabber" aria-hidden="true" />
        <div className="ui-sheet__head">
          <h2 id={titleId} className="ui-sheet__title">
            {title}
          </h2>
          <IconButton icon="close" label={t("action.close")} onClick={onClose} />
        </div>
        <div className="ui-sheet__body">{children}</div>
        {foot ? <div className="ui-sheet__foot">{foot}</div> : null}
      </div>
    </div>
  );
};

/* A closed sheet draws nothing whatever its props: a screen that re-renders
   with its sheets closed (every room update) skips them. Open, it always renders. */
const bothClosed = (a: { open: boolean }, b: { open: boolean }): boolean => !a.open && !b.open;
export const Sheet = memo(SheetView, bothClosed);

/* Confirm for a destructive / irreversible action. */
const ConfirmDialogView = ({
  open,
  onClose,
  onConfirm,
  title,
  body,
  confirmLabel,
  cancelLabel,
}: {
  open: boolean;
  onClose: () => void;
  onConfirm: () => void;
  title: string;
  body: string;
  confirmLabel: string;
  cancelLabel: string;
}) => (
  <Sheet
    open={open}
    onClose={onClose}
    title={title}
    variant="dialog"
    foot={
      <div className="ui-confirm__actions">
        <Button onClick={onClose}>{cancelLabel}</Button>
        <Button
          kind="danger"
          onClick={() => {
            onClose();
            onConfirm();
          }}
        >
          {confirmLabel}
        </Button>
      </div>
    }
  >
    <p className="ui-text">{body}</p>
  </Sheet>
);
export const ConfirmDialog = memo(ConfirmDialogView, bothClosed);

/* ---------- Toast ---------- */
const TOAST_DISMISS_MS = 4000;

export const Toast = ({
  message,
  onClose,
  passive = false,
}: {
  message: string | null;
  onClose: () => void;
  /** game screens: shown over the top bar and never takes a tap — the hand,
   * the number pad and the dock under it stay usable while it is up */
  passive?: boolean;
}) => {
  useEffect(() => {
    if (message == null) return;
    const id = setTimeout(onClose, TOAST_DISMISS_MS);
    return () => clearTimeout(id);
  }, [message, onClose]);

  if (!message) return null;
  return passive ? (
    <div className="ui-toast ui-toast--passive" role="status">
      {message}
    </div>
  ) : (
    <button className="ui-toast" type="button" role="status" onClick={onClose}>
      {message}
    </button>
  );
};

/* ---------- Banner ---------- */
export const Banner = ({
  kind = "warning",
  icon,
  action,
  children,
}: {
  kind?: "warning" | "info";
  icon?: IconName;
  action?: ReactNode;
  children: ReactNode;
}) => (
  <div className={cx("ui-banner", `ui-banner--${kind}`)} role="status">
    {icon ? <Icon name={icon} /> : null}
    <span className="ui-banner__text">{children}</span>
    {action}
  </div>
);

/* ---------- EmptyState ---------- */
export const EmptyState = ({
  icon,
  title,
  action,
}: {
  icon?: IconName;
  title: string;
  action?: ReactNode;
}) => (
  <div className="ui-empty">
    {icon ? <Icon name={icon} /> : null}
    <p className="ui-empty__title">{title}</p>
    {action}
  </div>
);
