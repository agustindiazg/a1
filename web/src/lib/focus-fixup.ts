import { useLayoutEffect, useRef, type FocusEvent } from "react";

type FocusedRow = { row: HTMLElement; project: HTMLElement; index: number };

/**
 * When the focused task row leaves the DOM (checked into another section, hidden, removed by
 * someone else), focus the next row, else the previous one, else the project's heading.
 * Spread the returned handlers on the element around the task projects.
 */
export function useFocusFixup() {
  const focused = useRef<FocusedRow | null>(null);

  useLayoutEffect(() => {
    const f = focused.current;
    if (!f || f.row.isConnected) return;
    focused.current = null;
    if (document.activeElement && document.activeElement !== document.body) return;
    const rows = f.project.isConnected ? [...f.project.querySelectorAll<HTMLElement>(":scope > li[data-task-id]")] : [];
    (rows[f.index] ?? rows[f.index - 1] ?? document.querySelector<HTMLElement>("[data-list-heading]"))?.focus();
  });

  return {
    onFocus(e: FocusEvent) {
      const row = e.target instanceof Element ? e.target.closest<HTMLElement>("li[data-task-id]") : null;
      const project = row?.parentElement;
      focused.current = row && project ? { row, project, index: [...project.children].indexOf(row) } : null;
    },
    onBlur(e: FocusEvent) {
      if (e.relatedTarget && e.currentTarget.contains(e.relatedTarget)) return; // onFocus takes over
      const row = focused.current?.row;
      // A blur caused by the row's removal keeps the record, so the layout effect can move focus.
      queueMicrotask(() => {
        if (row?.isConnected && focused.current?.row === row) focused.current = null;
      });
    },
  };
}
