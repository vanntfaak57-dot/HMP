// Giao diện trình soạn thảo workflow (kéo thả node, nối dây, chạy, xem dữ liệu)
'use strict';

const NODE_W = 200;
const GRID = 20;
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
const uid = () => Math.random().toString(36).slice(2, 10);

const S = {
  types: new Map(), groups: [], info: {}, list: [],
  wf: null, dirty: false,
  sel: { node: null, wire: null },
  view: { x: 0, y: 0, z: 1 },
  exec: null, drag: null, pending: null, ndvNode: null,
  dataMode: localStorage.getItem('wf.dataMode') || 'table',
};

// ---------- API ----------
async function api(url, opts = {}) {
  const o = { method: 'GET', ...opts, headers: { 'X-Workflow-UI': '1', ...(opts.headers || {}) } };
  if (o.body !== undefined) { o.headers['content-type'] = 'application/json'; o.body = JSON.stringify(o.body); }
  const r = await fetch(url, o);
  const t = await r.text();
  let d; try { d = JSON.parse(t); } catch { d = t; }
  if (!r.ok) throw new Error(d?.error || d || `Lỗi ${r.status}`);
  return d;
}
function toast(msg, kind = '') {
  const el = document.createElement('div');
  el.className = `toast ${kind}`;
  el.textContent = msg;
  $('#toast').append(el);
  setTimeout(() => el.remove(), kind === 'err' ? 6000 : 3000);
}

