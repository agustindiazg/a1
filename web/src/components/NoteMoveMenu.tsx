import { MenuItemIcon, MenuItemIndicator, MenuRadioGroup, MenuRadioItem, MenuSeparator, MenuSub, MenuSubContent, MenuSubTrigger } from "@ui-sdk/react/menu";
import { FolderInputIcon } from "lucide-react";
import { t, useLocale } from "@/lib/i18n";
import { prefsOf, useStore } from "@/lib/store";

/** "Move to" in a note's menu: private, or one of the projects. */
export function NoteMoveMenu({ projectId, onMove }: { projectId: number | null; onMove: (projectId: number | null) => void }) {
  const { projects } = useStore();
  const locale = useLocale();
  const targets = [...projects.values()].filter((p) => !prefsOf(p.id).archived);
  return (
    <MenuSub>
      <MenuSubTrigger>
        <MenuItemIcon>
          <FolderInputIcon />
        </MenuItemIcon>
        {t("notes.moveTo", locale)}
      </MenuSubTrigger>
      <MenuSubContent>
        <MenuRadioGroup
          name="note-place"
          value={projectId === null ? "private" : String(projectId)}
          onValueChange={(value) => onMove(value === "private" ? null : Number(value))}
        >
          <MenuRadioItem value="private" closeOnSelect>
            <MenuItemIndicator />
            {t("notes.private", locale)}
          </MenuRadioItem>
          <MenuSeparator />
          {targets.map((p) => (
            <MenuRadioItem key={p.id} value={String(p.id)} closeOnSelect>
              <MenuItemIndicator />
              {p.name}
            </MenuRadioItem>
          ))}
        </MenuRadioGroup>
      </MenuSubContent>
    </MenuSub>
  );
}
