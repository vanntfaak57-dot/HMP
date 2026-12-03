// Danh mục các loại node. Mỗi node nhận danh sách item ({ json: {...} }) và trả về
// một mảng các đầu ra, mỗi đầu ra là một danh sách item (giống n8n).
const vm = require('vm');

// ---------- tiện ích ----------
function splitPath(p) {
  return String(p).replace(/\[(\w+)\]/g, '.$1').split('.').filter(Boolean);
}
function getPath(obj, p) {
  if (!p) return obj;
  let cur = obj;
  for (const k of splitPath(p)) { if (cur == null) return undefined; cur = cur[k]; }
  return cur;
}
function setPath(obj, p, val) {
  const keys = splitPath(p);
  let cur = obj;
  keys.forEach((k, i) => {
    if (i === keys.length - 1) cur[k] = val;
    else { if (cur[k] == null || typeof cur[k] !== 'object') cur[k] = /^\d+$/.test(keys[i + 1]) ? [] : {}; cur = cur[k]; }
  });
  return obj;
}
const clone = (v) => (v === undefined ? undefined : structuredClone(v));
const toItem = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? { json: v } : { json: { value: v } });
function toItems(v) {
  if (v == null) return [];
  if (Array.isArray(v)) return v.map((x) => (x && typeof x === 'object' && 'json' in x && Object.keys(x).length <= 2 ? { json: x.json ?? {} } : toItem(x)));
  if (typeof v === 'object' && 'json' in v && Object.keys(v).length <= 2) return [{ json: v.json ?? {} }];
  return [toItem(v)];
}
function parseJsonParam(v, label) {
  if (v == null || v === '') return undefined;
  if (typeof v !== 'string') return v;
  try { return JSON.parse(v); } catch { throw new Error(`${label} không phải JSON hợp lệ`); }
}
function castValue(v, type) {
  switch (type) {
    case 'number': { const n = Number(v); if (Number.isNaN(n)) throw new Error(`"${v}" không phải số`); return n; }
    case 'boolean': return v === true || v === 'true' || v === 1 || v === '1';
    case 'json': return typeof v === 'string' ? parseJsonParam(v, 'Giá trị') : v;
    case 'string': return v == null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v);
    default: return v;
  }
}

// ---------- so sánh điều kiện ----------
const OPERATORS = [
  ['equals', 'bằng'], ['notEquals', 'khác'], ['contains', 'chứa'], ['notContains', 'không chứa'],
  ['startsWith', 'bắt đầu bằng'], ['endsWith', 'kết thúc bằng'], ['gt', '>'], ['gte', '>='], ['lt', '<'], ['lte', '<='],
  ['isEmpty', 'rỗng'], ['isNotEmpty', 'không rỗng'], ['isTrue', 'là đúng (true)'], ['isFalse', 'là sai (false)'], ['regex', 'khớp regex'],
];
const isEmpty = (v) => v == null || v === '' || (Array.isArray(v) && !v.length) || (typeof v === 'object' && !Array.isArray(v) && !Object.keys(v).length);
function compare(left, op, right) {
  const num = (x) => Number(x);
  const str = (x) => (x == null ? '' : typeof x === 'object' ? JSON.stringify(x) : String(x));
  switch (op) {
    case 'equals': return typeof left === 'number' || typeof right === 'number' ? num(left) === num(right) : str(left) === str(right);
    case 'notEquals': return !compare(left, 'equals', right);
    case 'contains': return Array.isArray(left) ? left.map(str).includes(str(right)) : str(left).includes(str(right));
    case 'notContains': return !compare(left, 'contains', right);
    case 'startsWith': return str(left).startsWith(str(right));
    case 'endsWith': return str(left).endsWith(str(right));
    case 'gt': return num(left) > num(right);
    case 'gte': return num(left) >= num(right);
    case 'lt': return num(left) < num(right);
    case 'lte': return num(left) <= num(right);
    case 'isEmpty': return isEmpty(left);
    case 'isNotEmpty': return !isEmpty(left);
    case 'isTrue': return left === true || left === 'true';
    case 'isFalse': return left === false || left === 'false';
    case 'regex': { const m = str(right).match(/^\/(.*)\/([a-z]*)$/s); return (m ? new RegExp(m[1], m[2]) : new RegExp(str(right))).test(str(left)); }
    default: throw new Error(`Phép so sánh không hợp lệ: ${op}`);
  }
}
function testConditions(ctx, i) {
  const conds = ctx.param('conditions', i) || [];
  const all = ctx.param('combinator', i) !== 'or';
  if (!conds.length) return true;
  const results = conds.map((c) => compare(c.left, c.op, c.right));
  return all ? results.every(Boolean) : results.some(Boolean);
}

