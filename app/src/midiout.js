// Web MIDI output. Sends remapped CCs to a chosen port (e.g. a loopMIDI port
// that Ableton listens to). Only sends when a value actually changes.

export class MidiOut {
  constructor() {
    this.access = null;
    this.port = null;
    this.last = {};   // "channel-cc" -> value, to suppress duplicates
  }

  get supported() {
    return typeof navigator !== 'undefined' && 'requestMIDIAccess' in navigator;
  }

  async init() {
    if (!this.supported) throw new Error('Web MIDI not supported. Use Chrome or Edge.');
    this.access = await navigator.requestMIDIAccess({ sysex: false });
    this.access.onstatechange = () => this.onPortsChanged && this.onPortsChanged(this.listOutputs());
    return this.listOutputs();
  }

  listOutputs() {
    if (!this.access) return [];
    return [...this.access.outputs.values()].map((o) => ({ id: o.id, name: o.name }));
  }

  select(id) {
    this.port = this.access ? this.access.outputs.get(id) : null;
    this.last = {};
    return !!this.port;
  }

  send(channel, cc, value) {
    if (!this.port || value == null) return;
    const key = channel + '-' + cc;
    if (this.last[key] === value) return;
    this.last[key] = value;
    const status = 0xb0 | ((channel - 1) & 0x0f);   // Control Change on channel
    this.port.send([status, cc & 0x7f, value & 0x7f]);
  }
}
