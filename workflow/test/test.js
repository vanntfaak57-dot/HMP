// Kiểm thử đầu-cuối: khởi động máy chủ với thư mục dữ liệu tạm rồi gọi API / webhook
const { spawn } = require('child_process');
const fs = require('fs'); const os = require('os'); const path = require('path');
const assert = require('assert');
const { parseCron, cronMatches } = require('../src/scheduler');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-'));
const PORT = 5699; const B = `http://127.0.0.1:${PORT}`;
const srv = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], { env: { ...process.env, PORT, WF_DATA_DIR: dir }, stdio: 'pipe' });
let log = ''; srv.stdout.on('data', (d) => { log += d; }); srv.stderr.on('data', (d) => { log += d; });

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

(async () => {
  for (let i = 0; i < 50; i++) { try { if ((await fetch(`${B}/healthz`)).ok) break; } catch { /* chưa sẵn sàng */ } await new Promise((r) => setTimeout(r, 200)); }
  try {
    // ---- cron ----
    const c = parseCron('*/15 8-17 * * 1-5');
    assert.ok(cronMatches(c, new Date(2026, 11, 3, 8, 30))); // thứ 5
    assert.ok(!cronMatches(c, new Date(2026, 11, 6, 8, 30))); // chủ nhật
    assert.ok(!cronMatches(c, new Date(2026, 11, 3, 8, 31)));
    assert.throws(() => parseCron('61 * * * *'));
    step('Biểu thức cron');

    // ---- bảo vệ API ----
    assert.equal((await fetch(`${B}/api/workflows`)).status, 403);
    const evil = await new Promise((res, rej) => require('http').get({ host: '127.0.0.1', port: PORT, path: '/api/workflows', headers: { host: 'evil.example', 'x-workflow-ui': '1' } }, (r) => { r.resume(); res(r.statusCode); }).on('error', rej));
    assert.equal(evil, 403);
    step('API chặn yêu cầu thiếu header riêng và tên máy lạ');

    // ---- workflow mẫu ----
    const list = await ok('/api/workflows');
    assert.equal(list.length, 5);
    const ex1 = await ok(`/api/workflows/${list[0].id}/run`, { method: 'POST', body: {} });
    assert.equal(ex1.status, 'success', ex1.error);
    assert.deepEqual(ex1.lastOutput.map((x) => x.maDon), ['DH003', 'DH001', 'DH002', 'DH004']);
    assert.deepEqual(ex1.lastOutput.map((x) => x.nhan), ['Đơn lớn', 'Đơn lớn', 'Đơn thường', 'Đơn thường']);
    step('Ví dụ phân loại đơn hàng: Code → IF → Set → Merge → Sort');

    // ---- biểu thức, Set, $node ----
    let ex = await run({ name: 't', nodes: [
      N('m', 'trigger.manual', {}, { name: 'Đầu' }),
      N('code', 'code', { code: 'return [{a: 2, b: 3, ds: [1,2,3]}, {a: 10, b: 1, ds: []}]' }, { name: 'Dữ liệu' }),
      N('set', 'set', { fields: [
        { name: 'tong', value: '{{ $json.a + $json.b }}', type: 'number' },
        { name: 'chu', value: 'A={{ $json.a }} và ds={{ $json.ds }}', type: 'string' },
        { name: 'khach.ten', value: 'An', type: 'string' },
        { name: 'dau', value: '{{ $node["Dữ liệu"].json.a }}', type: 'auto' },
        { name: 'co', value: 'true', type: 'boolean' },
      ], keepOnlySet: true }),
    ], connections: [C('m', 'code'), C('code', 'set')] });
    assert.equal(ex.status, 'success', ex.error);
    assert.deepEqual(ex.lastOutput[0], { tong: 5, chu: 'A=2 và ds=[1,2,3]', khach: { ten: 'An' }, dau: 2, co: true });
    assert.equal(ex.lastOutput[1].tong, 11);
    step('Biểu thức {{ }}, gán trường lồng nhau, $node["..."]');

    // ---- IF / Switch / Filter / Split / Limit / Merge byField ----
    ex = await run({ name: 't', nodes: [
      N('m', 'trigger.manual'),
      N('code', 'code', { code: 'return [{ ds: [{id:1, loai:"A"}, {id:2, loai:"B"}, {id:3, loai:"C"}, {id:4, loai:"A"}] }]' }),
      N('split', 'splitOut', { field: 'ds' }),
      N('sw', 'switch', { value: '{{ $json.loai }}', rule0: 'A', rule1: 'B' }),
      N('flt', 'filter', { conditions: [{ left: '{{ $json.id }}', op: 'gte', right: '2' }], combinator: 'and' }),
      N('lim', 'limit', { max: 1, keep: 'last' }),
    ], connections: [C('m', 'code'), C('code', 'split'), C('split', 'sw'), C('sw', 'flt', 0), C('flt', 'lim')] });
    assert.equal(ex.status, 'success', ex.error);
    assert.deepEqual(ex.nodes.sw.output.map((o) => o.length), [2, 1, 0, 0, 1]);
    assert.deepEqual(ex.nodes.flt.output[0].map((x) => x.json.id), [4]);
    assert.deepEqual(ex.lastOutput, [{ id: 4, loai: 'A' }]);
    step('Tách mảng, Switch, Filter, Limit');

    ex = await run({ name: 't', nodes: [
      N('m', 'trigger.manual'),
      N('a', 'code', { code: 'return [{id:1, ten:"An"}, {id:2, ten:"Bình"}]' }),
      N('b', 'code', { code: 'return [{id:2, tuoi:30}, {id:1, tuoi:25}]' }),
      N('mg', 'merge', { mode: 'byField', field1: 'id', field2: 'id' }),
    ], connections: [C('m', 'a'), C('m', 'b'), C('a', 'mg', 0, 0), C('b', 'mg', 0, 1)] });
    assert.deepEqual(ex.lastOutput, [{ id: 1, ten: 'An', tuoi: 25 }, { id: 2, ten: 'Bình', tuoi: 30 }]);
    step('Merge chờ đủ hai nhánh và ghép theo trường khóa');

    // ---- IF chỉ có một nhánh có dữ liệu thì Merge vẫn chạy ----
    ex = await run({ name: 't', nodes: [
      N('m', 'trigger.manual'),
      N('a', 'code', { code: 'return [{v: 1}]' }),
      N('if', 'if', { conditions: [{ left: '{{ $json.v }}', op: 'equals', right: '1' }] }),
      N('mg', 'merge', { mode: 'append' }),
    ], connections: [C('m', 'a'), C('a', 'if'), C('if', 'mg', 0, 0), C('if', 'mg', 1, 1)] });
    assert.equal(ex.status, 'success');
    assert.deepEqual(ex.lastOutput, [{ v: 1 }]);
    step('Merge vẫn chạy khi một nhánh không có dữ liệu');

    // ---- lỗi, tiếp tục khi lỗi, node tắt, console.log ----
    ex = await run({ name: 't', nodes: [
      N('m', 'trigger.manual'),
      N('bad', 'code', { code: 'console.log("xin chào", {a:1}); throw new Error("hỏng rồi")' }, { name: 'Lỗi' }),
    ], connections: [C('m', 'bad')] });
    assert.equal(ex.status, 'error');
    assert.match(ex.error, /Lỗi: hỏng rồi/);
    assert.equal(ex.errorNodeId, 'bad');
    assert.equal(ex.logs[0].text, 'xin chào {"a":1}');
    ex = await run({ name: 't', nodes: [
      N('m', 'trigger.manual'),
      N('bad', 'code', { code: 'throw new Error("x")' }, { continueOnFail: true }),
      N('off', 'set', { fields: [{ name: 'z', value: '1' }] }, { disabled: true }),
    ], connections: [C('m', 'bad'), C('bad', 'off')] });
    assert.equal(ex.status, 'success');
    assert.deepEqual(ex.lastOutput, [{ error: 'x' }]);
    ex = await run({ name: 't', nodes: [N('m', 'trigger.manual'), N('loop', 'code', { code: 'while(true){}', timeout: 1 })], connections: [C('m', 'loop')] });
    assert.equal(ex.status, 'error');
    step('Báo lỗi node, Tiếp tục khi lỗi, node tắt, console.log, chặn vòng lặp vô hạn');

    // ---- HTTP Request gọi chính webhook của máy chủ ----
    const hookWf = await ok('/api/workflows', { method: 'POST', body: { name: 'Hook', active: true, nodes: [
      N('h', 'trigger.webhook', { method: 'POST', path: 'tinh-tong', responseMode: 'lastNode' }),
      N('s', 'set', { fields: [{ name: 'tong', value: '{{ $json.body.a + $json.body.b }}', type: 'number' }, { name: 'q', value: '{{ $json.query.x }}' }], keepOnlySet: true }),
    ], connections: [C('h', 's')] } });
    let r = await fetch(`${B}/webhook/tinh-tong?x=9`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ a: 2, b: 40 }) });
    assert.deepEqual(await r.json(), { tong: 42, q: '9' });
    assert.equal((await fetch(`${B}/webhook/tinh-tong`)).status, 404);
    step('Webhook nhận POST và trả dữ liệu node cuối');

    ex = await run({ name: 't', nodes: [
      N('m', 'trigger.manual'),
      N('d', 'code', { code: 'return [{a:1,b:1},{a:5,b:5}]' }),
      N('http', 'http.request', { method: 'POST', url: `${B}/webhook/tinh-tong`, bodyType: 'json', body: '{ "a": {{ $json.a }}, "b": {{ $json.b }} }',
        headers: [{ name: 'x-test', value: 'ok' }], query: [{ name: 'x', value: '{{ $json.a }}' }] }),
    ], connections: [C('m', 'd'), C('d', 'http')] });
    assert.equal(ex.status, 'success', ex.error);
    assert.deepEqual(ex.lastOutput, [{ tong: 2, q: '1' }, { tong: 10, q: '5' }]);
    ex = await run({ name: 't', nodes: [N('m', 'trigger.manual'), N('http', 'http.request', { url: `${B}/webhook/khong-co`, method: 'GET' })], connections: [C('m', 'http')] });
    assert.equal(ex.status, 'error');
    assert.match(ex.error, /404/);
    step('HTTP Request: body JSON có biểu thức, query, header, báo lỗi mã 404');

    // trùng đường dẫn webhook giữa hai workflow đang bật
    const dupe = await api('/api/workflows', { method: 'POST', body: { name: 'Trùng', active: true, nodes: [N('h', 'trigger.webhook', { method: 'POST', path: 'tinh-tong' })], connections: [] } });
    assert.equal(dupe.status, 400);
    assert.match(dupe.d.error, /đang được workflow "Hook"/);
    step('Chặn hai workflow đang bật dùng chung webhook');

    // ---- Trả lời Webhook + chạy ngay ----
    const ex2 = list[1];
    await ok(`/api/workflows/${ex2.id}`, { method: 'PUT', body: { active: true } });
    r = await fetch(`${B}/webhook/chao-hoi`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ten: 'Lan' }) });
    assert.match((await r.json()).loiChao, /^Xin chào Lan!/);
    await ok('/api/workflows', { method: 'POST', body: { name: 'Ngay', active: true, nodes: [
      N('h', 'trigger.webhook', { method: 'ANY', path: 'ngay', responseMode: 'immediately' }), N('w', 'wait', { seconds: 0.2 })], connections: [C('h', 'w')] } });
    r = await fetch(`${B}/webhook/ngay`);
    assert.equal(r.status, 200);
    assert.match((await r.json()).message, /bắt đầu/);
    const wr = await ok('/api/workflows', { method: 'POST', body: { name: 'Respond tùy chỉnh', active: true, nodes: [
      N('h', 'trigger.webhook', { method: 'GET', path: 'tuy-chinh', responseMode: 'respondNode' }),
      N('r', 'respondWebhook', { statusCode: 201, respondWith: 'custom', body: '{"x": "{{ $json.query.q }}"}', headers: [{ name: 'x-wf', value: 'ok' }] })],
    connections: [C('h', 'r')] } });
    r = await fetch(`${B}/webhook/tuy-chinh?q=abc`);
    assert.equal(r.status, 201);
    assert.equal(r.headers.get('x-wf'), 'ok');
    assert.deepEqual(await r.json(), { x: 'abc' });
    step('Node "Trả lời Webhook", chế độ trả lời ngay');

    // tắt workflow thì webhook ngừng hoạt động
    await ok(`/api/workflows/${wr.id}`, { method: 'PUT', body: { active: false } });
    assert.equal((await fetch(`${B}/webhook/tuy-chinh`)).status, 404);
    step('Tắt workflow thì webhook ngừng nhận');

    // ---- Lịch chạy ----
    const sch = await ok('/api/workflows', { method: 'POST', body: { name: 'Lịch', active: true, nodes: [
      N('t', 'trigger.schedule', { mode: 'interval', every: 1, unit: 'seconds' }), N('n', 'noop')], connections: [C('t', 'n')] } });
    await new Promise((res) => setTimeout(res, 2600));
    await ok(`/api/workflows/${sch.id}`, { method: 'PUT', body: { active: false } });
    const runs = await ok(`/api/executions?workflowId=${sch.id}`);
    assert.ok(runs.length >= 2, `lịch chỉ chạy ${runs.length} lần`);
    assert.ok(runs.every((x) => x.mode === 'schedule' && x.status === 'success'));
    const bad = await api('/api/workflows', { method: 'POST', body: { name: 'cron sai', active: true, nodes: [N('t', 'trigger.schedule', { mode: 'cron', cron: '* * *' })], connections: [] } });
    assert.equal(bad.status, 400);
    step('Lịch chạy định kỳ, từ chối cron sai');

    // ---- lịch sử ----
    const all = await ok('/api/executions');
    assert.ok(all.length > 10);
    const one = await ok(`/api/executions/${all[0].id}`);
    assert.ok(one.nodes);
    await ok(`/api/workflows/${sch.id}`, { method: 'DELETE' });
    assert.equal((await api(`/api/workflows/${sch.id}`)).status, 404);
    step('Lịch sử chạy, xóa workflow');

    // ---- giao diện tĩnh ----
    r = await fetch(`${B}/`);
    assert.match(await r.text(), /<title>Workflow/);
    assert.equal((await fetch(`${B}/../server.js`)).status, 404);
    assert.equal((await fetch(`${B}/%2e%2e/server.js`)).status, 404);
    step('Phục vụ giao diện, chặn đọc file ngoài thư mục public');

    console.log('\nTẤT CẢ KIỂM THỬ ĐỀU ĐẠT');
  } catch (e) {
    console.error('\n✘ LỖI:', e);
    console.error(log);
    process.exitCode = 1;
  } finally {
    srv.kill();
    setTimeout(() => fs.rmSync(dir, { recursive: true, force: true }), 300);
  }
})();
