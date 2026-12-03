const fs = require('fs');
const path = require('path');
// Các workflow mẫu tạo sẵn ở lần chạy đầu tiên
const EXAMPLES = [
  {
    key: 'ex1',
    name: 'Ví dụ 1: Phân loại đơn hàng',
    nodes: [
      { id: 'start', type: 'trigger.manual', name: 'Bắt đầu', position: { x: 80, y: 240 }, params: {} },
      { id: 'data', type: 'code', name: 'Tạo đơn hàng mẫu', position: { x: 340, y: 240 }, params: {
        mode: 'all',
        code: "return [\n  { maDon: 'DH001', khach: 'Công ty An Phát', tongTien: 2500000 },\n  { maDon: 'DH002', khach: 'Cửa hàng Bình Minh', tongTien: 450000 },\n  { maDon: 'DH003', khach: 'Công ty Cường Thịnh', tongTien: 12800000 },\n  { maDon: 'DH004', khach: 'Chị Dung', tongTien: 180000 },\n];",
      } },
      { id: 'if', type: 'if', name: 'Đơn lớn?', position: { x: 600, y: 240 }, params: {
        conditions: [{ left: '{{ $json.tongTien }}', op: 'gt', right: '1000000' }], combinator: 'and' } },
      { id: 'big', type: 'set', name: 'Gắn nhãn đơn lớn', position: { x: 860, y: 140 }, params: {
        fields: [{ name: 'nhan', value: 'Đơn lớn', type: 'string' }, { name: 'uuTien', value: 'true', type: 'boolean' }], keepOnlySet: false } },
      { id: 'small', type: 'set', name: 'Gắn nhãn đơn thường', position: { x: 860, y: 340 }, params: {
        fields: [{ name: 'nhan', value: 'Đơn thường', type: 'string' }, { name: 'uuTien', value: 'false', type: 'boolean' }], keepOnlySet: false } },
      { id: 'merge', type: 'merge', name: 'Gộp kết quả', position: { x: 1120, y: 240 }, params: { mode: 'append' } },
      { id: 'sort', type: 'sort', name: 'Sắp xếp theo tiền', position: { x: 1380, y: 240 }, params: { field: 'tongTien', order: 'desc' } },
    ],
    connections: [
      { from: 'start', fromOutput: 0, to: 'data', toInput: 0 },
      { from: 'data', fromOutput: 0, to: 'if', toInput: 0 },
      { from: 'if', fromOutput: 0, to: 'big', toInput: 0 },
      { from: 'if', fromOutput: 1, to: 'small', toInput: 0 },
      { from: 'big', fromOutput: 0, to: 'merge', toInput: 0 },
      { from: 'small', fromOutput: 0, to: 'merge', toInput: 1 },
      { from: 'merge', fromOutput: 0, to: 'sort', toInput: 0 },
    ],
  },
  {
    key: 'ex2',
    name: 'Ví dụ 2: Webhook chào hỏi',
    nodes: [
      { id: 'hook', type: 'trigger.webhook', name: 'Webhook', position: { x: 120, y: 240 }, params: {
        method: 'POST', path: 'chao-hoi', responseMode: 'respondNode', testData: '{\n  "ten": "Lan"\n}' } },
      { id: 'set', type: 'set', name: 'Soạn lời chào', position: { x: 400, y: 240 }, params: {
        fields: [{ name: 'loiChao', value: 'Xin chào {{ $json.body.ten }}! Bây giờ là {{ $now.toLocaleTimeString("vi-VN") }}', type: 'string' }], keepOnlySet: true } },
      { id: 'reply', type: 'respondWebhook', name: 'Trả lời', position: { x: 680, y: 240 }, params: { statusCode: 200, respondWith: 'firstItem', headers: [] } },
    ],
    connections: [
      { from: 'hook', fromOutput: 0, to: 'set', toInput: 0 },
      { from: 'set', fromOutput: 0, to: 'reply', toInput: 0 },
    ],
  },
  {
    key: 'ex3',
    name: 'Ví dụ 3: Gọi API lấy danh sách người dùng',
    nodes: [
      { id: 'start', type: 'trigger.manual', name: 'Bắt đầu', position: { x: 100, y: 240 }, params: {} },
      { id: 'http', type: 'http.request', name: 'Lấy người dùng', position: { x: 360, y: 240 }, params: {
        method: 'GET', url: 'https://jsonplaceholder.typicode.com/users', query: [], headers: [], bodyType: 'none', responseFormat: 'auto', splitArray: true } },
      { id: 'set', type: 'set', name: 'Chọn trường', position: { x: 620, y: 240 }, params: {
        fields: [
          { name: 'ten', value: '{{ $json.name }}', type: 'string' },
          { name: 'email', value: '{{ $json.email }}', type: 'string' },
          { name: 'thanhPho', value: '{{ $json.address.city }}', type: 'string' },
        ], keepOnlySet: true } },
      { id: 'limit', type: 'limit', name: '5 người đầu', position: { x: 880, y: 240 }, params: { max: 5, keep: 'first' } },
    ],
    connections: [
      { from: 'start', fromOutput: 0, to: 'http', toInput: 0 },
      { from: 'http', fromOutput: 0, to: 'set', toInput: 0 },
      { from: 'set', fromOutput: 0, to: 'limit', toInput: 0 },
    ],
  },
];

