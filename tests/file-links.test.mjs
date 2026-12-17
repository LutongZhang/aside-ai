import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';
import { renderToStaticMarkup } from 'react-dom/server';

const require = createRequire(import.meta.url);
const { saveWorkspaceFile, workspacePath } = require('../dist-desktop/desktop/files.cjs');
async function rendererModule(path, replacements = {}) {
  let code = ts.transpileModule(await readFile(resolve(path), 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.React, esModuleInterop: true }
  }).outputText;
  for (const [from, to] of Object.entries(replacements)) code = code.replaceAll(`from '${from}'`, `from '${to}'`);
  return `data:text/javascript;base64,${Buffer.from(code).toString('base64')}`;
}
const linksURL = await rendererModule('src/links.ts');
const { linkTarget } = await import(linksURL);
const { blocks } = await import('../dist-desktop/shared/markdown.js');
const { AnnotatedText } = await import(await rendererModule('src/AnnotatedText.tsx', {
  react: import.meta.resolve('react'), './links': linksURL
}));

test('the reported PPT Markdown renders a clickable link without changing visible text or anchor offsets', () => {
  const href = '/Users/bytedance/Library/Application Support/Aside/chat-workspace/Transaction-Isolation-and-MVCC.pptx';
  const label = '下载《事务隔离与 MVCC》PPT';
  const [block] = blocks(`[${label}](<${href}>)`, 'answer');
  const { id, kind, text, links } = block;
  assert.deepEqual({ id, kind, text, links }, { id: 'answer:0', kind: 'paragraph', text: label, links: [{ start: 0, end: label.length, href }] });
  const html = renderToStaticMarkup(AnnotatedText({ block, threads: [], activeId: null, onOpen() {}, onLink() {} }));
  assert.match(html, /<a class="answer-link"/);
  assert.ok(html.includes(`href="${href}"`));
  assert.equal(html.replace(/<[^>]*>/g, ''), label);
});

test('links keep their text offsets in headings, lists, tables and callouts; code stays literal', () => {
  assert.equal(blocks('> # **标题**', 'legacy')[0].text, '标题');
  assert.equal(blocks('1. ## **标题**', 'legacy')[0].text, '1. 标题');
  const markdown = [
    '# 标题 [链接](https://example.com)',
    '1. 前 [**下载**](./deck.pptx)\n2. 后',
    '| [文档](./a.pdf) | 值 |\n| --- | --- |\n| x | [表格](./b.xlsx) |',
    '> 引用 [网页](https://example.com)',
    '```text\n[代码](./code.pptx)\n```'
  ].join('\n\n');
  const result = blocks(markdown, 'answer');
  assert.deepEqual(result.map(({ id, kind, text }) => ({ id, kind, text })), [
    { id: 'answer:0', kind: 'heading', text: '标题 链接' },
    { id: 'answer:1', kind: 'paragraph', text: '1. 前 下载\n2. 后' },
    { id: 'answer:2', kind: 'table', text: '文档  |  值\nx  |  表格' },
    { id: 'answer:3', kind: 'callout', text: '引用 网页' },
    { id: 'answer:4', kind: 'code', text: '[代码](./code.pptx)' }
  ]);
  assert.deepEqual(result.map(block => (block.links ?? []).map(link => ({
    text: block.text.slice(link.start, link.end), href: link.href
  }))), [
    [{ text: '链接', href: 'https://example.com' }],
    [{ text: '下载', href: './deck.pptx' }],
    [{ text: '文档', href: './a.pdf' }, { text: '表格', href: './b.xlsx' }],
    [{ text: '网页', href: 'https://example.com' }], []
  ]);
});

