// Bộ máy chạy workflow
// workflow = { id, name, nodes: [{ id, type, name, params, disabled, continueOnFail }],
//              connections: [{ from, fromOutput, to, toInput }] }
const { BY_TYPE } = require('./nodes');
const { resolve } = require('./expression');

const MAX_STEPS = 5000;
const MAX_STORED_ITEMS = 100; // số item tối đa lưu lại mỗi đầu ra để xem trong lịch sử

function findStartNode(wf, startNodeId, preferType) {
  if (startNodeId) {
    const n = wf.nodes.find((x) => x.id === startNodeId);
    if (!n) throw new Error('Không tìm thấy node bắt đầu');
    return n;
  }
  const triggers = wf.nodes.filter((n) => BY_TYPE.get(n.type)?.trigger && !n.disabled);
  return triggers.find((n) => n.type === preferType) || triggers.find((n) => n.type === 'trigger.manual') || triggers[0] || null;
}

const trim = (items) => (items.length > MAX_STORED_ITEMS ? items.slice(0, MAX_STORED_ITEMS) : items);

/**
 * Chạy workflow.
 * @param {object} wf workflow
 * @param {object} opt { startNodeId, triggerItems, mode, respond(status, body, headers), executionId }
 * @returns bản ghi lần chạy
 */
async function runWorkflow(wf, opt = {}) {
  const exec = {
    id: opt.executionId, workflowId: wf.id, workflowName: wf.name, mode: opt.mode || 'manual',
    status: 'running', startedAt: new Date().toISOString(), finishedAt: null, error: null,
    lastNodeId: null, nodes: {}, logs: [],
  };
  const nodes = new Map(wf.nodes.map((n) => [n.id, n]));
  const conns = wf.connections || [];
  const nodeData = {}; // $node["Tên"] trong biểu thức
  const workflowInfo = { id: wf.id, name: wf.name, active: !!wf.active };
  const executionInfo = { id: exec.id, mode: exec.mode };
  let lastOutput = [];
  let responded = false;
  const respond = (status, body, headers) => {
    if (responded) return;
    responded = true;
    opt.respond?.(status, body, headers);
  };

  const start = findStartNode(wf, opt.startNodeId, opt.preferTrigger);
  try {
    if (!start) throw new Error('Workflow chưa có node kích hoạt (Chạy thủ công / Webhook / Lịch chạy)');
    const queue = [{ nodeId: start.id, inputIndex: 0, items: [] }];
    const waiting = new Map(); // node nhiều đầu vào đang chờ đủ dữ liệu
    let steps = 0;

    while (queue.length || waiting.size) {
      if (++steps > MAX_STEPS) throw new Error(`Vượt quá ${MAX_STEPS} bước chạy, có thể workflow bị lặp vô hạn`);
      let inputs;
      let node;
      if (queue.length) {
        const job = queue.shift();
        node = nodes.get(job.nodeId);
        if (!node) continue;
        const def = BY_TYPE.get(node.type);
        const nIn = def?.inputs ?? 1;
        if (nIn > 1 && !node.disabled) {
          const buf = waiting.get(node.id) || Array(nIn).fill(null);
          buf[job.inputIndex] = (buf[job.inputIndex] || []).concat(job.items);
          if (buf.some((x) => x === null)) { waiting.set(node.id, buf); continue; }
          waiting.delete(node.id);
          inputs = buf;
        } else inputs = [job.items];
      } else {
        // Không còn việc nào khác: node gộp chạy với phần dữ liệu đã có
        const [id, buf] = waiting.entries().next().value;
        waiting.delete(id);
        node = nodes.get(id);
        inputs = buf.map((x) => x || []);
      }

      const def = BY_TYPE.get(node.type);
      const rec = exec.nodes[node.id] || (exec.nodes[node.id] = { name: node.name, type: node.type, runs: 0 });
      rec.runs += 1;
      rec.startedAt = new Date().toISOString();
      rec.input = inputs.map(trim);
      const t0 = Date.now();
      let outputs;
      try {
        if (!def) throw new Error(`Không hỗ trợ loại node "${node.type}"`);
        if (node.disabled) outputs = [inputs.flat()];
        else {
          const items = inputs[0] || [];
          const params = node.params || {};
          const pdef = new Map(def.params.map((p) => [p.name, p]));
          const rawParam = (name) => (params[name] !== undefined ? params[name] : pdef.get(name)?.default);
          const ctx = {
            items, inputs, node, nodeData, workflowInfo, executionInfo,
            triggerItems: node.id === start.id ? opt.triggerItems : undefined,
            rawParam,
            param(name, i = 0) {
              const raw = rawParam(name);
              if (pdef.get(name)?.noExpression) return raw;
              const it = items[i] || { json: {} };
              return resolve(raw, {
                $json: it.json, $item: it, $index: i, $input: items, $items: items.map((x) => x.json),
                $node: nodeData, $now: new Date(), $today: new Date(new Date().setHours(0, 0, 0, 0)),
                $workflow: workflowInfo, $execution: executionInfo,
              });
            },
            log: (...a) => exec.logs.push({ node: node.name, ts: new Date().toISOString(),
              text: a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ') }),
            respond,
          };
          outputs = await def.execute(ctx);
          if (!Array.isArray(outputs)) throw new Error('Node trả về dữ liệu không hợp lệ');
          outputs = outputs.map((o) => (o || []).map((x) => ({ json: x?.json ?? {} })));
        }
        rec.status = 'success';
      } catch (e) {
        rec.status = 'error';
        rec.error = e.message;
        if (!node.continueOnFail) {
          rec.ms = Date.now() - t0;
          rec.output = [];
          exec.lastNodeId = node.id;
          throw Object.assign(new Error(`${node.name}: ${e.message}`), { nodeId: node.id });
        }
        outputs = [[{ json: { error: e.message } }]];
      }
      rec.ms = Date.now() - t0;
      rec.output = outputs.map(trim);
      exec.lastNodeId = node.id;
      lastOutput = outputs[0] || [];
      const all = outputs.flat();
      nodeData[node.name] = { json: all[0]?.json ?? {}, items: all.map((x) => x.json), outputs: outputs.map((o) => o.map((x) => x.json)) };

      // Chuyển dữ liệu sang các node phía sau (đầu ra rỗng thì dừng nhánh đó)
      outputs.forEach((items, outIdx) => {
        if (!items.length) return;
        for (const c of conns) {
          if (c.from === node.id && (c.fromOutput || 0) === outIdx && nodes.has(c.to)) {
            queue.push({ nodeId: c.to, inputIndex: c.toInput || 0, items: structuredClone(items) });
          }
        }
      });
    }
    exec.status = 'success';
  } catch (e) {
    exec.status = 'error';
    exec.error = e.message;
    if (e.nodeId) exec.errorNodeId = e.nodeId;
  }
  exec.finishedAt = new Date().toISOString();
  exec.durationMs = Date.parse(exec.finishedAt) - Date.parse(exec.startedAt);
  exec.lastOutput = trim(lastOutput).map((x) => x.json);
  exec.responded = responded;
  return exec;
}

module.exports = { runWorkflow, findStartNode };
