// Máy chủ Workflow (tự động hóa kiểu n8n) - không cần thư viện ngoài
//   node workflow/server.js       rồi mở http://127.0.0.1:5678
// Biến môi trường: PORT (5678), HOST (127.0.0.1), WF_DATA_DIR (workflow/data),
//                  WF_USER + WF_PASSWORD (bật đăng nhập Basic Auth cho giao diện và API)
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Store } = require('./src/store');
const { runWorkflow } = require('./src/engine');
const { publicNodeTypes, BY_TYPE } = require('./src/nodes');
const { Scheduler, parseCron } = require('./src/scheduler');
const { seedExamples } = require('./src/examples');
const { CredentialStore, publicTypes: credentialTypes } = require('./src/credentials');
const { OdooClient } = require('./src/odoo');
const { convertN8n } = require('./src/n8n-import');

const PORT = Number(process.env.PORT) || 5678;
const HOST = process.env.HOST || '127.0.0.1';
const DATA_DIR = path.resolve(process.env.WF_DATA_DIR || path.join(__dirname, 'data'));
const PUBLIC_DIR = path.join(__dirname, 'public');
const AUTH_USER = process.env.WF_USER || '';
const AUTH_PASS = process.env.WF_PASSWORD || '';
const MAX_BODY = 10 * 1024 * 1024;
const PUBLIC_URL = (process.env.WF_PUBLIC_URL || `http://${HOST === '0.0.0.0' ? '127.0.0.1' : HOST}:${PORT}`).replace(/\/+$/, '');

const store = new Store(DATA_DIR);
seedExamples(store);
const credentials = new CredentialStore(DATA_DIR);
const running = new Map(); // id lần chạy -> bản ghi đang chạy

// ---------- chạy workflow ----------
async function execute(wf, opt) {
  const id = store.reserveExecutionId();
  const placeholder = { id, workflowId: wf.id, workflowName: wf.name, mode: opt.mode, status: 'running', startedAt: new Date().toISOString(), nodes: {}, logs: [] };
  running.set(id, placeholder);
  store.saveExecution(placeholder);
  const exec = await runWorkflow(wf, { ...opt, executionId: id, credentials });
  running.delete(id);
  store.saveExecution(exec);
  if (exec.status === 'error') {
    console.warn(`[chạy #${id}] ${wf.name}: ${exec.error}`);
    runErrorWorkflow(wf, exec);
  }
  return exec;
}

// Workflow tự động (webhook / lịch) bị lỗi → chạy "workflow báo lỗi" đã chọn trong cài đặt
function runErrorWorkflow(wf, exec) {
  if (exec.mode === 'manual' || exec.mode === 'error') return;
  const target = wf.settings?.errorWorkflow && store.getWorkflow(wf.settings.errorWorkflow);
  if (!target || target.id === wf.id) return;
  const node = target.nodes.find((n) => n.type === 'trigger.error' && !n.disabled);
  if (!node) return console.warn(`[báo lỗi] Workflow "${target.name}" không có node "Khi workflow bị lỗi"`);
  const item = { json: {
    workflow: { id: wf.id, name: wf.name },
    execution: {
      id: exec.id, mode: exec.mode, startedAt: exec.startedAt, url: `${PUBLIC_URL}/#execution=${exec.id}`,
      lastNodeExecuted: exec.errorNodeName || null,
      error: { message: exec.error, node: exec.errorNodeName ? { name: exec.errorNodeName } : undefined },
    },
  } };
  execute(target, { mode: 'error', startNodeId: node.id, triggerItems: [item] }).catch((e) => console.error(e));
}

const scheduler = new Scheduler((wfId, nodeId) => {
  const wf = store.getWorkflow(wfId);
  if (wf?.active) execute(wf, { mode: 'schedule', startNodeId: nodeId }).catch((e) => console.error(e));
});
scheduler.sync(store.workflows);

// ---------- kiểm tra workflow trước khi lưu / bật ----------
function webhookKey(n) {
  const p = n.params || {};
  return `${(p.method || 'POST').toUpperCase()} ${normPath(p.path)}`;
}
const normPath = (p) => String(p || '').trim().replace(/^\/+|\/+$/g, '');

