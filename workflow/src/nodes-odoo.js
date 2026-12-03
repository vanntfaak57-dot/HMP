// Node Odoo: tạo đơn bán hàng trọn gói + các thao tác chung trên mọi model
const { OdooClient } = require('./odoo');

module.exports = ({ castValue, parseJsonParam, getPath }) => {
  const sel = (arr) => arr.map((x) => (Array.isArray(x) ? { value: x[0], label: x[1] } : { value: x, label: x }));
  const GENERIC = ['search', 'get', 'create', 'update', 'delete', 'findOrCreate', 'call'];
  const SO = 'createSaleOrder';

  // trường dạng danh sách (tên, giá trị, kiểu) → đối tượng giá trị Odoo
  function rowsToValues(rows) {
    const v = {};
    for (const f of rows || []) {
      if (!f.name) continue;
      const val = castValue(f.value, f.type);
      if (val === '' && (f.type || 'auto') === 'auto') continue; // bỏ trường trống (vd. khách không có email)
      v[f.name] = val;
    }
    return v;
  }
  const jsonParam = (v, label, fallback) => {
    const r = parseJsonParam(v, label);
    return r === undefined ? fallback : r;
  };
  const toList = (s) => String(s || '').split(',').map((x) => x.trim()).filter(Boolean);
  const m2oId = (v) => (Array.isArray(v) ? v[0] : v);

  async function findOne(odoo, model, field, value, extraFields) {
    if (field === 'id') {
      const r = await odoo.searchRead(model, [['id', '=', Number(value)]], { fields: ['id', 'display_name', ...(extraFields || [])], limit: 1 });
      return r[0] || null;
    }
    if (field === 'phone') {
      // So sánh số điện thoại theo chữ số, bỏ khoảng trắng / dấu chấm, coi +84 và 0 là như nhau
      const norm = (x) => String(x || '').replace(/\D/g, '').replace(/^84(?=\d{9}$)/, '0').slice(-9);
      const want = norm(value);
      if (want.length < 6) return null;
      const cands = await odoo.searchRead(model, [['phone', 'ilike', want.slice(-4)]], { fields: ['id', 'display_name', 'phone', ...(extraFields || [])], limit: 200 });
      return cands.find((c) => norm(c.phone) === want) || null;
    }
    const op = ['email', 'name'].includes(field) ? '=ilike' : '=';
    const r = await odoo.searchRead(model, [[field, op, value]], { fields: ['id', 'display_name', ...(extraFields || [])], limit: 1 });
    return r[0] || null;
  }

  async function createSaleOrder(ctx, odoo, i, cache) {
    const out = { partnerCreated: false, productsCreated: [], skippedLines: [] };
    // ----- khách hàng -----
    const matchBy = ctx.param('partnerMatchBy', i);
    const pval = ctx.param('partnerValue', i);
    let partnerId = null;
    if (pval !== '' && pval != null) {
      const found = await findOne(odoo, 'res.partner', matchBy, pval);
      if (found) partnerId = found.id;
    }
    if (!partnerId) {
      if (!ctx.param('createPartner', i)) throw new Error(`Không tìm thấy khách hàng có ${matchBy} = "${pval ?? ''}"`);
      const vals = rowsToValues(ctx.param('partnerFields', i));
      if (matchBy !== 'id' && pval && vals[matchBy] === undefined) vals[matchBy] = pval;
      if (!vals.name) throw new Error('Cần trường "name" để tạo khách hàng mới');
      partnerId = await odoo.create('res.partner', vals);
      out.partnerCreated = true;
    }

    // ----- chống tạo trùng -----
    const orderVals = rowsToValues(ctx.param('orderFields', i));
    const ref = orderVals.client_order_ref;
    const readFields = ['name', 'state', 'amount_untaxed', 'amount_tax', 'amount_total', 'partner_id', 'client_order_ref', 'date_order'];
    if (ctx.param('skipDuplicate', i) && ref) {
      const dup = await odoo.searchRead('sale.order', [['client_order_ref', '=', ref]], { fields: readFields, limit: 1 });
      if (dup[0]) return { id: dup[0].id, ...dup[0], partner_id: m2oId(dup[0].partner_id), partnerName: dup[0].partner_id?.[1], duplicate: true, ...out };
    }

    // ----- dòng hàng -----
    let lines = ctx.param('lines', i);
    if (typeof lines === 'string') lines = jsonParam(lines, 'Danh sách sản phẩm', []);
    if (!Array.isArray(lines) || !lines.length) throw new Error('Danh sách sản phẩm trống hoặc không phải mảng');
    const pk = ctx.rawParam('productKey'); const qk = ctx.rawParam('qtyKey'); const prk = ctx.rawParam('priceKey');
    const dk = ctx.rawParam('discountKey'); const nk = ctx.rawParam('productNameKey');
    const pMatch = ctx.rawParam('productMatchBy'); const missing = ctx.rawParam('missingProduct');
    const orderLines = [];
    for (const line of lines) {
      const code = getPath(line, pk);
      if (code === undefined || code === null || code === '') throw new Error(`Dòng hàng thiếu trường "${pk}": ${JSON.stringify(line)}`);
      const ck = `${pMatch}:${code}`;
      let productId = cache.get(ck);
      if (productId === undefined) {
        const p = await findOne(odoo, 'product.product', pMatch, code);
        productId = p ? p.id : null;
        if (!productId && missing === 'create') {
          const vals = { name: String(getPath(line, nk) || code) };
          if (pMatch !== 'id' && pMatch !== 'name') vals[pMatch] = String(code);
          const price = getPath(line, prk);
          if (price !== undefined && price !== '') vals.list_price = Number(price);
          productId = await odoo.create('product.product', vals);
          out.productsCreated.push(String(code));
        }
        cache.set(ck, productId);
      }
      if (!productId) {
        if (missing === 'skip') { out.skippedLines.push(line); continue; }
        throw new Error(`Không tìm thấy sản phẩm có ${pMatch} = "${code}" trong Odoo`);
      }
      const qty = Number(getPath(line, qk) ?? 1);
      if (!Number.isFinite(qty)) throw new Error(`Số lượng không hợp lệ ở dòng ${JSON.stringify(line)}`);
      const lv = { product_id: productId, product_uom_qty: qty };
      const price = prk ? getPath(line, prk) : undefined;
      if (price !== undefined && price !== null && price !== '') lv.price_unit = Number(price);
      const disc = dk ? getPath(line, dk) : undefined;
      if (disc !== undefined && disc !== null && disc !== '') lv.discount = Number(disc);
      orderLines.push([0, 0, lv]);
    }
    if (!orderLines.length) throw new Error('Không còn dòng hàng hợp lệ để tạo đơn');

    // ----- tạo đơn -----
    const id = await odoo.create('sale.order', { ...orderVals, partner_id: partnerId, order_line: orderLines });
    if (ctx.param('confirm', i)) await odoo.call('sale.order', 'action_confirm', [[id]]);
    const [so] = await odoo.read('sale.order', id, readFields);
    return { id, ...so, partner_id: m2oId(so?.partner_id), partnerName: so?.partner_id?.[1], duplicate: false, ...out };
  }

  const odooNode = {
    type: 'odoo', label: 'Odoo', group: 'Ứng dụng', icon: 'O', color: '#714b67',
    description: 'Làm việc với Odoo: tạo đơn bán hàng (tự tìm / tạo khách và sản phẩm), xác nhận đơn, tìm / tạo / sửa / xóa bản ghi của mọi model.',
    inputs: 1, outputs: 1,
    params: [
      { name: 'credential', label: 'Tài khoản Odoo', type: 'credential', credType: ['odoo'], default: '' },
      { name: 'operation', label: 'Thao tác', type: 'select', default: SO, options: sel([
        [SO, 'Tạo đơn bán hàng (trọn gói)'], ['confirmSaleOrder', 'Xác nhận đơn bán hàng'],
        ['search', 'Tìm bản ghi'], ['get', 'Đọc bản ghi theo ID'], ['create', 'Tạo bản ghi'], ['update', 'Sửa bản ghi'],
        ['delete', 'Xóa bản ghi'], ['findOrCreate', 'Tìm, chưa có thì tạo'], ['call', 'Gọi phương thức bất kỳ (nâng cao)']]) },

      // ---- tạo đơn bán hàng ----
      { name: 'partnerMatchBy', label: 'Tìm khách hàng theo', type: 'select', default: 'phone', show: { operation: SO }, options: sel([
        ['phone', 'Số điện thoại'], ['email', 'Email'], ['name', 'Tên'], ['ref', 'Mã khách (ref)'], ['vat', 'Mã số thuế'], ['id', 'ID Odoo']]) },
      { name: 'partnerValue', label: 'Giá trị để tìm khách', type: 'string', default: '{{ $json.khach.sdt }}', show: { operation: SO } },
      { name: 'createPartner', label: 'Chưa có khách thì tạo mới', type: 'boolean', default: true, show: { operation: SO } },
      { name: 'partnerFields', label: 'Thông tin khách khi tạo mới (tên trường Odoo)', type: 'fields', show: { operation: SO, createPartner: true }, default: [
        { name: 'name', value: '{{ $json.khach.ten }}', type: 'auto' },
        { name: 'phone', value: '{{ $json.khach.sdt }}', type: 'auto' },
        { name: 'email', value: '{{ $json.khach.email }}', type: 'auto' },
        { name: 'street', value: '{{ $json.khach.diaChi }}', type: 'auto' }] },
      { name: 'lines', label: 'Danh sách sản phẩm (mảng)', type: 'string', default: '{{ $json.sanPham }}', show: { operation: SO } },
      { name: 'productKey', label: 'Trường chứa mã sản phẩm trong mỗi dòng', type: 'string', default: 'ma', show: { operation: SO }, noExpression: true },
      { name: 'productMatchBy', label: 'Tìm sản phẩm Odoo theo', type: 'select', default: 'default_code', show: { operation: SO }, options: sel([
        ['default_code', 'Mã nội bộ (default_code)'], ['barcode', 'Mã vạch'], ['name', 'Tên'], ['id', 'ID Odoo']]) },
      { name: 'qtyKey', label: 'Trường số lượng', type: 'string', default: 'soLuong', show: { operation: SO }, noExpression: true },
      { name: 'priceKey', label: 'Trường đơn giá (để trống = dùng giá trong Odoo)', type: 'string', default: 'donGia', show: { operation: SO }, noExpression: true },
      { name: 'discountKey', label: 'Trường chiết khấu % (tùy chọn)', type: 'string', default: 'chietKhau', show: { operation: SO }, noExpression: true },
      { name: 'missingProduct', label: 'Khi không tìm thấy sản phẩm', type: 'select', default: 'error', show: { operation: SO }, options: sel([
        ['error', 'Báo lỗi, không tạo đơn'], ['skip', 'Bỏ dòng đó, vẫn tạo đơn'], ['create', 'Tạo sản phẩm mới']]) },
      { name: 'productNameKey', label: 'Trường tên sản phẩm (khi tạo mới)', type: 'string', default: 'ten', show: { operation: SO, missingProduct: 'create' }, noExpression: true },
      { name: 'orderFields', label: 'Thông tin thêm của đơn (tên trường Odoo)', type: 'fields', show: { operation: SO }, default: [
        { name: 'client_order_ref', value: '{{ $json.maDonWeb }}', type: 'auto' },
        { name: 'note', value: '{{ $json.ghiChu }}', type: 'auto' }] },
      { name: 'skipDuplicate', label: 'Không tạo trùng: đã có đơn cùng client_order_ref thì trả về đơn cũ', type: 'boolean', default: true, show: { operation: SO } },
      { name: 'confirm', label: 'Xác nhận đơn ngay (báo giá → đơn bán hàng)', type: 'boolean', default: false, show: { operation: SO } },

      // ---- thao tác chung ----
      { name: 'recordId', label: 'ID bản ghi / ID đơn', type: 'string', default: '{{ $json.id }}', show: { operation: ['get', 'update', 'delete', 'confirmSaleOrder'] } },
      { name: 'model', label: 'Model', type: 'select', default: 'res.partner', show: { operation: GENERIC }, options: sel([
        ['res.partner', 'Khách hàng / liên hệ (res.partner)'], ['product.product', 'Sản phẩm (product.product)'], ['product.template', 'Mẫu sản phẩm (product.template)'],
        ['sale.order', 'Đơn bán hàng (sale.order)'], ['sale.order.line', 'Dòng đơn bán (sale.order.line)'], ['account.move', 'Hóa đơn (account.move)'],
        ['crm.lead', 'Cơ hội / lead (crm.lead)'], ['stock.picking', 'Phiếu kho (stock.picking)'], ['custom', 'Model khác...']]) },
      { name: 'customModel', label: 'Tên model', type: 'string', default: '', placeholder: 'vd. purchase.order', show: { model: 'custom' }, noExpression: true },
      { name: 'domain', label: 'Điều kiện tìm (domain Odoo, JSON)', type: 'code', rows: 4, default: '[["name", "ilike", "{{ $json.ten }}"]]', show: { operation: ['search', 'findOrCreate'] } },
      { name: 'fieldsList', label: 'Các trường cần lấy (cách nhau dấu phẩy, trống = tất cả)', type: 'string', default: 'id,name', show: { operation: ['search', 'get'] }, noExpression: true },
      { name: 'limit', label: 'Số bản ghi tối đa', type: 'number', default: 50, show: { operation: 'search' } },
      { name: 'order', label: 'Sắp xếp', type: 'string', default: '', placeholder: 'vd. date_order desc', show: { operation: 'search' }, noExpression: true },
      { name: 'values', label: 'Giá trị các trường', type: 'fields', default: [{ name: 'name', value: '{{ $json.ten }}', type: 'auto' }], show: { operation: ['create', 'update', 'findOrCreate'] } },
      { name: 'valuesJson', label: 'Giá trị thêm dạng JSON (tùy chọn, cho trường phức tạp)', type: 'code', rows: 4, default: '', show: { operation: ['create', 'update', 'findOrCreate'] } },
      { name: 'method', label: 'Tên phương thức', type: 'string', default: 'name_search', show: { operation: 'call' }, noExpression: true },
      { name: 'args', label: 'Tham số args (mảng JSON)', type: 'code', rows: 3, default: '["{{ $json.ten }}"]', show: { operation: 'call' } },
      { name: 'kwargs', label: 'Tham số kwargs (đối tượng JSON)', type: 'code', rows: 3, default: '{"limit": 5}', show: { operation: 'call' } },
    ],
    async execute(ctx) {
      const odoo = new OdooClient(ctx.credential('credential'));
      const op = ctx.rawParam('operation');
      const out = [];
      const cache = new Map();
      const items = ctx.items.length ? ctx.items : [{ json: {} }];
      for (let i = 0; i < items.length; i++) {
        const model = ctx.rawParam('model') === 'custom' ? ctx.rawParam('customModel') : ctx.rawParam('model');
        if (GENERIC.includes(op) && !model) throw new Error('Chưa nhập tên model');
        const vals = () => ({ ...rowsToValues(ctx.param('values', i)), ...(jsonParam(ctx.param('valuesJson', i), 'Giá trị JSON', {})) });
        const rid = () => { const v = Number(ctx.param('recordId', i)); if (!Number.isInteger(v) || v <= 0) throw new Error(`ID bản ghi không hợp lệ: "${ctx.param('recordId', i)}"`); return v; };
        switch (op) {
          case SO: out.push({ json: await createSaleOrder(ctx, odoo, i, cache) }); break;
          case 'confirmSaleOrder': {
            const id = rid();
            await odoo.call('sale.order', 'action_confirm', [[id]]);
            const [so] = await odoo.read('sale.order', id, ['name', 'state', 'amount_total']);
            out.push({ json: { id, ...so } });
            break;
          }
          case 'search': {
            const rows = await odoo.searchRead(model, jsonParam(ctx.param('domain', i), 'Domain', []), {
              fields: toList(ctx.rawParam('fieldsList')), limit: Number(ctx.param('limit', i)) || 0, order: ctx.rawParam('order') || undefined });
            out.push(...rows.map((json) => ({ json })));
            break;
          }
          case 'get': out.push(...(await odoo.read(model, rid(), toList(ctx.rawParam('fieldsList')))).map((json) => ({ json }))); break;
          case 'create': { const v = vals(); out.push({ json: { id: await odoo.create(model, v), ...v } }); break; }
          case 'update': { const id = rid(); await odoo.write(model, id, vals()); out.push({ json: { id, updated: true } }); break; }
          case 'delete': { const id = rid(); await odoo.unlink(model, id); out.push({ json: { id, deleted: true } }); break; }
          case 'findOrCreate': {
            const found = await odoo.searchRead(model, jsonParam(ctx.param('domain', i), 'Domain', []), { fields: ['id', 'display_name'], limit: 1 });
            if (found[0]) out.push({ json: { ...found[0], created: false } });
            else { const v = vals(); out.push({ json: { id: await odoo.create(model, v), ...v, created: true } }); }
            break;
          }
          case 'call': {
            const result = await odoo.call(model, ctx.rawParam('method'), jsonParam(ctx.param('args', i), 'args', []), jsonParam(ctx.param('kwargs', i), 'kwargs', {}));
            if (Array.isArray(result) && result.every((x) => x && typeof x === 'object' && !Array.isArray(x))) out.push(...result.map((json) => ({ json })));
            else out.push({ json: { result } });
            break;
          }
          default: throw new Error(`Thao tác không hợp lệ: ${op}`);
        }
      }
      return [out];
    },
  };
  return [odooNode];
};
