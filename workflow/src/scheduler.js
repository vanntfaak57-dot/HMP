// Lịch chạy: khoảng thời gian lặp lại hoặc biểu thức cron 5 trường (phút giờ ngày tháng thứ)
const UNIT_MS = { seconds: 1000, minutes: 60000, hours: 3600000, days: 86400000 };
const RANGES = [[0, 59], [0, 23], [1, 31], [1, 12], [0, 7]];
const NAMES = ['phút', 'giờ', 'ngày', 'tháng', 'thứ'];

function parseField(field, idx) {
  const [lo, hi] = RANGES[idx];
  const set = new Set();
  for (const part of field.split(',')) {
    const m = part.match(/^(\*|\d+(?:-\d+)?)(?:\/(\d+))?$/);
    if (!m) throw new Error(`Trường ${NAMES[idx]} không hợp lệ: "${part}"`);
    let a = lo; let b = hi;
    if (m[1] !== '*') {
      [a, b] = m[1].split('-').map(Number);
      if (b === undefined) b = m[2] ? hi : a;
    }
    const step = m[2] ? Number(m[2]) : 1;
    if (a < lo || b > hi || a > b || step < 1) throw new Error(`Trường ${NAMES[idx]} ngoài phạm vi ${lo}-${hi}: "${part}"`);
    for (let v = a; v <= b; v += step) set.add(idx === 4 && v === 7 ? 0 : v);
  }
  return { set, any: field === '*' };
}

function parseCron(expr) {
  const parts = String(expr || '').trim().split(/\s+/);
  if (parts.length !== 5) throw new Error('Biểu thức cron cần đúng 5 trường: phút giờ ngày tháng thứ');
  return parts.map(parseField);
}

function cronMatches(parsed, d) {
  const [mi, h, dom, mon, dow] = parsed;
  if (!mi.set.has(d.getMinutes()) || !h.set.has(d.getHours()) || !mon.set.has(d.getMonth() + 1)) return false;
  const a = dom.set.has(d.getDate()); const b = dow.set.has(d.getDay());
  if (dom.any && dow.any) return true;
  if (dom.any) return b;
  if (dow.any) return a;
  return a || b; // giống cron chuẩn: hạn chế cả hai trường thì chỉ cần khớp một
}

class Scheduler {
  constructor(onFire) {
    this.onFire = onFire; // (workflowId, nodeId) => void
    this.intervals = [];
    this.crons = [];
    this.minuteTimer = null;
  }

  sync(workflows) {
    this.stop();
    for (const wf of workflows) {
      if (!wf.active) continue;
      for (const n of wf.nodes) {
        if (n.type !== 'trigger.schedule' || n.disabled) continue;
        const p = n.params || {};
        if ((p.mode || 'interval') === 'cron') {
          try { this.crons.push({ wfId: wf.id, nodeId: n.id, parsed: parseCron(p.cron ?? '0 8 * * 1-5') }); } catch (e) { console.warn(`[lịch] ${wf.name}: ${e.message}`); }
        } else {
          const ms = Math.max(1000, (Number(p.every ?? 5) || 5) * (UNIT_MS[p.unit || 'minutes'] || 60000));
          this.intervals.push(setInterval(() => this.onFire(wf.id, n.id), ms));
        }
      }
    }
    if (this.crons.length) this.armMinute();
  }

  armMinute() {
    const now = Date.now();
    const next = Math.floor(now / 60000) * 60000 + 60000;
    this.minuteTimer = setTimeout(() => {
      const d = new Date(next);
      for (const c of this.crons) if (cronMatches(c.parsed, d)) this.onFire(c.wfId, c.nodeId);
      this.armMinute();
    }, next - now + 5);
  }

  stop() {
    this.intervals.forEach(clearInterval);
    this.intervals = [];
    this.crons = [];
    clearTimeout(this.minuteTimer);
    this.minuteTimer = null;
  }
}

module.exports = { Scheduler, parseCron, cronMatches };
