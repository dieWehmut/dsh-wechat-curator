/** Truncate without retaining a dangling UTF-16 high surrogate. */
export function cutText(text, max) {
  const cut = text.slice(0, max);
  const code = cut.charCodeAt(cut.length - 1);
  return code >= 0xd800 && code <= 0xdbff ? cut.slice(0, -1) : cut;
}

/** Untrusted labels, model fields and excerpts are plain single-line text. */
export function oneLine(value, max) {
  if (typeof value !== 'string') return '';
  const cleaned = value.toWellFormed().replace(/\p{Bidi_Control}/gu, '').replace(/[\s\p{Cc}]+/gu, ' ').trim();
  return cutText(cleaned, max).trimEnd();
}
