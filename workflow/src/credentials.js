// Kho thông tin đăng nhập (credentials): lưu mã hóa AES-256-GCM trong credentials.json
// Khóa mã hóa: biến môi trường WF_SECRET_KEY, nếu không có thì tự tạo file .secret-key trong thư mục dữ liệu.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const TYPES = {
  odoo: {
    label: 'Odoo',
    fields: [
      { name: 'url', label: 'Địa chỉ Odoo', placeholder: 'https://congty.odoo.com' },
      { name: 'db', label: 'Tên cơ sở dữ liệu', placeholder: 'Odoo Online thường là tên miền con, vd. congty' },
      { name: 'username', label: 'Tên đăng nhập (email)' },
      { name: 'apiKey', label: 'API key (hoặc mật khẩu)', secret: true },
    ],
    help: 'Tạo API key trong Odoo: ảnh đại diện → Hồ sơ của tôi (Preferences) → Bảo mật tài khoản → Khóa API mới.',
  },
  httpBearer: { label: 'HTTP: Bearer token', fields: [{ name: 'token', label: 'Token', secret: true }] },
  httpBasic: { label: 'HTTP: Basic Auth', fields: [{ name: 'user', label: 'Tên đăng nhập' }, { name: 'password', label: 'Mật khẩu', secret: true }] },
  httpHeader: { label: 'HTTP: Header tùy chọn', fields: [{ name: 'name', label: 'Tên header', placeholder: 'X-API-Key' }, { name: 'value', label: 'Giá trị', secret: true }] },
};

function readJson(file, fallback) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; } }

class CredentialStore {
  constructor(dir) {
    this.file = path.join(dir, 'credentials.json');
    this.key = CredentialStore.loadKey(dir);
    this.items = readJson(this.file, []);
  }

  static loadKey(dir) {
    if (process.env.WF_SECRET_KEY) return crypto.createHash('sha256').update(process.env.WF_SECRET_KEY).digest();
    const f = path.join(dir, '.secret-key');
    let hex = '';
    try { hex = fs.readFileSync(f, 'utf8').trim(); } catch { /* chưa có */ }
    if (!/^[0-9a-f]{64}$/.test(hex)) {
      hex = crypto.randomBytes(32).toString('hex');
      fs.writeFileSync(f, hex, { mode: 0o600 });
    }
    return Buffer.from(hex, 'hex');
  }

  encrypt(obj) {
    const iv = crypto.randomBytes(12);
    const c = crypto.createCipheriv('aes-256-gcm', this.key, iv);
    const enc = Buffer.concat([c.update(JSON.stringify(obj), 'utf8'), c.final()]);
    return [iv, c.getAuthTag(), enc].map((b) => b.toString('base64')).join(':');
  }
  decrypt(s) {
    const [iv, tag, enc] = String(s).split(':').map((x) => Buffer.from(x, 'base64'));
    const d = crypto.createDecipheriv('aes-256-gcm', this.key, iv);
    d.setAuthTag(tag);
    return JSON.parse(Buffer.concat([d.update(enc), d.final()]).toString('utf8'));
  }
  persist() {
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.items, null, 1), { mode: 0o600 });
    fs.renameSync(tmp, this.file);
  }

  // Bản gửi cho giao diện: trường bí mật chỉ báo "đã có giá trị"
  toPublic(rec) {
    const t = TYPES[rec.type];
    let data = {};
    try { data = this.decrypt(rec.data); } catch { data = {}; }
    const fields = {};
    for (const f of t?.fields || []) fields[f.name] = f.secret ? { set: !!data[f.name] } : data[f.name] ?? '';
    return { id: rec.id, name: rec.name, type: rec.type, typeLabel: t?.label || rec.type, fields, updatedAt: rec.updatedAt, broken: !Object.keys(data).length };
  }
  list() { return this.items.map((r) => this.toPublic(r)); }

  // Dữ liệu đầy đủ (chỉ dùng khi chạy node)
  get(id) {
    const rec = this.items.find((r) => r.id === id);
    if (!rec) return null;
    try { return { id: rec.id, name: rec.name, type: rec.type, updatedAt: rec.updatedAt, ...this.decrypt(rec.data) }; } catch {
      throw new Error(`Không giải mã được thông tin đăng nhập "${rec.name}" (khóa mã hóa đã đổi?). Hãy nhập lại.`);
    }
  }

  save({ id, name, type, fields = {} }) {
    const t = TYPES[type];
    if (!t) throw Object.assign(new Error('Loại thông tin đăng nhập không hợp lệ'), { status: 400 });
    let rec = id ? this.items.find((r) => r.id === id) : null;
    if (id && !rec) throw Object.assign(new Error('Không tìm thấy thông tin đăng nhập'), { status: 404 });
    let old = {};
    if (rec) { try { old = this.decrypt(rec.data); } catch { old = {}; } }
    const data = {};
    for (const f of t.fields) {
      const v = fields[f.name];
      // trường bí mật để trống = giữ nguyên giá trị cũ
      data[f.name] = f.secret && (v === undefined || v === '' || typeof v === 'object') ? old[f.name] ?? '' : String(v ?? '').trim();
    }
    const now = new Date().toISOString();
    if (rec) Object.assign(rec, { name: String(name || rec.name).slice(0, 200), type, data: this.encrypt(data), updatedAt: now });
    else {
      rec = { id: crypto.randomBytes(6).toString('hex'), name: String(name || t.label).slice(0, 200), type, data: this.encrypt(data), createdAt: now, updatedAt: now };
      this.items.push(rec);
    }
    this.persist();
    return this.toPublic(rec);
  }

  delete(id) {
    const n = this.items.length;
    this.items = this.items.filter((r) => r.id !== id);
    if (n === this.items.length) return false;
    this.persist();
    return true;
  }
}

const publicTypes = () => Object.entries(TYPES).map(([type, t]) => ({ type, ...t }));

module.exports = { CredentialStore, TYPES, publicTypes };
