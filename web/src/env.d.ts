/// <reference types="vite/client" />

declare const __APP_BUILD_ID__: string;

interface ImportMetaEnv {
  readonly VITE_APP_ENV?: string;
  /** "1" turns on the store's runtime invariant checks in a production build (the UI tests' build). */
  readonly VITE_A1_INVARIANTS?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
