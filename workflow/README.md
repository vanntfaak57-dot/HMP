# Workflow – môi trường tự động hóa kiểu n8n

Trình soạn thảo workflow kéo-thả chạy trên máy của bạn. Không cần cài thêm thư viện, chỉ cần Node.js 20 trở lên.

```bash
node workflow/server.js        # hoặc: npm run workflow
```

Mở trình duyệt: **http://127.0.0.1:5678**. Lần đầu chạy có sẵn 3 workflow mẫu.

## Cách dùng

| Thao tác | Cách làm |
|---|---|
| Thêm node | Nút **+** góc phải (hoặc phím `Tab`). Nếu đang chọn một node, node mới được nối ngay sau node đó |
| Nối hai node | Kéo từ chấm tròn bên phải (đầu ra) sang chấm bên trái (đầu vào) của node khác |
| Thêm node nối tiếp | Kéo dây từ đầu ra rồi thả vào chỗ trống, chọn loại node |
| Cấu hình node | Nhấp đúp vào node (hoặc chọn rồi nhấn `Enter`) |
| Xóa node / dây | Chọn rồi nhấn `Delete`; nhấp đúp vào dây để xóa dây |
| Nhân bản node | `Ctrl+D` |
| Di chuyển / phóng to | Kéo vùng trống để di chuyển; lăn chuột để phóng to / thu nhỏ; phím `1` để vừa màn hình |
| Lưu / Chạy | `Ctrl+S` / `Ctrl+Enter` |

Sau khi chạy, mỗi node hiện số item đầu ra. Mở node để xem **Đầu vào – Tham số – Đầu ra** dạng bảng hoặc JSON. Nhấn vào tên cột ở bảng Đầu vào để chép biểu thức `{{ $json.tenCot }}`.

**Bật workflow** (công tắc trên thanh công cụ) để Webhook và Lịch chạy tự động kích hoạt. Mọi lần chạy được lưu ở tab **Lịch sử chạy**. Bấm vào một lần chạy để xem lại dữ liệu của từng node.

## Các loại node

- **Kích hoạt:** Chạy thủ công · Webhook (`/webhook/<đường dẫn>`) · Lịch chạy (khoảng thời gian hoặc cron 5 trường)
- **Kích hoạt khi lỗi:** Khi workflow bị lỗi
- **Ứng dụng:** Odoo
- **Hành động:** HTTP Request · Code (JavaScript) · Chờ · Trả lời Webhook
- **Dữ liệu:** Gán dữ liệu (Set) · Lọc · Tách mảng · Sắp xếp · Giới hạn số item · Không làm gì
- **Rẽ nhánh:** Điều kiện (IF) · Phân luồng (Switch) · Gộp (Merge: nối tiếp / theo thứ tự / theo trường khóa)

Mỗi node có thêm hai tùy chọn: **Tắt node** (dữ liệu chỉ chạy qua) và **Tiếp tục khi lỗi**.

## Lên đơn Odoo (thay cho n8n)

1. Bấm **🔑 Thông tin đăng nhập** → chọn **Odoo** → **+ Thêm**. Nhập địa chỉ Odoo, tên cơ sở dữ liệu, email đăng nhập và **API key**. Tạo API key trong Odoo: ảnh đại diện → *Hồ sơ của tôi* → *Bảo mật tài khoản* → *Khóa API mới*. Bấm **Kiểm tra kết nối** rồi **Lưu**.
2. Mở workflow mẫu **"Lên đơn Odoo từ webhook"**, nhấp đúp node **Tạo đơn Odoo** và chọn tài khoản vừa tạo. Bấm **▶ Chạy thử** để tạo thử một đơn bằng dữ liệu mẫu.
3. Bật workflow rồi Lưu. Từ đây web, app hoặc form chỉ cần gửi đơn tới:

```bash
curl -X POST http://127.0.0.1:5678/webhook/odoo/don-hang -H "content-type: application/json" -d '{
  "maDonWeb": "WEB-1001", "ghiChu": "Giao giờ hành chính",
  "khach": { "ten": "Nguyễn Văn An", "sdt": "0901234567", "email": "an@example.com", "diaChi": "12 Lê Lợi, Q.1" },
  "sanPham": [ { "ma": "SP001", "soLuong": 2, "donGia": 150000 }, { "ma": "SP002", "soLuong": 1, "chietKhau": 5 } ]
}'
# → {"ok":true,"soDon":"S00012","idOdoo":12,"tongTien":664400,"trangThai":"draft","donTrung":false}
```

