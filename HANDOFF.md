# HANDOFF — Rikkei LMS AI (by 27NETTEAMxBI)

> **Dành cho AI / Dev trên máy mới:** Đọc nhanh tài liệu này để nắm toàn bộ kiến trúc, trạng thái triển khai, quy ước và các tệp quan trọng của dự án trước khi tiếp tục chỉnh sửa.

---

## 1. Tổng quan hệ thống
Dự án **Rikkei LMS AI** (thương hiệu / nhà sáng lập: **`27NETTEAMxBI`**) gồm 4 thành phần đồng bộ với nhau:

1. **Web Portal (`web-portal/`)** — Đã deploy Production trên **Vercel**:
   - **URL chính thức:** `https://rikkei-lms-ai-portal.vercel.app`
   - **Vercel Project:** `rikkei-lms-ai-portal` (`prj_BeQW40gziIMMZdwGh8eyo93VLBnf`, Team `VietGeo` / `team_UX4mpNnKxX8zTJEjiuFr4H2a`)
   - **Chức năng:**
     - Đăng ký / Đăng nhập tài khoản đồng bộ trực tiếp với **Supabase Auth** (`auth.users`, `public.profiles`, `public.login_logs`).
     - Mục `⚙ Cấu hình Supabase` tự động ẩn vì đã cấu hình sẵn Project URL + Publishable Key trong `web-portal/config.js`.
     - Nút tải trực tiếp bộ cài Windows `.msi` từ GitHub Releases (`https://github.com/kienquyet1201/LMS-AI-RIKKEI/releases/latest/download/Rikkei-LMS-AI-Setup.msi`), có hiển thị phiên bản mới nhất từ GitHub API.
     - Bảng thành viên đồng bộ **Ghi chú học tập Cloud** (`public.profiles.notes`) + hướng dẫn cài đặt 4 bước + FAQ + Dark/Light mode.

2. **Ứng dụng Desktop Windows (`desktop-app/`)** — Electron (`v1.7.3`):
   - Cửa sổ gọn nhẹ `450×700` (không nhúng `<webview>`), kết nối trực tiếp vào **Chrome chính đang mở sẵn** của người dùng qua cầu nối WebSocket cục bộ (`ws://127.0.0.1:19827`) + fallback CDP (`9333`/`9222`) + quét tiến trình Task Manager Windows.
   - **4 tab chức năng tích hợp:**
     - **Tiến độ:** Auto-Runner theo Session (`Open → Video → Bài đọc → Quiz`), tự bỏ qua Video/Bài đọc không tồn tại (`HTTP 400`), tự đếm ngược khi gặp `HTTP 429` thời gian đọc tối thiểu, hỗ trợ prompt câu kéo thả *Sắp xếp thành câu* (`temperature: 0.0` + chain-of-thought `reason`), **validate điểm Quiz `>= 90%`**.
     - **Quiz lớp:** Quét DOM kèm trích xuất ảnh JPEG gửi **Gemini Vision** + hỗ trợ API `GET /v1/student/class-quiz-sessions/current` & `POST /v1/student/class-quiz-sessions/submit`.
     - **Tóm tắt:** AI tóm tắt & đúc kết kiến thức bài học.
     - **Ghi chú:** Đồng bộ ghi chú học tập Cloud lên Supabase `public.profiles.notes`.
   - **Xác thực Supabase (`desktop-app/supabase-auth.js`):**
     - Đã bỏ hoàn toàn MySQL cục bộ (`mysql2`, `db-auth.js`, `schema.sql` đã xóa).
     - Gắn cứng sẵn `DEFAULT_SUPABASE_CONFIG` dùng chung 1 đầu dữ liệu với Web Portal, và đã ẩn `<details id="auth-db-details">` trong `desktop-app/renderer/index.html` để người dùng cài xong đăng nhập dùng ngay.
   - **Cập nhật bắt buộc trong app (`desktop-app/main.js` & `update-config.json`):**
     - Kiểm tra `https://api.github.com/repos/kienquyet1201/LMS-AI-RIKKEI/releases/latest`.
     - Hỗ trợ tải bản vá nhanh `app-patch.json` (`make-patch.js`, ~119 KB) cho thay đổi `renderer/`, hoặc tải full `.exe` / `.msi` (đã hỗ trợ `msiexec.exe /i` cho `.msi`).

3. **Cầu nối Chrome không giao diện (`desktop-app/bridge-extension/`)**:
   - Đóng gói sẵn trong `extraResources` của Electron; khi người dùng bấm **Cài cầu nối Chrome**, app tự xuất ra `%LOCALAPPDATA%\RikkeiLmsAiBridge` và copy sẵn đường dẫn vào clipboard để Load unpacked 1 lần trên Chrome.
   - Không có popup UI thừa trên Chrome.
   - Đã sửa lỗi MV3 Service Worker bị sleep (`content-bridge.js` gửi `WAKE_BRIDGE` mỗi 4 giây + `chrome.alarms` + `tabs.onActivated`) và lỗi tiến trình Electron zombie giữ cổng `19827` (`stopExtensionBridgeServer()`, `app.requestSingleInstanceLock()`, `app.exit(0)` trong `desktop-app/main.js`).

