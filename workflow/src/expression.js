// Biểu thức kiểu n8n: chuỗi chứa {{ ... }} được tính bằng JavaScript
//   {{ $json.ten }}            dữ liệu của item hiện tại
//   {{ $node["HTTP"].json.id }} dữ liệu item đầu tiên mà node "HTTP" trả ra
//   {{ $now }}                 thời điểm hiện tại (Date)
const vm = require('vm');

const ONE = /^\s*\{\{([\s\S]+?)\}\}\s*$/;
const MANY = /\{\{([\s\S]+?)\}\}/g;

function evalJs(code, scope) {
  try {
    return vm.runInNewContext(`(${code})`, { ...scope }, { timeout: 1000 });
  } catch (e) {
    throw new Error(`Lỗi biểu thức {{${code.trim()}}}: ${e.message}`);
  }
}

function evaluate(str, scope) {
  if (typeof str !== 'string' || !str.includes('{{')) return str;
  const one = str.match(ONE);
  // Chuỗi chỉ gồm đúng một biểu thức: giữ nguyên kiểu dữ liệu (số, đối tượng, mảng...)
  if (one && !one[1].includes('{{') && !one[1].includes('}}')) return evalJs(one[1], scope);
  return str.replace(MANY, (_, code) => {
    const v = evalJs(code, scope);
    if (v === undefined || v === null) return '';
    return typeof v === 'object' && Object.prototype.toString.call(v) !== '[object Date]' ? JSON.stringify(v) : String(v);
  });
}

// Tính sâu: chuỗi được tính, mảng / đối tượng được duyệt từng phần tử
function resolve(value, scope) {
  if (typeof value === 'string') return evaluate(value, scope);
  if (Array.isArray(value)) return value.map((v) => resolve(v, scope));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = resolve(v, scope);
    return out;
  }
  return value;
}

module.exports = { evaluate, resolve };
