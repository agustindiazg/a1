import { ResponsiveSheet } from "@/components/ui/responsive-sheet";
import { t, useLocale } from "@/lib/i18n";
import { actions, useStore } from "@/lib/store";

const groups: { title: string; items: { keys: string[]; label: string }[] }[] = [
  {
    title: "Navigation",
    items: [
      { keys: ["⌘", "K"], label: "Search & command palette" },
      { keys: ["⌘", "B"], label: "Toggle sidebar" },
      { keys: ["["], label: "Previous project" },
      { keys: ["]"], label: "Next project" },
      { keys: ["?"], label: "Show keyboard shortcuts" },
    ],
  },
  {
    title: "Tasks",
    items: [
      { keys: ["n"], label: "New task" },
      { keys: ["j", "↓"], label: "Next task" },
      { keys: ["k", "↑"], label: "Previous task" },
      { keys: ["Space", "x"], label: "Toggle completed" },
      { keys: ["Enter"], label: "Open task details" },
      { keys: ["Esc"], label: "Close task details" },
      { keys: ["e"], label: "Edit title inline" },
      { keys: ["o"], label: "Edit note in details" },
      { keys: ["s"], label: "Add subtask in details" },
      { keys: ["d", "r"], label: "Date, time, reminder & repeat" },
      { keys: ["1–3", "0"], label: "Set priority (Low–High / None)" },
      { keys: ["p"], label: "Cycle priority" },
      { keys: ["Alt", "↑/↓"], label: "Reorder task or project" },
      { keys: ["Backspace"], label: "Delete task (with Undo)" },
    ],
  },
];

export function ShortcutsDialog() {
  const { shortcutsOpen } = useStore();
  const locale = useLocale();

  return (
    <ResponsiveSheet
      open={shortcutsOpen}
      onOpenChange={(next) => actions.setShortcutsOpen(next)}
      title={t("account.shortcuts", locale)}
      description="Work without touching the mouse. Shortcuts pause while typing."
      dialogClassName="max-w-md"
    >
      <div className="flex flex-col gap-4">
        {groups.map((g) => (
          <section key={g.title} className="flex flex-col gap-1.5">
            <h3 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">{g.title}</h3>
            <ul className="ios-grouped-card divide-y text-sm md:rounded-lg md:border md:bg-transparent">
              {g.items.map((item) => (
                <li key={item.label} className="flex items-center justify-between gap-3 px-3 py-2 md:py-1.5">
                  <span>{item.label}</span>
                  <span className="flex items-center gap-1">
                    {item.keys.map((k) => (
                      <kbd
                        key={k}
                        className="rounded border bg-muted px-1.5 py-0.5 font-mono text-[0.6875rem] text-muted-foreground"
                      >
                        {k}
                      </kbd>
                    ))}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </ResponsiveSheet>
  );
}
