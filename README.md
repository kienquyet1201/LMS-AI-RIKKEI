# Rikkei LMS AI Desktop Companion — by 27NETTEAMxBI

Công cụ Desktop gọn nhẹ (`450×700`, hỗ trợ **Ghim nổi**) dành cho Windows, kết nối trực tiếp tới trình duyệt **Google Chrome** thật qua CDP + quét tiến trình qua Task Manager.

## Tính năng chính
- **Tiến độ (Auto Bypass Session):** Tải Session, lọc bài khóa/đã xong, chạy tuần tự Open → Video → Bài đọc → Quiz (hỗ trợ cả câu kéo thả *Sắp xếp thành câu*, validate Quiz đạt **100%** mới qua bài).
- **Quiz lớp (DOM Vision + API POST):** Quét DOM kèm ảnh gửi Gemini Vision → tự tick lên Chrome, hoặc tải/POST thẳng API `/v1/student/class-quiz-sessions/*`.
- **Tóm tắt AI & Ghi chú:** Đọc trang hiện tại trên Chrome, đúc kết Markdown & lưu ghi chú cục bộ.
- **Tự động cập nhật bắt buộc (Mandatory Auto-Update):** Kiểm tra bản mới ngay khi mở app → khóa màn hình yêu cầu cập nhật → tải ngầm bản `.exe` mới (có thanh tiến độ %) → tự thay thế & khởi động lại app.

## Cách bật Tự động cập nhật bắt buộc cho người dùng
1. Mở [update-config.json](update-config.json) và dán `manifestUrl` của bạn, hỗ trợ 1 trong 2 cách:
   - **Cách A (Khuyên dùng — GitHub Releases):**
     `"manifestUrl": "https://api.github.com/repos/<TEN_GITHUB>/<TEN_REPO>/releases/latest"`
     Mỗi lần ra bản mới, bạn chỉ cần tăng `"version"` trong `package.json` (VD `1.7.1`), build 1 lần ra `Rikkei-LMS-AI-Portable.exe`, rồi tạo GitHub Release mới (tag `v1.7.1`) đính kèm file `Rikkei-LMS-AI-Portable.exe`.
   - **Cách B (Dùng file `update.json` riêng):**
     Xem mẫu trong `update.example.json`, upload lên GitHub Raw hoặc server của bạn rồi dán link vào `"manifestUrl"`.
2. Đóng gói 1 bản `.exe` đầu tiên bằng `build-exe.bat` và gửi cho người dùng. Từ các phiên bản sau, người dùng **không bao giờ phải tải tay hay chạy `build-exe.bat`** — mở app lên là tự báo bản mới bắt buộc cập nhật và tự nâng cấp chạy ngầm!
