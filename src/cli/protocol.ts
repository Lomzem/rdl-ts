/** What the main thread asks the worker to do. A side without a file does not exist. */
export interface Request {
  readonly before?: string;
  readonly after?: string;
  /** False if a file is a temporary copy from git, because its includes are not next to it. */
  readonly includes: boolean;
  readonly width: number;
  /** Shows each change. Otherwise a long report ends with the number of hidden lines. */
  readonly full: boolean;
}
export type Outcome =
  | { readonly kind: "identical" }
  | { readonly kind: "compared"; readonly report: string; readonly breaking: boolean }
  | { readonly kind: "skipped"; readonly reason: string };