// ---------- chạy mã JavaScript ----------
async function runCode(code, sandbox, timeoutSec) {
  const context = vm.createContext(sandbox);
  const script = new vm.Script(`(async () => {\n${code}\n})()`, { filename: 'Code' });
  let timer;
  const timeout = new Promise((_, rej) => { timer = setTimeout(() => rej(new Error(`Mã chạy quá ${timeoutSec} giây`)), timeoutSec * 1000); });
  try {
    return await Promise.race([script.runInContext(context, { timeout: timeoutSec * 1000 }), timeout]);
  } finally { clearTimeout(timer); }
}

// ---------- cú pháp tương thích n8n: $input.all(), $('Tên node').first().json ----------
function inputArray(items, i = 0) {
  return Object.assign(items, { all: () => items, first: () => items[0], last: () => items[items.length - 1], item: items[i] });
}
function nodeRef(nodeData, i = 0) {
  return (name) => {
    const d = nodeData[name];
    if (!d) throw new Error(`Node "${name}" chưa chạy hoặc không tồn tại`);
    const its = d.items.map((json) => ({ json }));
    return { all: () => its, first: () => its[0], last: () => its[its.length - 1], item: its[i] ?? its[0], json: d.json, isExecuted: true };
  };
}

const HTTP_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD'];
const sel = (arr) => arr.map((x) => (Array.isArray(x) ? { value: x[0], label: x[1] } : { value: x, label: x }));