function validate(wf) {
  if (!Array.isArray(wf.nodes) || !Array.isArray(wf.connections)) return 'Dữ liệu workflow không hợp lệ';
  const ids = new Set();
  const names = new Set();
  for (const n of wf.nodes) {
    if (!n || typeof n.id !== 'string' || !n.id) return 'Node thiếu id';
    if (ids.has(n.id)) return `Trùng id node: ${n.id}`;
    if (!BY_TYPE.has(n.type)) return `Không hỗ trợ loại node "${n.type}"`;
    if (names.has(n.name)) return `Hai node trùng tên "${n.name}" - hãy đổi tên một node`;
    ids.add(n.id); names.add(n.name);
  }
  if (!wf.active) return null;
  for (const n of wf.nodes) {
    if (n.disabled) continue;
    if (n.type === 'trigger.webhook') {
      if (!normPath(n.params?.path)) return `Node "${n.name}": chưa nhập đường dẫn webhook`;
      const key = webhookKey(n);
      for (const other of store.workflows) {
        if (!other.active || other.id === wf.id) continue;
        if (other.nodes.some((o) => o.type === 'trigger.webhook' && !o.disabled && webhookKey(o) === key)) {
          return `Webhook "${key}" đang được workflow "${other.name}" sử dụng`;
        }
      }
    }
    if (n.type === 'trigger.schedule' && n.params?.mode === 'cron') {
      try { parseCron(n.params.cron); } catch (e) { return `Node "${n.name}": ${e.message}`; }
    }
  }
  if (!wf.nodes.some((n) => BY_TYPE.get(n.type).trigger && n.type !== 'trigger.manual' && !n.disabled)) {
    return 'Muốn bật workflow cần có node Webhook hoặc Lịch chạy';
  }
  return null;
}

// ---------- tiện ích HTTP ----------
function send(res, status, data, headers = {}) {
  if (res.headersSent) return;
  const isStr = typeof data === 'string' || Buffer.isBuffer(data);
  res.writeHead(status, { 'content-type': isStr ? 'text/plain; charset=utf-8' : 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers });
  res.end(isStr ? data : JSON.stringify(data));
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) { reject(Object.assign(new Error('Dữ liệu gửi lên quá lớn'), { status: 413 })); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}
function parseBody(buf, type) {
  const text = buf.toString('utf8');
  if (!text) return {};
  if (/json/i.test(type)) { try { return JSON.parse(text); } catch { throw Object.assign(new Error('JSON không hợp lệ'), { status: 400 }); } }
  if (/x-www-form-urlencoded/i.test(type)) return Object.fromEntries(new URLSearchParams(text));
  return text;
}
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon' };

function checkAuth(req) {
  if (!AUTH_USER) return true;
  const m = (req.headers.authorization || '').match(/^Basic (.+)$/);
  if (!m) return false;
  const [u, ...rest] = Buffer.from(m[1], 'base64').toString().split(':');
  const eq = (a, b) => { const x = Buffer.from(a); const y = Buffer.from(b); return x.length === y.length && crypto.timingSafeEqual(x, y); };
  return eq(u, AUTH_USER) & eq(rest.join(':'), AUTH_PASS);
}
const LOOPBACK = /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i;

// ---------- webhook ----------
async function handleWebhook(req, res, url) {
  const p = normPath(decodeURIComponent(url.pathname.slice('/webhook/'.length)));
  const method = req.method.toUpperCase();
  let found = null;
  for (const wf of store.workflows) {
    if (!wf.active) continue;
    const node = wf.nodes.find((n) => n.type === 'trigger.webhook' && !n.disabled && normPath(n.params?.path) === p
      && ['ANY', method].includes((n.params?.method || 'POST').toUpperCase()));
    if (node) { found = { wf, node }; break; }
  }
  if (!found) return send(res, 404, { error: `Không có workflow đang bật nào nhận ${method} /webhook/${p}` });
  const body = parseBody(await readBody(req), req.headers['content-type'] || '');
  const item = { json: { headers: req.headers, query: Object.fromEntries(url.searchParams), body, method, path: p } };
  const mode = found.node.params?.responseMode || 'lastNode';
  const reply = (status, data, headers = {}) => {
    if (typeof data === 'string') send(res, status, data, headers);
    else send(res, status, data ?? {}, headers);
  };
  if (mode === 'immediately') {
    reply(200, { message: 'Workflow đã bắt đầu chạy' });
    execute(found.wf, { mode: 'webhook', startNodeId: found.node.id, triggerItems: [item] }).catch(console.error);
    return;
  }
  const exec = await execute(found.wf, { mode: 'webhook', startNodeId: found.node.id, triggerItems: [item], respond: mode === 'respondNode' ? reply : undefined });
  if (res.headersSent) return;
  if (exec.status === 'error') return send(res, 500, { error: exec.error, executionId: exec.id });
  if (mode === 'respondNode') return send(res, 200, { message: 'Workflow chạy xong nhưng không có node "Trả lời Webhook" nào chạy', executionId: exec.id });
  const out = exec.lastOutput || [];
  send(res, 200, out.length === 1 ? out[0] : out);
}

