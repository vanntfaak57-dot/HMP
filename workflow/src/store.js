// Lưu trữ dạng file JSON trong thư mục dữ liệu
//   workflows.json            danh sách workflow
//   executions/index.json     tóm tắt các lần chạy
//   executions/<id>.json      chi tiết từng lần chạy
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const MAX_EXECUTIONS = Number(process.env.WF_MAX_EXECUTIONS) || 500;

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}
function writeJson(file, data) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 1));
  fs.renameSync(tmp, file);
}
const newId = () => crypto.randomBytes(6).toString('hex');

class Store {
  constructor(dir) {
    this.dir = dir;
    this.execDir = path.join(dir, 'executions');
    fs.mkdirSync(this.execDir, { recursive: true });
    this.wfFile = path.join(dir, 'workflows.json');
    this.idxFile = path.join(this.execDir, 'index.json');
    this.isNew = !fs.existsSync(this.wfFile);
    this.workflows = readJson(this.wfFile, []);
    const idx = readJson(this.idxFile, { next: 1, list: [] });
    this.nextExec = idx.next;
    this.execList = idx.list;
  }

  // ----- workflow -----
  listWorkflows() {
    return this.workflows.map(({ id, name, active, updatedAt, createdAt, nodes }) => ({
      id, name, active, updatedAt, createdAt, nodeCount: nodes.length, hasErrorTrigger: nodes.some((n) => n.type === 'trigger.error'),
    }));
  }
  getWorkflow(id) { return this.workflows.find((w) => w.id === id) || null; }
  saveWorkflow(data) {
    const nowIso = new Date().toISOString();
    let wf = data.id ? this.getWorkflow(data.id) : null;
    const clean = {
      name: String(data.name || 'Workflow chưa đặt tên').slice(0, 200),
      active: !!data.active,
      nodes: Array.isArray(data.nodes) ? data.nodes : [],
      connections: Array.isArray(data.connections) ? data.connections : [],
      settings: data.settings && typeof data.settings === 'object' ? data.settings : {},
    };
    if (wf) Object.assign(wf, clean, { updatedAt: nowIso });
    else {
      wf = { id: newId(), ...clean, createdAt: nowIso, updatedAt: nowIso };
      this.workflows.push(wf);
    }
    writeJson(this.wfFile, this.workflows);
    return wf;
  }
  deleteWorkflow(id) {
    const before = this.workflows.length;
    this.workflows = this.workflows.filter((w) => w.id !== id);
    if (before === this.workflows.length) return false;
    writeJson(this.wfFile, this.workflows);
    return true;
  }

  // ----- lần chạy -----
  reserveExecutionId() {
    const id = this.nextExec++;
    return id;
  }
  saveExecution(exec) {
    writeJson(path.join(this.execDir, `${exec.id}.json`), exec);
    const summary = {
      id: exec.id, workflowId: exec.workflowId, workflowName: exec.workflowName, mode: exec.mode,
      status: exec.status, startedAt: exec.startedAt, finishedAt: exec.finishedAt, durationMs: exec.durationMs, error: exec.error,
    };
    const i = this.execList.findIndex((x) => x.id === exec.id);
    if (i >= 0) this.execList[i] = summary; else this.execList.unshift(summary);
    while (this.execList.length > MAX_EXECUTIONS) {
      const old = this.execList.pop();
      fs.rm(path.join(this.execDir, `${old.id}.json`), { force: true }, () => {});
    }
    writeJson(this.idxFile, { next: this.nextExec, list: this.execList });
  }
  listExecutions({ workflowId, limit = 100 } = {}) {
    return this.execList.filter((x) => !workflowId || x.workflowId === workflowId).slice(0, limit);
  }
  getExecution(id) {
    if (!/^\d+$/.test(String(id))) return null;
    return readJson(path.join(this.execDir, `${id}.json`), null);
  }
  deleteExecutions(workflowId) {
    const keep = []; const drop = [];
    for (const x of this.execList) ((!workflowId || x.workflowId === workflowId) && x.status !== 'running' ? drop : keep).push(x);
    for (const x of drop) fs.rmSync(path.join(this.execDir, `${x.id}.json`), { force: true });
    this.execList = keep;
    writeJson(this.idxFile, { next: this.nextExec, list: this.execList });
    return drop.length;
  }
}

module.exports = { Store, newId };
