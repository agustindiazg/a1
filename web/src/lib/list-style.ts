// List icon and color helpers (see "list settings (Phase 3)" in shared/types.ts).

import type { I18nKey } from "./i18n";
import { INVITE_POLICIES, LIST_COLORS, LIST_ICON_MAX_UNITS, type List, type ListColor } from "../../../shared/types.ts";

/** The theme-aware CSS color for a list color (variables in styles.css). */
export function listColorVar(color: ListColor): string {
  return `var(--list-${color})`;
}

export const listColorKey: Record<ListColor, I18nKey> = {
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

// Exactly one emoji from Unicode's RGI list, same as the server. `new RegExp` because the `v`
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
 * LIST_ICON_MAX_UNITS UTF-16 units, one RGI emoji; a text-style symbol (☺) gets U+FE0F added.
 */
export function parseListIcon(raw: string): string | null {
  const value = raw.trim();
  if (!value || value.length > LIST_ICON_MAX_UNITS) return null;
  if (!SINGLE_EMOJI) return looksLikeEmoji(value) ? value : null;
  if (SINGLE_EMOJI.test(value)) return value;
  if (SINGLE_EMOJI.test(value + "\uFE0F")) return value + "\uFE0F";
  return null;
}

/** A curated set for the picker: common list topics. */
export const LIST_EMOJIS = [
  "📋", "✅", "📝", "📌", "⭐", "🔥", "💡", "🎯",
  "🛒", "🍎", "🥦", "🍳", "☕", "🍷", "🎁", "🎉",
  "🏠", "🧹", "🧺", "🔧", "🌱", "🐶", "👶", "❤️",
  "💼", "💻", "📚", "🎓", "💰", "📈", "📞", "📅",
  "✈️", "🧳", "🚗", "🏃", "💪", "🎵", "🎮", "🎨",
];

/**
 * A list from the server or from an older offline cache, which predates icon, color and
 * invitePolicy: missing or unknown values fall back to the defaults.
 */
export function normalizeList(list: List): List {
  const raw = list as Partial<List> & List;
  return {
    ...list,
    icon: typeof raw.icon === "string" && raw.icon ? raw.icon : null,
    color: raw.color && (LIST_COLORS as readonly string[]).includes(raw.color) ? raw.color : null,
    invitePolicy: raw.invitePolicy && (INVITE_POLICIES as readonly string[]).includes(raw.invitePolicy) ? raw.invitePolicy : "members",
  };
}
