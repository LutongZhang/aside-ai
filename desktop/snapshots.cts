import type { Snapshot } from '../shared/models.js';

// Keep only a dirty flag while the renderer commits a snapshot. Build the next
// snapshot at send time so intermediate states never enter the IPC queue.
export class SnapshotDelivery {
  private ready = false;
  private visible = false;
  private dirty = true;
  private serial = 0;
  private inFlight?: number;
  constructor(private source: () => Snapshot, private send: (snapshot: Snapshot) => void,
    private isVisible?: () => boolean) {}
  request() {
    this.dirty = true;
    this.flush();
  }
  setReady() {
    this.ready = true;
    this.flush();
  }
  reset() {
    this.ready = false;
    this.inFlight = undefined;
    this.dirty = true;
    // Preserve serial across reloads so an old acknowledgement cannot release
    // a new renderer's snapshot.
  }
  setVisible(visible: boolean) {
    this.visible = visible;
    if (visible) this.request();
  }
  acknowledge(id: number) {
    if (id !== this.inFlight) return;
    this.inFlight = undefined;
    this.flush();
  }
  private flush() {
    // Native visibility events can arrive after hide/minimize already took effect.
    if (!this.ready || this.inFlight !== undefined || !this.dirty || !(this.isVisible?.() ?? this.visible)) return;
    this.dirty = false;
    this.inFlight = ++this.serial;
    this.send({ ...this.source(), deliveryId: this.inFlight });
  }
}