4. **Chrome Extension độc lập (thư mục gốc `src/`, `popup.*`, `manifest.json`)**:
   - Bản extension cũ đầy đủ tính năng (Class Quiz, DOM Vision Scanner từ `Retool`, Auto-Runner, validate Quiz `>= 90%`, rebrand `27NETTEAMxBI`).

---

## 2. Cơ sở hạ tầng & Đầu nối hiện tại

- **GitHub Releases Repo:** `https://github.com/kienquyet1201/LMS-AI-RIKKEI`
  - **Bản phát hành mới nhất (Latest):** **`v1.7.3`** (`https://github.com/kienquyet1201/LMS-AI-RIKKEI/releases/tag/v1.7.3`)
  - **Tài sản đính kèm v1.7.3:**
    - `Rikkei-LMS-AI-Setup.msi` (88.3 MB — bộ cài Windows tạo shortcut Desktop & Start Menu)
    - `Rikkei-LMS-AI-Portable.exe` (71.1 MB — bản chạy thẳng & tự cập nhật từ v1.7.2)
- **Supabase Cloud (1 đầu dữ liệu chung Web + Desktop):**
  - **Project URL:** `https://hslujemclbblxsxlyzyg.supabase.co`
  - **Publishable Key (`sb_publishable_...`):** Đã gắn sẵn trong `web-portal/config.js` và `desktop-app/supabase-auth.js`.
  - **Lưu ý kỹ thuật Supabase:** Key dạng `sb_publishable_...` chỉ gửi ở header `apikey` (KHÔNG đặt vào `Authorization: Bearer ...`; chỉ đặt user JWT `accessToken` hoặc legacy `eyJ...` vào `Authorization`).
  - **Schema SQL:** Xem `desktop-app/supabase-schema.sql` (gồm `public.profiles` và `public.login_logs` có bật RLS).
- **Web Portal Hosting:** Vercel (`https://rikkei-lms-ai-portal.vercel.app`).

---

## 3. Cấu trúc tệp chính

```text
rikkei-lms-ai-assistant-v1.6.1/
├── HANDOFF.md                     # File bàn giao này
├── web-portal/                    # Web đăng ký/đăng nhập + tải .msi + hướng dẫn (deploy Vercel)
│   ├── index.html
│   ├── styles.css
│   ├── app.js
│   ├── config.js                  # Cấu hình Supabase URL + Publishable Key + GitHub direct MSI URL
│   ├── vercel.json                # Header bảo mật + no-cache cho config.js & app.js
│   └── assets/icon.svg
├── desktop-app/                   # Electron Desktop App (v1.7.3)
│   ├── package.json               # Target build: msi + portable, icon 256x256
│   ├── main.js                    # Electron main, WS Bridge :19827, CDP fallback, Auto-Updater
│   ├── preload.js
│   ├── supabase-auth.js           # Client Auth & REST Supabase (đã gắn sẵn URL + Publishable Key)
│   ├── supabase-schema.sql        # Schema bảng profiles & login_logs + RLS
│   ├── update-config.json         # GitHub Releases API endpoint
│   ├── make-patch.js              # Tạo dist/app-patch.json cho cập nhật OTA chỉ sửa renderer/
│   ├── assets/icon.ico            # Icon 256x256 bắt buộc cho WiX MSI
│   ├── bridge-extension/          # Extension cầu nối không giao diện cho Chrome chính
│   └── renderer/                  # Giao diện 4 tab + Session Auto-Runner
└── src/, popup.*, manifest.json   # Chrome Extension độc lập (phiên bản gốc đã nâng cấp)
```

---

## 4. Lệnh thường dùng trên Windows (PowerShell 5.1)

> Lưu ý trên Windows PowerShell: nếu bị chặn ExecutionPolicy với `npm.ps1`, dùng `npm.cmd` và `npx.cmd`.

- **Chạy thử Desktop App ở chế độ dev:**
  ```powershell
  cd desktop-app
  npm.cmd start
  ```
- **Build bộ cài `.msi` + `.exe` mới (tăng `version` trong `desktop-app/package.json` trước):**
  ```powershell
  cd desktop-app
  $env:CSC_IDENTITY_AUTO_DISCOVERY='false'
  npm.cmd run build:win
  ```
- **Tạo bản vá siêu nhẹ `app-patch.json` (khi CHỈ sửa `desktop-app/renderer/`):**
  ```powershell
  cd desktop-app
  node make-patch.js
  ```
