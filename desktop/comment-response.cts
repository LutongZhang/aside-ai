export const commentSchema = {
  type: 'object',
  properties: { reply: { type: 'string' }, replacement: { type: ['string', 'null'] } },
  required: ['reply', 'replacement'], additionalProperties: false
};

// Decode complete JSON escape sequences while leaving a split escape for the next delta.
function stringAt(text: string, start: number) {
  let value = '', end = start + 1;
  for (; end < text.length; end++) {
    const char = text[end];
    if (char === '"') return { value, end: end + 1, complete: true };
    if (char !== '\\') { value += char; continue; }
    const escaped = text[++end];
    if (escaped === undefined) break;
    if (escaped === 'u') {
      const digits = text.slice(end + 1, end + 5);
      if (!/^[\da-f]{4}$/i.test(digits)) break;
      value += String.fromCharCode(parseInt(digits, 16)); end += 4;
    } else {
      const escapes: Record<string, string> = { '"': '"', '\\': '\\', '/': '/', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' };
      if (!(escaped in escapes)) break;
      value += escapes[escaped];
    }
  }
  return { value, end, complete: false };
}

/** Stream only the human reply; the optional replacement becomes a card after turn completion. */
export function commentReply(text: string): string {
  if (!text.trimStart().startsWith('{')) return text;
  let offset = text.indexOf('{') + 1;
  const skipSpace = () => { while (/\s/.test(text[offset] ?? '') && offset < text.length) offset++; };
  while (offset < text.length) {
    skipSpace();
    if (text[offset] !== '"') return '';
    const key = stringAt(text, offset);
    if (!key.complete) return '';
    offset = key.end; skipSpace();
    if (text[offset++] !== ':') return '';
    skipSpace();
    if (text[offset] === '"') {
      const value = stringAt(text, offset);
      if (key.value === 'reply') return value.value;
      if (!value.complete) return '';
      offset = value.end;
    } else if (text.slice(offset, offset + 4) === 'null') offset += 4;
    else return '';
    skipSpace();
    if (text[offset++] !== ',') return '';
  }
  return '';
}

export function parseCommentResponse(text: string): { reply: string; replacement: string | null } {
  const data = JSON.parse(text);
  if (!data || Array.isArray(data) || typeof data.reply !== 'string' ||
    !(data.replacement === null || typeof data.replacement === 'string') ||
    (data.replacement?.length ?? 0) > 1000000) throw new Error('Invalid comment response');
  return data;
}
