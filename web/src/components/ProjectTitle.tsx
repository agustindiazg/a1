import { useRef, useState, type KeyboardEvent } from "react";
import { ProjectGlyph } from "@/components/ProjectGlyph";
import { t, useLocale } from "@/lib/i18n";
import { actions } from "@/lib/store";
import { cn } from "@/lib/utils";
import type { Project } from "../../../shared/types.ts";

// The same box in both states, so the name doesn't move when it becomes editable.
const nameBox = "-ml-1.5 min-w-0 rounded-lg px-1.5 py-1 outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset";

function NameInput({ project, onDone }: { project: Project; onDone: (byKeyboard: boolean) => void }) {
  const locale = useLocale();
  const [name, setName] = useState(project.name);
  const finished = useRef(false);

  function finish(save: boolean, byKeyboard: boolean) {
    if (finished.current) return; // closing it also blurs it
    finished.current = true;
    const next = name.trim();
    // A rejected name is rolled back and explained by the store.
    if (save && next && next !== project.name) void actions.updateProject(project.id, { name: next }).catch(() => {});
    onDone(byKeyboard);
  }

  function onKeyDown(event: KeyboardEvent) {
    if (event.nativeEvent.isComposing) return;
    if (event.key !== "Enter" && event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    finish(event.key === "Enter", true);
  }

  return (
    <input
      autoFocus value={name} maxLength={100} autoComplete="off" enterKeyHint="done" aria-label={t("projectSettings.name", locale)}
      onFocus={(event) => event.target.select()} onChange={(event) => setName(event.target.value)}
      onBlur={() => finish(true, false)} onKeyDown={onKeyDown}
      className={cn(nameBox, "flex-1 bg-muted/60 tracking-[inherit]")}
    />
  );
}

/** The project's name as the page heading. Clicking it renames the project in place. */
export function ProjectTitle({ project }: { project: Project }) {
  const locale = useLocale();
  const heading = useRef<HTMLHeadingElement>(null);
  const [editing, setEditing] = useState(false);

  function done(byKeyboard: boolean) {
    setEditing(false);
    if (byKeyboard) heading.current?.focus();
  }

  return (
    <h1
      ref={heading} tabIndex={-1} data-list-heading
      className="flex min-w-0 flex-1 items-center gap-2 text-2xl leading-tight font-semibold tracking-[-0.03em] outline-none md:tracking-[-0.025em]"
    >
      {/* With a cover, the emoji is above, over its edge. */}
      {(project.icon ? !project.cover : project.color) && <ProjectGlyph project={project} size="lg" fallback={null} />}
      {editing ? (
        <NameInput project={project} onDone={done} />
      ) : (
        <button
          type="button" title={t("project.renameHint", locale)} onClick={() => setEditing(true)}
          className={cn(nameBox, "cursor-text truncate text-left transition-colors md:hover:bg-muted/60")}
        >
          {project.name}
        </button>
      )}
    </h1>
  );
}
