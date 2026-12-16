export type WindowAction = 'aside_read_window' | 'aside_screenshot_window' | 'aside_verify_excel';
export type WindowResult = { contentItems: ({ type: 'inputText'; text: string } | { type: 'inputImage'; imageUrl: string })[]; success: boolean };

/** Registered when a Codex thread is created; Codex retains them on resume. */
export const windowTools = [
  { type: 'function', name: 'aside_read_window',
    description: '读取本轮最近一次快捷键捕获的窗口的当前标题、网址和可读文字。没有捕获上下文时读取最近使用的外部窗口；不会读取 Aside 自身。适合确认当前网页或界面内容，返回的文字可能不完整。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
  { type: 'function', name: 'aside_screenshot_window',
    description: '截取本轮最近一次快捷键捕获的窗口，直接返回图片供你查看。用户要求截图、查看当前网页或需要核对界面时调用；不要求用户手动截图。没有捕获上下文时使用最近使用的外部窗口。不会截取 Aside 自身；返回完整窗口，无法看到滚动之外的内容。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
  { type: 'function', name: 'aside_verify_excel',
    description: '通过 xlwings 读取本轮已绑定的 Excel 工作簿，重算该工作簿的范围并保存，返回所有工作表的真实值、formula2 和图表系列、位置尺寸及轴状态，提示图表重叠。编辑计算或图表后、最终回答前调用，可重复验收。checks 使用源数据独立计算出的预期值。未绑定 Excel、工作簿关闭、读取失败或公式错误如实返回。目标固定，不接受任意路径。',
    inputSchema: { type: 'object', properties: { checks: { type: 'array', items: {
      type: 'object', properties: { sheet: { type: 'string' }, address: { type: 'string' },
        expected: { anyOf: [{ type: 'number' }, { type: 'string' }, { type: 'boolean' }] }, tolerance: { type: 'number', minimum: 0 } },
      required: ['sheet', 'address', 'expected'], additionalProperties: false
    } } }, additionalProperties: false } }
];
