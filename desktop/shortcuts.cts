import { normalizeShortcuts, shortcutActions, shortcutLabel, shortcutNames, type ShortcutAction, type Shortcuts, type ShortcutStatus } from '../shared/shortcuts.js';

type Registry = { register(key: string, callback: () => void): boolean; unregister(key: string): void };
export class ShortcutsManager {
  private registered = new Set<string>();
  private enabled = false;
  private tail: Promise<unknown> = Promise.resolve();
  private values: Shortcuts;
  private errors: ShortcutStatus['errors'] = {};
  constructor(private registry: Registry, initial: Shortcuts, private mac: boolean,
    private invoke: (action: ShortcutAction, key: string) => void,
    private persist: (values: Shortcuts) => Promise<void>) {
    this.values = normalizeShortcuts(initial, mac);
  }
  get status(): ShortcutStatus { return { values: { ...this.values }, errors: { ...this.errors } }; }
  flush() { return this.tail; }
  private actions() { return this.enabled ? shortcutActions : ['screenshot'] as ShortcutAction[]; }
  private register(key: string) {
    if (this.registered.has(key)) return true;
    if (!this.registry.register(key, () => {
      const action = this.actions().find(action => this.values[action] === key);
      if (action) this.invoke(action, key);
    })) return false;
    this.registered.add(key); return true;
  }
  private release(keys: Iterable<string>) {
    for (const key of keys) { this.registry.unregister(key); this.registered.delete(key); }
  }
  private occupied(action: ShortcutAction, key: string) { return `${shortcutNames[action]}的 ${shortcutLabel(key, this.mac)} 已被其他应用或系统占用，请换一个组合`; }
  private serialize<T>(work: () => Promise<T> | T): Promise<T> {
    const operation = this.tail.then(work);
    this.tail = operation.catch(() => {});
    return operation;
  }
  setAssistantEnabled(enabled: boolean) {
    return this.serialize(() => {
      this.enabled = enabled; this.errors = {};
      const desired = new Set(this.actions().map(action => this.values[action]));
      this.release([...this.registered].filter(key => !desired.has(key)));
      for (const action of this.actions()) {
        const key = this.values[action];
        try { if (!this.register(key)) this.errors[action] = this.occupied(action, key); }
        catch (error: any) { this.errors[action] = error.message; }
      }
    });
  }
  update(input: unknown) {
    return this.serialize(async () => {
      const next = normalizeShortcuts(input, this.mac), added: string[] = [];
      try {
        // Keep old bindings working until all new bindings and the save succeed.
        for (const action of this.actions()) {
          const key = next[action], existing = this.registered.has(key);
          if (!this.register(key)) throw new Error(this.occupied(action, key));
          if (!existing) added.push(key);
        }
        await this.persist(next);
      } catch (error) { this.release(added); throw error; }
      this.values = next; this.errors = {};
      const desired = new Set(this.actions().map(action => next[action]));
      this.release([...this.registered].filter(key => !desired.has(key)));
    });
  }
}
