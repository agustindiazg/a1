import { useState, type ReactNode } from "react";
import { Switch, SwitchThumb } from "@ui-sdk/react/switch";
import { LayoutGridIcon } from "lucide-react";
import { LinkList, useVisibleLinks } from "@/components/LinksView";
import { byRecent, NoteList } from "@/components/NoteList";
import { ResponsiveSheet } from "@/components/ui/responsive-sheet";
import { t, tf, useLocale } from "@/lib/i18n";
import { useIsMobile } from "@/lib/media";
import { storageGet, storageSet } from "@/lib/storage";
import { actions, useStore } from "@/lib/store";

const sections = ["notes", "links"] as const;
type Section = (typeof sections)[number];
const RECENT_LIMIT = 5;
const label = { notes: "home.recentNotes", links: "home.recentLinks" } as const;

/** Like native Home, recent sections are opt-in and local to this device. */
export function useHomeRecents(userId: number | undefined) {
  const key = `home-recents:${userId}`;
  const [visible, setVisible] = useState<Section[]>(() => {
    const stored = storageGet(key)?.split(",") ?? [];
    return sections.filter((section) => stored.includes(section));
  });
  function toggle(section: Section) {
    const next = visible.includes(section) ? visible.filter((value) => value !== section) : [...visible, section];
    setVisible(next);
    storageSet(key, next.join(","));
  }
  return { visible, toggle };
}

export function CustomizeMobileHome({ visible, toggle }: ReturnType<typeof useHomeRecents>) {
  const locale = useLocale();
  const mobile = useIsMobile();
  const [open, setOpen] = useState(false);
  const title = t("home.customize", locale);
  return (
    <>
      <button type="button" aria-label={title} className="ios-glass-circle-btn liquid-glass" onClick={() => setOpen(true)}>
        <LayoutGridIcon aria-hidden="true" />
      </button>
      {mobile && open && (
        <ResponsiveSheet open onOpenChange={setOpen} title={title} description={t("home.local", locale)} footer={null}>
          <div className="ios-grouped-card">
            {sections.map((section) => (
              <div key={section} className="ios-grouped-row flex min-h-12 items-center justify-between gap-4 px-4 py-2 text-base">
                <span>{t(label[section], locale)}</span>
                <Switch
                  aria-label={t(label[section], locale)}
                  checked={visible.includes(section)}
                  onCheckedChange={() => toggle(section)}
                >
                  <SwitchThumb />
                </Switch>
              </div>
            ))}
          </div>
        </ResponsiveSheet>
      )}
    </>
  );
}

export function MobileHomeRecents({ visible }: { visible: Section[] }) {
  const mobile = useIsMobile();
  if (!mobile) return null;
  return (
    <>
      {visible.includes("notes") && <RecentNotes />}
      {visible.includes("links") && <RecentLinks />}
    </>
  );
}

function RecentNotes() {
  const { notes } = useStore();
  const recent = [...notes.values()].sort(byRecent).slice(0, RECENT_LIMIT);
  if (recent.length === 0) return null;
  return <RecentSection kind="notes" total={notes.size}><NoteList notes={recent} /></RecentSection>;
}

function RecentLinks() {
  const { links } = useVisibleLinks();
  if (!links?.length) return null;
  return <RecentSection kind="links" total={links.length}><LinkList links={links.slice(0, RECENT_LIMIT)} showPlace /></RecentSection>;
}

function RecentSection({ kind, total, children }: { kind: Section; total: number; children: ReactNode }) {
  const locale = useLocale();
  const title = t(label[kind], locale);
  return (
    <section className="flex flex-col gap-2" aria-label={title}>
      <h2 className="px-2 text-xs font-semibold tracking-wide text-muted-foreground uppercase">{title}</h2>
      {children}
      {total > RECENT_LIMIT && (
        <button type="button" className="min-h-11 self-start px-2 text-sm font-medium text-[var(--app-tint)]" onClick={() => actions.selectView(kind)}>
          {tf(kind === "notes" ? "home.allNotes" : "home.allLinks", { count: total }, locale)}
        </button>
      )}
    </section>
  );
}
