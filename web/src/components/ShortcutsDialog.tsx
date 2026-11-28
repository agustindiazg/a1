import { Dialog, DialogBackdrop, DialogClose, DialogContent, DialogDescription, DialogTitle } from "@ui-sdk/react/dialog";
import { buttonVariants } from "@/components/ui/button";
import { actions, useStore } from "@/lib/store";

const groups: { title: string; items: { keys: string[]; label: string }[] }[] = [
  {
    title: "Navigation",
    items: [
      { keys: ["⌘", "K"], label: "Search & command palette" },
      { keys: ["⌘", "B"], label: "Toggle sidebar" },
      { keys: ["["], label: "Previous list" },
      { keys: ["]"], label: "Next list" },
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
      { keys: ["e", "Enter"], label: "Edit title" },
      { keys: ["o"], label: "Open / edit note" },
      { keys: ["d"], label: "Set due date" },
      { keys: ["Alt", "↑/↓"], label: "Reorder task or list" },
      { keys: ["Backspace"], label: "Delete task (with Undo)" },
    ],
  },
];

export function ShortcutsDialog() {
  const { shortcutsOpen } = useStore();

  return (
    <Dialog open={shortcutsOpen} onOpenChange={(next) => actions.setShortcutsOpen(next)}>
      <DialogBackdrop />
      <DialogContent className="max-w-md">
        <div className="flex flex-col gap-1">
          <DialogTitle className="text-lg font-semibold">Keyboard shortcuts</DialogTitle>
          <DialogDescription className="text-muted-foreground">
            Work without touching the mouse. Shortcuts pause while typing.
          </DialogDescription>
        </div>

        <div className="flex flex-col gap-4">
          {groups.map((g) => (
            <section key={g.title} className="flex flex-col gap-1.5">
              <h3 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">{g.title}</h3>
              <ul className="divide-y rounded-lg border text-sm">
                {g.items.map((item) => (
                  <li key={item.label} className="flex items-center justify-between gap-3 px-3 py-1.5">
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

        <div className="flex justify-end">
          <DialogClose className={buttonVariants({ variant: "outline" })}>Done</DialogClose>
        </div>
      </DialogContent>
    </Dialog>
  );
}
