import { Avatar, AvatarFallback, AvatarImage } from "@ui-sdk/react/avatar";
import { displayName } from "@/lib/store";
import { cn, initials } from "@/lib/utils";
import { avatarUrl, type Profile } from "../../../../shared/types.ts";

const sizes = {
  xs: "size-6 text-[0.5625rem]",
  sm: "size-7 text-[0.625rem]",
  md: "size-8 text-xs",
  lg: "size-10 text-sm",
  xl: "size-20 text-2xl",
} as const;

export type UserAvatarSize = keyof typeof sizes;

type Props = {
  /** Undefined for someone we know nothing about: shows a neutral placeholder. */
  user: Pick<Profile, "id" | "username" | "displayName" | "avatarVersion"> | undefined;
  size?: UserAvatarSize;
  /**
   * Decorative by default, because a name is shown next to almost every avatar.
   * Pass `labelled` where the avatar stands alone, so it's announced by the person's name.
   */
  labelled?: boolean;
  className?: string;
};

/** A person's photo (see avatarUrl()), or their initials while it loads, fails, or when they have none. */
export function UserAvatar({ user, size = "md", labelled = false, className }: Props) {
  const name = user ? displayName(user) : "";
  return (
    <Avatar
      className={cn("shrink-0 overflow-hidden rounded-full select-none", sizes[size], className)}
      role={labelled ? "img" : undefined}
      aria-label={labelled ? name : undefined}
      aria-hidden={labelled ? undefined : true}
    >
      {user && user.avatarVersion != null && (
        // Keyed so a new photo starts in its loading state instead of keeping the old "loaded" flag.
        <AvatarImage key={user.avatarVersion} src={avatarUrl(user.id, user.avatarVersion)} alt="" className="size-full object-cover" />
      )}
      <AvatarFallback className="font-medium">{name ? initials(name) : "?"}</AvatarFallback>
    </Avatar>
  );
}
