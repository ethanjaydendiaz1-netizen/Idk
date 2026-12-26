declare module 'virtual:assets' { export const APP_HTML: string; export const APP_CSS: string; export const APP_JS: string; export const AVAILABLE_PACKAGES: string[]; }
declare module 'virtual:upload' {
  /** What the folder for Cloudflare's uploader knows about itself; null in the ordinary build. A file is in a pack (pack, start, length, type, hash) or, when null, on its own. */
  export const UPLOAD: { release: string; files: Record<string, [string, number, number, string, string] | null>; migrations: [name: string, statements: string[]][] } | null;
}
