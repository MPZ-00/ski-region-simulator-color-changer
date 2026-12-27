export type ErrorCode =
  | "not-a-zip"
  | "too-large"
  | "not-a-mod"
  | "unsupported-mod"
  | "already-repainted"
  | "bad-model"
  | "bad-texture"
  | "bad-color"
  | "bad-name"
  | "duplicate-color"
  | "color-exists"
  | "no-colors";

/** Carries a code instead of a sentence, so the page can show it in any language. */
export class ModError extends Error {
  constructor(
    readonly code: ErrorCode,
    readonly detail = "",
  ) {
    super(detail ? `${code}: ${detail}` : code);
  }
}
