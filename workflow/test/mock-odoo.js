// Máy chủ Odoo giả lập (JSON-RPC /jsonrpc) dùng cho kiểm thử
const http = require('http');

function createMockOdoo({ db = 'demo', user = 'admin@demo.vn', key = 'KEY123' } = {}) {
  const data = {
    'res.partner': [{ id: 1, name: 'Công ty Có Sẵn', phone: '0909000111', email: 'cosan@demo.vn', ref: 'KH01', vat: '0301234567' }],
    'product.product': [
      { id: 11, name: 'Áo thun', default_code: 'SP001', barcode: '893000001', list_price: 100000 },
      { id: 12, name: 'Quần jean', default_code: 'SP002', barcode: '893000002', list_price: 300000 },
    ],
    'sale.order': [],
  };
  const seq = { next: 100 };
  const calls = [];

  function match(rec, cond) {
    const [f, op, v] = cond;
    const x = rec[f];
    const s = (a) => String(a ?? '').toLowerCase();
    switch (op) {
      case '=': return x === v || (typeof x === 'number' && x === Number(v)) || (typeof v === 'string' && x === v);
      case '!=': return x !== v;
      case '=ilike': return s(x) === s(v);
      case 'ilike': return s(x).includes(s(v));
      case 'like': return String(x ?? '').includes(String(v));
      case 'in': return v.includes(x);
      case '>': return x > v;
      case '<': return x < v;
      default: throw new Error(`op ${op}`);
    }
  }
  // domain dạng Ba Lan ngược: '|', '&', '!' đứng trước
  function evalDomain(rec, domain) {
    const stack = [];
    for (let i = domain.length - 1; i >= 0; i--) {
      const t = domain[i];
      if (t === '|') stack.push(stack.pop() || stack.pop());
      else if (t === '&') stack.push(stack.pop() && stack.pop());
      else if (t === '!') stack.push(!stack.pop());
      else stack.push(match(rec, t));
    }
    return stack.every(Boolean);
  }
  const pick = (r, fields) => (fields?.length ? Object.fromEntries(['id', ...fields].map((f) => [f, r[f] ?? false])) : { ...r });
  function view(model, r) {
    if (model === 'sale.order') {
      const p = data['res.partner'].find((x) => x.id === r.partner_id);
      return { ...r, partner_id: [r.partner_id, p?.name], display_name: r.name };
    }
    return { ...r, display_name: r.name };
  }
  function computeOrder(o) {
    let total = 0;
    o.lines = o.order_line.map(([, , l]) => {
      const p = data['product.product'].find((x) => x.id === l.product_id);
      const price = l.price_unit ?? p.list_price;
      const sub = Math.round(l.product_uom_qty * price * (1 - (l.discount || 0) / 100));
      total += sub;
      return { ...l, price_unit: price, subtotal: sub };
    });
    o.amount_untaxed = total; o.amount_tax = Math.round(total * 0.1); o.amount_total = total + o.amount_tax;
  }

  function executeKw(model, method, args, kw) {
    const table = data[model];
    if (!table && method !== 'name_search') throw new Error(`Object ${model} doesn't exist`);
    switch (method) {
      case 'search_read': {
        let rows = table.filter((r) => evalDomain(r, args[0] || []));
        if (kw.limit) rows = rows.slice(0, kw.limit);
        return rows.map((r) => pick(view(model, r), kw.fields));
      }
      case 'read': return table.filter((r) => args[0].includes(r.id)).map((r) => pick(view(model, r), kw.fields));
      case 'create': {
        const vals = args[0];
        for (const k of Object.keys(vals)) if (k.startsWith('x_bad')) throw Object.assign(new Error(`Invalid field '${k}' on model '${model}'`), { name: 'ValueError' });
        const r = { id: ++seq.next, ...vals };
        if (model === 'sale.order') { r.name = `S${String(r.id).padStart(5, '0')}`; r.state = 'draft'; computeOrder(r); }
        table.push(r);
        return r.id;
      }
      case 'write': for (const r of table.filter((x) => args[0].includes(x.id))) Object.assign(r, args[1]); return true;
      case 'unlink': data[model] = table.filter((x) => !args[0].includes(x.id)); return true;
      case 'action_confirm': for (const r of table.filter((x) => args[0].includes(x.id))) r.state = 'sale'; return true;
      default: throw new Error(`method ${method} not found`);
    }
  }

  const server = http.createServer((req, res) => {
    let b = '';
    req.on('data', (c) => { b += c; });
    req.on('end', () => {
      const reply = (o) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ jsonrpc: '2.0', id: 1, ...o })); };
      if (req.url !== '/jsonrpc') { res.writeHead(404); res.end('<html>404</html>'); return; }
      const { params } = JSON.parse(b);
      calls.push(params);
      try {
        if (params.service === 'common' && params.method === 'version') return reply({ result: { server_version: '17.0' } });
        if (params.service === 'common' && params.method === 'login') {
          const [d, u, k] = params.args;
          return reply({ result: d === db && u === user && k === key ? 2 : false });
        }
        if (params.service === 'object' && params.method === 'execute_kw') {
          const [d, uid, k, model, method, args, kw] = params.args;
          if (d !== db || uid !== 2 || k !== key) return reply({ error: { code: 200, message: 'Odoo Server Error', data: { name: 'odoo.exceptions.AccessDenied', message: 'Access Denied' } } });
          return reply({ result: executeKw(model, method, args || [], kw || {}) });
        }
        throw new Error('unknown');
      } catch (e) {
        reply({ error: { code: 200, message: 'Odoo Server Error', data: { name: e.name || 'builtins.ValueError', message: e.message } } });
      }
    });
  });
  return { server, data, calls };
}

module.exports = { createMockOdoo };
