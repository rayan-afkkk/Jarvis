'use strict';
// Timers and reminders, persisted so they survive restarts.

class Scheduler {
  constructor(data, onDue) {
    this.data = data;
    this.onDue = onDue;
    this.timer = null;
  }

  list() {
    return (this.data.get('reminders') || []).slice().sort((a, b) => a.at - b.at);
  }

  add({ at, text, kind }) {
    const r = { id: Math.random().toString(36).slice(2, 8), at: Math.round(at), text: String(text || 'Reminder'), kind: kind || 'reminder' };
    this.data.set('reminders', [...this.list(), r]);
    return r;
  }

  cancel({ id, text }) {
    const all = this.list();
    const q = text ? String(text).toLowerCase() : null;
    const keep = all.filter((r) => !((id && r.id === id) || (q && r.text.toLowerCase().includes(q))));
    this.data.set('reminders', keep);
    return all.length - keep.length;
  }

  tick(now = Date.now()) {
    const all = this.list();
    const due = all.filter((r) => r.at <= now);
    if (!due.length) return [];
    this.data.set('reminders', all.filter((r) => r.at > now));
    for (const r of due) this.onDue(r, now - r.at);
    return due;
  }

  start() {
    this.stop();
    this.timer = setInterval(() => this.tick(), 1000);
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
  }
}

module.exports = { Scheduler };