// ---------- API ----------
async function handleApi(req, res, url) {
  // Chống trang web lạ gọi API qua trình duyệt (CSRF): bắt buộc header riêng, trình duyệt không tự gửi
  if (req.headers['x-workflow-ui'] !== '1') return send(res, 403, { error: 'Thiếu header X-Workflow-UI' });
  const parts = url.pathname.split('/').filter(Boolean).slice(1); // bỏ "api"
  const m = req.method;
  const body = ['POST', 'PUT', 'PATCH'].includes(m) ? parseBody(await readBody(req), 'json') : null;

  if (parts[0] === 'node-types' && m === 'GET') return send(res, 200, publicNodeTypes());
  if (parts[0] === 'info' && m === 'GET') return send(res, 200, { webhookBase: `${url.protocol}//${req.headers.host}/webhook/`, version: require('./package.json').version });

  // ----- thông tin đăng nhập -----
  if (parts[0] === 'credential-types' && m === 'GET') return send(res, 200, credentialTypes());
  if (parts[0] === 'credentials') {
    const id = parts[1];
    if (!id && m === 'GET') return send(res, 200, credentials.list());
    if (!id && m === 'POST') return send(res, 200, credentials.save({ ...body, id: undefined }));
    if (id && !parts[2] && m === 'PUT') return send(res, 200, credentials.save({ ...body, id }));
    if (id && !parts[2] && m === 'DELETE') {
      const usedBy = store.workflows.filter((w) => w.nodes.some((n) => Object.values(n.params || {}).includes(id))).map((w) => w.name);
      if (usedBy.length && url.searchParams.get('force') !== '1') return send(res, 409, { error: `Đang được dùng trong: ${usedBy.join(', ')}`, usedBy });
      return credentials.delete(id) ? send(res, 200, { ok: true }) : send(res, 404, { error: 'Không tìm thấy' });
    }
    if (parts[2] === 'test' && m === 'POST') {
      // Kiểm tra với dữ liệu đang nhập trên biểu mẫu (trường bí mật để trống = dùng giá trị đã lưu)
      const saved = id && id !== 'new' ? credentials.get(id) : null;
      const cred = { ...(saved || {}), type: body?.type || saved?.type };
      for (const [k, v] of Object.entries(body?.fields || {})) if (typeof v === 'string' && v !== '') cred[k] = v;
      if (cred.type !== 'odoo') return send(res, 200, { ok: true, message: 'Loại này không cần kiểm tra kết nối' });
      try {
        const client = new OdooClient(cred);
        const ver = await client.version();
        const uidv = await client.uid(true);
        return send(res, 200, { ok: true, message: `Kết nối thành công: Odoo ${ver?.server_version || ''}, người dùng #${uidv}` });
      } catch (e) {
        return send(res, 200, { ok: false, message: e.message });
      }
    }
  }

  // ----- nhập workflow từ n8n -----
  if (parts[0] === 'import' && parts[1] === 'n8n' && m === 'POST') {
    try { return send(res, 200, convertN8n(body)); } catch (e) { return send(res, 400, { error: e.message }); }
  }

  if (parts[0] === 'workflows') {
    const id = parts[1];
    if (!id && m === 'GET') return send(res, 200, store.listWorkflows());
    if (!id && m === 'POST') {
      const err = validate({ nodes: [], connections: [], ...body });
      if (err) return send(res, 400, { error: err });
      const wf = store.saveWorkflow({ ...body, id: undefined });
      scheduler.sync(store.workflows);
      return send(res, 200, wf);
    }
    const wf = id && store.getWorkflow(id);
    if (parts[2] === 'run' && m === 'POST') {
      // Chạy theo nội dung đang mở trong trình soạn thảo (có thể chưa lưu)
      const src = body?.workflow ? { ...body.workflow, id: id === 'new' ? null : id } : wf;
      if (!src) return send(res, 404, { error: 'Không tìm thấy workflow' });
      const err = validate({ ...src, active: false });
      if (err) return send(res, 400, { error: err });
      const exec = await execute(src, { mode: 'manual', startNodeId: body?.startNodeId, triggerItems: body?.items });
      return send(res, 200, exec);
    }
    if (!wf) return send(res, 404, { error: 'Không tìm thấy workflow' });
    if (!parts[2] && m === 'GET') return send(res, 200, wf);
    if (!parts[2] && m === 'PUT') {
      const next = { ...wf, ...body, id: wf.id };
      const err = validate(next);
      if (err) return send(res, 400, { error: err });
      const saved = store.saveWorkflow(next);
      scheduler.sync(store.workflows);
      return send(res, 200, saved);
    }
    if (!parts[2] && m === 'DELETE') {
      store.deleteWorkflow(wf.id);
      scheduler.sync(store.workflows);
      return send(res, 200, { ok: true });
    }
  }

  if (parts[0] === 'executions') {
    if (!parts[1] && m === 'GET') {
      return send(res, 200, store.listExecutions({ workflowId: url.searchParams.get('workflowId') || undefined, limit: Math.min(Number(url.searchParams.get('limit')) || 100, 500) }));
    }
    if (!parts[1] && m === 'DELETE') return send(res, 200, { deleted: store.deleteExecutions(url.searchParams.get('workflowId') || undefined) });
    if (parts[1] && m === 'GET') {
      const ex = running.get(Number(parts[1])) || store.getExecution(parts[1]);
      return ex ? send(res, 200, ex) : send(res, 404, { error: 'Không tìm thấy lần chạy' });
    }
  }
  return send(res, 404, { error: 'Không tìm thấy' });
}

