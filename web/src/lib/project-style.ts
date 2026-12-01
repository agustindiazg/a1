// Project icon and color helpers (see "project settings (Phase 3)" in shared/types.ts).

import type { I18nKey } from "./i18n";
import { INVITE_POLICIES, PROJECT_COLORS, PROJECT_ICON_MAX_UNITS, type Project, type ProjectColor } from "../../../shared/types.ts";

/** The theme-aware CSS color for a project color (variables in styles.css). */
export function projectColorVar(color: ProjectColor): string {
  return `var(--project-${color})`;
}

export const projectColorKey: Record<ProjectColor, I18nKey> = {
  gray: "color.gray",
  red: "color.red",
  orange: "color.orange",
  yellow: "color.yellow",
  green: "color.green",
  blue: "color.blue",
  purple: "color.purple",
  pink: "color.pink",
};

/** Emoji like the server accepts: Extended_Pictographic, plus flags (🇦🇷) and keycaps (1️⃣), which aren't. */
function looksLikeEmoji(value: string): boolean {
  return /\p{Extended_Pictographic}/u.test(value) || /^\p{Regional_Indicator}{2}$/u.test(value) || /^[0-9#*]\uFE0F?\u20E3$/u.test(value);
}

// Exactly one emoji from Unicode's RGI project, same as the server. `new RegExp` because the `v`
// flag is newer than the TypeScript target; browsers without it fall back to accepting and
// letting the server decide.
const SINGLE_EMOJI: RegExp | null = (() => {
  try {
    return new RegExp("^\\p{RGI_Emoji}$", "v");
  } catch {
    return null;
  }
})();

/**
 * The icon to send, or null if `raw` isn't exactly one emoji. Mirrors the server: trimmed, at most
 * PROJECT_ICON_MAX_UNITS UTF-16 units, one RGI emoji; a text-style symbol (☺) gets U+FE0F added.
 */
export function parseProjectIcon(raw: string): string | null {
  const value = raw.trim();
  if (!value || value.length > PROJECT_ICON_MAX_UNITS) return null;
  if (!SINGLE_EMOJI) return looksLikeEmoji(value) ? value : null;
  if (SINGLE_EMOJI.test(value)) return value;
  if (SINGLE_EMOJI.test(value + "\uFE0F")) return value + "\uFE0F";
  return null;
}

/** A curated set for the picker: common project topics. */
export const PROJECT_EMOJIS = [
  "📋", "✅", "📝", "📌", "⭐", "🔥", "💡", "🎯",
  "🛒", "🍎", "🥦", "🍳", "☕", "🍷", "🎁", "🎉",
  "🏠", "🧹", "🧺", "🔧", "🌱", "🐶", "👶", "❤️",
  "💼", "💻", "📚", "🎓", "💰", "📈", "📞", "📅",
  "✈️", "🧳", "🚗", "🏃", "💪", "🎵", "🎮", "🎨",
];

/**
 * A project from the server or from an older offline cache, which predates icon, color and
 * invitePolicy: missing or unknown values fall back to the defaults.
 */
export function normalizeProject(project: Project): Project {
  const raw = project as Partial<Project> & Project;
  return {
    ...project,
    icon: typeof raw.icon === "string" && raw.icon ? raw.icon : null,
    color: raw.color && (PROJECT_COLORS as readonly string[]).includes(raw.color) ? raw.color : null,
    invitePolicy: raw.invitePolicy && (INVITE_POLICIES as readonly string[]).includes(raw.invitePolicy) ? raw.invitePolicy : "members",
  };
}
