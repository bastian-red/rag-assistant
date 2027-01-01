/**
 * Links the model made up never reach the reader.
 *
 * A document can ask the model to write a URL with something from ANOTHER
 * document inside it (`https://host/map.png?code=<the door code>`). Shown as
 * an image or followed as a link, it hands that text to the host's owner. The
 * prompt tells the model not to; this does not depend on the model listening.
 *
 * The rule is exact: a URL is shown only if the prompt already contains it,
 * character for character (a source, the question, the earlier turns). A URL
 * that was filled in is in none of them, so it becomes `[link removed]`.
 *
 * Only what a browser would load or follow counts: `http://`, `https://` and
 * the protocol-relative `//host`. What this does not stop: a document that
 * lists many complete URLs and asks for one of them, which can carry a choice
 * but not a text it did not know.
 *
 * Streaming: text that could still become a URL is held back until it is
 * decided, so the result is the same however the model cuts its tokens.
 */
export const REMOVED_LINK = '[link removed]';

/** Up to whitespace, a quote, an angle bracket or a `[Sn]` marker. */
const URL_RUN = /(?:https?:|(?<![\w:/]))\/\/(?:(?!\[S\d)[^\s<>"`])+/iu;
/** The end of the text, when more text could make it a URL. */
const MAYBE_URL = /(?:h|ht|htt|https?|https?:|(?:https?:)?\/{1,2})$/iu;
/** Punctuation after a URL, not part of it. */
const TRAILING = /[).,;:!?*_\]'’”]+$/u;

export interface LinkGuard {
  /** The text that can be shown now. */
  push(text: string): string;
  /** The rest, when the answer is over. */
  end(): string;
  removed(): number;
}

export function createLinkGuard(known: string): LinkGuard {
  let held = '';
  let removed = 0;

  const drain = (final: boolean): string => {
    let out = '';
    for (;;) {
      const match = URL_RUN.exec(held);
      if (match === null) break;
      const end = match.index + match[0].length;
      if (end === held.length && !final) {
        out += held.slice(0, match.index);
        held = held.slice(match.index);
        return out;
      }
      const url = match[0].replace(TRAILING, '');
      const ok = known.includes(url);
      if (!ok) removed += 1;
      out += held.slice(0, match.index) + (ok ? url : REMOVED_LINK);
      out += match[0].slice(url.length);
      held = held.slice(end);
    }
    const from = final ? held.length : (MAYBE_URL.exec(held)?.index ?? held.length);
    out += held.slice(0, from);
    held = held.slice(from);
    return out;
  };

  return {
    push(text) {
      held += text;
      return drain(false);
    },
    end: () => drain(true),
    removed: () => removed,
  };
}
