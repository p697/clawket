/** Written in by build.mjs from the one list of languages, `apps/mobile/src/i18n/supported-locales.js`. */
declare const CLAWKET_LANGUAGES: readonly { readonly code: string; readonly rtl?: true }[];
/** The names of the pictures in `img/`. */
declare const CLAWKET_PICTURES: readonly string[];
/** The drawing of the cat, `apps/mobile/src/brand/companion.json`. An ear turns around its `pivot`. */
declare const CLAWKET_CAT: {
  readonly width: number;
  readonly height: number;
  readonly parts: readonly {
    readonly role: string;
    readonly d: string;
    readonly transform?: string;
    readonly pivot?: { readonly x: number; readonly y: number };
  }[];
  readonly eyes: readonly { readonly x: number; readonly y: number; readonly width: number; readonly height: number; readonly rx: number }[];
};

interface Window {
  /** Set by the script `lang/<code>.js`. */
  clawketWords?: import('@clawket/inbox').Catalog;
  /** Not in TypeScript's DOM library yet, and absent from the older engines the page runs in. */
  trustedTypes?: {
    createPolicy(
      name: string,
      rules: { createScriptURL(value: string): string },
    ): { createScriptURL(value: string): string };
  };
}

declare module '*.css';
