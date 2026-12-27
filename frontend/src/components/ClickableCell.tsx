import type { ReactNode } from "react";

export function ClickableCell({
  className = "",
  onClick,
  title,
  children,
}: {
  className?: string;
  onClick: () => void;
  title?: string;
  children: ReactNode;
}) {
  return (
    <span
      className={`clickable-cell ${className}`}
      role="button"
      tabIndex={0}
      title={title}
      onClick={(event) => {
        event.stopPropagation();
        onClick();
      }}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onClick();
        }
      }}
    >
      {children}
    </span>
  );
}
