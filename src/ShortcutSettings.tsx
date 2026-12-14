import React, { useEffect, useRef, useState } from 'react';
import type { Snapshot } from '../shared/models';
import { defaultShortcuts, isMac, normalizeShortcuts, shortcutActions, shortcutFromKey, shortcutLabel, shortcutNames, shortcutValues, type ShortcutAction, type Shortcuts } from '../shared/shortcuts';
import './shortcuts.css';

const api = window.aside;
const errorText = (error: Error) => error.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '');
export function ShortcutSettings({ snapshot }: { snapshot?: Snapshot }) {
  const values = snapshot?.shortcuts?.values ?? shortcutValues(snapshot?.state.preferences.shortcuts);
  const [draft, setDraft] = useState<Shortcuts>(values);
  const [recording, setRecording] = useState<ShortcutAction>();
  const [ready, setReady] = useState(false);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState('');
  const active = useRef<ShortcutAction>();
  const fields = useRef<Partial<Record<ShortcutAction, HTMLInputElement>>>({});
  const stopRecording = () => {
    active.current = undefined; setRecording(undefined); setReady(false);
    void api?.systemRecordShortcut(false).catch(error => setNotice(errorText(error)));
  };
  const record = (action: ShortcutAction, value: string) => {
    setDraft(current => ({ ...current, [action]: value })); setNotice('');
    fields.current[action]?.blur();
  };
  useEffect(() => { setDraft(values); }, [values.assistant, values.screenshot]);
  useEffect(() => {
    const off = api?.subscribe(event => {
      if (event.type === 'shortcut-recorded' && active.current) record(active.current, event.accelerator);
    });
    return () => { off?.(); if (active.current) void api?.systemRecordShortcut(false); };
  }, []);
  const apply = async (next: Shortcuts) => {
    if (!api || saving) return;
    setSaving(true); setNotice('');
    try {
      const normalized = normalizeShortcuts(next, isMac());
      await api.systemShortcuts(normalized);
      setDraft(normalized); setNotice('已保存，立即生效');
    } catch (error: any) { setNotice(errorText(error)); }
    finally { setSaving(false); }
  };
  const dirty = shortcutActions.some(action => draft[action] !== values[action]);
  const errors = Object.values(snapshot?.shortcuts?.errors ?? {});
  return <section className="shortcut-settings" aria-label="全局快捷键">
    <h3>全局快捷键</h3>
    <p>点击输入框，按下新的组合键。Esc 取消录制。</p>
    {shortcutActions.map(action => <label className="shortcut-row" key={action}>
      <span>{shortcutNames[action]}</span>
      <input aria-label={`${shortcutNames[action]}快捷键`} readOnly disabled={!api || saving}
        ref={field => { if (field) fields.current[action] = field; }}
        value={recording === action ? ready ? '按下快捷键…' : '准备录制…' : shortcutLabel(draft[action])}
        className={recording === action ? 'recording' : ''}
        onFocus={async () => {
          active.current = action; setRecording(action); setReady(false); setNotice('');
          try { await api?.systemRecordShortcut(true); if (active.current === action) setReady(true); }
          catch (error: any) { setNotice(errorText(error)); fields.current[action]?.blur(); }
        }}
        onBlur={stopRecording}
        onKeyDown={event => {
          event.preventDefault(); event.stopPropagation();
          if (event.key === 'Escape' && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey) { event.currentTarget.blur(); return; }
          if (!ready || event.repeat || event.nativeEvent.isComposing) return;
          try { const value = shortcutFromKey(event); if (value) record(action, value); }
          catch (error: any) { setNotice(errorText(error)); }
        }} />
    </label>)}
    {(notice || errors.length > 0) && <p className="shortcut-notice" role="status">{notice || errors.join('；')}</p>}
    <div className="shortcut-actions">
      <button disabled={!api || saving} onClick={() => void apply(defaultShortcuts)}>恢复默认</button>
      <button className="primary" disabled={!api || saving || (!dirty && !errors.length)} onClick={() => void apply(draft)}>{saving ? '保存中…' : '保存快捷键'}</button>
    </div>
  </section>;
}