// ---------- định nghĩa node ----------
const NODES = [
  // ===== Kích hoạt =====
  {
    type: 'trigger.manual', label: 'Chạy thủ công', group: 'Kích hoạt', icon: '▶', color: '#ff6d5a', trigger: true,
    description: 'Bắt đầu workflow khi bấm nút "Chạy workflow".',
    inputs: 0, outputs: 1, params: [],
    async execute(ctx) { return [ctx.triggerItems?.length ? ctx.triggerItems : [{ json: {} }]]; },
  },
  {
    type: 'trigger.webhook', label: 'Webhook', group: 'Kích hoạt', icon: '⚡', color: '#ff6d5a', trigger: true,
    description: 'Chạy khi có yêu cầu HTTP gửi tới /webhook/<đường dẫn> (workflow phải được bật).',
    inputs: 0, outputs: 1,
    params: [
      { name: 'method', label: 'Phương thức HTTP', type: 'select', options: sel(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'ANY']), default: 'POST' },
      { name: 'path', label: 'Đường dẫn', type: 'string', default: '', placeholder: 'vd. don-hang-moi', noExpression: true },
      { name: 'responseMode', label: 'Trả lời', type: 'select', default: 'lastNode', options: sel([
        ['lastNode', 'Dữ liệu của node chạy cuối cùng'], ['immediately', 'Ngay lập tức (không chờ chạy xong)'], ['respondNode', 'Dùng node "Trả lời Webhook"']]) },
      { name: 'testData', label: 'Dữ liệu body khi chạy thử (JSON)', type: 'json', default: '{\n  "ten": "Nguyễn Văn A"\n}', noExpression: true },
    ],
    async execute(ctx) {
      if (ctx.triggerItems?.length) return [ctx.triggerItems];
      return [[{ json: { headers: {}, query: {}, body: parseJsonParam(ctx.rawParam('testData'), 'Dữ liệu chạy thử') ?? {}, method: ctx.rawParam('method'), path: ctx.rawParam('path'), test: true } }]];
    },
  },
  {
    type: 'trigger.schedule', label: 'Lịch chạy', group: 'Kích hoạt', icon: '⏰', color: '#ff6d5a', trigger: true,
    description: 'Chạy định kỳ theo khoảng thời gian hoặc biểu thức cron (workflow phải được bật).',
    inputs: 0, outputs: 1,
    params: [
      { name: 'mode', label: 'Kiểu lịch', type: 'select', default: 'interval', options: sel([['interval', 'Lặp lại sau mỗi khoảng thời gian'], ['cron', 'Biểu thức cron']]) },
      { name: 'every', label: 'Mỗi', type: 'number', default: 5, show: { mode: 'interval' }, noExpression: true },
      { name: 'unit', label: 'Đơn vị', type: 'select', default: 'minutes', show: { mode: 'interval' }, options: sel([['seconds', 'giây'], ['minutes', 'phút'], ['hours', 'giờ'], ['days', 'ngày']]) },
      { name: 'cron', label: 'Cron (phút giờ ngày tháng thứ)', type: 'string', default: '0 8 * * 1-5', show: { mode: 'cron' }, placeholder: '0 8 * * 1-5 = 8h sáng thứ 2 - thứ 6', noExpression: true },
    ],
    async execute(ctx) {
      const d = new Date();
      return [ctx.triggerItems?.length ? ctx.triggerItems : [{ json: { timestamp: d.toISOString(), gio: d.toLocaleString('vi-VN') } }]];
    },
  },

  {
    type: 'trigger.error', label: 'Khi workflow bị lỗi', group: 'Kích hoạt', icon: '⚠', color: '#e03131', trigger: true,
    description: 'Chạy khi một workflow khác chạy lỗi (chọn workflow này trong ⋯ → Cài đặt workflow của workflow kia). Dùng để gửi thông báo.',
    inputs: 0, outputs: 1, params: [],
    async execute(ctx) {
      if (ctx.triggerItems?.length) return [ctx.triggerItems];
      return [[{ json: {
        workflow: { id: 'demo', name: 'Workflow thử' },
        execution: { id: 0, mode: 'webhook', url: '', lastNodeExecuted: 'Tạo đơn Odoo', startedAt: new Date().toISOString(),
          error: { message: 'Tạo đơn Odoo: Odoo báo lỗi: ví dụ lỗi', node: { name: 'Tạo đơn Odoo' } } },
        test: true,
      } }]];
    },
  },

  // ===== Hành động =====
  {
    type: 'http.request', label: 'HTTP Request', group: 'Hành động', icon: '🌐', color: '#0f7ae5',
    description: 'Gọi một API / trang web bất kỳ. Chạy một lần cho mỗi item đầu vào.',
    inputs: 1, outputs: 1,
    params: [
      { name: 'method', label: 'Phương thức', type: 'select', options: sel(HTTP_METHODS), default: 'GET' },
      { name: 'url', label: 'URL', type: 'string', default: 'https://jsonplaceholder.typicode.com/users', placeholder: 'https://...' },
      { name: 'authentication', label: 'Xác thực (thông tin đăng nhập đã lưu)', type: 'credential', credType: ['httpBearer', 'httpBasic', 'httpHeader'], optional: true, default: '' },
      { name: 'query', label: 'Tham số truy vấn (query)', type: 'keyvalue', default: [] },
      { name: 'headers', label: 'Header', type: 'keyvalue', default: [] },
      { name: 'bodyType', label: 'Kiểu body', type: 'select', default: 'none', options: sel([['none', 'Không có'], ['json', 'JSON'], ['form', 'Form (x-www-form-urlencoded)'], ['text', 'Văn bản']]) },
      { name: 'body', label: 'Body', type: 'code', default: '{\n  "id": "{{ $json.id }}"\n}', show: { bodyType: ['json', 'form', 'text'] } },
      { name: 'responseFormat', label: 'Đọc kết quả dạng', type: 'select', default: 'auto', options: sel([['auto', 'Tự nhận biết'], ['json', 'JSON'], ['text', 'Văn bản']]) },
      { name: 'splitArray', label: 'Kết quả là mảng thì tách thành nhiều item', type: 'boolean', default: true },
      { name: 'fullResponse', label: 'Trả về cả mã trạng thái và header', type: 'boolean', default: false },
      { name: 'ignoreHttpErrors', label: 'Không báo lỗi khi mã trạng thái >= 400', type: 'boolean', default: false },
      { name: 'timeout', label: 'Thời gian chờ tối đa (giây)', type: 'number', default: 30 },
    ],
    async execute(ctx) {
      const out = [];
      const items = ctx.items.length ? ctx.items : [{ json: {} }];
      for (let i = 0; i < items.length; i++) {
        const method = ctx.param('method', i) || 'GET';
        const url = new URL(String(ctx.param('url', i) || '').trim());
        for (const q of ctx.param('query', i) || []) if (q.name) url.searchParams.append(q.name, q.value ?? '');
        const headers = {};
        for (const h of ctx.param('headers', i) || []) if (h.name) headers[h.name] = String(h.value ?? '');
        if (ctx.rawParam('authentication')) {
          const cr = ctx.credential('authentication');
          if (cr.type === 'httpBearer') headers.authorization = `Bearer ${cr.token}`;
          else if (cr.type === 'httpBasic') headers.authorization = `Basic ${Buffer.from(`${cr.user}:${cr.password}`).toString('base64')}`;
          else if (cr.type === 'httpHeader' && cr.name) headers[cr.name] = cr.value;
        }
        const bodyType = ctx.param('bodyType', i);
        let body;
        if (bodyType !== 'none' && !['GET', 'HEAD'].includes(method)) {
          const raw = ctx.param('body', i);
          if (bodyType === 'json') { body = typeof raw === 'string' ? JSON.stringify(parseJsonParam(raw, 'Body')) : JSON.stringify(raw); headers['content-type'] ??= 'application/json'; }
          else if (bodyType === 'form') { const o = typeof raw === 'string' ? parseJsonParam(raw, 'Body') : raw; body = new URLSearchParams(o).toString(); headers['content-type'] ??= 'application/x-www-form-urlencoded'; }
          else { body = typeof raw === 'string' ? raw : JSON.stringify(raw); headers['content-type'] ??= 'text/plain; charset=utf-8'; }
        }
        const timeout = Number(ctx.param('timeout', i)) || 30;
        const res = await fetch(url, { method, headers, body, signal: AbortSignal.timeout(timeout * 1000) });
        const text = await res.text();
        const fmt = ctx.param('responseFormat', i);
        let data = text;
        if (fmt === 'json' || (fmt === 'auto' && /json/i.test(res.headers.get('content-type') || ''))) {
          try { data = text ? JSON.parse(text) : null; } catch (e) { if (fmt === 'json') throw new Error('Kết quả không phải JSON'); }
        }
        if (!res.ok && !ctx.param('ignoreHttpErrors', i)) {
          throw new Error(`Máy chủ trả về ${res.status} ${res.statusText}: ${text.slice(0, 300)}`);
        }
        if (ctx.param('fullResponse', i)) out.push({ json: { statusCode: res.status, headers: Object.fromEntries(res.headers), body: data } });
        else if (Array.isArray(data) && ctx.param('splitArray', i)) out.push(...data.map(toItem));
        else out.push(typeof data === 'string' ? { json: { data } } : toItem(data));
      }
      return [out];
    },
  },
  {
    type: 'code', label: 'Code (JavaScript)', group: 'Hành động', icon: '{}', color: '#ff9922',
    description: 'Viết JavaScript tùy ý. Biến có sẵn: items, $input (có .all() .first() .item như n8n), $json, $(\'Tên node\'), $node, console. Trả về mảng đối tượng.',
    inputs: 1, outputs: 1,
    params: [
      { name: 'mode', label: 'Chế độ chạy', type: 'select', default: 'all', options: sel([['all', 'Một lần cho tất cả item'], ['each', 'Một lần cho mỗi item']]) },
      { name: 'code', label: 'Mã JavaScript', type: 'code', noExpression: true, rows: 14,
        default: '// items: danh sách đầu vào, mỗi phần tử có dạng { json: {...} }\n// Trả về mảng đối tượng (hoặc mảng { json })\nreturn items.map((item) => ({\n  ...item.json,\n  daXuLy: true,\n}));' },
      { name: 'timeout', label: 'Thời gian chạy tối đa (giây)', type: 'number', default: 30, noExpression: true },
    ],
    async execute(ctx) {
      const code = ctx.rawParam('code') || '';
      const timeout = Number(ctx.rawParam('timeout')) || 30;
      const base = () => ({
        console: { log: (...a) => ctx.log(...a), warn: (...a) => ctx.log(...a), error: (...a) => ctx.log(...a) },
        $node: ctx.nodeData, $: nodeRef(ctx.nodeData), $now: new Date(), $workflow: ctx.workflowInfo, $execution: ctx.executionInfo,
        fetch, URL, URLSearchParams, setTimeout, clearTimeout, structuredClone, TextEncoder, TextDecoder,
      });
      if (ctx.rawParam('mode') === 'each') {
        const out = [];
        for (let i = 0; i < ctx.items.length; i++) {
          const items = clone(ctx.items);
          const r = await runCode(code, { ...base(), $: nodeRef(ctx.nodeData, i), items, $input: inputArray(items, i), $json: items[i].json, $item: items[i], $index: i }, timeout);
          out.push(...toItems(r === undefined ? items[i] : r));
        }
        return [out];
      }
      const items = clone(ctx.items);
      const r = await runCode(code, { ...base(), items, $input: inputArray(items), $json: items[0]?.json ?? {} }, timeout);
      return [toItems(r === undefined ? items : r)];
    },
  },
  {
    type: 'wait', label: 'Chờ', group: 'Hành động', icon: '⏳', color: '#8a8aa0',
    description: 'Tạm dừng một khoảng thời gian rồi chạy tiếp.',
    inputs: 1, outputs: 1,
    params: [{ name: 'seconds', label: 'Số giây', type: 'number', default: 1 }],
    async execute(ctx) {
      const s = Math.min(Number(ctx.param('seconds', 0)) || 0, 3600);
      await new Promise((r) => setTimeout(r, s * 1000));
      return [ctx.items];
    },
  },
  {
    type: 'respondWebhook', label: 'Trả lời Webhook', group: 'Hành động', icon: '↩', color: '#ff6d5a',
    description: 'Gửi câu trả lời cho yêu cầu Webhook (khi Webhook chọn "Dùng node Trả lời Webhook").',
    inputs: 1, outputs: 1,
    params: [
      { name: 'statusCode', label: 'Mã trạng thái', type: 'number', default: 200 },
      { name: 'respondWith', label: 'Trả về', type: 'select', default: 'firstItem', options: sel([['firstItem', 'Item đầu tiên'], ['allItems', 'Tất cả item (mảng)'], ['custom', 'Nội dung tự soạn']]) },
      { name: 'body', label: 'Nội dung', type: 'code', default: '{\n  "ok": true\n}', show: { respondWith: 'custom' } },
      { name: 'headers', label: 'Header', type: 'keyvalue', default: [] },
    ],
    async execute(ctx) {
      const mode = ctx.param('respondWith', 0);
      let body;
      if (mode === 'allItems') body = ctx.items.map((x) => x.json);
      else if (mode === 'custom') { const raw = ctx.param('body', 0); try { body = typeof raw === 'string' ? JSON.parse(raw) : raw; } catch { body = raw; } }
      else body = ctx.items[0]?.json ?? {};
      const headers = {};
      for (const h of ctx.param('headers', 0) || []) if (h.name) headers[h.name] = String(h.value ?? '');
      ctx.respond(Number(ctx.param('statusCode', 0)) || 200, body, headers);
      return [ctx.items];
    },
  },

  // ===== Xử lý dữ liệu =====
  {
    type: 'set', label: 'Gán dữ liệu (Set)', group: 'Dữ liệu', icon: '✎', color: '#2f9e44',
    description: 'Thêm / sửa trường trong mỗi item. Tên trường có thể dùng dấu chấm: khach.ten',
    inputs: 1, outputs: 1,
    params: [
      { name: 'fields', label: 'Các trường', type: 'fields', default: [{ name: 'trangThai', value: 'mới', type: 'string' }] },
      { name: 'keepOnlySet', label: 'Chỉ giữ các trường vừa gán', type: 'boolean', default: false },
    ],
    async execute(ctx) {
      const items = ctx.items.length ? ctx.items : [{ json: {} }];
      return [items.map((item, i) => {
        const json = ctx.param('keepOnlySet', i) ? {} : clone(item.json);
        for (const f of ctx.param('fields', i) || []) if (f.name) setPath(json, f.name, castValue(f.value, f.type));
        return { json };
      })];
    },
  },
  {
    type: 'if', label: 'Điều kiện (IF)', group: 'Rẽ nhánh', icon: '⋔', color: '#7048e8',
    description: 'Chia item thành hai nhánh Đúng / Sai theo điều kiện.',
    inputs: 1, outputs: 2, outputNames: ['đúng', 'sai'],
    params: [
      { name: 'conditions', label: 'Điều kiện', type: 'conditions', operators: OPERATORS.map(([value, label]) => ({ value, label })),
        default: [{ left: '{{ $json.tongTien }}', op: 'gt', right: '1000000' }] },
      { name: 'combinator', label: 'Kết hợp', type: 'select', default: 'and', options: sel([['and', 'Thỏa TẤT CẢ điều kiện (AND)'], ['or', 'Thỏa MỘT điều kiện (OR)']]) },
    ],
    async execute(ctx) {
      const t = []; const f = [];
      ctx.items.forEach((item, i) => (testConditions(ctx, i) ? t : f).push(item));
      return [t, f];
    },
  },
  {
    type: 'switch', label: 'Phân luồng (Switch)', group: 'Rẽ nhánh', icon: '⇶', color: '#7048e8',
    description: 'Đưa item sang nhánh 0..3 theo giá trị của một trường. Không khớp nhánh nào thì sang nhánh "khác".',
    inputs: 1, outputs: 5, outputNames: ['0', '1', '2', '3', 'khác'],
    params: [
      { name: 'value', label: 'Giá trị cần xét', type: 'string', default: '{{ $json.loai }}' },
      { name: 'rule0', label: 'Nhánh 0 khi bằng', type: 'string', default: 'A', noExpression: true },
      { name: 'rule1', label: 'Nhánh 1 khi bằng', type: 'string', default: 'B', noExpression: true },
      { name: 'rule2', label: 'Nhánh 2 khi bằng', type: 'string', default: '', noExpression: true },
      { name: 'rule3', label: 'Nhánh 3 khi bằng', type: 'string', default: '', noExpression: true },
    ],
    async execute(ctx) {
      const outs = [[], [], [], [], []];
      const rules = [0, 1, 2, 3].map((k) => ctx.rawParam(`rule${k}`));
      ctx.items.forEach((item, i) => {
        const v = ctx.param('value', i);
        const k = rules.findIndex((r) => r !== '' && r != null && String(v) === String(r));
        outs[k < 0 ? 4 : k].push(item);
      });
      return outs;
    },
  },
  {
    type: 'merge', label: 'Gộp (Merge)', group: 'Rẽ nhánh', icon: '⇉', color: '#7048e8',
    description: 'Chờ dữ liệu từ hai nhánh rồi gộp lại.',
    inputs: 2, outputs: 1, inputNames: ['1', '2'],
    params: [
      { name: 'mode', label: 'Cách gộp', type: 'select', default: 'append', options: sel([
        ['append', 'Nối tiếp (item nhánh 1 rồi nhánh 2)'], ['byIndex', 'Ghép theo thứ tự (item thứ n với item thứ n)'], ['byField', 'Ghép theo trường khóa']]) },
      { name: 'field1', label: 'Trường khóa ở nhánh 1', type: 'string', default: 'id', show: { mode: 'byField' }, noExpression: true },
      { name: 'field2', label: 'Trường khóa ở nhánh 2', type: 'string', default: 'id', show: { mode: 'byField' }, noExpression: true },
    ],
    async execute(ctx) {
      const [a = [], b = []] = ctx.inputs;
      const mode = ctx.rawParam('mode');
      if (mode === 'byIndex') {
        const n = Math.max(a.length, b.length);
        return [Array.from({ length: n }, (_, i) => ({ json: { ...(a[i]?.json || {}), ...(b[i]?.json || {}) } }))];
      }
      if (mode === 'byField') {
        const f1 = ctx.rawParam('field1'); const f2 = ctx.rawParam('field2');
        const map = new Map(b.map((x) => [String(getPath(x.json, f2)), x.json]));
        return [a.filter((x) => map.has(String(getPath(x.json, f1)))).map((x) => ({ json: { ...x.json, ...map.get(String(getPath(x.json, f1))) } }))];
      }
      return [[...a, ...b]];
    },
  },
  {
    type: 'filter', label: 'Lọc (Filter)', group: 'Dữ liệu', icon: '⧩', color: '#2f9e44',
    description: 'Chỉ giữ lại các item thỏa điều kiện.',
    inputs: 1, outputs: 1,
    params: [
      { name: 'conditions', label: 'Điều kiện', type: 'conditions', operators: OPERATORS.map(([value, label]) => ({ value, label })),
        default: [{ left: '{{ $json.email }}', op: 'isNotEmpty', right: '' }] },
      { name: 'combinator', label: 'Kết hợp', type: 'select', default: 'and', options: sel([['and', 'TẤT CẢ điều kiện (AND)'], ['or', 'MỘT điều kiện (OR)']]) },
    ],
    async execute(ctx) { return [ctx.items.filter((_, i) => testConditions(ctx, i))]; },
  },
  {
    type: 'splitOut', label: 'Tách mảng', group: 'Dữ liệu', icon: '⑂', color: '#2f9e44',
    description: 'Tách một trường kiểu mảng thành nhiều item.',
    inputs: 1, outputs: 1,
    params: [
      { name: 'field', label: 'Trường chứa mảng', type: 'string', default: 'data', noExpression: true },
      { name: 'keepParent', label: 'Giữ các trường còn lại của item gốc', type: 'boolean', default: false },
    ],
    async execute(ctx) {
      const field = ctx.rawParam('field');
      const out = [];
      for (const item of ctx.items) {
        const arr = getPath(item.json, field);
        if (!Array.isArray(arr)) throw new Error(`Trường "${field}" không phải là mảng`);
        for (const el of arr) {
          const j = el && typeof el === 'object' && !Array.isArray(el) ? el : { [splitPath(field).pop()]: el };
          out.push({ json: ctx.rawParam('keepParent') ? { ...item.json, ...j } : clone(j) });
        }
      }
      return [out];
    },
  },
  {
    type: 'sort', label: 'Sắp xếp', group: 'Dữ liệu', icon: '⇅', color: '#2f9e44',
    description: 'Sắp xếp các item theo một trường.',
    inputs: 1, outputs: 1,
    params: [
      { name: 'field', label: 'Trường', type: 'string', default: 'id', noExpression: true },
      { name: 'order', label: 'Thứ tự', type: 'select', default: 'asc', options: sel([['asc', 'Tăng dần'], ['desc', 'Giảm dần']]) },
    ],
    async execute(ctx) {
      const f = ctx.rawParam('field'); const dir = ctx.rawParam('order') === 'desc' ? -1 : 1;
      const cmp = (x, y) => {
        const a = getPath(x.json, f); const b = getPath(y.json, f);
        if (typeof a === 'number' && typeof b === 'number') return (a - b) * dir;
        return String(a ?? '').localeCompare(String(b ?? ''), 'vi', { numeric: true }) * dir;
      };
      return [[...ctx.items].sort(cmp)];
    },
  },
  {
    type: 'limit', label: 'Giới hạn số item', group: 'Dữ liệu', icon: '≤', color: '#2f9e44',
    description: 'Chỉ giữ N item đầu (hoặc cuối).',
    inputs: 1, outputs: 1,
    params: [
      { name: 'max', label: 'Số item tối đa', type: 'number', default: 10, noExpression: true },
      { name: 'keep', label: 'Giữ', type: 'select', default: 'first', options: sel([['first', 'Các item đầu'], ['last', 'Các item cuối']]) },
    ],
    async execute(ctx) {
      const n = Math.max(0, Number(ctx.rawParam('max')) || 0);
      return [ctx.rawParam('keep') === 'last' ? (n ? ctx.items.slice(-n) : []) : ctx.items.slice(0, n)];
    },
  },
  {
    type: 'noop', label: 'Không làm gì', group: 'Dữ liệu', icon: '○', color: '#8a8aa0',
    description: 'Chuyển nguyên dữ liệu đi tiếp. Dùng làm điểm đánh dấu / xem dữ liệu.',
    inputs: 1, outputs: 1, params: [],
    async execute(ctx) { return [ctx.items]; },
  },
];

NODES.push(...require('./nodes-odoo')({ castValue, parseJsonParam, getPath }));

const BY_TYPE = new Map(NODES.map((n) => [n.type, n]));

// Thông tin gửi cho giao diện (không gồm hàm execute)
function publicNodeTypes() {
  return NODES.map(({ execute, ...rest }) => rest);
}

module.exports = { NODES, BY_TYPE, publicNodeTypes, getPath, setPath, compare, inputArray, nodeRef, castValue, parseJsonParam };
