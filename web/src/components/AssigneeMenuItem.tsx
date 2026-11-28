import { MenuItem } from "@ui-sdk/react/menu";
import { UserAvatar } from "@/components/ui/user-avatar";
import { displayName } from "@/lib/store";
import type { Member } from "../../../shared/types.ts";

/** One person in an "Assign to" submenu: photo, display name and @username. */
export function AssigneeMenuItem({ member, checked }: { member: Member; checked: boolean }) {
  const name = displayName(member);
  return (
    <MenuItem value={`assign:${member.id}`} label={name} className="gap-2">
      <UserAvatar user={member} size="xs" />
      <span className="flex min-w-0 flex-col">
        <span className="truncate">{name}</span>
        {member.displayName && <span className="truncate text-xs text-muted-foreground">@{member.username}</span>}
      </span>
      {checked && <span className="ml-auto pl-3 text-xs text-muted-foreground">✓</span>}
    </MenuItem>
  );
}
