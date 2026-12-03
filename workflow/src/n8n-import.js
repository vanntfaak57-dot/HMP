// Chuyển workflow xuất từ n8n (file .json) sang định dạng của công cụ này.
// Hỗ trợ các node phổ biến; node chưa hỗ trợ được thay bằng "Không làm gì" (đã tắt) kèm cảnh báo.
const crypto = require('crypto');

const uid = () => crypto.randomBytes(5).toString('hex');
// n8n đánh dấu biểu thức bằng dấu "=" ở đầu chuỗi
const ex = (v) => (typeof v === 'string' && v.startsWith('=') ? v.slice(1) : v);
function deepEx(v) {
  if (typeof v === 'string') return ex(v);
  if (Array.isArray(v)) return v.map(deepEx);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, deepEx(x)]));
  return v;
}
const isExpr = (v) => typeof v === 'string' && /^\s*\{\{[\s\S]*\}\}\s*$/.test(v) && (v.match(/\{\{/g) || []).length === 1;
const exprBody = (v) => v.trim().slice(2, -2).trim();
const str = (v) => (v === undefined || v === null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v));

// Dựng chuỗi JSON từ danh sách tên/giá trị, giá trị có thể là biểu thức
function jsonTemplate(pairs) {
  if (!pairs.length) return '{}';
  return `{\n${pairs.map(({ name, value }) => `  ${JSON.stringify(name)}: ${isExpr(value) ? `{{ JSON.stringify(${exprBody(value)}) }}` : JSON.stringify(value ?? '')}`).join(',\n')}\n}`;
}

const OP_V2 = {
  equals: 'equals', notEquals: 'notEquals', contains: 'contains', notContains: 'notContains', startsWith: 'startsWith', endsWith: 'endsWith',
  regex: 'regex', gt: 'gt', gte: 'gte', lt: 'lt', lte: 'lte', after: 'gt', before: 'lt', afterOrEquals: 'gte', beforeOrEquals: 'lte',
  exists: 'isNotEmpty', notExists: 'isEmpty', empty: 'isEmpty', notEmpty: 'isNotEmpty', true: 'isTrue', false: 'isFalse',
};
const OP_V1 = {
  equal: 'equals', notEqual: 'notEquals', contains: 'contains', notContains: 'notContains', startsWith: 'startsWith', endsWith: 'endsWith',
  regex: 'regex', larger: 'gt', largerEqual: 'gte', smaller: 'lt', smallerEqual: 'lte', isEmpty: 'isEmpty', isNotEmpty: 'isNotEmpty',
};

function convertConditions(p, warn) {
  const out = [];
  let combinator = 'and';
  const c = p.conditions;
  if (c && Array.isArray(c.conditions)) { // IF / Filter v2
    combinator = c.combinator === 'or' ? 'or' : 'and';
    for (const x of c.conditions) {
      const op = OP_V2[x.operator?.operation];
      if (!op) warn(`phép so sánh "${x.operator?.operation}" chưa hỗ trợ, đã đổi thành "bằng"`);
      out.push({ left: str(ex(x.leftValue)), op: op || 'equals', right: str(ex(x.rightValue)) });
    }
  } else if (c && typeof c === 'object') { // IF v1
    combinator = p.combineOperation === 'any' ? 'or' : 'and';
    for (const type of ['string', 'number', 'boolean', 'dateTime']) {
      for (const x of c[type] || []) {
        let op = type === 'boolean' ? (x.operation === 'notEqual' ? 'notEquals' : 'equals') : OP_V1[x.operation] || 'equals';
        if (type === 'dateTime') op = x.operation === 'before' ? 'lt' : 'gt';
        out.push({ left: str(ex(x.value1)), op, right: str(ex(x.value2)) });
      }
    }
  }
  return { conditions: out, combinator };
}

function scheduleFrom(p, warn) {
  const r = p.rule?.interval?.[0] || {};
  const f = r.field || 'days';
  const m = Number(r.triggerAtMinute ?? 0); const h = Number(r.triggerAtHour ?? 0);
  switch (f) {
    case 'seconds': return { mode: 'interval', every: Number(r.secondsInterval || 30), unit: 'seconds' };
    case 'minutes': return { mode: 'interval', every: Number(r.minutesInterval || 5), unit: 'minutes' };
    case 'hours': return { mode: 'cron', cron: `${m} */${Number(r.hoursInterval || 1)} * * *` };
    case 'days': return { mode: 'cron', cron: `${m} ${h} */${Number(r.daysInterval || 1)} * *` };
    case 'weeks': return { mode: 'cron', cron: `${m} ${h} * * ${(r.triggerAtDay?.length ? r.triggerAtDay : [0]).join(',')}` };
    case 'months': return { mode: 'cron', cron: `${m} ${h} ${Number(r.triggerAtDayOfMonth || 1)} */${Number(r.monthsInterval || 1)} *` };
    case 'cronExpression': {
      const parts = String(r.expression || '').trim().split(/\s+/);
      return { mode: 'cron', cron: (parts.length === 6 ? parts.slice(1) : parts).join(' ') };
    }
    default: warn(`kiểu lịch "${f}" chưa hỗ trợ, đặt mặc định mỗi ngày 0h`); return { mode: 'cron', cron: '0 0 * * *' };
  }
}

// Mỗi bộ chuyển trả về { type, params, outputMap? } (outputMap: số đầu ra n8n → số đầu ra ở đây)
const CONVERTERS = {
  manualTrigger: () => ({ type: 'trigger.manual', params: {} }),
  start: () => ({ type: 'trigger.manual', params: {} }),
  errorTrigger: () => ({ type: 'trigger.error', params: {} }),
  webhook: (p) => ({ type: 'trigger.webhook', params: {
    method: (p.httpMethod || 'GET').toUpperCase(), path: String(p.path || uid()).replace(/^\/+/, ''),
    responseMode: p.responseMode === 'onReceived' ? 'immediately' : p.responseMode === 'responseNode' ? 'respondNode' : 'lastNode',
    testData: '{}' } }),
  scheduleTrigger: (p, warn) => ({ type: 'trigger.schedule', params: scheduleFrom(p, warn) }),
  cron: (p, warn) => {
    const t = p.triggerTimes?.item?.[0] || {};
    const map = { everyMinute: '* * * * *', everyHour: `${t.minute ?? 0} * * * *`, everyDay: `${t.minute ?? 0} ${t.hour ?? 0} * * *`,
      everyWeek: `${t.minute ?? 0} ${t.hour ?? 0} * * ${t.weekday ?? 1}`, everyMonth: `${t.minute ?? 0} ${t.hour ?? 0} ${t.dayOfMonth ?? 1} * *`, custom: t.cronExpression };
    if (!map[t.mode]) warn('lịch cũ chưa đọc được, đặt mặc định mỗi ngày 0h');
    const parts = String(map[t.mode] || '0 0 * * *').split(/\s+/);
    return { type: 'trigger.schedule', params: { mode: 'cron', cron: (parts.length === 6 ? parts.slice(1) : parts).join(' ') } };
  },
  interval: (p) => ({ type: 'trigger.schedule', params: { mode: 'interval', every: Number(p.interval || 1), unit: p.unit || 'seconds' } }),

  httpRequest: (p, warn) => {
    const pairs = (arr) => (arr || []).map((x) => ({ name: x.name, value: str(ex(x.value)) }));
    const params = { method: (p.method || p.requestMethod || 'GET').toUpperCase(), url: str(ex(p.url)), query: [], headers: [], bodyType: 'none', body: '', responseFormat: 'auto', splitArray: true };
    if (p.sendQuery || p.queryParameters) {
      if (p.specifyQuery === 'json') warn('query dạng JSON: hãy nhập lại vào mục Tham số truy vấn');
      params.query = pairs(p.queryParameters?.parameters);
    }
    if (p.sendHeaders || p.headerParameters) {
      if (p.specifyHeaders === 'json') warn('header dạng JSON: hãy nhập lại vào mục Header');
      params.headers = pairs(p.headerParameters?.parameters);
    }
    if (p.sendBody || p.bodyParametersJson || p.bodyParameters) {
      const ct = p.contentType || 'json';
      if (ct === 'raw') { params.bodyType = 'text'; params.body = str(ex(p.body)); if (p.rawContentType) params.headers.push({ name: 'content-type', value: p.rawContentType }); }
      else if (p.specifyBody === 'json' || p.jsonBody !== undefined || p.bodyParametersJson !== undefined) { params.bodyType = 'json'; params.body = str(ex(p.jsonBody ?? p.bodyParametersJson)); }
      else { params.bodyType = ct === 'form-urlencoded' ? 'form' : 'json'; params.body = jsonTemplate(pairs(p.bodyParameters?.parameters)); }
      if (ct === 'multipart-form-data') warn('body multipart (gửi file) chưa hỗ trợ, đã đổi thành JSON');
    }
    if (p.options?.response?.response?.responseFormat === 'text') params.responseFormat = 'text';
    if (p.options?.response?.response?.fullResponse) params.fullResponse = true;
    if (p.options?.timeout) params.timeout = Math.ceil(Number(p.options.timeout) / 1000);
    if (p.authentication && p.authentication !== 'none') warn('dùng thông tin đăng nhập của n8n: hãy chọn lại ở mục "Xác thực"');
    return { type: 'http.request', params };
  },

  code: (p, warn) => {
    if (p.language && p.language !== 'javaScript') warn('mã Python chưa hỗ trợ, hãy viết lại bằng JavaScript');
    return { type: 'code', params: { mode: p.mode === 'runOnceForEachItem' ? 'each' : 'all', code: p.jsCode || p.pythonCode || '', timeout: 30 } };
  },
  function: (p) => ({ type: 'code', params: { mode: 'all', code: p.functionCode || 'return items;', timeout: 30 } }),
  functionItem: (p) => ({ type: 'code', params: { mode: 'each', code: `const item = $json;\n${p.functionCode || 'return item;'}`, timeout: 30 } }),

  set: (p, warn) => {
    let fields = [];
    let keepOnlySet = false;
    if (p.assignments?.assignments) { // v3.3+
      const tmap = { string: 'string', number: 'number', boolean: 'boolean', array: 'json', object: 'json' };
      fields = p.assignments.assignments.map((a) => ({ name: a.name, value: str(ex(a.value)), type: tmap[a.type] || 'auto' }));
      keepOnlySet = !p.includeOtherFields; // n8n mặc định chỉ giữ các trường vừa gán
      if (p.include === 'none') keepOnlySet = true;
    } else if (p.fields?.values) { // v3.0 - 3.2
      const tmap = { stringValue: 'string', numberValue: 'number', booleanValue: 'boolean', arrayValue: 'json', objectValue: 'json' };
      fields = p.fields.values.map((f) => ({ name: f.name, value: str(ex(f.stringValue ?? f.numberValue ?? f.booleanValue ?? f.arrayValue ?? f.objectValue)), type: tmap[f.type || 'stringValue'] || 'auto' }));
      keepOnlySet = p.include === 'none';
    } else if (p.values) { // v1 - v2
      for (const [t, list] of Object.entries(p.values)) for (const f of list || []) fields.push({ name: f.name, value: str(ex(f.value)), type: t === 'number' ? 'number' : t === 'boolean' ? 'boolean' : 'string' });
      keepOnlySet = !!p.keepOnlySet;
    }
    if (p.mode === 'raw') warn('chế độ JSON thô của node Set chưa hỗ trợ, hãy nhập lại từng trường');
    return { type: 'set', params: { fields, keepOnlySet } };
  },

  if: (p, warn) => ({ type: 'if', params: convertConditions(p, warn) }),
  filter: (p, warn) => ({ type: 'filter', params: convertConditions(p, warn) }),

  switch: (p, warn) => {
    // v3: rules.values[].conditions ; v1/v2: value1 + rules.rules[].value2
    const vals = [];
    let left = null;
    const outputMap = {};
    if (p.rules?.values) {
      p.rules.values.forEach((r, k) => {
        const c = r.conditions?.conditions?.[0];
        if (!c || r.conditions.conditions.length > 1 || c.operator?.operation !== 'equals') warn(`nhánh ${k}: chỉ hỗ trợ một điều kiện "bằng"`);
        left = left ?? str(ex(c?.leftValue));
        vals.push(str(ex(c?.rightValue)));
      });
      if (p.options?.fallbackOutput === 'extra') outputMap[vals.length] = 4;
    } else if (p.rules?.rules) {
      left = str(ex(p.value1));
      p.rules.rules.forEach((r) => { vals[r.output ?? vals.length] = str(ex(r.value2)); });
      if (p.fallbackOutput !== undefined && p.fallbackOutput >= 0) outputMap[p.fallbackOutput] = 4;
    }
    if (vals.length > 4) warn('Switch có hơn 4 nhánh, chỉ giữ 4 nhánh đầu');
    vals.slice(0, 4).forEach((_, k) => { if (outputMap[k] === undefined) outputMap[k] = k; });
    return { type: 'switch', params: { value: left || '', rule0: vals[0] ?? '', rule1: vals[1] ?? '', rule2: vals[2] ?? '', rule3: vals[3] ?? '' }, outputMap };
  },

  merge: (p, warn) => {
    const mode = p.mode || 'append';
    if (mode === 'append' || mode === 'wait' || mode === 'passThrough') return { type: 'merge', params: { mode: 'append' } };
    if (mode === 'mergeByIndex' || (mode === 'combine' && p.combineBy === 'combineByPosition') || mode === 'combineByPosition') return { type: 'merge', params: { mode: 'byIndex' } };
    if (mode === 'mergeByKey') return { type: 'merge', params: { mode: 'byField', field1: p.propertyName1 || 'id', field2: p.propertyName2 || 'id' } };
    if (mode === 'combine' || mode === 'combineByFields') {
      const f = p.mergeByFields?.values?.[0];
      const s = String(p.fieldsToMatchString || '').split(',')[0]?.trim();
      return { type: 'merge', params: { mode: 'byField', field1: f?.field1 || s || 'id', field2: f?.field2 || s || 'id' } };
    }
    warn(`chế độ gộp "${mode}" chưa hỗ trợ, đã đổi thành nối tiếp`);
    return { type: 'merge', params: { mode: 'append' } };
  },

  wait: (p, warn) => {
    if (p.resume && p.resume !== 'timeInterval') warn('chỉ hỗ trợ chờ theo khoảng thời gian');
    const mul = { seconds: 1, minutes: 60, hours: 3600, days: 86400 }[p.unit || 'seconds'] || 1;
    return { type: 'wait', params: { seconds: Number(p.amount ?? 1) * mul } };
  },

  respondToWebhook: (p) => {
    const rw = p.respondWith || 'firstIncomingItem';
    const params = { statusCode: Number(p.options?.responseCode || 200), headers: (p.options?.responseHeaders?.entries || []).map((h) => ({ name: h.name, value: str(ex(h.value)) })) };
    if (rw === 'allIncomingItems') params.respondWith = 'allItems';
    else if (rw === 'json' || rw === 'text') { params.respondWith = 'custom'; params.body = str(ex(p.responseBody)); }
    else if (rw === 'noData') { params.respondWith = 'custom'; params.body = ''; }
    else params.respondWith = 'firstItem';
    return { type: 'respondWebhook', params };
  },

  splitOut: (p) => ({ type: 'splitOut', params: { field: String(p.fieldToSplitOut || 'data').split(',')[0].trim(), keepParent: p.include === 'allOtherFields' } }),
  sort: (p) => { const f = p.sortFieldsUi?.sortField?.[0] || {}; return { type: 'sort', params: { field: f.fieldName || 'id', order: f.order === 'descending' ? 'desc' : 'asc' } }; },
  limit: (p) => ({ type: 'limit', params: { max: Number(p.maxItems ?? 1), keep: p.keep === 'lastItems' ? 'last' : 'first' } }),
  itemLists: (p, warn) => {
    if (p.operation === 'limit') return CONVERTERS.limit(p);
    if (p.operation === 'sort') return CONVERTERS.sort(p);
    if (p.operation && p.operation !== 'splitOutItems') warn(`thao tác "${p.operation}" chưa hỗ trợ`);
    return CONVERTERS.splitOut(p);
  },
  noOp: () => ({ type: 'noop', params: {} }),

  odoo: (p, warn) => {
    const models = { contact: 'res.partner', opportunity: 'crm.lead', note: 'note.note' };
    const resource = p.resource || 'contact';
    const model = resource === 'custom' ? p.customResource : models[resource];
    const known = ['res.partner', 'product.product', 'product.template', 'sale.order', 'sale.order.line', 'account.move', 'crm.lead', 'stock.picking'];
    const base = { credential: '', model: known.includes(model) ? model : 'custom', customModel: known.includes(model) ? '' : model || '' };
    const id = str(ex(p.customResourceId ?? p.contactId ?? p.opportunityId ?? p.noteId ?? '{{ $json.id }}'));
    const values = (p.fieldsToCreateOrUpdate?.fields || []).map((f) => ({ name: f.fieldName, value: str(ex(f.fieldValue)), type: 'auto' }));
    const nameField = { contact: 'contactName', opportunity: 'opportunityName', note: 'memo' }[resource];
    if (nameField && p[nameField] !== undefined) values.unshift({ name: resource === 'note' ? 'memo' : 'name', value: str(ex(p[nameField])), type: 'auto' });
    for (const [k, v] of Object.entries(p.additionalFields || {})) if (typeof v !== 'object') values.push({ name: k, value: str(ex(v)), type: 'auto' });
    const op = p.operation || 'create';
    warn('hãy chọn tài khoản Odoo cho node này (thông tin đăng nhập không chuyển từ n8n sang)');
    if (op === 'getAll') {
      const ops = { equal: '=', notEqual: '!=', greaterOrEqual: '>=', lesserOrEqual: '<=', greater: '>', lesser: '<', like: 'like', in: 'in', notIn: 'not in', childOf: 'child_of' };
      const dom = (p.filterRequest?.filter || []).map((f) => `[${JSON.stringify(f.fieldName)}, ${JSON.stringify(ops[f.operator] || '=')}, ${isExpr(str(ex(f.value))) ? `{{ JSON.stringify(${exprBody(str(ex(f.value)))}) }}` : JSON.stringify(ex(f.value))}]`);
      return { type: 'odoo', params: { ...base, operation: 'search', domain: `[${dom.join(', ')}]`, limit: p.returnAll ? 0 : Number(p.limit || 50), fieldsList: (p.options?.fieldsList || []).join(',') } };
    }
    if (op === 'get') return { type: 'odoo', params: { ...base, operation: 'get', recordId: id, fieldsList: (p.options?.fieldsList || []).join(',') } };
    if (op === 'delete') return { type: 'odoo', params: { ...base, operation: 'delete', recordId: id } };
    if (op === 'update') return { type: 'odoo', params: { ...base, operation: 'update', recordId: id, values, valuesJson: '' } };
    return { type: 'odoo', params: { ...base, operation: 'create', values, valuesJson: '' } };
  },
};

function convertN8n(data) {
  const warnings = [];
  const src = Array.isArray(data) ? data[0] : data;
  if (!src || !Array.isArray(src.nodes)) throw new Error('File không phải workflow n8n (thiếu danh sách nodes)');
  const nodes = [];
  const byName = new Map(); // tên n8n -> { id, outputMap }
  for (const n of src.nodes) {
    const short = String(n.type || '').replace(/^n8n-nodes-base\./, '').replace(/^@n8n\/n8n-nodes-langchain\./, 'langchain.');
    if (short === 'stickyNote') continue;
    const warn = (m) => warnings.push(`${n.name}: ${m}`);
    const conv = CONVERTERS[short];
    let r;
    try { r = conv ? conv(n.parameters || {}, warn) : null; } catch (e) { warn(`lỗi khi chuyển: ${e.message}`); r = null; }
    if (!r) {
      if (!conv) warn(`loại node "${n.type}" chưa hỗ trợ: đã thay bằng node "Không làm gì" (đã tắt). Có thể dùng HTTP Request hoặc Code để làm thay.`);
      r = { type: 'noop', params: {}, unsupported: true };
    }
    const id = uid();
    const node = {
      id, type: r.type, name: n.name, params: deepEx(r.params),
      position: { x: Math.round(Number(n.position?.[0]) || 0), y: Math.round(Number(n.position?.[1]) || 0) },
    };
    if (n.disabled || r.unsupported) node.disabled = true;
    if (n.continueOnFail || n.onError === 'continueRegularOutput' || n.onError === 'continueErrorOutput') {
      node.continueOnFail = true;
      if (n.onError === 'continueErrorOutput') warn('"đầu ra lỗi riêng" chưa hỗ trợ: lỗi sẽ đi ra đầu ra thường');
    }
    if (n.retryOnFail) { node.retryOnFail = true; node.maxTries = n.maxTries || 3; node.waitBetweenTries = n.waitBetweenTries ?? 1000; }
    if (n.notes) node.notes = n.notes;
    nodes.push(node);
    byName.set(n.name, { id, outputMap: r.outputMap, type: r.type });
    // cảnh báo biểu thức dùng thư viện riêng của n8n
    const text = JSON.stringify(n.parameters || {});
    if (/\$now\.(toFormat|toISO|plus|minus|setZone|startOf|endOf)|DateTime\.|\$today\.(toFormat|plus|minus)/.test(text)) warn('biểu thức dùng thư viện ngày giờ Luxon của n8n ($now.toFormat...), hãy đổi sang JavaScript thường, vd. $now.toISOString()');
    if (/\$(env|vars)\b/.test(text)) warn('biểu thức dùng $env / $vars chưa hỗ trợ');
    if (/\$\(['"][^'"]+['"]\)\.(pairedItem|itemMatching)/.test(text)) warn('$("...").pairedItem / itemMatching chưa hỗ trợ, hãy dùng .item hoặc .first()');
  }

  const connections = [];
  for (const [fromName, outs] of Object.entries(src.connections || {})) {
    const from = byName.get(fromName);
    if (!from) continue;
    (outs.main || []).forEach((targets, outIdx) => {
      let o = outIdx;
      if (from.outputMap) {
        if (from.outputMap[outIdx] === undefined) { warnings.push(`${fromName}: bỏ dây ở nhánh ${outIdx} (vượt quá số nhánh hỗ trợ)`); return; }
        o = from.outputMap[outIdx];
      }
      for (const t of targets || []) {
        const to = byName.get(t.node);
        if (to) connections.push({ from: from.id, fromOutput: o, to: to.id, toInput: t.index || 0 });
      }
    });
    for (const k of Object.keys(outs)) if (k !== 'main') warnings.push(`${fromName}: kết nối loại "${k}" (AI) chưa hỗ trợ`);
  }
  return { workflow: { name: src.name || 'Workflow nhập từ n8n', nodes, connections, settings: {} }, warnings };
}

const looksLikeN8n = (d) => {
  const src = Array.isArray(d) ? d[0] : d;
  return !!src && Array.isArray(src.nodes) && src.nodes.some((n) => n && ('parameters' in n || /^n8n-nodes-|^@n8n\//.test(n.type || '')));
};

module.exports = { convertN8n, looksLikeN8n };
