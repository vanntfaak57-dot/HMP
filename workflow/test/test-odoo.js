// Kiểm thử: node Odoo (với máy chủ Odoo giả lập), thông tin đăng nhập, thử lại, workflow báo lỗi, nhập từ n8n
const { spawn } = require('child_process');
const http = require('http');
const fs = require('fs'); const os = require('os'); const path = require('path');
const assert = require('assert');
const { createMockOdoo } = require('./mock-odoo');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-odoo-'));
const PORT = 5697; const B = `http://127.0.0.1:${PORT}`;
const ODOO_PORT = 5698; const ODOO = `http://127.0.0.1:${ODOO_PORT}`;
const FLAKY_PORT = 5696;
const mock = createMockOdoo();
let flakyHits = 0;
const flaky = http.createServer((req, res) => {
  flakyHits++;
  if (flakyHits < 3) { res.writeHead(503); res.end('bận'); return; }
  res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ lan: flakyHits }));
});

let srv; let log = '';
async function api(url, opts = {}) {
  const o = { method: 'GET', ...opts, headers: { 'X-Workflow-UI': '1', ...(opts.headers || {}) } };
  if (o.body !== undefined && typeof o.body !== 'string') { o.headers['content-type'] = 'application/json'; o.body = JSON.stringify(o.body); }
  const r = await fetch(B + url, o);
  const t = await r.text(); let d; try { d = JSON.parse(t); } catch { d = t; }
  return { status: r.status, d };
}
const ok = async (url, opts) => { const r = await api(url, opts); if (r.status !== 200) throw new Error(`${url}: ${r.status} ${JSON.stringify(r.d)}`); return r.d; };
const step = (s) => console.log('✔', s);
const N = (id, type, params = {}, extra = {}) => ({ id, type, name: extra.name || id, position: { x: 0, y: 0 }, params, ...extra });
const C = (from, to, fromOutput = 0, toInput = 0) => ({ from, to, fromOutput, toInput });
const run = (wf) => ok('/api/workflows/new/run', { method: 'POST', body: { workflow: wf } });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  await new Promise((r) => mock.server.listen(ODOO_PORT, '127.0.0.1', r));
  await new Promise((r) => flaky.listen(FLAKY_PORT, '127.0.0.1', r));
  srv = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], { env: { ...process.env, PORT, WF_DATA_DIR: dir }, stdio: 'pipe' });
  srv.stdout.on('data', (d) => { log += d; }); srv.stderr.on('data', (d) => { log += d; });
  for (let i = 0; i < 50; i++) { try { if ((await fetch(`${B}/healthz`)).ok) break; } catch { /* chưa sẵn sàng */ } await sleep(200); }
  try {
    // ---- ví dụ có sẵn ----
    const list = await ok('/api/workflows');
    const odooWf = list.find((w) => w.name === 'Lên đơn Odoo từ webhook');
    const errWf = list.find((w) => w.name === 'Báo lỗi khi workflow hỏng');
    assert.ok(odooWf && errWf, 'thiếu workflow mẫu Odoo / báo lỗi');
    const odooFull = await ok(`/api/workflows/${odooWf.id}`);
    assert.equal(odooFull.settings.errorWorkflow, errWf.id);
    step('Có sẵn workflow mẫu "Lên đơn Odoo" gắn với workflow báo lỗi');

    // ---- thông tin đăng nhập ----
    const types = await ok('/api/credential-types');
    assert.ok(types.find((t) => t.type === 'odoo'));
    const bad = await ok('/api/credentials/new/test', { method: 'POST', body: { type: 'odoo', fields: { url: ODOO, db: 'demo', username: 'admin@demo.vn', apiKey: 'SAI' } } });
    assert.equal(bad.ok, false);
    assert.match(bad.message, /Đăng nhập Odoo thất bại/);
    const cred = await ok('/api/credentials', { method: 'POST', body: { name: 'Odoo công ty', type: 'odoo', fields: { url: `${ODOO}/odoo`, db: 'demo', username: 'admin@demo.vn', apiKey: 'KEY123' } } });
    assert.deepEqual(cred.fields.apiKey, { set: true });
    assert.equal(cred.fields.db, 'demo');
    const good = await ok(`/api/credentials/${cred.id}/test`, { method: 'POST', body: { type: 'odoo', fields: { apiKey: '' } } });
    assert.equal(good.ok, true, good.message);
    assert.match(good.message, /Odoo 17\.0/);
    const raw = fs.readFileSync(path.join(dir, 'credentials.json'), 'utf8');
    assert.ok(!raw.includes('KEY123') && !raw.includes('admin@demo.vn'), 'thông tin đăng nhập phải được mã hóa');
    await ok(`/api/credentials/${cred.id}`, { method: 'PUT', body: { name: 'Odoo công ty', type: 'odoo', fields: { url: ODOO, db: 'demo', username: 'admin@demo.vn', apiKey: '' } } });
    assert.equal((await ok(`/api/credentials/${cred.id}/test`, { method: 'POST', body: {} })).ok, true);
    assert.ok(!JSON.stringify(await ok('/api/credentials')).includes('KEY123'));
    step('Lưu thông tin đăng nhập mã hóa, không trả API key ra giao diện, kiểm tra kết nối Odoo');

    // ---- tạo đơn bán hàng bằng workflow mẫu ----
    odooFull.nodes.find((n) => n.type === 'odoo').params.credential = cred.id;
    await ok(`/api/workflows/${odooWf.id}`, { method: 'PUT', body: odooFull });
    let ex = await ok(`/api/workflows/${odooWf.id}/run`, { method: 'POST', body: {} });
    assert.equal(ex.status, 'success', ex.error);
    const r1 = ex.lastOutput[0];
    assert.match(r1.soDon, /^S\d+/);
    assert.equal(r1.tongTien, 664400); // (2×150.000 + 320.000×95%) + 10% thuế
    assert.equal(r1.donTrung, false);
    const so = mock.data['sale.order'][0];
    assert.equal(so.client_order_ref, 'WEB-1001');
    assert.equal(so.note, 'Giao giờ hành chính');
    assert.deepEqual(so.order_line.map(([, , l]) => [l.product_id, l.product_uom_qty, l.price_unit, l.discount]), [[11, 2, 150000, undefined], [12, 1, 320000, 5]]);
    const p = mock.data['res.partner'].find((x) => x.id === so.partner_id);
    assert.deepEqual([p.name, p.phone, p.email, p.street], ['Nguyễn Văn An', '0901234567', 'an@example.com', '12 Lê Lợi, Q.1, TP.HCM']);
    assert.equal(ex.nodes.odoo.output[0][0].json.partnerCreated, true);
    step('Tạo đơn Odoo: tạo khách mới theo SĐT, tìm sản phẩm theo mã, đơn giá, chiết khấu, mã đơn web');

    ex = await ok(`/api/workflows/${odooWf.id}/run`, { method: 'POST', body: {} });
    assert.equal(ex.lastOutput[0].donTrung, true);
    assert.equal(ex.lastOutput[0].idOdoo, so.id);
    assert.equal(mock.data['sale.order'].length, 1);
    assert.equal(mock.data['res.partner'].length, 2);
    step('Không tạo trùng đơn khi webhook gửi lại cùng mã đơn web; không tạo trùng khách');

    // khách có sẵn, xác nhận đơn, sản phẩm thiếu
    const orderWf = (extraParams, json) => ({ name: 't', nodes: [
      N('m', 'trigger.manual'),
      N('d', 'code', { code: `return [${JSON.stringify(json)}]` }),
      N('o', 'odoo', { credential: cred.id, operation: 'createSaleOrder', ...extraParams }),
    ], connections: [C('m', 'd'), C('d', 'o')] });
    ex = await run(orderWf({ confirm: true }, { maDonWeb: 'WEB-2', khach: { sdt: '+84 909 000 111' }, sanPham: [{ ma: 'SP001', soLuong: 3 }] }));
    assert.equal(ex.status, 'success', ex.error);
    assert.equal(ex.lastOutput[0].state, 'sale');
    assert.equal(ex.lastOutput[0].partner_id, 1);
    assert.equal(ex.lastOutput[0].partnerCreated, false);
    assert.equal(ex.lastOutput[0].amount_untaxed, 300000); // không có đơn giá → dùng giá Odoo
    ex = await run(orderWf({}, { maDonWeb: 'WEB-3', khach: { sdt: '0909000111' }, sanPham: [{ ma: 'XXX', soLuong: 1 }] }));
    assert.equal(ex.status, 'error');
    assert.match(ex.error, /Không tìm thấy sản phẩm có default_code = "XXX"/);
    ex = await run(orderWf({ missingProduct: 'skip' }, { maDonWeb: 'WEB-4', khach: { sdt: '0909000111' }, sanPham: [{ ma: 'XXX', soLuong: 1 }, { ma: 'SP002', soLuong: 1 }] }));
    assert.equal(ex.lastOutput[0].skippedLines.length, 1);
    ex = await run(orderWf({ missingProduct: 'create', productMatchBy: 'barcode' }, { maDonWeb: 'WEB-5', khach: { sdt: '0909000111' }, sanPham: [{ ma: '8930099', ten: 'Mũ', soLuong: 2, donGia: 50000 }] }));
    assert.deepEqual(ex.lastOutput[0].productsCreated, ['8930099']);
    assert.ok(mock.data['product.product'].find((x) => x.barcode === '8930099' && x.name === 'Mũ' && x.list_price === 50000));
    ex = await run(orderWf({ createPartner: false }, { khach: { sdt: '0123' }, sanPham: [{ ma: 'SP001' }] }));
    assert.match(ex.error, /Không tìm thấy khách hàng/);
    step('Khách có sẵn, xác nhận đơn, xử lý sản phẩm không có (báo lỗi / bỏ qua / tạo mới)');

    // ---- thao tác chung ----
    const gen = (params, input = {}) => run({ name: 't', nodes: [
      N('m', 'trigger.manual'), N('d', 'code', { code: `return [${JSON.stringify(input)}]` }), N('o', 'odoo', { credential: cred.id, ...params })],
    connections: [C('m', 'd'), C('d', 'o')] });
    ex = await gen({ operation: 'search', model: 'res.partner', domain: '[["phone", "ilike", "{{ $json.sdt }}"]]', fieldsList: 'name,phone' }, { sdt: '0909' });
    assert.deepEqual(ex.lastOutput, [{ id: 1, name: 'Công ty Có Sẵn', phone: '0909000111' }]);
    ex = await gen({ operation: 'create', model: 'custom', customModel: 'res.partner', values: [{ name: 'name', value: '{{ $json.ten }}' }, { name: 'email', value: '' }], valuesJson: '{"ref": "KH-{{ $json.ma }}"}' }, { ten: 'Bình', ma: 7 });
    const newId = ex.lastOutput[0].id;
    assert.ok(mock.data['res.partner'].find((x) => x.id === newId && x.ref === 'KH-7' && !('email' in x)));
    ex = await gen({ operation: 'update', model: 'res.partner', recordId: '{{ $json.id }}', values: [{ name: 'phone', value: '0988', type: 'string' }] }, { id: newId });
    ex = await gen({ operation: 'get', model: 'res.partner', recordId: String(newId), fieldsList: 'phone' });
    assert.deepEqual(ex.lastOutput, [{ id: newId, phone: '0988' }]);
    ex = await gen({ operation: 'findOrCreate', model: 'res.partner', domain: '[["ref", "=", "KH-7"]]', values: [{ name: 'name', value: 'x' }] });
    assert.equal(ex.lastOutput[0].created, false);
    ex = await gen({ operation: 'delete', model: 'res.partner', recordId: String(newId) });
    assert.ok(!mock.data['res.partner'].find((x) => x.id === newId));
    ex = await gen({ operation: 'create', model: 'res.partner', values: [{ name: 'x_bad', value: '1' }] });
    assert.match(ex.error, /Odoo báo lỗi: Invalid field 'x_bad'/);
    ex = await gen({ operation: 'confirmSaleOrder', recordId: String(so.id) });
    assert.equal(ex.lastOutput[0].state, 'sale');
    step('Odoo: tìm, tạo, sửa, đọc, tìm-hoặc-tạo, xóa, xác nhận đơn, báo lỗi của Odoo');

    ex = await gen({ operation: 'createSaleOrder' }, {});
    ex = await run({ name: 't', nodes: [N('m', 'trigger.manual'), N('o', 'odoo', { operation: 'search', model: 'res.partner' })], connections: [C('m', 'o')] });
    assert.match(ex.error, /Chưa chọn "Tài khoản Odoo"/);
    step('Báo rõ khi chưa chọn tài khoản Odoo');

    // ---- thử lại khi lỗi ----
    ex = await run({ name: 't', nodes: [N('m', 'trigger.manual'),
      N('h', 'http.request', { url: `http://127.0.0.1:${FLAKY_PORT}/` }, { retryOnFail: true, maxTries: 3, waitBetweenTries: 100 })], connections: [C('m', 'h')] });
    assert.equal(ex.status, 'success', ex.error);
    assert.deepEqual(ex.lastOutput, [{ lan: 3 }]);
    assert.equal(ex.logs.length, 2);
    flakyHits = 0;
    ex = await run({ name: 't', nodes: [N('m', 'trigger.manual'),
      N('h', 'http.request', { url: `http://127.0.0.1:${FLAKY_PORT}/` }, { retryOnFail: true, maxTries: 2, waitBetweenTries: 0 })], connections: [C('m', 'h')] });
    assert.equal(ex.status, 'error');
    step('Thử lại khi lỗi (thành công ở lần 3; hết số lần thì báo lỗi)');

    // ---- workflow báo lỗi ----
    odooFull.active = true;
    odooFull.nodes.find((n) => n.type === 'odoo').params.credential = '';
    await ok(`/api/workflows/${odooWf.id}`, { method: 'PUT', body: odooFull });
    let r = await fetch(`${B}/webhook/odoo/don-hang`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ maDonWeb: 'W9', khach: { sdt: '1' }, sanPham: [] }) });
    assert.equal(r.status, 500);
    let errRun = null;
    for (let i = 0; i < 40 && !errRun; i++) {
      await sleep(100);
      errRun = (await ok(`/api/executions?workflowId=${errWf.id}`)).find((x) => x.status !== 'running');
    }
    assert.ok(errRun, 'workflow báo lỗi không chạy');
    assert.equal(errRun.mode, 'error');
    const errDetail = await ok(`/api/executions/${errRun.id}`);
    assert.match(errDetail.nodes.msg.output[0][0].json.tinNhan, /Lên đơn Odoo từ webhook" lỗi ở node "Tạo đơn Odoo": Tạo đơn Odoo: Chưa chọn/);
    assert.match(errDetail.logs[0].text, /⚠ Workflow/);
    // chạy thủ công bị lỗi thì không gọi workflow báo lỗi
    const before = (await ok(`/api/executions?workflowId=${errWf.id}`)).length;
    await ok(`/api/workflows/${odooWf.id}/run`, { method: 'POST', body: {} });
    await sleep(300);
    assert.equal((await ok(`/api/executions?workflowId=${errWf.id}`)).length, before);
    step('Webhook lỗi → tự chạy workflow báo lỗi (có tên workflow, node lỗi, nội dung lỗi)');

    // ---- xóa thông tin đăng nhập đang dùng ----
    const used = await ok('/api/workflows', { method: 'POST', body: { name: 'Dùng cred', nodes: [N('o', 'odoo', { credential: cred.id })], connections: [] } });
    const del = await api(`/api/credentials/${cred.id}`, { method: 'DELETE' });
    assert.equal(del.status, 409);
    assert.match(del.d.error, /Dùng cred/);
    await ok(`/api/workflows/${used.id}`, { method: 'DELETE' });

    // ---- xác thực HTTP Request ----
    const echo = await ok('/api/workflows', { method: 'POST', body: { name: 'Echo', active: true, nodes: [
      N('h', 'trigger.webhook', { method: 'GET', path: 'echo' }),
      N('s', 'set', { fields: [{ name: 'auth', value: '{{ $json.headers.authorization }}' }, { name: 'key', value: '{{ $json.headers["x-api-key"] }}' }], keepOnlySet: true })],
    connections: [C('h', 's')] } });
    const bearer = await ok('/api/credentials', { method: 'POST', body: { name: 'Token', type: 'httpBearer', fields: { token: 'abc' } } });
    const hdr = await ok('/api/credentials', { method: 'POST', body: { name: 'Key', type: 'httpHeader', fields: { name: 'X-API-Key', value: 'k1' } } });
    ex = await run({ name: 't', nodes: [N('m', 'trigger.manual'), N('a', 'http.request', { url: `${B}/webhook/echo`, authentication: bearer.id }), N('b', 'http.request', { url: `${B}/webhook/echo`, authentication: hdr.id })],
      connections: [C('m', 'a'), C('m', 'b')] });
    assert.equal(ex.nodes.a.output[0][0].json.auth, 'Bearer abc');
    assert.equal(ex.nodes.b.output[0][0].json.key, 'k1');
    await ok(`/api/workflows/${echo.id}`, { method: 'DELETE' });
    step('HTTP Request dùng thông tin đăng nhập (Bearer, header riêng); chặn xóa thông tin đang dùng');

    // ---- nhập workflow từ n8n ----
    const n8n = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'n8n-sample.json'), 'utf8'));
    const conv = await ok('/api/import/n8n', { method: 'POST', body: n8n });
    const byName = Object.fromEntries(conv.workflow.nodes.map((n) => [n.name, n]));
    assert.equal(byName['Webhook'].type, 'trigger.webhook');
    assert.equal(byName['Webhook'].params.path, 'don-moi');
    assert.equal(byName['Webhook'].params.responseMode, 'respondNode');
    assert.equal(byName['Mỗi ngày'].params.cron, '30 8 */1 * *');
    assert.equal(byName['Gọi API'].params.bodyType, 'json');
    assert.equal(byName['Gọi API'].params.url, 'https://api.example.com/{{ $json.id }}');
    assert.deepEqual(byName['Gọi API'].params.headers, [{ name: 'X-Tenant', value: 'abc' }]);
    assert.equal(byName['Odoo'].type, 'odoo');
    assert.equal(byName['Odoo'].params.operation, 'search');
    assert.equal(byName['Odoo'].params.domain, '[["name", "like", {{ JSON.stringify($json.ten) }}]]');
    assert.equal(byName['Telegram'].type, 'noop');
    assert.equal(byName['Telegram'].disabled, true);
    assert.equal(byName['Phân loại'].type, 'switch');
    assert.equal(byName['Code'].retryOnFail, true);
    assert.ok(conv.warnings.some((w) => /Telegram/.test(w)));
    assert.ok(conv.warnings.some((w) => /Luxon/.test(w)));
    assert.ok(!conv.workflow.nodes.some((n) => n.name === 'Ghi chú'));
    const sw = conv.workflow.nodes.find((n) => n.name === 'Phân loại').id;
    assert.deepEqual(conv.workflow.connections.filter((c) => c.from === sw).map((c) => c.fromOutput).sort(), [0, 1, 4]);
    step('Chuyển workflow n8n: webhook, lịch, HTTP, Odoo, Switch, node chưa hỗ trợ, cảnh báo');

    // chạy thử workflow n8n đã chuyển (manual → code → if → set dùng $('...'))
    const runnable = await ok('/api/import/n8n', { method: 'POST', body: JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'n8n-runnable.json'), 'utf8')) });
    assert.deepEqual(runnable.warnings, []);
    ex = await run(runnable.workflow);
    assert.equal(ex.status, 'success', ex.error);
    assert.deepEqual(ex.lastOutput, [{ ten: 'B', tong: 30, nguon: 'A', soItem: 2, kieu: 'lớn' }]);
    step('Workflow n8n chạy được: $input.all(), $(\'Tên node\').first().json, $input.item, IF v2, Set v3');

    console.log('\nTẤT CẢ KIỂM THỬ ODOO / N8N ĐỀU ĐẠT');
  } catch (e) {
    console.error('\n✘ LỖI:', e);
    console.error(log);
    process.exitCode = 1;
  } finally {
    srv?.kill(); mock.server.close(); flaky.close();
    setTimeout(() => fs.rmSync(dir, { recursive: true, force: true }), 300);
  }
})();