// ---------- khởi động ----------
async function init() {
  const types = await api('/api/node-types');
  types.forEach((t) => S.types.set(t.type, t));
  S.groups = [...new Set(types.map((t) => t.group))];
  S.info = await api('/api/info');
  S.credTypes = await api('/api/credential-types');
  await refreshCreds();
  await refreshList();
  const last = localStorage.getItem('wf.last');
  const target = S.list.find((w) => w.id === last) || S.list[0];
  if (target) await openWorkflow(target.id); else newWorkflow();
  bindEvents();
  // liên kết trong tin báo lỗi: #execution=<số>
  const m = location.hash.match(/^#execution=(\d+)$/);
  if (m) { history.replaceState(null, '', location.pathname); openExecution(m[1]).catch((e) => toast(e.message, 'err')); }
}
async function refreshCreds() { S.creds = await api('/api/credentials'); }

async function refreshList() {
  S.list = await api('/api/workflows');
  renderList();
}
function renderList() {
  $('#wfList').innerHTML = S.list.map((w) => `
    <li data-id="${w.id}" class="${S.wf?.id === w.id ? 'current' : ''}">
      <span class="dot ${w.active ? 'on' : ''}" title="${w.active ? 'Đang bật' : 'Đang tắt'}"></span>
      <div><div>${esc(w.name)}</div><div class="meta">${w.nodeCount} node · ${new Date(w.updatedAt).toLocaleString('vi-VN')}</div></div>
    </li>`).join('') || '<li class="meta">Chưa có workflow</li>';
}

function confirmLeave() {
  return !S.dirty || confirm('Workflow có thay đổi chưa lưu. Bỏ các thay đổi đó?');
}

async function openWorkflow(id, keepExec = false) {
  const wf = await api(`/api/workflows/${id}`);
  loadWorkflow(wf);
  if (!keepExec) setExec(null);
  localStorage.setItem('wf.last', id);
}
function loadWorkflow(wf) {
  S.wf = wf;
  S.sel = { node: null, wire: null };
  setDirty(false);
  $('#wfName').value = wf.name;
  $('#wfActive').checked = !!wf.active;
  updateActiveLabel();
  renderList();
  render();
  fitView();
  if (!$('#executionsView').hidden) loadExecutions();
}
function newWorkflow() {
  loadWorkflow({
    id: null, name: 'Workflow mới', active: false, connections: [],
    nodes: [{ id: uid(), type: 'trigger.manual', name: 'Chạy thủ công', position: { x: 200, y: 240 }, params: {} }],
  });
  setExec(null);
  setDirty(true);
}
function setDirty(v) {
  S.dirty = v;
  $('#dirtyMark').hidden = !v;
}
function updateActiveLabel() { $('#activeLabel').textContent = $('#wfActive').checked ? 'Đang bật' : 'Đang tắt'; }

function payload() {
  const { name, active, nodes, connections, settings } = S.wf;
  return { name, active, nodes, connections, settings };
}
async function save(silent) {
  const body = payload();
  const saved = S.wf.id ? await api(`/api/workflows/${S.wf.id}`, { method: 'PUT', body }) : await api('/api/workflows', { method: 'POST', body });
  S.wf.id = saved.id;
  S.wf.active = saved.active;
  localStorage.setItem('wf.last', saved.id);
  setDirty(false);
  await refreshList();
  if (!silent) toast('Đã lưu', 'ok');
}
async function trySave() { try { await save(); } catch (e) { toast(e.message, 'err'); } }

// ---------- chạy ----------
async function runWorkflow(startNodeId) {
  const btns = [$('#btnRun'), $('#ndvRun')];
  btns.forEach((b) => { b.disabled = true; });
  $('#btnRun').textContent = '⏳ Đang chạy...';
  $$('.node').forEach((n) => n.classList.add('running'));
  try {
    const exec = await api(`/api/workflows/${S.wf.id || 'new'}/run`, { method: 'POST', body: { workflow: payload(), startNodeId } });
    setExec(exec);
    if (exec.status === 'success') toast(`Chạy thành công (${exec.durationMs} ms)`, 'ok');
    else toast(exec.error || 'Chạy lỗi', 'err');
  } catch (e) {
    toast(e.message, 'err');
  } finally {
    btns.forEach((b) => { b.disabled = false; });
    $('#btnRun').textContent = '▶ Chạy workflow';
    $$('.node').forEach((n) => n.classList.remove('running'));
    if (!$('#executionsView').hidden) loadExecutions();
  }
}

function setExec(exec) {
  S.exec = exec;
  const b = $('#execBanner');
  if (!exec) { b.hidden = true; $('#logPanel').hidden = true; render(); refreshNdvData(); return; }
  b.hidden = false;
  b.className = exec.status === 'success' ? 'ok' : exec.status === 'error' ? 'err' : '';
  const icon = exec.status === 'success' ? '✅' : exec.status === 'error' ? '❌' : '⏳';
  const logs = exec.logs?.length ? `<a data-act="logs">Nhật ký (${exec.logs.length})</a>` : '';
  b.innerHTML = `<span>${icon}</span><span class="msg">Lần chạy #${exec.id} · ${esc(modeLabel(exec.mode))} · ${exec.durationMs ?? '?'} ms${exec.error ? ' · ' + esc(exec.error) : ''}</span>${logs}<a data-act="clear">Ẩn kết quả</a>`;
  $('#logBody').innerHTML = (exec.logs || []).map((l) => `<div class="ln"><span class="nd">[${esc(l.node)}]</span> ${esc(l.text)}</div>`).join('');
  render();
  refreshNdvData();
}
const modeLabel = (m) => ({ manual: 'Chạy thủ công', webhook: 'Webhook', schedule: 'Lịch chạy' }[m] || m);

// ---------- vẽ ----------
function nodeHeight(n) {
  const t = S.types.get(n.type) || {};
  return Math.max(64, Math.max(t.outputs || 1, t.inputs || 1) * 24 + 16);
}
function portY(n, idx, count) { return (nodeHeight(n) * (idx + 1)) / (count + 1); }
function outPoint(n, idx) { const t = S.types.get(n.type); return { x: n.position.x + NODE_W, y: n.position.y + portY(n, idx, t?.outputs || 1) }; }
function inPoint(n, idx) { const t = S.types.get(n.type); return { x: n.position.x, y: n.position.y + portY(n, idx, t?.inputs || 1) }; }
function bezier(a, b) {
  const dx = Math.max(60, Math.abs(b.x - a.x) / 2);
  return `M${a.x},${a.y} C${a.x + dx},${a.y} ${b.x - dx},${b.y} ${b.x},${b.y}`;
}

function render() {
  if (!S.wf) return;
  renderNodes();
  renderWires();
  $('#emptyHint').hidden = S.wf.nodes.length > 0;
}

function renderNodes() {
  const box = $('#nodes');
  box.innerHTML = '';
  for (const n of S.wf.nodes) {
    const t = S.types.get(n.type) || { label: n.type, icon: '?', color: '#888', inputs: 1, outputs: 1 };
    const run = S.exec?.nodes?.[n.id];
    const el = document.createElement('div');
    el.className = ['node', t.trigger && 'trigger', S.sel.node === n.id && 'selected', n.disabled && 'disabled',
      run && `st-${run.status}`].filter(Boolean).join(' ');
    el.dataset.id = n.id;
    el.style.left = `${n.position.x}px`;
    el.style.top = `${n.position.y}px`;
    el.style.height = `${nodeHeight(n)}px`;
    el.style.setProperty('--c', t.color);
    let badge = '';
    if (run?.status === 'success') {
      const cnt = (run.output || []).reduce((s, o) => s + o.length, 0);
      badge = `<div class="node-badge" title="Số item đầu ra">✓ ${cnt} item${run.runs > 1 ? ` · ${run.runs} lần` : ''}</div>`;
    } else if (run?.status === 'error') badge = `<div class="node-badge err" title="${esc(run.error)}">✕ lỗi</div>`;
    let ports = '';
    for (let i = 0; i < (t.inputs || 0); i++) {
      const lbl = t.inputs > 1 ? `<span class="port-label">${esc(t.inputNames?.[i] ?? i + 1)}</span>` : '';
      ports += `<div class="port in" data-idx="${i}" style="top:${portY(n, i, t.inputs)}px">${lbl}</div>`;
    }
    for (let i = 0; i < (t.outputs || 0); i++) {
      const lbl = t.outputNames ? `<span class="port-label">${esc(t.outputNames[i])}</span>` : '';
      ports += `<div class="port out" data-idx="${i}" style="top:${portY(n, i, t.outputs)}px">${lbl}</div>`;
    }
    el.innerHTML = `
      <div class="node-actions">
        <button data-act="open" title="Mở (nhấp đúp)">✎</button>
        <button data-act="toggle" title="Bật / tắt node">⏻</button>
        <button data-act="dup" title="Nhân bản (Ctrl+D)">⧉</button>
        <button data-act="del" title="Xóa (Delete)">🗑</button>
      </div>
      <div class="node-icon">${esc(t.icon)}</div>
      <div class="node-body"><div class="node-name">${esc(n.name)}</div><div class="node-type">${esc(t.label)}${n.disabled ? ' · đã tắt' : ''}${n.retryOnFail ? ' · ↻' : ''}</div></div>
      ${badge}${ports}`;
    box.append(el);
  }
}

function renderWires() {
  const byId = new Map(S.wf.nodes.map((n) => [n.id, n]));
  let html = '';
  S.wf.connections.forEach((c, i) => {
    const a = byId.get(c.from); const b = byId.get(c.to);
    if (!a || !b) return;
    const p1 = outPoint(a, c.fromOutput || 0); const p2 = inPoint(b, c.toInput || 0);
    const d = bezier(p1, p2);
    const out = S.exec?.nodes?.[c.from]?.output?.[c.fromOutput || 0];
    const has = out && out.length && S.exec.nodes[c.to];
    html += `<path class="wire-hit" data-idx="${i}" d="${d}"/><path class="wire ${has ? 'has-data' : ''} ${S.sel.wire === i ? 'selected' : ''}" d="${d}"/>`;
    if (out && out.length) {
      html += `<text class="wire-label" x="${(p1.x + p2.x) / 2}" y="${(p1.y + p2.y) / 2 - 6}" text-anchor="middle">${out.length} item</text>`;
    }
  });
  if (S.drag?.kind === 'wire') html += `<path class="wire temp" d="${bezier(S.drag.p1, S.drag.p2)}"/>`;
  $('#wires').innerHTML = html;
}

function applyView() {
  const { x, y, z } = S.view;
  $('#world').style.transform = `translate(${x}px, ${y}px) scale(${z})`;
  const c = $('#canvas');
  c.style.backgroundSize = `${GRID * z}px ${GRID * z}px`;
  c.style.backgroundPosition = `${x}px ${y}px`;
}
function fitView() {
  const c = $('#canvas').getBoundingClientRect();
  const ns = S.wf?.nodes || [];
  if (!ns.length || !c.width) { S.view = { x: 0, y: 0, z: 1 }; applyView(); return; }
  const minX = Math.min(...ns.map((n) => n.position.x)); const minY = Math.min(...ns.map((n) => n.position.y));
  const maxX = Math.max(...ns.map((n) => n.position.x + NODE_W)); const maxY = Math.max(...ns.map((n) => n.position.y + nodeHeight(n)));
  const pad = 90;
  const z = Math.min(1.2, Math.max(0.3, Math.min((c.width - pad * 2) / (maxX - minX || 1), (c.height - pad * 2) / (maxY - minY || 1))));
  S.view = { z, x: (c.width - (maxX - minX) * z) / 2 - minX * z, y: (c.height - (maxY - minY) * z) / 2 - minY * z };
  applyView();
}
function zoomAt(factor, cx, cy) {
  const r = $('#canvas').getBoundingClientRect();
  const px = cx ?? r.width / 2; const py = cy ?? r.height / 2;
  const z = Math.min(2, Math.max(0.2, S.view.z * factor));
  S.view.x = px - ((px - S.view.x) * z) / S.view.z;
  S.view.y = py - ((py - S.view.y) * z) / S.view.z;
  S.view.z = z;
  applyView();
}
function toWorld(clientX, clientY) {
  const r = $('#canvas').getBoundingClientRect();
  return { x: (clientX - r.left - S.view.x) / S.view.z, y: (clientY - r.top - S.view.y) / S.view.z };
}
const snap = (v) => Math.round(v / GRID) * GRID;

// ---------- thao tác node ----------
function uniqueName(base) {
  const names = new Set(S.wf.nodes.map((n) => n.name));
  if (!names.has(base)) return base;
  let i = 1; while (names.has(`${base} ${i}`)) i++;
  return `${base} ${i}`;
}
function defaultParams(t) {
  const p = {};
  for (const d of t.params) p[d.name] = clone(d.default);
  return p;
}
function addNode(type, at) {
  const t = S.types.get(type);
  let pos = at;
  let link = S.pending;
  if (!pos && !link && S.sel.node) {
    const src = S.wf.nodes.find((n) => n.id === S.sel.node);
    if (src && S.types.get(src.type)?.outputs) { link = { from: src.id, fromOutput: 0 }; pos = { x: src.position.x + 280, y: src.position.y }; }
  }
  if (!pos && link?.at) pos = { x: link.at.x, y: link.at.y - 32 };
  if (!pos) {
    const r = $('#canvas').getBoundingClientRect();
    pos = toWorld(r.left + r.width / 2 - 100, r.top + r.height / 2 - 40);
  }
  const n = { id: uid(), type, name: uniqueName(t.label), position: { x: snap(pos.x), y: snap(pos.y) }, params: defaultParams(t) };
  if (type === 'trigger.webhook') n.params.path = uid();
  S.wf.nodes.push(n);
  if (link && t.inputs > 0) S.wf.connections.push({ from: link.from, fromOutput: link.fromOutput, to: n.id, toInput: 0 });
  S.pending = null;
  S.sel = { node: n.id, wire: null };
  setDirty(true);
  render();
  closePalette();
  return n;
}
function deleteNode(id) {
  S.wf.nodes = S.wf.nodes.filter((n) => n.id !== id);
  S.wf.connections = S.wf.connections.filter((c) => c.from !== id && c.to !== id);
  if (S.sel.node === id) S.sel.node = null;
  setDirty(true);
  render();
}
function duplicateNode(id) {
  const src = S.wf.nodes.find((n) => n.id === id);
  if (!src) return;
  const n = { ...clone(src), id: uid(), name: uniqueName(src.name), position: { x: src.position.x + 40, y: src.position.y + 100 } };
  S.wf.nodes.push(n);
  S.sel = { node: n.id, wire: null };
  setDirty(true);
  render();
}
function toggleNode(id) {
  const n = S.wf.nodes.find((x) => x.id === id);
  if (!n) return;
  n.disabled = !n.disabled;
  setDirty(true);
  render();
}
function connect(from, fromOutput, to, toInput) {
  if (from === to) return;
  const dup = S.wf.connections.some((c) => c.from === from && c.fromOutput === fromOutput && c.to === to && c.toInput === toInput);
  if (dup) return;
  S.wf.connections.push({ from, fromOutput, to, toInput });
  setDirty(true);
}

// ---------- chuột trên vùng vẽ ----------
function onPointerDown(e) {
  if (e.button !== 0 && e.button !== 1) return;
  const portOut = e.target.closest('.port.out');
  const nodeEl = e.target.closest('.node');
  const action = e.target.closest('.node-actions button');
  const wire = e.target.closest('.wire-hit');
  closeMenus();
  if (action) return;
  document.activeElement?.blur?.();
  if (portOut && e.button === 0) {
    const id = portOut.closest('.node').dataset.id;
    const n = S.wf.nodes.find((x) => x.id === id);
    const idx = Number(portOut.dataset.idx);
    const p1 = outPoint(n, idx);
    S.drag = { kind: 'wire', from: id, fromOutput: idx, p1, p2: p1 };
  } else if (nodeEl && e.button === 0 && !e.target.closest('.port.in')) {
    const id = nodeEl.dataset.id;
    const n = S.wf.nodes.find((x) => x.id === id);
    S.sel = { node: id, wire: null };
    $$('.node.selected').forEach((x) => x.classList.remove('selected'));
    nodeEl.classList.add('selected');
    const w = toWorld(e.clientX, e.clientY);
    S.drag = { kind: 'node', id, el: nodeEl, dx: w.x - n.position.x, dy: w.y - n.position.y, moved: false };
  } else if (wire) {
    S.sel = { node: null, wire: Number(wire.dataset.idx) };
    render();
    return;
  } else if (!nodeEl) {
    if (S.sel.node !== null || S.sel.wire !== null) { S.sel = { node: null, wire: null }; render(); }
    S.drag = { kind: 'pan', sx: e.clientX, sy: e.clientY, vx: S.view.x, vy: S.view.y };
    $('#canvas').classList.add('panning');
  } else return;
  e.preventDefault();
}
function onPointerMove(e) {
  const d = S.drag;
  if (!d) return;
  if (d.kind === 'pan') {
    S.view.x = d.vx + e.clientX - d.sx;
    S.view.y = d.vy + e.clientY - d.sy;
    applyView();
  } else if (d.kind === 'node') {
    const w = toWorld(e.clientX, e.clientY);
    const n = S.wf.nodes.find((x) => x.id === d.id);
    const nx = snap(w.x - d.dx); const ny = snap(w.y - d.dy);
    if (nx !== n.position.x || ny !== n.position.y) {
      n.position = { x: nx, y: ny };
      d.el.style.left = `${nx}px`;
      d.el.style.top = `${ny}px`;
      d.moved = true;
      renderWires();
    }
  } else if (d.kind === 'wire') {
    d.p2 = toWorld(e.clientX, e.clientY);
    $$('.port.in.hot').forEach((p) => p.classList.remove('hot'));
    const t = document.elementFromPoint(e.clientX, e.clientY)?.closest('.port.in');
    if (t) t.classList.add('hot');
    renderWires();
  }
}
function onPointerUp(e) {
  const d = S.drag;
  S.drag = null;
  $('#canvas').classList.remove('panning');
  if (!d) return;
  if (d.kind === 'node' && d.moved) setDirty(true);
  if (d.kind === 'wire') {
    const under = document.elementFromPoint(e.clientX, e.clientY);
    const port = under?.closest('.port.in');
    const nodeEl = under?.closest('.node');
    if (port) connect(d.from, d.fromOutput, port.closest('.node').dataset.id, Number(port.dataset.idx));
    else if (nodeEl) {
      const t = S.types.get(S.wf.nodes.find((n) => n.id === nodeEl.dataset.id)?.type);
      if (t?.inputs) connect(d.from, d.fromOutput, nodeEl.dataset.id, 0);
    } else if (under?.closest('#canvas')) {
      // Thả dây ra chỗ trống: mở bảng chọn node để thêm và nối luôn
      S.pending = { from: d.from, fromOutput: d.fromOutput, at: toWorld(e.clientX, e.clientY) };
      openPalette();
    }
    render();
  }
}

// ---------- bảng chọn node ----------
function openPalette() {
  $('#palette').hidden = false;
  $('#palSearch').value = '';
  renderPalette();
  setTimeout(() => $('#palSearch').focus(), 0);
}
function closePalette() { $('#palette').hidden = true; S.pending = null; }
function renderPalette() {
  const q = $('#palSearch').value.trim().toLowerCase();
  const noTrigger = !!S.pending;
  let html = '';
  for (const g of S.groups) {
    const items = [...S.types.values()].filter((t) => t.group === g && (!noTrigger || !t.trigger)
      && (!q || `${t.label} ${t.description} ${t.type}`.toLowerCase().includes(q)));
    if (!items.length) continue;
    html += `<div class="pal-group">${esc(g)}</div>`;
    html += items.map((t) => `<div class="pal-item" data-type="${t.type}"><span class="node-icon" style="--c:${t.color}">${esc(t.icon)}</span><div><b>${esc(t.label)}</b><small>${esc(t.description)}</small></div></div>`).join('');
  }
  $('#palList').innerHTML = html || '<div class="empty">Không tìm thấy node phù hợp</div>';
  $('#palList .pal-item')?.classList.add('hl');
}

// ---------- cửa sổ cấu hình node ----------
function currentNode() { return S.wf.nodes.find((n) => n.id === S.ndvNode); }
function openNdv(id) {
  S.ndvNode = id;
  const n = currentNode();
  if (!n) return;
  const t = S.types.get(n.type);
  $('#ndv').hidden = false;
  $('#ndvIcon').textContent = t.icon;
  $('#ndvIcon').style.setProperty('--c', t.color);
  $('#ndvName').value = n.name;
  $('#ndvType').textContent = t.label;
  $('#ndvDesc').textContent = t.description || '';
  $('#ndvDisabled').checked = !!n.disabled;
  $('#ndvContinue').checked = !!n.continueOnFail;
  renderParams();
  refreshNdvData();
}
function closeNdv() {
  const n = currentNode();
  if (n) {
    const name = $('#ndvName').value.trim();
    if (name && name !== n.name) renameNode(n, name);
  }
  $('#ndv').hidden = true;
  S.ndvNode = null;
  render();
}
function renameNode(n, name) {
  if (S.wf.nodes.some((x) => x !== n && x.name === name)) { toast(`Đã có node tên "${name}"`, 'err'); $('#ndvName').value = n.name; return; }
  n.name = name;
  setDirty(true);
}

const paramValue = (n, p) => (n.params?.[p.name] !== undefined ? n.params[p.name] : p.default);
function isShown(n, p) {
  if (!p.show) return true;
  const t = S.types.get(n.type);
  return Object.entries(p.show).every(([k, v]) => {
    const dep = t.params.find((x) => x.name === k);
    const cur = dep ? paramValue(n, dep) : undefined;
    return Array.isArray(v) ? v.includes(cur) : cur === v;
  });
}
const UNARY = new Set(['isEmpty', 'isNotEmpty', 'isTrue', 'isFalse']);

function renderParams() {
  const n = currentNode();
  const t = S.types.get(n.type);
  const box = $('#ndvParams');
  let html = '';
  if (n.type === 'trigger.webhook') {
    const p = n.params || {};
    const url = `${S.info.webhookBase}${String(p.path || '').replace(/^\/+/, '')}`;
    html += `<div class="info-box"><b>Địa chỉ Webhook</b><br><code>${esc(p.method || 'POST')} ${esc(url)}</code>
      <button class="btn sm copy" data-copy="${esc(url)}">Chép</button><br>
      <small>${S.wf.active ? '✅ Workflow đang bật: địa chỉ đã sẵn sàng nhận yêu cầu.' : '⚠ Bật workflow (công tắc phía trên) và Lưu để địa chỉ hoạt động. Khi bấm "Chạy thử", dữ liệu mẫu bên dưới được dùng làm body.'}</small>
      <br><small>Thử: <code>curl -X ${esc(p.method === 'ANY' ? 'POST' : p.method || 'POST')} ${esc(url)} -H "content-type: application/json" -d '{"ten":"An"}'</code></small></div>`;
  }
  if (n.type === 'trigger.schedule') {
    html += `<div class="info-box">Lịch chỉ chạy khi workflow được <b>bật</b> và đã <b>Lưu</b>. Ví dụ cron: <code>*/15 * * * *</code> mỗi 15 phút, <code>0 8 * * 1-5</code> 8h sáng thứ 2-6, <code>30 17 1 * *</code> 17h30 ngày 1 hằng tháng.</div>`;
  }
  if (!t.params.length) html += '<div class="empty">Node này không có tham số.</div>';
  for (const p of t.params) {
    if (!isShown(n, p)) continue;
    const v = paramValue(n, p);
    const ex = p.noExpression || ['select', 'boolean', 'credential'].includes(p.type) ? '' : 'expr-ok';
    const exprCls = (s) => (typeof s === 'string' && s.includes('{{') ? 'has-expr' : '');
    let input = '';
    switch (p.type) {
      case 'select':
        input = `<select data-p="${p.name}">${p.options.map((o) => `<option value="${esc(o.value)}" ${o.value === v ? 'selected' : ''}>${esc(o.label)}</option>`).join('')}</select>`;
        break;
      case 'boolean':
        input = `<label class="inline-chk"><input type="checkbox" data-p="${p.name}" ${v === true || v === 'true' ? 'checked' : ''}> ${esc(p.label)}</label>`;
        break;
      case 'json': case 'code':
        input = `<textarea data-p="${p.name}" rows="${p.rows || (p.type === 'code' ? 8 : 6)}" spellcheck="false" class="${exprCls(v)}">${esc(typeof v === 'string' ? v : JSON.stringify(v, null, 2))}</textarea>`;
        break;
      case 'keyvalue':
        input = `<div class="rows" data-rows="${p.name}">${(v || []).map((r, i) => `<div class="row">
          <input type="text" data-r="${i}" data-k="name" value="${esc(r.name)}" placeholder="Tên">
          <input type="text" data-r="${i}" data-k="value" value="${esc(r.value)}" placeholder="Giá trị" class="${exprCls(r.value)}">
          <button class="x" data-del="${i}" title="Xóa dòng">×</button></div>`).join('')}
          <button class="add-row" data-add="${p.name}">+ Thêm dòng</button></div>`;
        break;
      case 'fields':
        input = `<div class="rows" data-rows="${p.name}">${(v || []).map((r, i) => `<div class="row">
          <input type="text" data-r="${i}" data-k="name" value="${esc(r.name)}" placeholder="Tên trường">
          <input type="text" data-r="${i}" data-k="value" value="${esc(r.value)}" placeholder="Giá trị / {{ biểu thức }}" class="${exprCls(r.value)}">
          <select data-r="${i}" data-k="type">${[['auto', 'tự động'], ['string', 'chuỗi'], ['number', 'số'], ['boolean', 'đúng/sai'], ['json', 'JSON']]
            .map(([k, l]) => `<option value="${k}" ${(r.type || 'auto') === k ? 'selected' : ''}>${l}</option>`).join('')}</select>
          <button class="x" data-del="${i}" title="Xóa dòng">×</button></div>`).join('')}
          <button class="add-row" data-add="${p.name}">+ Thêm trường</button></div>`;
        break;
      case 'conditions':
        input = `<div class="rows" data-rows="${p.name}">${(v || []).map((r, i) => `<div class="row">
          <input type="text" data-r="${i}" data-k="left" value="${esc(r.left)}" placeholder="{{ $json.truong }}" class="${exprCls(r.left)}">
          <select data-r="${i}" data-k="op">${p.operators.map((o) => `<option value="${o.value}" ${r.op === o.value ? 'selected' : ''}>${esc(o.label)}</option>`).join('')}</select>
          ${UNARY.has(r.op) ? '<span></span>' : `<input type="text" data-r="${i}" data-k="right" value="${esc(r.right)}" placeholder="Giá trị" class="${exprCls(r.right)}">`}
          <button class="x" data-del="${i}" title="Xóa">×</button></div>`).join('')}
          <button class="add-row" data-add="${p.name}">+ Thêm điều kiện</button></div>`;
        break;
      case 'credential': {
        const list = (S.creds || []).filter((c) => p.credType.includes(c.type));
        const missing = v && !list.some((c) => c.id === v);
        input = `<div class="cred-pick"><select data-p="${p.name}">
          <option value="">${p.optional ? '— Không dùng —' : '— Chọn tài khoản —'}</option>
          ${list.map((c) => `<option value="${c.id}" ${c.id === v ? 'selected' : ''}>${esc(c.name)} · ${esc(c.typeLabel)}</option>`).join('')}
          ${missing ? `<option value="${esc(v)}" selected>(đã bị xóa, hãy chọn lại)</option>` : ''}</select>
          <button class="btn sm" data-newcred="${esc(p.credType[0])}" data-for="${p.name}">+ Thêm mới</button></div>
          ${!v && !p.optional ? '<small class="warn">⚠ Chưa chọn tài khoản: node sẽ báo lỗi khi chạy.</small>' : ''}`;
        break;
      }
      default:
        input = `<input type="${p.type === 'number' && p.noExpression ? 'number' : 'text'}" data-p="${p.name}" value="${esc(v)}" placeholder="${esc(p.placeholder || '')}" class="${exprCls(v)}">`;
    }
    html += `<div class="field ${ex}">${p.type === 'boolean' ? '' : `<label>${esc(p.label)}</label>`}${input}</div>`;
  }
  html += `<div class="node-settings"><div class="col-title">CÀI ĐẶT NODE</div>
    <label class="inline-chk"><input type="checkbox" data-s="retryOnFail" ${n.retryOnFail ? 'checked' : ''}> Thử lại khi lỗi (mạng chập chờn, Odoo bận...)</label>
    ${n.retryOnFail ? `<div class="two">
      <div class="field"><label>Số lần thử tối đa (2 - 10)</label><input type="number" min="2" max="10" data-s="maxTries" value="${esc(n.maxTries ?? 3)}"></div>
      <div class="field"><label>Chờ giữa các lần (mili giây)</label><input type="number" min="0" step="500" data-s="waitBetweenTries" value="${esc(n.waitBetweenTries ?? 1000)}"></div>
    </div>` : ''}</div>`;
  box.innerHTML = html;
}

function onParamInput(e) {
  const n = currentNode();
  if (!n) return;
  const t = S.types.get(n.type);
  n.params = n.params || {};
  const el = e.target;
  if (el.dataset.s) {
    const k = el.dataset.s;
    n[k] = el.type === 'checkbox' ? el.checked : Number(el.value);
    setDirty(true);
    if (e.type === 'change' && el.type === 'checkbox') { renderParams(); render(); }
    return;
  }
  if (el.dataset.p) {
    const p = t.params.find((x) => x.name === el.dataset.p);
    let v = el.type === 'checkbox' ? el.checked : el.value;
    if (p.type === 'number' && p.noExpression) v = el.value === '' ? '' : Number(el.value);
    n.params[p.name] = v;
    if (typeof v === 'string') el.classList.toggle('has-expr', v.includes('{{'));
    setDirty(true);
    // Tham số này quyết định việc ẩn / hiện tham số khác thì vẽ lại biểu mẫu
    if (e.type === 'change' && (el.tagName === 'SELECT' || el.type === 'checkbox' || p.name === 'path' || p.name === 'method')) renderParams();
    return;
  }
  const rows = el.closest('[data-rows]');
  if (rows && el.dataset.r !== undefined) {
    const name = rows.dataset.rows;
    const p = t.params.find((x) => x.name === name);
    const list = clone(paramValue(n, p) || []);
    list[Number(el.dataset.r)][el.dataset.k] = el.value;
    n.params[name] = list;
    if (el.tagName === 'INPUT') el.classList.toggle('has-expr', el.value.includes('{{'));
    setDirty(true);
    if (e.type === 'change' && el.dataset.k === 'op') renderParams();
  }
}
function onParamClick(e) {
  const n = currentNode();
  if (!n) return;
  const t = S.types.get(n.type);
  const copy = e.target.closest('[data-copy]');
  if (copy) { copyText(copy.dataset.copy); return; }
  const nc = e.target.closest('[data-newcred]');
  if (nc) {
    openCredModal({ type: nc.dataset.newcred, onSaved: (c) => { n.params = n.params || {}; n.params[nc.dataset.for] = c.id; setDirty(true); renderParams(); } });
    return;
  }
  const add = e.target.closest('[data-add]');
  const del = e.target.closest('[data-del]');
  if (!add && !del) return;
  const name = (add || del).closest('[data-rows]').dataset.rows;
  const p = t.params.find((x) => x.name === name);
  const list = clone(paramValue(n, p) || []);
  if (add) list.push(p.type === 'conditions' ? { left: '', op: 'equals', right: '' } : p.type === 'fields' ? { name: '', value: '', type: 'auto' } : { name: '', value: '' });
  else list.splice(Number(del.dataset.del), 1);
  n.params = n.params || {};
  n.params[name] = list;
  setDirty(true);
  renderParams();
}
function copyText(s) {
  navigator.clipboard?.writeText(s).then(() => toast(`Đã chép: ${s}`), () => prompt('Chép nội dung:', s));
}

// Hiển thị dữ liệu đầu vào / đầu ra của node đang mở
function refreshNdvData() {
  if ($('#ndv').hidden) return;
  const n = currentNode();
  if (!n) return;
  const t = S.types.get(n.type);
  const run = S.exec?.nodes?.[n.id];
  const runHint = 'Bấm <b>▶ Chạy thử</b> để chạy workflow và xem dữ liệu tại đây.';
  // đầu vào
  if (t.inputs === 0) $('#ndvInput').innerHTML = '<div class="empty">Node kích hoạt không có đầu vào.<br>Đây là điểm bắt đầu của workflow.</div>';
  else if (!run) $('#ndvInput').innerHTML = `<div class="empty">Chưa có dữ liệu.<br>${runHint}</div>`;
  else {
    const names = (run.input || []).map((_, i) => (t.inputs > 1 ? `Nhánh ${t.inputNames?.[i] ?? i + 1}` : 'Đầu vào'));
    $('#ndvInput').innerHTML = dataView('in', run.input || [[]], names, true);
  }
  // đầu ra
  if (!run) $('#ndvOutput').innerHTML = `<div class="empty">Chưa có dữ liệu.<br>${runHint}</div>`;
  else if (run.status === 'error') $('#ndvOutput').innerHTML = `<div class="err-box"><b>Lỗi:</b> ${esc(run.error)}</div>`;
  else {
    const names = (run.output || []).map((_, i) => (t.outputNames ? `Nhánh ${t.outputNames[i]}` : 'Đầu ra'));
    $('#ndvOutput').innerHTML = (run.error ? `<div class="err-box">${esc(run.error)} (đã bỏ qua do bật "Tiếp tục khi lỗi")</div>` : '') + dataView('out', run.output || [[]], names, false);
  }
}
const tabState = { in: 0, out: 0 };
function dataView(side, arrays, names, pickable) {
  let idx = Math.min(tabState[side], arrays.length - 1);
  if (idx < 0) idx = 0;
  const items = arrays[idx] || [];
  const tabs = arrays.length > 1 ? `<span class="seg">${names.map((nm, i) => `<button data-tab="${side}:${i}" class="${i === idx ? 'on' : ''}">${esc(nm)} (${arrays[i].length})</button>`).join('')}</span>` : '';
  const tools = `<div class="data-tools"><span class="count">${items.length} item</span>${tabs}
    <span class="seg"><button data-mode="table" class="${S.dataMode === 'table' ? 'on' : ''}">Bảng</button><button data-mode="json" class="${S.dataMode === 'json' ? 'on' : ''}">JSON</button></span></div>`;
  if (!items.length) return `${tools}<div class="empty">Không có item nào.</div>`;
  if (S.dataMode === 'json') return `${tools}<pre class="json">${esc(JSON.stringify(items.map((x) => x.json), null, 2))}</pre>`;
  const keys = [];
  for (const it of items.slice(0, 200)) for (const k of Object.keys(it.json || {})) if (!keys.includes(k)) keys.push(k);
  const cell = (v) => { const s = v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v); return `<td title="${esc(s)}">${esc(s.length > 120 ? s.slice(0, 120) + '…' : s)}</td>`; };
  const head = keys.map((k) => `<th class="${pickable ? 'pick' : ''}" ${pickable ? `data-expr="{{ $json${/^[A-Za-z_$][\w$]*$/.test(k) ? '.' + k : `[${JSON.stringify(k)}]`} }}" title="Nhấn để chép biểu thức"` : ''}>${esc(k)}</th>`).join('');
  const rows = items.slice(0, 200).map((it) => `<tr>${keys.map((k) => cell(it.json?.[k])).join('')}</tr>`).join('');
  return `${tools}<div class="table-wrap"><table class="data"><thead><tr>${head}</tr></thead><tbody>${rows}</tbody></table></div>`;
}

