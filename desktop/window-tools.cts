export type WindowAction = 'aside_read_window' | 'aside_screenshot_window';
export type WindowResult = { contentItems: ({ type: 'inputText'; text: string } | { type: 'inputImage'; imageUrl: string })[]; success: boolean };

/** Registered when a Codex thread is created; Codex retains them on resume. */
export const windowTools = [
  { type: 'function', name: 'aside_read_window',
    description: '读取本条 Aside 讨论绑定的原应用窗口的当前标题、网址和可读文字。没有绑定窗口时读取最近使用的外部窗口；不会读取 Aside 自身。适合确认当前网页或界面内容，返回的文字可能不完整。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
  { type: 'function', name: 'aside_screenshot_window',
    description: '截取本条 Aside 讨论绑定的原应用窗口，直接返回图片供你查看。用户要求截图、查看当前网页或需要核对界面时调用；不要求用户手动截图。没有绑定窗口时使用最近使用的外部窗口。不会截取 Aside 自身；返回完整窗口，无法看到滚动之外的内容。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false } }
];
