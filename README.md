# SolveX — Full-Stack Toán 10 HK1 (Node.js + Z-Room)

Ứng dụng ôn luyện Toán 10 HK1 **SolveX** phiên bản Full-Stack: gồm giao diện **2tech** (1.672 câu hỏi phân tầng Nhận biết → Vận dụng cao, máy tính Casio fx-880BTG Đen Tiêu Chuẩn / fx-580VN X, Chatbot Toán 10) kết hợp **Backend Node.js** lưu trữ tài khoản Giáo viên / Học sinh, phân quyền RBAC và hệ thống phòng học **Z-Room**.

## 1. Chạy ngay (Không cần cài npm)

Yêu cầu: **Node.js v18+**

```bash
node server.js
```

Mở trình duyệt tại: **http://localhost:3000**

Dữ liệu tài khoản, phòng học và tiến độ được lưu tự động xuống `data/solvex_db.json` (ghi atomic chống hỏng file).

## 2. Tài khoản Demo có sẵn

- **Giáo viên:** `gv_ha` / mật khẩu `123456` (*Cô Nguyễn Thu Hà*) — tạo & quản lý phòng Z-Room, xem tiến độ từng học sinh, gửi nhận xét, xuất CSV.
- **Học sinh:** `hs_minhanh` / mật khẩu `123456` (*Nguyễn Minh Anh*, lớp `10A1`) — vào phòng mã `SX-4829`, làm bài & đồng bộ tiến độ tự động lên server.

## 3. Cấu trúc thư mục

- `server.js` — Backend HTTP + REST API (PBKDF2 password hash, HMAC-SHA256 Bearer token, RBAC phân luồng Giáo viên / Học sinh).
- `public/index.html` — Frontend SolveX hoàn chỉnh (tự động nhận diện `/api/health`; nếu mở file HTML độc lập không có server sẽ tự fallback về `localStorage`).
- `schema.sql` — Schema PostgreSQL / Supabase chuẩn cho môi trường production.
- `package.json` — Cấu hình dự án (`npm start`).

## 4. API Endpoints chính

- `GET /api/health` — Kiểm tra trạng thái server
- `POST /api/auth/register` — Đăng ký tài khoản (`student` / `teacher`)
- `POST /api/auth/login` — Đăng nhập, cấp Bearer token
- `GET /api/auth/me` — Lấy thông tin phiên hiện tại
- `GET /api/rooms` & `POST /api/rooms` — Danh sách / Tạo phòng Z-Room (chỉ `teacher`)
- `GET /api/rooms/:code` — Chi tiết phòng & danh sách học sinh
- `POST /api/rooms/:code/join` — Học sinh tham gia phòng bằng mã
- `PATCH /api/rooms/:code/toggle` — Đóng/mở phòng Z-Room
- `POST /api/rooms/:code/students/:studentId/note` — Giáo viên gửi nhận xét riêng
- `POST /api/progress/sync` — Đồng bộ tiến độ làm bài từ học sinh lên server