const ERROR_EXAMPLE = {
  key: 'error-notify',
  name: 'Báo lỗi khi workflow hỏng',
  nodes: [
    { id: 'err', type: 'trigger.error', name: 'Khi workflow bị lỗi', position: { x: 100, y: 240 }, params: {} },
    { id: 'msg', type: 'set', name: 'Soạn tin báo lỗi', position: { x: 360, y: 240 }, params: {
      fields: [{ name: 'tinNhan', value: '⚠ Workflow "{{ $json.workflow.name }}" lỗi ở node "{{ $json.execution.lastNodeExecuted }}": {{ $json.execution.error.message }} (lần chạy #{{ $json.execution.id }})', type: 'string' }],
      keepOnlySet: false } },
    { id: 'log', type: 'code', name: 'Ghi nhật ký', position: { x: 620, y: 140 }, params: { mode: 'all', code: 'for (const it of items) console.log(it.json.tinNhan);\nreturn items;', timeout: 30 } },
    { id: 'tg', type: 'http.request', name: 'Gửi Telegram (điền TOKEN, CHAT_ID rồi bật)', position: { x: 620, y: 340 }, disabled: true, retryOnFail: true, maxTries: 3, waitBetweenTries: 2000, params: {
      method: 'POST', url: 'https://api.telegram.org/bot<TOKEN>/sendMessage', query: [], headers: [], bodyType: 'json',
      body: '{\n  "chat_id": "<CHAT_ID>",\n  "text": {{ JSON.stringify($json.tinNhan) }}\n}', responseFormat: 'auto', splitArray: true } },
  ],
  connections: [
    { from: 'err', fromOutput: 0, to: 'msg', toInput: 0 },
    { from: 'msg', fromOutput: 0, to: 'log', toInput: 0 },
    { from: 'msg', fromOutput: 0, to: 'tg', toInput: 0 },
  ],
};

const ODOO_EXAMPLE = {
  key: 'odoo-order',
  name: 'Lên đơn Odoo từ webhook',
  nodes: [
    { id: 'hook', type: 'trigger.webhook', name: 'Nhận đơn hàng', position: { x: 100, y: 240 }, params: {
      method: 'POST', path: 'odoo/don-hang', responseMode: 'lastNode',
      testData: JSON.stringify({
        maDonWeb: 'WEB-1001', ghiChu: 'Giao giờ hành chính',
        khach: { ten: 'Nguyễn Văn An', sdt: '0901234567', email: 'an@example.com', diaChi: '12 Lê Lợi, Q.1, TP.HCM' },
        sanPham: [{ ma: 'SP001', soLuong: 2, donGia: 150000 }, { ma: 'SP002', soLuong: 1, donGia: 320000, chietKhau: 5 }],
      }, null, 2) } },
    { id: 'body', type: 'code', name: 'Lấy nội dung đơn', position: { x: 360, y: 240 }, params: {
      mode: 'all', code: '// Webhook đặt dữ liệu gửi lên trong trường body\nreturn items.map((it) => it.json.body);', timeout: 30 } },
    { id: 'odoo', type: 'odoo', name: 'Tạo đơn Odoo', position: { x: 620, y: 240 }, retryOnFail: true, maxTries: 3, waitBetweenTries: 2000, params: {
      credential: '', operation: 'createSaleOrder' } },
    { id: 'out', type: 'set', name: 'Kết quả trả về', position: { x: 880, y: 240 }, params: {
      fields: [
        { name: 'ok', value: 'true', type: 'boolean' },
        { name: 'soDon', value: '{{ $json.name }}', type: 'string' },
        { name: 'idOdoo', value: '{{ $json.id }}', type: 'number' },
        { name: 'tongTien', value: '{{ $json.amount_total }}', type: 'number' },
        { name: 'trangThai', value: '{{ $json.state }}', type: 'string' },
        { name: 'donTrung', value: '{{ $json.duplicate }}', type: 'boolean' },
      ], keepOnlySet: true } },
  ],
  connections: [
    { from: 'hook', fromOutput: 0, to: 'body', toInput: 0 },
    { from: 'body', fromOutput: 0, to: 'odoo', toInput: 0 },
    { from: 'odoo', fromOutput: 0, to: 'out', toInput: 0 },
  ],
};

// Tạo các ví dụ chưa từng tạo (ghi nhớ trong meta.json để không tạo lại khi người dùng đã xóa)
function seedExamples(store) {
  const metaFile = path.join(store.dir, 'meta.json');
  let meta = null;
  try { meta = JSON.parse(fs.readFileSync(metaFile, 'utf8')); } catch { meta = null; }
  if (!meta) meta = { seeded: store.isNew ? [] : ['ex1', 'ex2', 'ex3'] };
  const done = new Set(meta.seeded);
  for (const ex of EXAMPLES) if (!done.has(ex.key)) { store.saveWorkflow({ ...ex, active: false }); done.add(ex.key); }
  let errId = null;
  if (!done.has(ERROR_EXAMPLE.key)) { errId = store.saveWorkflow({ ...ERROR_EXAMPLE, active: false }).id; done.add(ERROR_EXAMPLE.key); }
  if (!done.has(ODOO_EXAMPLE.key)) {
    store.saveWorkflow({ ...ODOO_EXAMPLE, active: false, settings: errId ? { errorWorkflow: errId } : {} });
    done.add(ODOO_EXAMPLE.key);
  }
  meta.seeded = [...done];
  fs.writeFileSync(metaFile, JSON.stringify(meta));
}

module.exports = { seedExamples, EXAMPLES, ODOO_EXAMPLE, ERROR_EXAMPLE };