Thao tác **Tạo đơn bán hàng (trọn gói)** của node Odoo làm các bước sau:
- Tìm khách theo **số điện thoại** (bỏ qua khoảng trắng, coi `+84` như `0`), email, tên, mã khách hoặc MST. Chưa có khách thì tự tạo.
- Tìm sản phẩm theo **mã nội bộ** (`default_code`), mã vạch, tên hoặc ID. Khi không thấy sản phẩm, tùy chọn sẽ báo lỗi, bỏ dòng đó, hoặc tạo sản phẩm mới.
- Dùng đơn giá và chiết khấu nếu dữ liệu gửi lên có, nếu không có thì Odoo dùng giá trong bảng giá.
- **Chống tạo trùng:** đã có đơn cùng `client_order_ref` (mã đơn web) thì trả lại đơn cũ, không tạo thêm. Nhờ vậy web gửi lại cùng đơn cũng không sao.
- Có thể xác nhận đơn ngay (chuyển báo giá thành đơn bán hàng).

Tên các trường (`khach.sdt`, `sanPham`, `ma`, `soLuong`...) sửa được trong node cho khớp dữ liệu của bạn.

Node Odoo còn có các thao tác: **Tìm**, **Đọc theo ID**, **Tạo**, **Sửa**, **Xóa**, **Tìm, chưa có thì tạo**, **Xác nhận đơn**, **Gọi phương thức bất kỳ**. Các thao tác này dùng được với mọi model (`res.partner`, `product.product`, `account.move`, `stock.picking`, model riêng...). Kết nối qua API JSON-RPC (`/jsonrpc`), chạy với Odoo Online và Odoo tự cài.

## Thông tin đăng nhập

Thông tin đăng nhập lưu trong `data/credentials.json`, **mã hóa AES-256-GCM**. Khóa mã hóa nằm ở `data/.secret-key` hoặc lấy từ biến `WF_SECRET_KEY`. API key không bao giờ gửi ra giao diện và không có trong file xuất workflow. Có các loại: Odoo, Bearer token, Basic Auth, Header tùy chọn. Ba loại sau dùng trong mục **Xác thực** của node HTTP Request.

> Sao lưu thì chép cả thư mục `data/`, gồm cả `.secret-key`. Mất file khóa thì phải nhập lại các thông tin đăng nhập.

## Thử lại và báo lỗi

- **Thử lại khi lỗi:** trong cửa sổ node, phần *Cài đặt node*, chọn số lần thử và thời gian chờ giữa các lần. Node "Tạo đơn Odoo" mẫu được đặt sẵn thử 3 lần.
- **Tiếp tục khi lỗi:** lỗi trở thành dữ liệu `{ error }` và workflow vẫn chạy tiếp.
- **Workflow báo lỗi:** vào *⋯ → Cài đặt workflow* và chọn một workflow có node **"Khi workflow bị lỗi"**. Khi workflow chạy tự động (Webhook / Lịch chạy) bị lỗi, workflow đó sẽ chạy với dữ liệu `{ workflow: { name }, execution: { id, error: { message }, lastNodeExecuted, url } }`. Mẫu **"Báo lỗi khi workflow hỏng"** đã soạn sẵn tin nhắn và có node gửi Telegram: điền TOKEN, CHAT_ID rồi bật node đó lên.

## Chuyển workflow từ n8n

Trong n8n: mở workflow → *⋯ → Download*, rồi bấm **⇪ Nhập file JSON / n8n** ở đây. Công cụ tự nhận ra file n8n và chuyển đổi:

- Các node chuyển được: Manual / Webhook / Schedule / Cron / Error Trigger, HTTP Request, Code (và Function cũ), Set, IF, Filter, Switch (tối đa 4 nhánh "bằng"), Merge, Wait, Respond to Webhook, Split Out, Sort, Limit, No Op, **Odoo**.
- Cài đặt node (Tắt, Tiếp tục khi lỗi, Thử lại) và các dây nối được giữ nguyên.
- Biểu thức `{{ $json.x }}`, `$('Tên node').first().json`, `$input.all()`, `$input.item` dùng được như trong n8n.
- Node chưa hỗ trợ (Telegram, Gmail, Google Sheets...) được thay bằng node "Không làm gì" đã tắt, kèm danh sách cảnh báo. Có thể làm thay bằng **HTTP Request** gọi API của dịch vụ đó.
- Thông tin đăng nhập không chuyển sang được: chọn lại tài khoản trong node Odoo / HTTP Request.
- Biểu thức dùng thư viện ngày giờ Luxon của n8n (`$now.toFormat(...)`) cần sửa lại sang JavaScript thường. Công cụ sẽ cảnh báo những chỗ này.

