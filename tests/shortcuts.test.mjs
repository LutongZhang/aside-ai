import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defaultShortcuts, normalizeShortcuts, normalizeShortcut, shortcutLabel, shortcutFromKey } from '../dist-desktop/shared/shortcuts.js';
const require = createRequire(import.meta.url);
const { ShortcutsManager } = require('../dist-desktop/desktop/shortcuts.cjs');
const { Store } = require('../dist-desktop/desktop/store.cjs');
function registry() {
  const handlers = new Map(), occupied = new Set();
  return { handlers, occupied, register(key, callback) {
    if (occupied.has(key) || handlers.has(key)) return false;
    handlers.set(key, callback); return true;
  }, unregister(key) { handlers.delete(key); } };
}
const defaults = normalizeShortcuts(defaultShortcuts, true);
const changed = { assistant: 'Command+Shift+K', screenshot: 'Command+Shift+S' };

test('shortcut validation normalizes aliases and physical keys and rejects duplicates and typing keys', () => {
  assert.equal(normalizeShortcut('Shift+CmdOrCtrl+k', true), changed.assistant);
  assert.equal(normalizeShortcut('Shift+CmdOrCtrl+k', false), 'Control+Shift+K');
  assert.equal(shortcutLabel(changed.assistant, true), '⌘⇧K');
  assert.equal(shortcutLabel('Control+Alt+K', false), 'Ctrl+Alt+K');
  assert.equal(shortcutFromKey({ code: 'Digit2', key: '@', metaKey: true, ctrlKey: false, altKey: false, shiftKey: true }), 'Command+Shift+2');
  assert.equal(shortcutFromKey({ code: 'MetaLeft', key: 'Meta' }), undefined);
  assert.throws(() => normalizeShortcut('K', true), /修饰键/);
  assert.throws(() => normalizeShortcut('Shift+K', true), /修饰键/);
  assert.throws(() => normalizeShortcut('Unknown+K', true), /修饰键/);
  assert.throws(() => normalizeShortcuts({ assistant: 'CmdOrCtrl+K', screenshot: 'Command+K' }, true), /相同/);
  assert.equal(normalizeShortcut('F8', true), 'F8');
});
test('changing and swapping shortcuts preserves old callbacks until save, persists and restores after restart', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'aside-shortcuts-'));
  const store = new Store(directory); await store.load();
  const keys = registry(), invoked = [];
  let release;
  const manager = new ShortcutsManager(keys, defaultShortcuts, true, (...args) => invoked.push(args), async values => {
    await new Promise(resolve => { release = resolve; });
    store.state.preferences.shortcuts = values; await store.save();
  });
  try {
    await manager.setAssistantEnabled(true);
    const update = manager.update(changed);
    await new Promise(resolve => setImmediate(resolve));
    keys.handlers.get(defaults.assistant)();
    keys.handlers.get(changed.assistant)();
    assert.deepEqual(invoked, [['assistant', defaults.assistant]]);
    assert.equal(manager.status.values.assistant, defaults.assistant);
    release(); await update;
    assert.equal(keys.handlers.has(defaults.assistant), false);
    keys.handlers.get(changed.assistant)(); assert.deepEqual(invoked.at(-1), ['assistant', changed.assistant]);
    const loaded = new Store(directory); await loaded.load();
    assert.deepEqual(loaded.state.preferences.shortcuts, changed);
    const restoredKeys = registry(), restoredCalls = [];
    const restored = new ShortcutsManager(restoredKeys, loaded.state.preferences.shortcuts, true, (...args) => restoredCalls.push(args), async values => { loaded.state.preferences.shortcuts = values; await loaded.save(); });
    await restored.setAssistantEnabled(true);
    await restored.update({ assistant: changed.screenshot, screenshot: changed.assistant });
    restoredKeys.handlers.get(changed.screenshot)(); restoredKeys.handlers.get(changed.assistant)();
    assert.deepEqual(restoredCalls, [['assistant', changed.screenshot], ['screenshot', changed.assistant]]);
  } finally { await rm(directory, { recursive: true, force: true }); }
});
test('occupied bindings and a failed save leave original shortcuts working with no added registrations', async () => {
  const keys = registry(), invoked = [];
  let fail = false, saves = 0;
  const manager = new ShortcutsManager(keys, defaultShortcuts, true, action => invoked.push(action), async () => { saves++; if (fail) throw new Error('injected save failure'); });
  await manager.setAssistantEnabled(true);
  keys.occupied.add(changed.screenshot);
  await assert.rejects(manager.update(changed), /占用/);
  assert.equal(saves, 0);
  assert.deepEqual([...keys.handlers.keys()].sort(), Object.values(defaults).sort());
  assert.deepEqual(manager.status.values, defaults);
  keys.occupied.clear(); fail = true;
  await assert.rejects(manager.update(changed), /save failure/);
  assert.deepEqual([...keys.handlers.keys()].sort(), Object.values(defaults).sort());
  keys.handlers.get(defaults.assistant)(); assert.deepEqual(invoked, ['assistant']);
  fail = false; await manager.update(changed);
  assert.deepEqual(manager.status.values, changed);
});
test('pausing assistant preserves screenshots, startup conflicts stay visible and updates are serialized', async () => {
  const keys = registry(), saved = [];
  keys.occupied.add(defaults.assistant);
  const manager = new ShortcutsManager(keys, defaultShortcuts, true, () => {}, async values => { await new Promise(resolve => setImmediate(resolve)); saved.push(values); });
  await manager.setAssistantEnabled(true);
  assert.match(manager.status.errors.assistant, /占用/);
  assert.equal(keys.handlers.has(defaults.screenshot), true);
  await manager.setAssistantEnabled(false);
  assert.deepEqual(manager.status.errors, {});
  await manager.update(changed);
  assert.deepEqual([...keys.handlers.keys()], [changed.screenshot]);
  keys.occupied.clear();
  await manager.setAssistantEnabled(true);
  await Promise.all([manager.update(defaultShortcuts), manager.update(changed)]);
  assert.deepEqual(saved.slice(-2), [defaults, changed]);
  assert.deepEqual(manager.status.values, changed);
  assert.deepEqual([...keys.handlers.keys()].sort(), Object.values(changed).sort());
});
