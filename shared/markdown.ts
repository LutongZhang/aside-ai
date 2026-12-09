import { marked, type Token, type Tokens } from 'marked';
import type { Anchor, Block, SourceRange, TextLink } from './models.js';

type Wrapper = SourceRange & { visibleStart: number; visibleEnd: number };
type MappedBlock = Block & { source: SourceRange; offsets?: SourceRange[]; wrappers?: Wrapper[] };

// Render and map from the same token tree. Synthetic list/table characters are not editable.
export function blocks(source: string, answerId: string): MappedBlock[] {
  const normalized = source.replace(/\r\n?/g, '\n');
  const positions: number[] = [];
  for (let index = 0; index < source.length; index++) {
    positions.push(index);
    if (source[index] === '\r' && source[index + 1] === '\n') index++;
  }
  positions.push(source.length);
  const range = (start: number, end: number): SourceRange => ({ start: positions[start], end: positions[end] });
  const result: MappedBlock[] = [];
  let sourceOffset = 0;
  for (const token of marked.lexer(normalized, { gfm: true })) {
    const begin = sourceOffset;
    sourceOffset += token.raw.length;
    if (token.type === 'space') continue;
    let kind: Block['kind'] = 'paragraph', visible = '';
    let mappable = true;
    const offsets: SourceRange[] = [], wrappers: Wrapper[] = [], links: TextLink[] = [];
    const emit = (text: string, start: number, end: number, exact = true) => {
      visible += text;
      for (let index = 0; index < text.length; index++) offsets.push(range(exact ? start + index : start, exact ? start + index + 1 : end));
    };
    const inline = (tokens: Token[], start: number) => {
      for (const part of tokens) {
        const visibleStart = visible.length, end = start + part.raw.length;
        if ('tokens' in part && part.tokens && 'text' in part) {
          const inner = part.raw.indexOf(part.text);
          if (inner < 0) mappable = false;
          inline(part.tokens, start + Math.max(0, inner));
          wrappers.push({ ...range(start, end), visibleStart, visibleEnd: visible.length });
        } else if (part.type === 'br') emit('\n', start, end, false);
        else {
          const text = 'text' in part ? part.text : part.raw;
          const inner = part.raw.indexOf(text);
          if (inner < 0) mappable = false;
          emit(text, start + Math.max(0, inner), end, inner >= 0);
          if (part.raw !== text) wrappers.push({ ...range(start, end), visibleStart, visibleEnd: visible.length });
        }
        if (part.type === 'link' && visible.length > visibleStart) links.push({ start: visibleStart, end: visible.length, href: part.href });
        start = end;
      }
    };
    const append = (text: string, start: number) => inline(marked.Lexer.lexInline(text, { gfm: true }), start);
    // Keep legacy visible text for blocks whose nested structure is rendered as one block.
    const appendUnmapped = (text: string) => inline(marked.lexer(text, { gfm: true })
      .flatMap(part => 'tokens' in part && part.tokens ? part.tokens : [part]), begin);
    if (token.type === 'code') {
      kind = 'code';
      const bodyStart = token.raw.startsWith('```') || token.raw.startsWith('~~~') ? token.raw.indexOf('\n') + 1 : 0;
      const inner = token.raw.indexOf(token.text, bodyStart);
      if (inner < 0) mappable = false;
      emit(token.text, begin + Math.max(0, inner), begin + token.raw.length);
    } else if (token.type === 'heading' || token.type === 'paragraph' || token.type === 'text') {
      if (token.type === 'heading') kind = 'heading';
      const inner = token.raw.indexOf(token.text);
      if (inner < 0) mappable = false;
      append(token.text, begin + Math.max(0, inner));
    } else if (token.type === 'list') {
      mappable = false;
      (token as Tokens.List).items.forEach((item, index) => {
        visible += `${index ? '\n' : ''}${token.ordered ? `${index + 1}.` : '•'} `;
        appendUnmapped(item.text);
      });
    } else if (token.type === 'table') {
      mappable = false; kind = 'table';
      const table = token as Tokens.Table;
      [table.header, ...table.rows].forEach((row, index) => {
        if (index) visible += '\n';
        row.forEach((cell, column) => { if (column) visible += '  |  '; appendUnmapped(cell.text); });
      });
    } else if (token.type === 'blockquote') {
      mappable = false; kind = 'callout'; appendUnmapped(token.text);
    } else if (token.type === 'hr') { mappable = false; visible = '———'; }
    else { mappable = false; visible = 'text' in token ? token.text : token.raw; }
    const trimmed = token.raw.replace(/\n+$/, '');
    result.push({
      id: `${answerId}:${result.length}`, kind, text: visible, source: range(begin, begin + trimmed.length),
      ...(links.length ? { links } : {}),
      ...(mappable && offsets.length === visible.length ? { offsets, wrappers } : {})
    });
  }
  return result;
}

export function selectionRange(text: string, answerId: string, anchors: Anchor[]): SourceRange {
  const content = blocks(text, answerId);
  if (!anchors.length) throw new Error('请先选中原文');
  const selected = anchors.map(anchor => {
    const index = content.findIndex(block => block.id === anchor.blockId), block = content[index];
    if (!block || !Number.isInteger(anchor.start) || !Number.isInteger(anchor.end) || anchor.start < 0 ||
      anchor.end <= anchor.start || anchor.end > block.text.length) throw new Error('原文选区无效');
    if (anchor.start === 0 && anchor.end === block.text.length) return { index, anchor, range: block.source };
    if (!block.offsets) throw new Error('请完整选中这个 Markdown 块后改写');
    let start = block.offsets[anchor.start].start, end = block.offsets[anchor.end - 1].end;
    for (const wrapper of block.wrappers ?? []) {
      if (anchor.start >= wrapper.visibleEnd || anchor.end <= wrapper.visibleStart) continue;
      if (anchor.start <= wrapper.visibleStart && anchor.end >= wrapper.visibleEnd) {
        start = Math.min(start, wrapper.start); end = Math.max(end, wrapper.end);
      } else if (anchor.start < wrapper.visibleStart || anchor.end > wrapper.visibleEnd) {
        throw new Error('选文跨越了部分 Markdown 格式，请完整选中加粗、链接或代码后改写');
      }
    }
    return { index, anchor, range: { start, end } };
  });
  for (let index = 1; index < selected.length; index++) {
    const previous = selected[index - 1], current = selected[index];
    if (current.index !== previous.index + 1 || previous.anchor.end !== content[previous.index].text.length ||
      current.anchor.start !== 0) throw new Error('请选择连续的原文范围');
  }
  return { start: selected[0].range.start, end: selected.at(-1)!.range.end };
}

export function rangeAnchors(text: string, answerId: string, range: SourceRange): Anchor[] {
  return blocks(text, answerId).flatMap(block => {
    if (range.start <= block.source.start && range.end >= block.source.end) {
      return block.text.length ? [{ blockId: block.id, start: 0, end: block.text.length }] : [];
    }
    if (!block.offsets) return [];
    const start = block.offsets.findIndex(offset => offset.end > range.start && offset.start < range.end);
    if (start < 0) return [];
    let end = start + 1;
    while (end < block.offsets.length && block.offsets[end].start < range.end) end++;
    return [{ blockId: block.id, start, end }];
  });
}