## Nhận webhook từ Internet

Nếu web bán hàng nằm trên Internet, nó cần gửi được tới máy này. Cách nhanh nhất là dùng Cloudflare Tunnel:

```bash
cloudflared tunnel --url http://127.0.0.1:5678
# → https://xxxx.trycloudflare.com/webhook/odoo/don-hang
```

Khi chạy với `HOST=127.0.0.1` (mặc định), qua tên miền của tunnel chỉ gọi được **/webhook/...**. Giao diện và API vẫn bị chặn, vì máy chủ chỉ nhận tên máy cục bộ. Đặt `WF_PUBLIC_URL` bằng địa chỉ dùng để mở giao diện, để đường dẫn trong tin báo lỗi đúng.

## Biểu thức

Ô tham số có nhãn `{{ }}` nhận biểu thức JavaScript:

- `{{ $json.ten }}`: trường của item hiện tại
- `{{ $node["Tên node"].json.id }}`: item đầu tiên của một node đã chạy trước đó (`.items` là toàn bộ danh sách)
- `{{ $now.toISOString() }}`, `{{ $today }}`, `{{ $index }}`, `{{ $workflow.name }}`, `{{ $execution.id }}`

Nếu cả ô chỉ là một biểu thức thì giữ nguyên kiểu dữ liệu (số, mảng, đối tượng). Nếu biểu thức nằm lẫn trong chữ thì kết quả được ghép thành chuỗi.

## Webhook

```bash
curl -X POST http://127.0.0.1:5678/webhook/chao-hoi -H "content-type: application/json" -d '{"ten":"Lan"}'
```

Dữ liệu nhận được có dạng `{ headers, query, body, method, path }`. Có 3 cách trả lời: trả dữ liệu node chạy cuối, trả lời ngay rồi chạy nền, hoặc dùng node **Trả lời Webhook** (tự chọn mã trạng thái, header, nội dung).

## Cấu hình

| Biến môi trường | Mặc định | Ý nghĩa |
|---|---|---|
| `PORT` | `5678` | Cổng |
| `HOST` | `127.0.0.1` | Đặt `0.0.0.0` để máy khác trong mạng truy cập |
| `WF_DATA_DIR` | `workflow/data` | Nơi lưu workflow và lịch sử chạy (file JSON) |
| `WF_USER`, `WF_PASSWORD` | (trống) | Bật đăng nhập cho giao diện và API (webhook không cần đăng nhập) |
| `WF_MAX_EXECUTIONS` | `500` | Số lần chạy giữ lại trong lịch sử |
| `WF_SECRET_KEY` | (tự tạo `data/.secret-key`) | Khóa mã hóa thông tin đăng nhập |
| `WF_PUBLIC_URL` | `http://127.0.0.1:5678` | Địa chỉ giao diện, dùng trong đường dẫn ở tin báo lỗi |

> ⚠ Node **Code** chạy JavaScript tùy ý với quyền của máy chủ. Thư viện `vm` của Node.js không phải hàng rào bảo mật. Khi mở cho máy khác truy cập (`HOST=0.0.0.0`), bắt buộc đặt `WF_USER` / `WF_PASSWORD` và chỉ cho người tin cậy dùng.

## Kiểm thử

```bash
npm run test:workflow          # kiểm thử chung + Odoo (dùng Odoo giả lập) + nhập n8n
```

## Cấu trúc

```
workflow/
  server.js          máy chủ HTTP: API, webhook, giao diện
  src/engine.js      bộ máy chạy workflow (hàng đợi node, Merge chờ đủ nhánh)
  src/nodes.js       định nghĩa các loại node
  src/nodes-odoo.js  node Odoo (tạo đơn bán hàng trọn gói, thao tác chung)
  src/odoo.js        kết nối Odoo JSON-RPC
  src/credentials.js kho thông tin đăng nhập (mã hóa)
  src/n8n-import.js  chuyển workflow từ n8n
  src/expression.js  tính biểu thức {{ }}
  src/scheduler.js   lịch chạy (interval + cron)
  src/store.js       lưu trữ file JSON
  src/examples.js    workflow mẫu
  public/            giao diện (HTML/CSS/JS thuần)
```

Muốn thêm loại node mới: thêm một phần tử vào mảng `NODES` trong `src/nodes.js` (khai báo `params` và hàm `execute`). Giao diện tự sinh biểu mẫu tham số.
