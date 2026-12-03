// Kết nối Odoo qua JSON-RPC (/jsonrpc) - chạy với Odoo 12 → 18, Odoo Online và Odoo tự cài.
// Đăng nhập bằng API key (khuyên dùng) hoặc mật khẩu.
const crypto = require('crypto');

const uidCache = new Map(); // khóa kết nối -> { uid, at }
const UID_TTL = 30 * 60 * 1000;

function baseUrl(url) {
  const u = String(url || '').trim().replace(/\/+$/, '').replace(/\/(web|odoo)(\/.*)?$/, '');
  if (!/^https?:\/\//i.test(u)) throw new Error('Địa chỉ Odoo phải bắt đầu bằng http:// hoặc https://');
  return u;
}

async function rpc(url, service, method, args, timeoutSec = 60) {
  let res;
  try {
    res = await fetch(`${baseUrl(url)}/jsonrpc`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', method: 'call', params: { service, method, args }, id: Date.now() }),
      signal: AbortSignal.timeout(timeoutSec * 1000),
    });
  } catch (e) {
    throw new Error(`Không kết nối được tới Odoo (${e.cause?.code || e.message})`);
  }
  const text = await res.text();
  let d;
  try { d = JSON.parse(text); } catch {
    throw new Error(`Odoo trả về dữ liệu không phải JSON (HTTP ${res.status}). Kiểm tra lại địa chỉ Odoo.`);
  }
  if (d.error) {
    const msg = d.error.data?.message || d.error.message || 'Lỗi không rõ';
    const err = new Error(`Odoo báo lỗi: ${msg}`);
    err.odoo = d.error.data?.name;
    throw err;
  }
  return d.result;
}

class OdooClient {
  constructor(cred) {
    for (const k of ['url', 'db', 'username', 'apiKey']) {
      if (!cred?.[k]) throw new Error(`Thông tin đăng nhập Odoo thiếu "${k}"`);
    }
    this.cred = cred;
    this.key = [baseUrl(cred.url), cred.db, cred.username, crypto.createHash('sha256').update(cred.apiKey).digest('hex')].join('|');
  }

  async uid(force) {
    const c = uidCache.get(this.key);
    if (!force && c && Date.now() - c.at < UID_TTL) return c.uid;
    const uid = await rpc(this.cred.url, 'common', 'login', [this.cred.db, this.cred.username, this.cred.apiKey]);
    if (!uid) throw new Error('Đăng nhập Odoo thất bại: sai tên CSDL, tên đăng nhập hoặc API key');
    uidCache.set(this.key, { uid, at: Date.now() });
    return uid;
  }

  async call(model, method, args = [], kwargs = {}) {
    const uid = await this.uid();
    try {
      return await rpc(this.cred.url, 'object', 'execute_kw', [this.cred.db, uid, this.cred.apiKey, model, method, args, kwargs]);
    } catch (e) {
      if (e.odoo === 'odoo.exceptions.AccessDenied') { uidCache.delete(this.key); }
      throw e;
    }
  }

  version() { return rpc(this.cred.url, 'common', 'version', []); }
  searchRead(model, domain = [], { fields, limit, order, offset } = {}) {
    const kw = {};
    if (fields?.length) kw.fields = fields;
    if (limit) kw.limit = limit;
    if (offset) kw.offset = offset;
    if (order) kw.order = order;
    return this.call(model, 'search_read', [domain], kw);
  }
  async create(model, values) {
    const r = await this.call(model, 'create', [values]);
    return Array.isArray(r) ? r[0] : r;
  }
  write(model, id, values) { return this.call(model, 'write', [[Number(id)], values]); }
  unlink(model, id) { return this.call(model, 'unlink', [[Number(id)]]); }
  read(model, id, fields) { return this.call(model, 'read', [[Number(id)]], fields?.length ? { fields } : {}); }
}

module.exports = { OdooClient, rpc, uidCache };