// ---------- lịch sử chạy ----------
let execTimer = null;
async function loadExecutions() {
  const only = $('#execOnlyCurrent').checked && S.wf?.id;
  const list = await api(`/api/executions${only ? `?workflowId=${S.wf.id}` : ''}`);
  const st = { success: 'Thành công', error: 'Lỗi', running: 'Đang chạy' };
  $('#execRows').innerHTML = list.map((x) => `<tr data-id="${x.id}" data-wf="${x.workflowId || ''}">
    <td>${x.id}</td><td>${esc(x.workflowName)}</td><td>${esc(modeLabel(x.mode))}</td>
    <td><span class="st ${x.status}">${st[x.status] || x.status}</span></td>
    <td>${new Date(x.startedAt).toLocaleString('vi-VN')}</td><td>${x.durationMs != null ? `${x.durationMs} ms` : ''}</td>
    <td class="err">${esc(x.error || '')}</td></tr>`).join('') || '<tr><td colspan="7" class="empty">Chưa có lần chạy nào</td></tr>';
}
async function openExecution(id, wfId) {
  const exec = await api(`/api/executions/${id}`);
  wfId = wfId || exec.workflowId;
  if (wfId && wfId !== S.wf?.id) {
    if (!confirmLeave()) return;
    await openWorkflow(wfId, true);
  }
  switchView('editor');
  setExec(exec);
}
function switchView(v) {
  $$('.tab').forEach((t) => t.classList.toggle('active', t.dataset.view === v));
  $('#editorView').hidden = v !== 'editor';
  $('#executionsView').hidden = v !== 'executions';
  clearInterval(execTimer);
  if (v === 'executions') { loadExecutions().catch((e) => toast(e.message, 'err')); execTimer = setInterval(() => loadExecutions().catch(() => {}), 5000); }
  else requestAnimationFrame(applyView);
}