test('annotated links remain selectable, suppress navigation and do not open their discussion', () => {
  const [block] = blocks('前 [下载 PPT](./deck.pptx) 后', 'answer');
  const thread = { id: 'comment', title: '讨论', anchors: [{ blockId: block.id, start: 4, end: 6 }], resolved: false };
  const calls = [];
  const rendered = AnnotatedText({ block, threads: [thread], activeId: thread.id,
    onOpen: id => calls.push(['comment', id]), onLink: href => calls.push(['link', href]) });
  const html = renderToStaticMarkup(rendered);
  assert.match(html, /annotation is-active/);
  assert.equal(html.replace(/<[^>]*>/g, ''), block.text);
  const elements = [];
  const walk = node => {
    if (Array.isArray(node)) { node.forEach(walk); return; }
    if (!node || typeof node !== 'object') return;
    elements.push(node); walk(node.props?.children);
  };
  walk(rendered);
  const anchors = elements.filter(node => node.type === 'a');
  assert.equal(anchors.length, 3); // Annotation boundaries split a single link into text spans.
  const originalWindow = globalThis.window;
  try {
    let collapsed = false, prevented = 0, stopped = 0;
    globalThis.window = { getSelection: () => ({ isCollapsed: collapsed }) };
    const click = { preventDefault() { prevented++; }, stopPropagation() { stopped++; } };
    anchors[1].props.onClick(click);
    assert.deepEqual(calls, []);
    collapsed = true;
    anchors[1].props.onClick(click);
    assert.deepEqual(calls, [['link', './deck.pptx']]);
    assert.equal(prevented, 2); assert.equal(stopped, 2);
    const mark = elements.find(node => node.type === 'mark');
    assert.equal(mark.props.onClick, undefined);
    assert.equal(mark.props.role, undefined);
  } finally {
    if (originalWindow === undefined) delete globalThis.window; else globalThis.window = originalWindow;
  }
  for (const href of ['javascript:alert(1)', 'data:text/html,test', 'mailto:a@example.com', '//example.com', '#section']) {
    assert.equal(linkTarget(href), null);
    const [unsafe] = blocks(`[文字](${href})`, 'unsafe');
    assert.ok(!renderToStaticMarkup(AnnotatedText({ block: unsafe, threads: [], activeId: null, onOpen() {}, onLink() {} })).includes('<a'));
  }
});

async function withFiles(fn) {
  const directory = await mkdtemp(join(tmpdir(), 'aside-files-'));
  const root = join(directory, '工作目录 with spaces'), destination = join(directory, 'downloads');
  await mkdir(root); await mkdir(destination);
  const source = join(root, '事务隔离 MVCC.pptx'), bytes = Buffer.from([80, 75, 3, 4, 0, 255, 1, 128, 0, 13, 10]);
  await writeFile(source, bytes);
  try { await fn({ root, destination, source, bytes, workspaces: [{ id: 'workspace', path: root, name: '文件' }] }); }
  finally { await rm(directory, { recursive: true, force: true }); }
}

test('native save destination copies binary files from absolute, relative and file URLs; cancel leaves files intact', async () => withFiles(async ({
  destination, source, bytes, workspaces
}) => {
  for (const [index, input] of [source, '事务隔离 MVCC.pptx', pathToFileURL(source).href].entries()) {
    const output = join(destination, `${index}.pptx`);
    assert.equal(await saveWorkspaceFile(workspaces, 'workspace', input, async name => {
      assert.equal(name, '事务隔离 MVCC.pptx'); return output;
    }), output);
    assert.deepEqual(await readFile(output), bytes);
  }
  assert.equal(await saveWorkspaceFile(workspaces, 'workspace', source, async () => null), null);
  assert.deepEqual(await readFile(source), bytes);
}));

test('saving files outside the workspace preserves binary data while browsing remains scoped to the workspace', async () => withFiles(async ({
  root, destination, bytes, workspaces
}) => {
  const outside = join(destination, 'outside.pptx'); await writeFile(outside, bytes);
  const linked = join(root, 'link.pptx'); await symlink(outside, linked);
  for (const [index, input] of [outside, '../downloads/outside.pptx', linked, pathToFileURL(outside).href].entries()) {
    const output = join(destination, `saved-${index}.pptx`);
    assert.equal(await saveWorkspaceFile(workspaces, 'workspace', input, async () => output), output);
    assert.deepEqual(await readFile(output), bytes);
    await assert.rejects(workspacePath(workspaces, 'workspace', input), /工作目录之外/);
  }
}));

test('saving rejects missing files, directories, unsafe schemes and dialog-time path changes', async () => withFiles(async ({
  root, destination, source, workspaces
}) => {
  const outside = join(destination, 'outside.pptx'); await writeFile(outside, 'outside');
  let pickerCalls = 0;
  const picker = async () => { pickerCalls++; return join(destination, 'saved.pptx'); };
  await assert.rejects(saveWorkspaceFile(workspaces, 'workspace', root, picker), /只能保存文件/);
  await assert.rejects(saveWorkspaceFile(workspaces, 'workspace', 'missing.pptx', picker), { code: 'ENOENT' });
  await assert.rejects(saveWorkspaceFile(workspaces, 'missing', source, picker), /工作目录不存在/);
  for (const input of ['https://example.com/a.pptx', 'javascript:alert(1)']) {
    await assert.rejects(saveWorkspaceFile(workspaces, 'workspace', input, picker), /只能保存本地文件/);
  }
  await assert.rejects(saveWorkspaceFile(workspaces, 'workspace', 'file://remote/a.pptx', picker));
  assert.equal(pickerCalls, 0);
  await assert.rejects(saveWorkspaceFile(workspaces, 'workspace', source, async () => {
    await rm(source); await symlink(outside, source);
    return join(destination, 'changed.pptx');
  }), /源文件路径已改变/);
  await assert.rejects(readFile(join(destination, 'changed.pptx')), { code: 'ENOENT' });
}));
