// Lightweight reactive i18n (English & Español), persisted in localStorage.

import { useSyncExternalStore } from "react";
import { storageGet, storageSet } from "./storage";

export type Locale = "en" | "es";

const LOCALE_KEY = "locale";

function detectLocale(): Locale {
  const saved = storageGet(LOCALE_KEY);
  if (saved === "en" || saved === "es") return saved;
  return typeof navigator !== "undefined" && navigator.language.toLowerCase().startsWith("es") ? "es" : "en";
}

let currentLocale: Locale = detectLocale();
const listeners = new Set<() => void>();

export function getLocale(): Locale {
  return currentLocale;
}

export function setLocale(next: Locale): void {
  if (next === currentLocale) return;
  currentLocale = next;
  storageSet(LOCALE_KEY, next);
  if (typeof document !== "undefined") document.documentElement.lang = next;
  for (const l of listeners) l();
}

export function useLocale(): Locale {
  return useSyncExternalStore(
    (l) => (listeners.add(l), () => listeners.delete(l)),
    () => currentLocale,
  );
}

const dict = {
  en: {
    "status.live": "Live",
    "status.connecting": "Reconnecting…",
    "status.offline": "Offline",
    "nav.search": "Search…",
    "nav.today": "Today",
    "nav.upcoming": "Upcoming",
    "nav.assigned": "Assigned to me",
    "nav.lists": "Lists",
    "nav.archived": "Archived",
    "nav.newList": "New list",
    "nav.createList": "Create list",
    "account.theme": "Theme",
    "account.density": "Density",
    "account.language": "Language",
    "account.apiTokens": "API tokens…",
    "account.shortcuts": "Keyboard shortcuts",
    "account.signOut": "Sign out",
    "theme.system": "System",
    "theme.light": "Light",
    "theme.dark": "Dark",
    "density.comfortable": "Comfortable",
    "density.compact": "Compact",
    "list.share": "Share",
    "list.rename": "Rename…",
    "list.completedTasks": "Completed tasks",
    "list.uncheckAll": "Uncheck all",
    "list.clearCompleted": "Clear completed…",
    "list.copyMarkdown": "Copy as Markdown",
    "list.muteAlerts": "Mute live alerts",
    "list.unmuteAlerts": "Unmute live alerts",
    "list.pushOn": "Disable push notifications",
    "list.pushOff": "Enable push notifications",
    "list.archive": "Archive list",
    "list.unarchive": "Unarchive list",
    "list.leave": "Leave list…",
    "list.delete": "Delete list…",
    "task.addPlaceholder": "Add a task…",
    "task.addPlaceholderShared": "Add a task… (tip: @username to assign)",
    "task.add": "Add",
    "task.edit": "Edit",
    "task.addNote": "Add note",
    "task.editNote": "Edit note",
    "task.dueDate": "Due date",
    "task.assignTo": "Assign to",
    "task.moveTo": "Move to…",
    "task.delete": "Delete",
    "task.allDone": "All done. 🎉",
    "task.empty": "Nothing here yet. Add your first task above.",
    "auth.welcome": "Welcome back",
    "auth.createAccount": "Create your account",
    "auth.subtitle": "Shared todo lists that update live on every device.",
    "auth.username": "Username",
    "auth.password": "Password",
    "auth.signIn": "Sign in",
    "auth.createAccountBtn": "Create account",
    "auth.tryGuest": "Try it as a guest",
    "auth.guestNote": "No account needed. You get a random guest username.",
  },
  es: {
    "status.live": "En vivo",
    "status.connecting": "Reconectando…",
    "status.offline": "Sin conexión",
    "nav.search": "Buscar…",
    "nav.today": "Hoy",
    "nav.upcoming": "Próximos",
    "nav.assigned": "Asignadas a mí",
    "nav.lists": "Listas",
    "nav.archived": "Archivadas",
    "nav.newList": "Nueva lista",
    "nav.createList": "Crear lista",
    "account.theme": "Tema",
    "account.density": "Densidad",
    "account.language": "Idioma",
    "account.apiTokens": "Tokens de API…",
    "account.shortcuts": "Atajos de teclado",
    "account.signOut": "Cerrar sesión",
    "theme.system": "Sistema",
    "theme.light": "Claro",
    "theme.dark": "Oscuro",
    "density.comfortable": "Cómoda",
    "density.compact": "Compacta",
    "list.share": "Compartir",
    "list.rename": "Renombrar…",
    "list.completedTasks": "Completadas",
    "list.uncheckAll": "Desmarcar todas",
    "list.clearCompleted": "Limpiar completadas…",
    "list.copyMarkdown": "Copiar como Markdown",
    "list.muteAlerts": "Silenciar alertas en vivo",
    "list.unmuteAlerts": "Activar alertas en vivo",
    "list.pushOn": "Desactivar notificaciones push",
    "list.pushOff": "Activar notificaciones push",
    "list.archive": "Archivar lista",
    "list.unarchive": "Desarchivar lista",
    "list.leave": "Salir de la lista…",
    "list.delete": "Eliminar lista…",
    "task.addPlaceholder": "Agregar una tarea…",
    "task.addPlaceholderShared": "Agregar tarea… (tip: @usuario para asignar)",
    "task.add": "Agregar",
    "task.edit": "Editar",
    "task.addNote": "Agregar nota",
    "task.editNote": "Editar nota",
    "task.dueDate": "Fecha límite",
    "task.assignTo": "Asignar a",
    "task.moveTo": "Mover a…",
    "task.delete": "Eliminar",
    "task.allDone": "Todo listo. 🎉",
    "task.empty": "Todavía no hay nada acá. Agregá tu primera tarea arriba.",
    "auth.welcome": "Te damos la bienvenida",
    "auth.createAccount": "Creá tu cuenta",
    "auth.subtitle": "Listas compartidas que se actualizan en vivo en cada dispositivo.",
    "auth.username": "Usuario",
    "auth.password": "Contraseña",
    "auth.signIn": "Iniciar sesión",
    "auth.createAccountBtn": "Crear cuenta",
    "auth.tryGuest": "Probar como invitado",
    "auth.guestNote": "Sin registro. Te damos un usuario invitado al azar.",
  },
} as const;

export type I18nKey = keyof typeof dict.en;

export function t(key: I18nKey, locale = currentLocale): string {
  return dict[locale][key];
}

if (typeof document !== "undefined") document.documentElement.lang = currentLocale;