// ---------- máy chủ ----------
const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    if (url.pathname === '/healthz') return send(res, 200, 'ok');
    if (url.pathname.startsWith('/webhook/')) return await handleWebhook(req, res, url);

    // Chạy trên máy (127.0.0.1): chỉ nhận tên máy cục bộ để chống tấn công DNS rebinding
    if (/^127\.|^::1$|^localhost$/.test(HOST) && !LOOPBACK.test(req.headers.host || '')) return send(res, 403, 'Tên máy không hợp lệ');
    if (!checkAuth(req)) return send(res, 401, 'Cần đăng nhập', { 'www-authenticate': 'Basic realm="Workflow", charset="UTF-8"' });
    if (url.pathname.startsWith('/api/')) return await handleApi(req, res, url);

    // giao diện
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Method not allowed');
    const rel = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname).replace(/^\/+/, '');
    const file = path.resolve(PUBLIC_DIR, rel);
    if (!file.startsWith(PUBLIC_DIR + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return send(res, 404, 'Không tìm thấy');
    res.writeHead(200, {
      'content-type': MIME[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache',
      'x-content-type-options': 'nosniff', 'x-frame-options': 'SAMEORIGIN',
    });
    fs.createReadStream(file).pipe(res);
  } catch (e) {
    console.error(e);
    send(res, e.status || 500, { error: e.message });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`Workflow đang chạy: http://${HOST === '0.0.0.0' ? '127.0.0.1' : HOST}:${PORT}`);
  console.log(`Dữ liệu: ${DATA_DIR}`);
  if (!/^127\.|^::1$|^localhost$/.test(HOST) && !AUTH_USER) {
    console.warn('CẢNH BÁO: đang mở cho máy khác truy cập mà chưa đặt WF_USER / WF_PASSWORD. Node Code chạy được mã tùy ý trên máy này!');
  }
});

function shutdown() { scheduler.stop(); server.close(() => process.exit(0)); setTimeout(() => process.exit(0), 2000).unref(); }
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

module.exports = { server };
