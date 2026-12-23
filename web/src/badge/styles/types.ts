/** What each style renderer returns: `defs` goes inside <defs>, `body` is the drawing. */
export interface StylePart {
  defs: string;
  body: string;
}
