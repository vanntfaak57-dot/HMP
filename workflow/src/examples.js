// Các workflow mẫu tạo sẵn ở lần chạy đầu tiên
const EXAMPLES = [
  {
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

function seedExamples(store) {
  for (const ex of EXAMPLES) store.saveWorkflow({ ...ex, active: false });
}

module.exports = { seedExamples, EXAMPLES };
