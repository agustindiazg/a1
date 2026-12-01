import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { useAsyncOptions } from "@ui-sdk/react/async-options";
import {
  Combobox,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxGroup,
  ComboboxGroupLabel,
  ComboboxInput,
  ComboboxItem,
  ComboboxLabel,
  ComboboxList,
  ComboboxStatus,
  ComboboxTrigger,
  type ListData,
} from "@ui-sdk/react/combobox";
import { Dialog, DialogBackdrop, DialogClose, DialogContent, DialogDescription, DialogTitle } from "@ui-sdk/react/dialog";
import { Drawer, DrawerBackdrop, DrawerClose, DrawerContent, DrawerDescription, DrawerHandle, DrawerTitle } from "@ui-sdk/react/drawer";
import {
  CheckIcon,
  ChevronDownIcon,
  CopyIcon,
  CrownIcon,
  Link2Icon,
  Link2OffIcon,
  Loader2Icon,
  RefreshCwIcon,
  SearchIcon,
  Share2Icon,
  XIcon,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { confirm } from "@/components/ui/confirm";
import { toast } from "@/components/ui/toaster";
import { UserAvatar } from "@/components/ui/user-avatar";
import { ProjectGlyph } from "@/components/ProjectGlyph";
import { ApiRequestError } from "@/lib/api";
import { t, tf, useLocale } from "@/lib/i18n";
import { useIsMobile } from "@/lib/media";
import { actions, displayName, profileOf, useStore } from "@/lib/store";
import { cn } from "@/lib/utils";
import type { Project, Member, UserSearchResult } from "../../../shared/types.ts";

type Props = { project: Project; open: boolean; onOpenChange: (open: boolean) => void; onClosed?: () => void };

type Person = { value: string; label: string; disabled: boolean; user: UserSearchResult };

/** Combobox values are user ids (as strings): usernames can change at any time. */
const valueOf = (u: { id: number }) => String(u.id);

/** "@Bob " → "Bob": what the server searches for. */
const clean = (q: string) => q.trim().replace(/^@/, "").trim();

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

export function ShareDialog({ project, open, onOpenChange, onClosed }: Props) {
  const { user, onlineUsers } = useStore();
  const locale = useLocale();
  const isMobile = useIsMobile();
  const es = locale === "es";
  const isOwner = project.ownerId === user?.id;
  /** "Only me" projects: only the owner invites by username. The server checks too (403). */
  const canInvite = isOwner || project.invitePolicy !== "owner";
  // Losing the right to invite (live policy change) also hides any link loaded before.
  useEffect(() => {
    if (!canInvite) setInviteToken(null);
  }, [canInvite]);
  const owner = profileOf(project.ownerId);
  const helpId = useId();

  const search = useCallback(
    (q: string, options: { signal: AbortSignal }) => actions.searchUsers(project.id, q, options),
    [project.id],
  );
  const people = useAsyncOptions(search, { immediate: true, debounce: 200 });
  const [query, setQuery] = useState("");
  const [popupOpen, setPopupOpen] = useState(false);
  /** Invites on their way, by user id. */
  const [pending, setPending] = useState<ReadonlyMap<number, UserSearchResult>>(new Map());
  const [fresh, setFresh] = useState<ReadonlySet<number>>(new Set());
  const [error, setError] = useState("");
  const [announcement, setAnnouncement] = useState("");
  const [inviteToken, setInviteToken] = useState<string | null>(null);
  const [inviteBusy, setInviteBusy] = useState(false);

  // Refresh "your people" and invite link each time the dialog opens.
  const { reload } = people;
  const wasOpen = useRef(open);
  // Lets late results (an invite finishing after the dialog closed) be ignored.
  const isOpen = useRef(open);
  isOpen.current = open;
  const searchBox = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (open) {
      if (!wasOpen.current) reload();
      actions
        .getInvite(project.id)
        .then((token) => isOpen.current && setInviteToken(token))
        // 403: the owner switched to "Only me"; don't keep showing a link from before.
        .catch(() => isOpen.current && setInviteToken(null));
    }
    wasOpen.current = open;
  }, [open, reload, project.id]);

  const inviteUrl = inviteToken ? `${location.origin}/join/${inviteToken}` : null;

  async function createOrResetInvite() {
    setInviteBusy(true);
    setError("");
    try {
      const token = await actions.createInvite(project.id);
      if (!isOpen.current) return;
      setInviteToken(token);
      setAnnouncement("Invite link created.");
    } catch (err) {
      if (isOpen.current) setError(err instanceof Error ? err.message : "Couldn't create invite link");
    } finally {
      if (isOpen.current) setInviteBusy(false);
    }
  }

  async function disableInvite() {
    if (
      !(await confirm({
        title: "Disable invite link?",
        description: "Anyone with the old link won't be able to join. Current members keep access.",
        action: "Disable link",
        destructive: true,
      }))
    ) {
      return;
    }
    setInviteBusy(true);
    setError("");
    try {
      await actions.revokeInvite(project.id);
      if (!isOpen.current) return;
      setInviteToken(null);
      setAnnouncement("Invite link disabled.");
    } catch (err) {
      if (isOpen.current) setError(err instanceof Error ? err.message : "Couldn't disable invite link");
    } finally {
      if (isOpen.current) setInviteBusy(false);
    }
  }

  async function copyInviteLink() {
    if (!inviteUrl) return;
    try {
      await navigator.clipboard.writeText(inviteUrl);
      toast.success("Invite link copied");
    } catch {
      toast.info(inviteUrl);
    }
  }

  async function nativeShareInvite() {
    if (!inviteUrl || typeof navigator.share !== "function") return;
    try {
      await navigator.share({ title: `Join "${project.name}" on A1 Todo`, url: inviteUrl });
    } catch {
      // user cancelled share sheet
    }
  }

  const searching = people.query !== "";
  const choices = useMemo(() => {
    const hasAccess = (u: UserSearchResult) => project.members.some((m) => m.id === u.id) || pending.has(u.id);
    const all: Person[] = people.items.map((u) => ({ value: valueOf(u), label: displayName(u), disabled: hasAccess(u), user: u }));
    // Keep the server's order, but people who already have access go last.
    return [...all.filter((p) => !p.disabled), ...all.filter((p) => p.disabled)];
  }, [people.items, project.members, pending]);
  const failed = people.status === "error";
  const items: ListData<string, Person> = failed
    ? []
    : searching || choices.length === 0
      ? choices
      : [{ type: "group", label: "Your people", items: choices }];

  function changeQuery(next: string) {
    setQuery(next);
    people.setQuery(clean(next));
  }

  function openPopup(next: boolean) {
    setPopupOpen(next);
    if (next && failed) people.reload();
  }

  async function invite(value: string) {
    const person = choices.find((p) => p.value === value);
    if (!person || person.disabled) return;
    const { id } = person.user;
    changeQuery("");
    setError("");
    setPending((p) => new Map(p).set(id, person.user));
    try {
      // By id, not username: the person picked is the person invited, even after a rename.
      await actions.addMember(project.id, id);
      if (!isOpen.current) return;
      setAnnouncement(`Invited ${displayName(person.user)}.`);
      setFresh((s) => new Set(s).add(id));
      setTimeout(() => setFresh((s) => new Set([...s].filter((x) => x !== id))), 900);
    } catch (err) {
      if (!isOpen.current) return;
      // A server error carries a useful message; a network failure ("Failed to fetch") doesn't.
      // 403: the owner switched the project to "Only me" a moment ago.
      if (err instanceof ApiRequestError && err.status === 403) return setError(t("share.inviteForbidden"));
      const fromServer = err instanceof Error && !(err instanceof TypeError) && err.message;
      setError(fromServer || `Couldn't invite ${displayName(person.user)}. Try again.`);
    } finally {
      setPending((p) => new Map([...p].filter(([x]) => x !== id)));
    }
  }

  /** Remove someone, then keep focus in the dialog: the next ✕, the previous one, or the search box. */
  async function removeMember(member: Member, button: HTMLElement) {
    const row = button.closest("li");
    const neighbor = [row?.nextElementSibling, row?.previousElementSibling]
      .map((li) => li?.querySelector<HTMLElement>('button[aria-label^="Remove"]'))
      .find(Boolean);
    try {
      await actions.removeMember(project.id, member.id);
      (neighbor ?? searchBox.current?.querySelector("input"))?.focus();
    } catch (err) {
      setError(err instanceof Error ? err.message : `Couldn't remove ${displayName(member)}.`);
    }
  }

  /** Transfer ownership to another member after confirmation. */
  async function makeOwner(member: Member) {
    if (
      !(await confirm({
        title: `Make ${displayName(member)} the owner?`,
        description: `They'll be able to delete "${project.name}" and manage members. You'll stay on the project as a member.`,
        action: "Transfer ownership",
      }))
    ) {
      return;
    }
    setError("");
    try {
      await actions.transferOwnership(project.id, member.id);
      if (isOpen.current) setAnnouncement(`${displayName(member)} is now the owner.`);
    } catch (err) {
      if (isOpen.current) setError(err instanceof Error ? err.message : `Couldn't transfer ownership to ${displayName(member)}.`);
    }
  }

  const option = (p: Person) => <PersonOption key={p.value} person={p} pending={pending.has(p.user.id)} />;
  const pendingRows = [...pending].filter(([id]) => !project.members.some((m) => m.id === id));

  function handleOpenChange(next: boolean) {
    onOpenChange(next);
    if (!next) {
      changeQuery("");
      setError("");
      setAnnouncement("");
    }
  }

  const body = (
    <>
      {!canInvite ? (
        <div className="flex flex-col gap-1.5">
          <h3 className="text-sm font-medium">{t("share.invitePeople", locale)}</h3>
          <div role="note" className="flex flex-col gap-0.5 rounded-xl border border-dashed px-3 py-2.5">
            <p className="text-sm">{tf("share.onlyOwner", { name: owner ? `@${owner.username}` : t("common.deletedUser", locale) }, locale)}</p>
            <p className="text-xs text-muted-foreground">{t("share.onlyOwnerHint", locale)}</p>
          </div>
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
        </div>
      ) : (
        <Combobox
          items={items}
          filter={false}
          status={people.status}
          query={query}
          onQueryChange={(next, details) => {
            if (details.reason === "item-press") return; // invite() empties it
            if (details.reason === "input-change") setError("");
            changeQuery(next);
          }}
          value={null}
          onValueChange={(value) => value && void invite(value)}
          open={popupOpen}
          onOpenChange={openPopup}
          autoHighlight
          presentation="auto"
        >
          <div className="flex flex-col gap-1.5">
            <ComboboxLabel className="text-sm font-medium">{t("share.invitePeople", locale)}</ComboboxLabel>
            <div ref={searchBox} className="relative">
              <SearchIcon
                aria-hidden="true"
                className="pointer-events-none absolute top-1/2 left-3 z-10 size-4 -translate-y-1/2 text-muted-foreground"
              />
              <ComboboxInput
                placeholder={es ? "Buscar por usuario…" : "Search by username…"}
                autoCapitalize="none"
                autoComplete="off"
                spellCheck={false}
                maxLength={33}
                aria-describedby={helpId}
                onClick={() => openPopup(true)}
                className="h-11 rounded-xl border-0 bg-[var(--app-sheet-card)] pl-9 text-base shadow-none md:h-9 md:rounded-md md:border md:bg-background md:text-sm"
              />
              <ComboboxTrigger
                aria-label={es ? "Mostrar personas" : "Show people"}
                className="ios-row-menu-btn"
              >
                <ChevronDownIcon aria-hidden="true" />
              </ComboboxTrigger>
            </div>
            <p id={helpId} className="text-xs text-muted-foreground">
              {es
                ? "Buscá entre tus contactos o escribí el usuario exacto."
                : "Search your people, or type someone's exact username."}
            </p>
            {error && (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            )}
          </div>

          <ComboboxContent className="data-[presentation=sheet]:h-[70dvh]">
            <ComboboxStatus className="sr-only">
              {(s) => (failed ? "Couldn't search right now." : s.loading ? "Searching…" : `${s.count} ${s.count === 1 ? "person" : "people"}`)}
            </ComboboxStatus>
            <ComboboxEmpty>
              {(s) =>
                failed ? (
                  es ? "No pudimos buscar ahora." : "Couldn't search right now."
                ) : s.loading || !s.empty ? null : !clean(query) ? (
                  es ? "Buscá entre tus contactos o escribí un usuario exacto." : "Search your people or type an exact username."
                ) : (
                  <>
                    <p className="text-foreground">
                      {es ? `Nadie coincide con “${clean(query)}”.` : `No one matches “${clean(query)}”.`}
                    </p>
                    <p className="mt-1 text-xs">
                      {es
                        ? "Para personas con las que todavía no compartiste proyectos, escribí su usuario exacto."
                        : "For people you haven't shared with yet, type their exact username."}
                    </p>
                  </>
                )
              }
            </ComboboxEmpty>
            <ComboboxList>
              {failed ? null : searching || choices.length === 0 ? (
                choices.map(option)
              ) : (
                <ComboboxGroup>
                  <ComboboxGroupLabel className="px-2 pt-1.5 pb-1 text-[0.6875rem] font-medium tracking-wide text-muted-foreground uppercase">
                    {es ? "Tus contactos" : "Your people"}
                  </ComboboxGroupLabel>
                  {choices.map(option)}
                </ComboboxGroup>
              )}
            </ComboboxList>
          </ComboboxContent>
        </Combobox>
      )}

      {canInvite && (inviteUrl || isOwner) && (
        <section className="flex flex-col gap-2" aria-labelledby={`${helpId}-link`}>
          <h3 id={`${helpId}-link`} className="text-sm font-medium">
            {es ? "Enlace de invitación" : "Invite link"}
          </h3>
          {inviteUrl ? (
            <div className="ios-grouped-card flex flex-col gap-2.5 p-3.5 md:rounded-lg md:border md:bg-muted/30 md:p-2.5">
              <div className="flex items-center gap-2">
                <Link2Icon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
                <span className="min-w-0 flex-1 truncate font-mono text-xs text-muted-foreground">{inviteUrl}</span>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <Button type="button" size="sm" variant="secondary" className="h-8 rounded-full md:rounded-md" onClick={() => void copyInviteLink()}>
                  <CopyIcon />
                  {es ? "Copiar enlace" : "Copy link"}
                </Button>
                {typeof navigator !== "undefined" && typeof navigator.share === "function" && (
                  <Button type="button" size="sm" variant="secondary" className="h-8 rounded-full md:rounded-md" onClick={() => void nativeShareInvite()}>
                    <Share2Icon />
                    {t("project.share", locale)}
                  </Button>
                )}
                {isOwner && (
                  <>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="h-8 rounded-full text-muted-foreground md:rounded-md"
                      disabled={inviteBusy}
                      onClick={() => void createOrResetInvite()}
                    >
                      <RefreshCwIcon />
                      {es ? "Renovar" : "Reset"}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="h-8 rounded-full text-muted-foreground hover:text-destructive md:rounded-md"
                      disabled={inviteBusy}
                      onClick={() => void disableInvite()}
                    >
                      <Link2OffIcon />
                      {es ? "Desactivar" : "Disable"}
                    </Button>
                  </>
                )}
              </div>
            </div>
          ) : (
            <div className="ios-grouped-card flex items-center justify-between gap-3 px-4 py-3.5 md:rounded-lg md:border md:border-dashed md:bg-transparent md:px-3 md:py-2.5">
              <p className="text-[13px] leading-snug text-muted-foreground md:text-xs">
                {es ? "Cualquiera con el enlace puede sumarse a este proyecto." : "Anyone with the link can join this project."}
              </p>
              <Button type="button" size="sm" variant="secondary" className="shrink-0 rounded-full px-3.5 md:rounded-md" disabled={inviteBusy} onClick={() => void createOrResetInvite()}>
                <Link2Icon />
                {es ? "Crear enlace" : "Create link"}
              </Button>
            </div>
          )}
        </section>
      )}

      <section className="flex flex-col gap-2" aria-labelledby={`${helpId}-access`}>
        <h3 id={`${helpId}-access`} className="text-sm font-medium">
          {es ? `Personas con acceso · ${project.members.length}` : `People with access · ${project.members.length}`}
        </h3>
        <ul className="ios-grouped-card flex flex-col divide-y md:rounded-lg md:border md:bg-transparent md:shadow-none" aria-labelledby={`${helpId}-access`}>
          {project.members.map((m) => (
            <MemberRow
              key={m.id}
              member={m}
              you={m.id === user?.id}
              online={m.id !== user?.id && onlineUsers.has(m.id)}
              fresh={fresh.has(m.id)}
            >
              {m.id === project.ownerId ? (
                <Badge variant="secondary">{es ? "Dueño" : "Owner"}</Badge>
              ) : isOwner ? (
                <div className="flex items-center gap-0.5">
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    title={`Make ${displayName(m)} the owner`}
                    aria-label={`Make ${displayName(m)} the owner`}
                    onClick={() => void makeOwner(m)}
                  >
                    <CrownIcon />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={`Remove ${displayName(m)}`}
                    onClick={(event) => void removeMember(m, event.currentTarget)}
                  >
                    <XIcon />
                  </Button>
                </div>
              ) : null}
            </MemberRow>
          ))}
          {pendingRows.map(([id, person]) => (
            <MemberRow key={`pending-${id}`} member={person} you={false} fresh={false}>
              <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
                <Loader2Icon aria-hidden="true" className="size-3.5 motion-safe:animate-spin" />
                {es ? "Invitando…" : "Inviting…"}
              </span>
            </MemberRow>
          ))}
        </ul>
      </section>

      <p className="sr-only" aria-live="polite">
        {announcement}
      </p>
    </>
  );

  if (isMobile) {
    return (
      <Drawer
        side="bottom"
        open={open}
        onOpenChangeComplete={(next) => !next && onClosed?.()}
        onOpenChange={handleOpenChange}
      >
        <DrawerBackdrop className="bg-black/35" />
        {/* Opened from a menu or button: don't auto-focus the search input and pop the keyboard immediately. */}
        <DrawerContent initialFocus="content" className="ios-sheet ios-modal-sheet">
          <div className="flex flex-col items-center pt-2.5 pb-1.5">
            <DrawerHandle aria-label={tf("share.title", { name: project.name }, locale)} />
          </div>
          <div className="flex items-start justify-between gap-3 px-5 pt-1 pb-3">
            <div className="min-w-0 flex-1">
              <DrawerTitle className="flex min-w-0 items-center gap-2 text-[20px] leading-snug font-bold tracking-[-0.02em]">
                {(project.icon || project.color) && <ProjectGlyph project={project} fallback={null} className="text-base" />}
                <span className="truncate">{tf("share.title", { name: project.name }, locale)}</span>
              </DrawerTitle>
              <DrawerDescription className="mt-1 text-[13px] leading-snug text-muted-foreground">
                {es ? "Todos acá ven los cambios de este proyecto en vivo." : "Everyone here sees changes to this project live."}
              </DrawerDescription>
            </div>
            <DrawerClose className="ios-sheet-close" aria-label={t("projects.done", locale)}>
              <XIcon aria-hidden="true" />
            </DrawerClose>
          </div>
          <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto overscroll-y-contain px-5 pt-1 pb-6">
            {body}
          </div>
        </DrawerContent>
      </Drawer>
    );
  }

  return (
    <Dialog
      open={open}
      onOpenChangeComplete={(next) => !next && onClosed?.()}
      onOpenChange={handleOpenChange}
    >
      <DialogBackdrop />
      {/* Opened from a menu counts as opened by code, which would focus the input and raise a phone's keyboard. */}
      <DialogContent initialFocus={matchMedia("(pointer: coarse)").matches ? "content" : undefined}>
        <div className="flex flex-col gap-1.5">
          <DialogTitle className="flex min-w-0 items-center gap-2 text-lg font-semibold">
            {(project.icon || project.color) && <ProjectGlyph project={project} fallback={null} className="text-base" />}
            <span className="truncate">{tf("share.title", { name: project.name }, locale)}</span>
          </DialogTitle>
          <DialogDescription className="text-muted-foreground">
            {es ? "Todos acá ven los cambios de este proyecto en vivo." : "Everyone here sees changes to this project live."}
          </DialogDescription>
        </div>

        {body}

        <div className="flex justify-end">
          <DialogClose className={buttonVariants({ variant: "outline" })}>{t("projects.done", locale)}</DialogClose>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function PersonOption({ person, pending }: { person: Person; pending: boolean }) {
  const { user } = person;
  const note = person.disabled
    ? pending
      ? "inviting"
      : "already has access"
    : user.sharedProjects > 0
      ? `shares ${plural(user.sharedProjects, "project")}`
      : null;
  // "Ana, @ana" with a display name; just "@bob" without one (not "bob, @bob").
  const name = user.displayName ? `${user.displayName}, @${user.username}` : `@${user.username}`;
  return (
    <ComboboxItem
      value={person.value}
      label={person.label}
      disabled={person.disabled}
      aria-label={note ? `${name}, ${note}` : name}
      className="gap-2.5 py-1.5 in-data-[presentation=sheet]:min-h-11"
    >
      <UserAvatar user={user} size="sm" />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate font-medium">{displayName(user)}</span>
        {user.displayName && <span className="truncate text-xs text-muted-foreground">@{user.username}</span>}
      </span>
      {person.disabled && !pending ? (
        <span className="flex items-center gap-1 text-xs text-muted-foreground">
          Has access
          <CheckIcon aria-hidden="true" className="size-3.5" />
        </span>
      ) : user.sharedProjects > 0 ? (
        <span className="text-xs text-muted-foreground">Shares {plural(user.sharedProjects, "project")}</span>
      ) : null}
    </ComboboxItem>
  );
}

type MemberRowProps = { member: Member; you: boolean; online?: boolean; fresh: boolean; children: ReactNode };

function MemberRow({ member, you, online = false, fresh, children }: MemberRowProps) {
  const locale = useLocale();
  return (
    <li className={cn("flex items-center gap-3 px-3 py-2 transition-colors duration-500", fresh && "bg-muted duration-0")}>
      <div className="relative">
        <UserAvatar user={member} size="md" />
        {online && (
          <span aria-hidden="true" className="absolute right-0 bottom-0 size-2.5 rounded-full bg-success ring-2 ring-background" />
        )}
      </div>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate font-medium">
          {displayName(member)}
          {you && <span className="font-normal text-muted-foreground"> {t("common.you", locale)}</span>}
        </span>
        <span className="truncate text-xs text-muted-foreground">
          @{member.username}
          {online && ` · ${t("people.online", locale)}`}
        </span>
      </span>
      {children}
    </li>
  );
}
