import { useSyncExternalStore } from "react";

// Include Safari's standalone flag for Home Screen launches on older iOS versions.
const standalone = matchMedia("(display-mode: standalone)");
const phone = matchMedia("(max-width: 767px)");
function snapshot() {
  return phone.matches && (standalone.matches || (navigator as Navigator & { standalone?: boolean }).standalone === true);
}
function subscribe(listener: () => void) {
  standalone.addEventListener("change", listener);
  phone.addEventListener("change", listener);
  return () => {
    standalone.removeEventListener("change", listener);
    phone.removeEventListener("change", listener);
  };
}
export function useInstalledPhone() {
  return useSyncExternalStore(subscribe, snapshot, () => false);
}
