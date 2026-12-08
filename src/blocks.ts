import { marked, type Token, type Tokens } from 'marked';
import type { Block } from '../shared/models';

// Convert Markdown into visible text once. Anchors use that text, never HTML or Markdown offsets.
function inline(text: string): string {
  const plain = (tokens: Token[]): string => tokens.map(token => {
    if ('tokens' in token && token.tokens) return plain(token.tokens);
    if (token.type === 'br') return '\n';
    if (token.type === 'image') return token.text;
    if (token.type === 'escape') return token.text;
    if (token.type === 'codespan') return token.text;
    return 'text' in token ? token.text : token.raw;
  }).join('');
  return plain(marked.lexer(text, { gfm: true }).flatMap(token => 'tokens' in token && token.tokens ? token.tokens : [token]));
}
export function blocks(text: string, answerId: string): Block[] {
  const result: Block[] = [];
  for (const token of marked.lexer(text, { gfm: true })) {
    if (token.type === 'space') continue;
    let kind: Block['kind'] = 'paragraph', visible = '';
    if (token.type === 'code') { kind = 'code'; visible = token.text; }
    else if (token.type === 'heading') { kind = 'heading'; visible = inline(token.text); }
    else if (token.type === 'list') visible = (token as Tokens.List).items.map((item, index) => `${token.ordered ? `${index + 1}.` : '•'} ${inline(item.text)}`).join('\n');
    else if (token.type === 'table') { const table = token as Tokens.Table; kind = 'table'; visible = [table.header.map(cell => inline(cell.text)), ...table.rows.map(row => row.map(cell => inline(cell.text)))].map(row => row.join('  |  ')).join('\n'); }
    else if (token.type === 'blockquote') { kind = 'callout'; visible = inline(token.text); }
    else if (token.type === 'hr') visible = '———';
    else if ('text' in token) visible = inline(token.text);
    else visible = token.raw;
    result.push({ id: `${answerId}:${result.length}`, kind, text: visible });
  }
  return result;
}
