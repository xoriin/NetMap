import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

const MENU_ITEMS = '[role^="menuitem"]:not(:disabled)';

/** Toolbar button that opens a panel. Closes on an outside click or Escape. */
export function ToolbarPopover({
  label,
  ariaLabel,
  className,
  buttonClassName = "nm-btn",
  panelClassName = "nm-menu-panel nm-menu-panel--fields",
  align = "start",
  menu = false,
  children,
}: {
  label: ReactNode;
  ariaLabel?: string;
  className?: string;
  buttonClassName?: string;
  panelClassName?: string;
  align?: "start" | "end";
  menu?: boolean;
  children: ReactNode | ((close: () => void) => ReactNode);
}) {
  const [open, setOpen] = useState(false);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const panel = panelRef.current;
    if (!open || !panel) return;
    const fit = () => {
      panel.style.marginLeft = "";
      const box = panel.getBoundingClientRect();
      panel.style.setProperty("--nm-menu-space", `${Math.max(200, window.innerHeight - box.top - 28)}px`);
      const over = Math.max(0, Math.ceil(box.right - (document.documentElement.clientWidth - 8)));
      panel.style.setProperty("--nm-menu-shift", `${over}px`);
      if (over > 0) panel.style.marginLeft = `-${over}px`;
    };
    fit();
    if (menu) (panel.querySelector<HTMLElement>('[aria-checked="true"]') ?? panel.querySelector<HTMLElement>(MENU_ITEMS))?.focus();
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
  }, [open, menu]);

  useEffect(() => {
    if (!open) return;
    function onPointerDown(event: PointerEvent) {
      if (!wrapperRef.current?.contains(event.target as Node)) setOpen(false);
    }
    // Capture phase, so an open picker inside the panel is still there to take Escape first.
    function onEscape(event: globalThis.KeyboardEvent) {
      if (event.key !== "Escape" || panelRef.current?.querySelector(".nm-swatch-list")) return;
      event.stopPropagation();
      setOpen(false);
      buttonRef.current?.focus();
    }
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onEscape, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onEscape, true);
    };
  }, [open]);

  function onMenuKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (!menu) return;
    if (event.key === "Tab") {
      setOpen(false);
      return;
    }
    const items = [...event.currentTarget.querySelectorAll<HTMLElement>(MENU_ITEMS)];
    const current = items.indexOf(document.activeElement as HTMLElement);
    const next = { ArrowDown: (current + 1) % items.length, ArrowUp: (current - 1 + items.length) % items.length, Home: 0, End: items.length - 1 }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    items[next]?.focus();
  }

  return (
    <div className={`nm-menu${className ? ` ${className}` : ""}`} ref={wrapperRef}>
      <button
        ref={buttonRef}
        type="button"
        className={`${buttonClassName}${open && !buttonClassName.includes("nm-btn--primary") ? " nm-btn--active" : ""}`}
        aria-label={ariaLabel}
        aria-haspopup={menu ? "menu" : undefined}
        aria-expanded={open}
        onClick={() => setOpen((current) => !current)}
      >
        {label}
      </button>
      {open && (
        <div className={`${panelClassName}${align === "end" ? " nm-menu-panel--end" : ""}`} ref={panelRef} role={menu ? "menu" : undefined}
          onKeyDown={onMenuKeyDown} onClick={menu ? () => setOpen(false) : undefined}>
          {typeof children === "function" ? children(() => setOpen(false)) : children}
        </div>
      )}
    </div>
  );
}

/** `checked` marks an item as one of several choices, with the current one ticked. */
export function ToolbarMenuItem({ icon, disabled, checked, onClick, children }: { icon: ReactNode; disabled?: boolean; checked?: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" role={checked === undefined ? "menuitem" : "menuitemradio"} aria-checked={checked} className="nm-menu-item" disabled={disabled} onClick={onClick}>
      {icon}
      {children}
    </button>
  );
}
