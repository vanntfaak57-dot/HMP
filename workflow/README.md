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
- **Hành động:** HTTP Request · Code (JavaScript) · Chờ · Trả lời Webhook
- **Dữ liệu:** Gán dữ liệu (Set) · Lọc · Tách mảng · Sắp xếp · Giới hạn số item · Không làm gì
- **Rẽ nhánh:** Điều kiện (IF) · Phân luồng (Switch) · Gộp (Merge: nối tiếp / theo thứ tự / theo trường khóa)

Mỗi node có thêm hai tùy chọn: **Tắt node** (dữ liệu chỉ chạy qua) và **Tiếp tục khi lỗi**.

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

> ⚠ Node **Code** chạy JavaScript tùy ý với quyền của máy chủ. Thư viện `vm` của Node.js không phải hàng rào bảo mật. Khi mở cho máy khác truy cập (`HOST=0.0.0.0`), bắt buộc đặt `WF_USER` / `WF_PASSWORD` và chỉ cho người tin cậy dùng.

## Kiểm thử

```bash
node workflow/test/test.js     # hoặc: npm run test:workflow
```

## Cấu trúc

```
workflow/
  server.js          máy chủ HTTP: API, webhook, giao diện
  src/engine.js      bộ máy chạy workflow (hàng đợi node, Merge chờ đủ nhánh)
  src/nodes.js       định nghĩa các loại node
  src/expression.js  tính biểu thức {{ }}
  src/scheduler.js   lịch chạy (interval + cron)
  src/store.js       lưu trữ file JSON
  src/examples.js    workflow mẫu
  public/            giao diện (HTML/CSS/JS thuần)
```

Muốn thêm loại node mới: thêm một phần tử vào mảng `NODES` trong `src/nodes.js` (khai báo `params` và hàm `execute`). Giao diện tự sinh biểu mẫu tham số.