- **Phát hành phiên bản mới lên GitHub Releases (cần cài `gh` CLI và `gh auth login`):**
  ```powershell
  gh release create v1.7.4 "desktop-app/dist/Rikkei-LMS-AI-Setup.msi" "desktop-app/dist/Rikkei-LMS-AI-Portable.exe" --repo kienquyet1201/LMS-AI-RIKKEI --title "Rikkei LMS AI Desktop v1.7.4 (by 27NETTEAMxBI)" --notes "Mô tả thay đổi..."
  ```
- **Deploy lại `web-portal/` lên Vercel:**
  - Dùng plugin/MCP **Vercel** (`create_deployment` tới project `rikkei-lms-ai-portal`, `target: "production"`) hoặc `npx.cmd vercel --prod` trong thư mục `web-portal/`.

---

## 5. Quy ước & Ràng buộc bắt buộc
- **Thương hiệu:** Luôn dùng **`27NETTEAMxBI`** (không dùng `27NetTeam`).
- **Ngưỡng đạt Quiz:** **`>= 90%`**.
- **Bảo mật:** Không bao giờ commit/nhúng **Secret key** (`sb_secret_...`), mật khẩu người dùng, Gemini API key hay LMS Bearer Token vào mã nguồn / GitHub.
- **Không vượt rào kiểm soát truy cập:** Không viết code bẻ khóa server-side session lock (`HTTP 403`) hay ép cài Chrome extension ngoài quy trình Load unpacked / Web Store chuẩn.
- **Ngôn ngữ giao tiếp với người dùng:** Tiếng Việt, ngắn gọn, rõ ràng.

---

## 6. Điều kiện cài đặt trên máy mới & Làm việc song song 2 máy (chung 1 tài khoản)

### A. Phần mềm cần cài trên máy mới (Windows)
Chạy 1 lần trong PowerShell trên máy mới:
```powershell
winget install --id Git.Git --accept-source-agreements --accept-package-agreements
winget install --id OpenJS.NodeJS.LTS --accept-source-agreements --accept-package-agreements
winget install --id GitHub.cli --accept-source-agreements --accept-package-agreements
```
*(Đóng và mở lại PowerShell sau khi cài xong.)*

### B. Đăng nhập cùng 1 hệ tài khoản trên máy mới
1. **Antigravity:** Đăng nhập cùng tài khoản Google → cài plugin **Vercel** (từ Marketplace) để deploy trực tiếp `web-portal/`.
2. **GitHub CLI (`gh`):**
   ```powershell
   gh auth login
   ```
   Chọn `GitHub.com` → `HTTPS` → `Set up gh as your Git credential helper` → `Login with a web browser` (tài khoản `kienquyet1201`).
3. **Clone toàn bộ dự án & cài thư viện (chỉ làm 1 lần):**
   ```powershell
   git clone https://github.com/kienquyet1201/LMS-AI-RIKKEI.git
   cd LMS-AI-RIKKEI
   npm.cmd install
   ```

### C. Quy trình làm song song 2 máy không bị xung đột code
- **Trước khi bắt đầu sửa trên bất kỳ máy nào:**
  ```powershell
  git pull --rebase origin main
  ```
- **Sau khi sửa xong ở máy nào thì đẩy ngay lên GitHub để máy kia nhận:**
  ```powershell
  git add .
  git commit -m "Mô tả thay đổi"
  git push origin main
  ```
- **Lưu ý khi dùng chung 1 tài khoản trên 2 máy:**
  - Nếu làm 2 tính năng khác nhau cùng lúc (VD: máy 1 sửa `web-portal/`, máy 2 sửa `renderer/`), nên tách nhánh (`git checkout -b feat/ten-tinh-nang`) rồi merge về `main` để không đè file nhau.
  - Tuyệt đối không push `node_modules/`, `dist/`, `.env`, `supabase-config.json`, `rikkei-ai-settings.json` (đã chặn sẵn trong `.gitignore`).

### D. Prompt mẫu để dán ngay vào Antigravity trên máy mới
Copy nguyên đoạn sau dán vào đoạn chat đầu tiên trên máy mới (sau khi mở thư mục `LMS-AI-RIKKEI` làm Workspace):

```text
Hãy đọc toàn bộ file HANDOFF.md trong workspace này để nắm kiến trúc dự án Rikkei LMS AI (by 27NETTEAMxBI), bao gồm Desktop App (Electron v1.7.3 + Supabase + Bridge Extension), Web Portal (thư mục web-portal/ deploy trên Vercel project rikkei-lms-ai-portal), và GitHub Releases (kienquyet1201/LMS-AI-RIKKEI). Sau khi đọc xong, tóm tắt ngắn gọn trạng thái hiện tại và sẵn sàng nhận yêu cầu tiếp theo của tôi.
```
