export type Shortcuts = { assistant: string; screenshot: string };
export type ShortcutAction = keyof Shortcuts;
export type ShortcutStatus = { values: Shortcuts; errors: Partial<Record<ShortcutAction, string>> };
export const shortcutActions: ShortcutAction[] = ['assistant', 'screenshot'];
export const shortcutNames: Record<ShortcutAction, string> = { assistant: '讨论原应用选区', screenshot: '截图' };
export const defaultShortcuts: Shortcuts = {
  assistant: 'CommandOrControl+Shift+Enter', screenshot: 'CommandOrControl+Shift+2'
};
export const isMac = () => typeof navigator !== 'undefined' && /Mac/.test(navigator.platform);
export const shortcutValues = (value?: Partial<Shortcuts>): Shortcuts => ({ ...defaultShortcuts, ...value });
const modifiers = ['Command', 'Control', 'Alt', 'Shift'];
const namedKeys = ['Enter', 'Space', 'Tab', 'Escape', 'Backspace', 'Delete', 'Insert', 'Home', 'End', 'PageUp', 'PageDown', 'Up', 'Down', 'Left', 'Right', 'Plus', '-'];

export function normalizeShortcut(input: unknown, mac: boolean): string {
  if (typeof input !== 'string') throw new Error('请输入有效的快捷键');
  const parts = input.split('+').map(part => part.trim()).filter(Boolean);
  const key = parts.pop();
  if (!key || !(/^[a-z0-9]$/i.test(key) || /^F([1-9]|1\d|2[0-4])$/i.test(key) || namedKeys.some(item => item.toLowerCase() === key.toLowerCase()))) throw new Error('请选择字母、数字、功能键或方向等按键');
  const aliases: Record<string, string> = {
    command: 'Command', cmd: 'Command', meta: 'Command', super: 'Command',
    control: 'Control', ctrl: 'Control', alt: 'Alt', option: 'Alt', shift: 'Shift',
    commandorcontrol: mac ? 'Command' : 'Control', cmdorctrl: mac ? 'Command' : 'Control'
  };
  const parsed = parts.map(part => aliases[part.toLowerCase()]);
  if (parsed.some(part => !part)) throw new Error('快捷键包含无效的修饰键');
  if (!parsed.some(part => part !== 'Shift') && !/^F\d+$/i.test(key)) throw new Error('请同时按下 Command、Ctrl 或 Option 等修饰键');
  const actual = namedKeys.find(item => item.toLowerCase() === key.toLowerCase()) ?? key.toUpperCase();
  return [...modifiers.filter(part => parsed.includes(part)), actual].join('+');
}
export function normalizeShortcuts(value: unknown, mac: boolean): Shortcuts {
  if (!value || typeof value !== 'object') throw new Error('快捷键设置无效');
  const input = value as Shortcuts;
  const result = { assistant: normalizeShortcut(input.assistant, mac), screenshot: normalizeShortcut(input.screenshot, mac) };
  if (result.assistant === result.screenshot) throw new Error('两项功能不能使用相同的快捷键');
  return result;
}
export function shortcutLabel(value: string, mac = isMac()): string {
  return value.split('+').map(part => ({
    CommandOrControl: mac ? '⌘' : 'Ctrl', Command: '⌘', Control: mac ? '⌃' : 'Ctrl',
    Alt: mac ? '⌥' : 'Alt', Shift: mac ? '⇧' : 'Shift', Enter: 'Enter',
    Space: 'Space', Up: '↑', Down: '↓', Left: '←', Right: '→'
  } as Record<string, string>)[part] ?? part).join(mac ? '' : '+');
}
export function shortcutFromKey(event: { code: string; key: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean }): string | undefined {
  if (/^(Meta|Control|Alt|Shift)(Left|Right)$/.test(event.code)) return;
  const key = /^Key[A-Z]$/.test(event.code) ? event.code.slice(3)
    : /^Digit[0-9]$/.test(event.code) ? event.code.slice(5)
    : ({ ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right', Space: 'Space',
      NumpadEnter: 'Enter', NumpadAdd: 'Plus', Minus: '-', Equal: 'Plus' } as Record<string, string>)[event.code] ?? event.key;
  return normalizeShortcut([
    event.metaKey && 'Command', event.ctrlKey && 'Control', event.altKey && 'Alt', event.shiftKey && 'Shift', key
  ].filter(Boolean).join('+'), isMac());
}
