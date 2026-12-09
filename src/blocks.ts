import { marked, type Token, type Tokens } from 'marked';
import type { Block, TextLink } from '../shared/models';

// Convert Markdown into visible text once. Anchors use that text, never HTML or Markdown offsets.
function inline(text: string): { text: string; links: TextLink[] } {
  let visible = '';
  const links: TextLink[] = [];
  const plain = (tokens: Token[]): void => {
    for (const token of tokens) {
      const start = visible.length;
      if ('tokens' in token && token.tokens) plain(token.tokens);
      else if (token.type === 'br') visible += '\n';
      else visible += 'text' in token ? token.text : token.raw;
      if (token.type === 'link' && visible.length > start) links.push({ start, end: visible.length, href: token.href });
    }
  };
  plain(marked.lexer(text, { gfm: true }).flatMap(token => 'tokens' in token && token.tokens ? token.tokens : [token]));
  return { text: visible, links };
}
export function blocks(text: string, answerId: string): Block[] {
  const result: Block[] = [];
  for (const token of marked.lexer(text, { gfm: true })) {
    if (token.type === 'space') continue;
    let kind: Block['kind'] = 'paragraph', visible = '';
    const links: TextLink[] = [];
    const append = (text: string) => {
      const part = inline(text), offset = visible.length;
      links.push(...part.links.map(link => ({ ...link, start: link.start + offset, end: link.end + offset })));
      visible += part.text;
    };
    if (token.type === 'code') { kind = 'code'; visible = token.text; }
    else if (token.type === 'heading') { kind = 'heading'; append(token.text); }
    else if (token.type === 'list') (token as Tokens.List).items.forEach((item, index) => {
      visible += `${index ? '\n' : ''}${token.ordered ? `${index + 1}.` : '•'} `;
      append(item.text);
    });
    else if (token.type === 'table') {
      const table = token as Tokens.Table; kind = 'table';
      [table.header, ...table.rows].forEach((row, index) => {
        if (index) visible += '\n';
        row.forEach((cell, column) => { if (column) visible += '  |  '; append(cell.text); });
      });
    }
    else if (token.type === 'blockquote') { kind = 'callout'; append(token.text); }
    else if (token.type === 'hr') visible = '———';
    else if ('text' in token) append(token.text);
    else visible = token.raw;
    result.push({ id: `${answerId}:${result.length}`, kind, text: visible, ...(links.length ? { links } : {}) });
  }
  return result;
}
