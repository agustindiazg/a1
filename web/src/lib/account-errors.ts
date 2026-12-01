import { ApiRequestError } from "@/lib/api";
import { t, tf } from "@/lib/i18n";
import { GUEST_PREFIX, PASSWORD_MIN, USERNAME_MAX, USERNAME_PATTERN } from "../../../shared/types.ts";

export const isStatus = (err: unknown, status: number) => err instanceof ApiRequestError && err.status === status;
/**
 * A localized message for a failed request. Server messages are English, so known errors are
 * mapped to translated text by status (and a hint from the message); anything else uses `fallback`.
 */
export function messageOf(err: unknown, fallback: string): string {
  if (!(err instanceof ApiRequestError)) return fallback;
  const msg = err.message.toLowerCase();
  switch (err.status) {
    case 429: return t("err.tooMany");
    case 401: return t("val.wrongPassword");
    case 413: return t("err.photoTooBig");
    case 415: return t("err.photoType");
    case 409:
      if (msg.includes("another device")) return t("err.alreadySaved");
      return msg.includes("email") ? t("val.emailTaken") : t("val.usernameTaken");
    case 400:
      if (msg.includes("email")) return t("val.emailInvalid");
      if (msg.includes("display name")) return msg.includes("@") ? t("val.displayNameAt") : t("val.displayNameChars");
      if (msg.includes("reserved")) return t("val.usernameGuest");
      if (msg.includes("letter or number")) return t("val.usernameNoAlnum");
      if (msg.includes("username")) return t("val.usernameChars");
      if (msg.includes("password")) return tf("val.passwordMin", { min: PASSWORD_MIN });
      return fallback;
    default:
      return fallback;
  }
}

/**
 * A localized message for a failed sign-in, sign-up or guest request: tells apart a network
 * failure, an unreachable server (gateway errors) and a server bug instead of "Request failed (502)".
 */
export function authErrorMessage(err: unknown): string {
  if (!(err instanceof ApiRequestError)) {
    // fetch() rejects with a TypeError when the request never reaches the server.
    if (err instanceof TypeError || (typeof navigator !== "undefined" && navigator.onLine === false)) return t("err.offline");
    return t("err.unknown");
  }
  if (err.status === 401) return t("auth.wrongCredentials");
  if (err.status === 502 || err.status === 503 || err.status === 504) return t("err.serverDown");
  if (err.status >= 500) return t("err.server");
  return messageOf(err, t("err.unknown"));
}

/** Same rules as the server, so problems show while typing. */
export function usernameProblem(value: string): string | null {
  if (!value) return t("val.usernameRequired");
  if (value.length > USERNAME_MAX) return tf("val.tooLong", { max: USERNAME_MAX });
  if (!USERNAME_PATTERN.test(value)) return t("val.usernameChars");
  if (value.toLowerCase().startsWith(GUEST_PREFIX) || /^guest[_.-]/i.test(value)) return t("val.usernameGuest");
  if (!/[a-z0-9]/i.test(value)) return t("val.usernameNoAlnum");
  return null;
}