// ---------- menu ----------
function closeMenus() { $('#moreMenu').hidden = true; }
async function menuAction(act) {
  closeMenus();
  if (act === 'export') {
    const data = { name: S.wf.name, nodes: S.wf.nodes, connections: S.wf.connections, settings: S.wf.settings || {} };
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
    a.download = `${S.wf.name.replace(/[\\/:*?"<>|]+/g, '_')}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  } else if (act === 'settings') {
    openWfSettings();
  } else if (act === 'duplicate') {
    if (!confirmLeave()) return;
    loadWorkflow({ ...clone(S.wf), id: null, active: false, name: `${S.wf.name} (bản sao)` });
    setExec(null);
    await trySave();
  } else if (act === 'delete') {
    if (!confirm(`Xóa workflow "${S.wf.name}"? Không thể hoàn tác.`)) return;
    if (S.wf.id) await api(`/api/workflows/${S.wf.id}`, { method: 'DELETE' });
    setDirty(false);
    await refreshList();
    if (S.list[0]) await openWorkflow(S.list[0].id); else newWorkflow();
    toast('Đã xóa workflow');
  }
}
function importFile(file) {
  const r = new FileReader();
  r.onload = () => {
    try {
      const d = JSON.parse(r.result);
      const src = Array.isArray(d) ? d[0] : d;
      if (!Array.isArray(src?.nodes)) throw new Error('File không có danh sách node');
      if (src.nodes.some((n) => n && ('parameters' in n || /^n8n-nodes-|^@n8n\//.test(n.type || '')))) { importN8n(d, file.name); return; }
      const unknown = d.nodes.filter((n) => !S.types.has(n.type)).map((n) => n.type);
      if (unknown.length) throw new Error(`Không hỗ trợ loại node: ${[...new Set(unknown)].join(', ')}`);
      if (!confirmLeave()) return;
      loadWorkflow({ id: null, active: false, name: d.name || file.name.replace(/\.json$/i, ''), nodes: d.nodes, connections: d.connections || [], settings: d.settings || {} });
      setExec(null);
      setDirty(true);
      toast('Đã nhập. Bấm Lưu để lưu lại.', 'ok');
    } catch (e) { toast(`Không đọc được file: ${e.message}`, 'err'); }
  };
  r.readAsText(file);
}

async function importN8n(data, fileName) {
  try {
    const { workflow, warnings } = await api('/api/import/n8n', { method: 'POST', body: data });
    if (!confirmLeave()) return;
    loadWorkflow({ id: null, active: false, ...workflow, name: workflow.name || fileName.replace(/\.json$/i, '') });
    setExec(null);
    setDirty(true);
    showDialog('Đã nhập workflow từ n8n', `<p>Đã chuyển <b>${workflow.nodes.length}</b> node. Kiểm tra lại rồi bấm <b>Lưu</b>.</p>
      ${warnings.length ? `<p><b>Cần xem lại (${warnings.length}):</b></p><ul class="warn-list">${warnings.map((w) => `<li>${esc(w)}</li>`).join('')}</ul>` : '<p>✅ Không có cảnh báo.</p>'}
      <p class="muted">Thông tin đăng nhập (API key, mật khẩu) không chuyển từ n8n sang: hãy chọn lại tài khoản trong các node Odoo / HTTP Request.</p>`);
  } catch (e) { toast(`Không chuyển được workflow n8n: ${e.message}`, 'err'); }
}

// ---------- hộp thoại chung ----------
function showDialog(title, html) {
  $('#dlgTitle').textContent = title;
  $('#dlgBody').innerHTML = html;
  $('#dlg').hidden = false;
}
const closeDialog = () => { $('#dlg').hidden = true; $('#dlgBody').innerHTML = ''; };

// ---------- cài đặt workflow ----------
function openWfSettings() {
  const cur = S.wf.settings?.errorWorkflow || '';
  const cands = S.list.filter((w) => w.hasErrorTrigger && w.id !== S.wf.id);
  showDialog('Cài đặt workflow', `
    <div class="field"><label>Workflow báo lỗi</label>
      <select id="setErrWf"><option value="">— Không dùng —</option>
        ${cands.map((w) => `<option value="${w.id}" ${w.id === cur ? 'selected' : ''}>${esc(w.name)}</option>`).join('')}</select>
      <small class="muted">Khi workflow này chạy tự động (Webhook / Lịch chạy) mà bị lỗi, workflow được chọn sẽ chạy để báo lỗi
      (gửi Telegram, email...). Chỉ hiện các workflow có node <b>"Khi workflow bị lỗi"</b>.</small>
      ${cands.length ? '' : '<p class="warn">Chưa có workflow nào có node "Khi workflow bị lỗi".</p>'}
    </div>
    <div class="dlg-actions"><button class="btn primary" id="setSave">Áp dụng</button></div>`);
  $('#setSave').onclick = () => {
    S.wf.settings = { ...(S.wf.settings || {}), errorWorkflow: $('#setErrWf').value || undefined };
    setDirty(true);
    closeDialog();
    toast('Đã đổi cài đặt. Bấm Lưu để lưu lại.');
  };
}

// ---------- thông tin đăng nhập ----------
const credTypeOf = (type) => S.credTypes.find((t) => t.type === type);
let credCtx = null;
function openCredModal(opts = {}) {
  credCtx = opts;
  $('#credModal').hidden = false;
  if (opts.type) openCredForm(null, opts.type); else renderCredList();
}
function renderCredList() {
  $('#credForm').hidden = true;
  $('#credList').hidden = false;
  const rows = S.creds.map((c) => `<tr><td><b>${esc(c.name)}</b>${c.broken ? ' <span class="warn">(cần nhập lại)</span>' : ''}</td><td>${esc(c.typeLabel)}</td>
    <td>${c.fields.url ? esc(c.fields.url) : ''}</td><td>${new Date(c.updatedAt).toLocaleString('vi-VN')}</td>
    <td class="nowrap"><button class="btn sm" data-cedit="${c.id}">Sửa</button> <button class="btn sm danger-outline" data-cdel="${c.id}">Xóa</button></td></tr>`).join('');
  $('#credList').innerHTML = `
    <p class="muted">Tài khoản và API key được lưu <b>mã hóa</b> trên máy chủ, không xuất ra khi xuất workflow. Dùng trong node Odoo và HTTP Request.</p>
    <table class="grid"><thead><tr><th>Tên</th><th>Loại</th><th>Địa chỉ</th><th>Cập nhật</th><th></th></tr></thead>
    <tbody>${rows || '<tr><td colspan="5" class="empty">Chưa có thông tin đăng nhập nào</td></tr>'}</tbody></table>
    <div class="dlg-actions"><select id="credNewType">${S.credTypes.map((t) => `<option value="${t.type}">${esc(t.label)}</option>`).join('')}</select>
    <button class="btn primary" id="credNew">+ Thêm</button></div>`;
}
function openCredForm(id, type) {
  const c = id ? S.creds.find((x) => x.id === id) : null;
  const t = credTypeOf(c?.type || type);
  $('#credList').hidden = true;
  $('#credForm').hidden = false;
  $('#credForm').dataset.id = id || '';
  $('#credForm').dataset.type = t.type;
  $('#credForm').innerHTML = `
    <div class="field"><label>Tên gợi nhớ</label><input type="text" id="credName" value="${esc(c?.name || t.label)}"></div>
    ${t.help ? `<div class="info-box">${esc(t.help)}</div>` : ''}
    ${t.fields.map((f) => `<div class="field"><label>${esc(f.label || f.name)}</label>
      <input type="${f.secret ? 'password' : 'text'}" data-cf="${f.name}" autocomplete="off"
        value="${f.secret ? '' : esc(c?.fields?.[f.name] ?? '')}"
        placeholder="${f.secret && c?.fields?.[f.name]?.set ? '•••••• (đã lưu, để trống nếu không đổi)' : esc(f.placeholder || '')}"></div>`).join('')}
    <div id="credMsg"></div>
    <div class="dlg-actions">
      <button class="btn" id="credBack">← Danh sách</button>
      <div class="spacer"></div>
      ${t.type === 'odoo' ? '<button class="btn" id="credTest">Kiểm tra kết nối</button>' : ''}
      <button class="btn primary" id="credSave">Lưu</button>
    </div>`;
}
function credFormData() {
  const fields = {};
  $$('#credForm [data-cf]').forEach((el) => { fields[el.dataset.cf] = el.value; });
  return { name: $('#credName').value.trim(), type: $('#credForm').dataset.type, fields };
}
async function onCredClick(e) {
  const b = e.target.closest('button');
  if (!b) return;
  try {
    if (b.id === 'credNew') openCredForm(null, $('#credNewType').value);
    else if (b.dataset.cedit) openCredForm(b.dataset.cedit);
    else if (b.dataset.cdel) {
      const c = S.creds.find((x) => x.id === b.dataset.cdel);
      if (!confirm(`Xóa thông tin đăng nhập "${c.name}"?`)) return;
      try { await api(`/api/credentials/${c.id}`, { method: 'DELETE' }); } catch (err) {
        if (!/Đang được dùng/.test(err.message) || !confirm(`${err.message}.\nVẫn xóa? Các node đó sẽ báo lỗi cho tới khi chọn lại.`)) throw err;
        await api(`/api/credentials/${c.id}?force=1`, { method: 'DELETE' });
      }
      await refreshCreds(); renderCredList();
      if (S.ndvNode) renderParams();
    } else if (b.id === 'credBack') renderCredList();
    else if (b.id === 'credTest') {
      $('#credMsg').innerHTML = '<div class="info-box">⏳ Đang kết nối...</div>';
      const id = $('#credForm').dataset.id || 'new';
      const r = await api(`/api/credentials/${id}/test`, { method: 'POST', body: credFormData() });
      $('#credMsg').innerHTML = `<div class="${r.ok ? 'ok-box' : 'err-box'}">${r.ok ? '✅' : '❌'} ${esc(r.message)}</div>`;
    } else if (b.id === 'credSave') {
      const id = $('#credForm').dataset.id;
      const d = credFormData();
      const saved = id ? await api(`/api/credentials/${id}`, { method: 'PUT', body: d }) : await api('/api/credentials', { method: 'POST', body: d });
      await refreshCreds();
      toast('Đã lưu thông tin đăng nhập', 'ok');
      if (credCtx?.onSaved) { const cb = credCtx.onSaved; credCtx = null; $('#credModal').hidden = true; cb(saved); return; }
      renderCredList();
      if (S.ndvNode) renderParams();
    }
  } catch (err) { toast(err.message, 'err'); }
}

// ---------- gắn sự kiện ----------
function bindEvents() {
  const canvas = $('#canvas');
  canvas.addEventListener('pointerdown', onPointerDown);
  window.addEventListener('pointermove', onPointerMove);
  window.addEventListener('pointerup', onPointerUp);
  window.addEventListener('pointercancel', onPointerUp);
  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    const r = canvas.getBoundingClientRect();
    if (e.ctrlKey || e.metaKey || Math.abs(e.deltaY) > 0 && !e.shiftKey && Math.abs(e.deltaX) < 1) zoomAt(Math.exp(-e.deltaY * 0.0015), e.clientX - r.left, e.clientY - r.top);
    else { S.view.x -= e.deltaX; S.view.y -= e.deltaY; applyView(); }
  }, { passive: false });
  canvas.addEventListener('dblclick', (e) => {
    const nodeEl = e.target.closest('.node');
    const wire = e.target.closest('.wire-hit');
    if (nodeEl) openNdv(nodeEl.dataset.id);
    else if (wire) { S.wf.connections.splice(Number(wire.dataset.idx), 1); S.sel.wire = null; setDirty(true); render(); }
  });
  canvas.addEventListener('click', (e) => {
    const b = e.target.closest('.node-actions button');
    if (!b) return;
    const id = b.closest('.node').dataset.id;
    ({ open: () => openNdv(id), toggle: () => toggleNode(id), dup: () => duplicateNode(id), del: () => deleteNode(id) })[b.dataset.act]?.();
  });

  $('#zoomTools').addEventListener('click', (e) => {
    const z = e.target.closest('[data-zoom]')?.dataset.zoom;
    if (z === 'fit') fitView(); else if (z === 'in') zoomAt(1.2); else if (z === 'out') zoomAt(1 / 1.2);
  });
  $('#btnAdd').onclick = () => { S.pending = null; openPalette(); };
  $('#palSearch').addEventListener('input', renderPalette);
  $('#palSearch').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { const it = $('#palList .pal-item'); if (it) addNode(it.dataset.type); }
    if (e.key === 'Escape') closePalette();
  });
  $('#palList').addEventListener('click', (e) => { const it = e.target.closest('.pal-item'); if (it) addNode(it.dataset.type); });
  $$('[data-close]').forEach((b) => b.addEventListener('click', () => {
    const id = b.dataset.close;
    if (id === 'ndv') closeNdv(); else if (id === 'palette') closePalette(); else if (id === 'dlg') closeDialog(); else $(`#${id}`).hidden = true;
  }));

  $('#btnRun').onclick = () => runWorkflow();
  $('#btnSave').onclick = trySave;
  $('#btnNew').onclick = () => { if (confirmLeave()) newWorkflow(); };
  $('#btnImport').onclick = () => $('#fileImport').click();
  $('#btnCreds').onclick = () => openCredModal();
  $('#credModal').addEventListener('click', onCredClick);
  $('#dlg').addEventListener('mousedown', (e) => { if (e.target.id === 'dlg') closeDialog(); });
  $('#fileImport').onchange = (e) => { if (e.target.files[0]) importFile(e.target.files[0]); e.target.value = ''; };
  $('#wfName').addEventListener('input', (e) => { S.wf.name = e.target.value; setDirty(true); });
  $('#wfActive').addEventListener('change', async (e) => {
    const prev = S.wf.active;
    S.wf.active = e.target.checked;
    updateActiveLabel();
    try {
      await save(true);
      toast(S.wf.active ? 'Đã bật workflow: Webhook / Lịch chạy đang hoạt động' : 'Đã tắt workflow', 'ok');
    } catch (err) {
      S.wf.active = prev;
      e.target.checked = prev;
      updateActiveLabel();
      toast(err.message, 'err');
    }
    if (S.ndvNode) renderParams();
  });
  $('#wfList').addEventListener('click', async (e) => {
    const li = e.target.closest('li[data-id]');
    if (!li || li.dataset.id === S.wf?.id || !confirmLeave()) return;
    try { await openWorkflow(li.dataset.id); } catch (err) { toast(err.message, 'err'); }
  });
  $('#btnMore').onclick = (e) => { e.stopPropagation(); $('#moreMenu').hidden = !$('#moreMenu').hidden; };
  $('#moreMenu').addEventListener('click', (e) => { const b = e.target.closest('[data-act]'); if (b) menuAction(b.dataset.act).catch((err) => toast(err.message, 'err')); });
  document.addEventListener('click', (e) => { if (!e.target.closest('.menu-wrap')) closeMenus(); });
  $$('.tab').forEach((t) => t.addEventListener('click', () => switchView(t.dataset.view)));
  $('#btnExecRefresh').onclick = () => loadExecutions().catch((e) => toast(e.message, 'err'));
  $('#execOnlyCurrent').onchange = () => loadExecutions();
  $('#btnExecClear').onclick = async () => {
    const only = $('#execOnlyCurrent').checked && S.wf?.id;
    if (!confirm(only ? 'Xóa lịch sử chạy của workflow này?' : 'Xóa toàn bộ lịch sử chạy?')) return;
    await api(`/api/executions${only ? `?workflowId=${S.wf.id}` : ''}`, { method: 'DELETE' });
    loadExecutions();
  };
  $('#execRows').addEventListener('click', (e) => {
    const tr = e.target.closest('tr[data-id]');
    if (tr) openExecution(tr.dataset.id, tr.dataset.wf).catch((err) => toast(err.message, 'err'));
  });
  $('#execBanner').addEventListener('click', (e) => {
    const a = e.target.closest('[data-act]');
    if (a?.dataset.act === 'clear') setExec(null);
    if (a?.dataset.act === 'logs') $('#logPanel').hidden = !$('#logPanel').hidden;
  });

  // cửa sổ node
  $('#ndvParams').addEventListener('input', onParamInput);
  $('#ndvParams').addEventListener('change', onParamInput);
  $('#ndvParams').addEventListener('click', onParamClick);
  $('#ndvParams').addEventListener('keydown', (e) => {
    if (e.key === 'Tab' && e.target.tagName === 'TEXTAREA') {
      e.preventDefault();
      const ta = e.target; const s = ta.selectionStart;
      ta.setRangeText('  ', s, ta.selectionEnd, 'end');
      ta.dispatchEvent(new Event('input', { bubbles: true }));
    }
  });
  $('#ndvName').addEventListener('change', (e) => { const n = currentNode(); const v = e.target.value.trim(); if (n && v && v !== n.name) renameNode(n, v); });
  $('#ndvDisabled').onchange = (e) => { const n = currentNode(); n.disabled = e.target.checked; setDirty(true); };
  $('#ndvContinue').onchange = (e) => { const n = currentNode(); n.continueOnFail = e.target.checked; setDirty(true); };
  $('#ndvDelete').onclick = () => { const id = S.ndvNode; closeNdv(); deleteNode(id); };
  $('#ndvRun').onclick = () => runWorkflow();
  $('#ndv').addEventListener('mousedown', (e) => { if (e.target.id === 'ndv') closeNdv(); });
  for (const side of ['#ndvInput', '#ndvOutput']) {
    $(side).addEventListener('click', (e) => {
      const m = e.target.closest('[data-mode]');
      const tab = e.target.closest('[data-tab]');
      const expr = e.target.closest('[data-expr]');
      if (m) { S.dataMode = m.dataset.mode; localStorage.setItem('wf.dataMode', S.dataMode); refreshNdvData(); }
      if (tab) { const [s, i] = tab.dataset.tab.split(':'); tabState[s] = Number(i); refreshNdvData(); }
      if (expr) copyText(expr.dataset.expr);
    });
  }

  // phím tắt
  document.addEventListener('keydown', (e) => {
    const typing = /INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName);
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); trySave(); return; }
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); runWorkflow(); return; }
    if (e.key === 'Escape') {
      if (!$('#dlg').hidden) closeDialog();
      else if (!$('#credModal').hidden) $('#credModal').hidden = true;
      else if (!$('#ndv').hidden) closeNdv(); else closePalette();
      return;
    }
    if (typing || !$('#ndv').hidden || !$('#dlg').hidden || !$('#credModal').hidden || $('#editorView').hidden) return;
    if (e.key === 'Delete' || e.key === 'Backspace') {
      if (S.sel.node) deleteNode(S.sel.node);
      else if (S.sel.wire !== null) { S.wf.connections.splice(S.sel.wire, 1); S.sel.wire = null; setDirty(true); render(); }
    } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'd' && S.sel.node) { e.preventDefault(); duplicateNode(S.sel.node); }
    else if (e.key === 'Tab') { e.preventDefault(); S.pending = null; openPalette(); }
    else if (e.key === 'Enter' && S.sel.node) openNdv(S.sel.node);
    else if (e.key === '1') fitView();
  });
  window.addEventListener('beforeunload', (e) => { if (S.dirty) { e.preventDefault(); e.returnValue = ''; } });
  window.addEventListener('resize', applyView);
}

init().catch((e) => { document.body.innerHTML = `<div class="empty">Không tải được ứng dụng: ${esc(e.message)}</div>`; });
