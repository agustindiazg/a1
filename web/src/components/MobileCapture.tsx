import { useRef, useState, type FormEvent } from "react";
import { Drawer, DrawerBackdrop, DrawerClose, DrawerContent, DrawerHandle, DrawerTitle, DrawerTrigger } from "@ui-sdk/react/drawer";
import { PlusIcon } from "lucide-react";
import { actions, prefsOf, useStore } from "@/lib/store";
import { storageGet, storageSet } from "@/lib/storage";
import { todayIso } from "@/lib/dates";
import { useLocale } from "@/lib/i18n";
import { Button, buttonVariants } from "@/components/ui/button";

/** Mounted per account: drafts never cross account boundaries. */
export function MobileCapture({ userId }: { userId: number }) {
  const { lists, currentListId, view } = useStore();
  const es = useLocale() === "es";
  const key = `capture:${userId}`;
  const [title, setTitle] = useState(() => storageGet(key) ?? "");
  const [listId, setListId] = useState<number | null>(null);
  const [date, setDate] = useState("");
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const sending = useRef(false);
  const available = [...lists.values()].filter(l => !prefsOf(l.id).archived);
  const selected = available.find(l => l.id === listId) ?? available.find(l => l.id === currentListId) ?? available[0];
  function changeOpen(next: boolean) {
    if (sending.current) return;
    if (next) {
      setListId(selected?.id ?? null);
      setDate(view === "today" ? todayIso() : "");
      setError("");
    }
    setOpen(next);
  }
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (sending.current || !selected || !title.trim()) return;
    sending.current = true;
    setPending(true);
    setError("");
    try {
      const ok = await actions.addTask(selected.id, title.trim(), { dueDate: date || null });
      if (ok) {
        setTitle("");
        storageSet(key, "");
        setOpen(false);
      } else setError(es ? "No se pudo guardar. Tu borrador sigue acá." : "Could not save. Your draft is still here.");
    } catch {
      setError(es ? "No se pudo guardar. Volvé a intentar." : "Could not save. Try again.");
    } finally { sending.current = false; setPending(false); }
  }
  return <Drawer side="bottom" open={open} onOpenChange={changeOpen}>
    <DrawerTrigger className="mobile-capture-trigger" disabled={!available.length} aria-label={es ? "Nueva tarea" : "New task"}>
      <PlusIcon aria-hidden="true" /><span>{es ? "Nueva tarea" : "New task"}</span>
    </DrawerTrigger>
    <DrawerBackdrop className="bg-black/30" />
    <DrawerContent className="capture-sheet">
      <DrawerHandle aria-label={es ? "Ajustar panel" : "Resize sheet"} />
      <div className="flex items-center justify-between gap-4">
        <DrawerTitle>{es ? "Nueva tarea" : "New task"}</DrawerTitle>
        <DrawerClose disabled={pending} className={buttonVariants({ variant: "ghost" })}>{es ? "Cerrar" : "Close"}</DrawerClose>
      </div>
      <form onSubmit={submit} className="flex flex-col gap-4">
        <label className="flex flex-col gap-2">
          <span>{es ? "Tarea" : "Task"}</span>
          <input autoFocus required maxLength={500} value={title} disabled={pending} enterKeyHint="done"
            placeholder={es ? "¿Qué querés hacer?" : "What do you want to do?"}
            onChange={e => { setTitle(e.target.value); storageSet(key, e.target.value); }} />
        </label>
        <label className="flex flex-col gap-2"><span>{es ? "Lista" : "List"}</span>
          <select value={selected?.id ?? ""} disabled={pending} onChange={e => setListId(Number(e.target.value))}>
            {available.map(l => <option key={l.id} value={l.id}>{l.name}</option>)}
          </select>
        </label>
        <label className="flex flex-col gap-2"><span>{es ? "Fecha (opcional)" : "Date (optional)"}</span>
          <input type="date" value={date} disabled={pending} onChange={e => setDate(e.target.value)} />
        </label>
        {error && <p role="alert" className="text-destructive">{error}</p>}
        <Button type="submit" disabled={pending || !title.trim() || !selected}>
          {pending ? (es ? "Guardando…" : "Saving…") : (es ? "Agregar tarea" : "Add task")}
        </Button>
      </form>
    </DrawerContent>
  </Drawer>;
}
