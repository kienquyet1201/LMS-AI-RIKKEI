/**
 * Rikkei LMS AI (by 27NETTEAMxBI) — Feedback Endpoint (/api/feedback)
 * Nhận đóng góp ý kiến từ Web Portal / Desktop App và gửi về Gmail quản trị viên (kienquyet1201@gmail.com)
 * - Ưu tiên 1: Resend API (nếu có RESEND_API_KEY trong Vercel Environment Variables)
 * - Ưu tiên 2: FormSubmit AJAX (miễn phí, không cần API key — kích hoạt 1 lần qua email xác nhận đầu tiên)
 */

const TARGET_EMAIL = String(process.env.FEEDBACK_TO_EMAIL || 'kienquyet1201@gmail.com').trim();
const RESEND_API_KEY = String(process.env.RESEND_API_KEY || '').trim();
const RESEND_FROM = String(process.env.RESEND_FROM || 'Rikkei LMS AI <onboarding@resend.dev>').trim();

const ipRateMap = new Map(); // ip -> timestamps[]

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Access-Control-Allow-Methods': 'POST, OPTIONS'
    }
  });
}

function checkRateLimit(ip) {
  const now = Date.now();
  const windowMs = 10 * 60 * 1000;
  const list = (ipRateMap.get(ip) || []).filter((ts) => now - ts < windowMs);
  if (list.length >= 5) {
    ipRateMap.set(ip, list);
    return false;
  }
  list.push(now);
  ipRateMap.set(ip, list);
  return true;
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

async function sendViaResend({ name, email, category, message, appVersion, submittedAt }) {
  const subject = `[Rikkei LMS AI - Góp ý] ${category} — ${name}`;
  const html = `
    <div style="font-family:Segoe UI,Arial,sans-serif;line-height:1.6;color:#161e2e;">
      <h2 style="margin:0 0 12px;color:#4f46e5;">Đóng góp ý kiến mới — Rikkei LMS AI (27NETTEAMxBI)</h2>
      <p><b>Người gửi:</b> ${escapeHtml(name)} (${escapeHtml(email || 'Không cung cấp email')})</p>
      <p><b>Phân loại:</b> ${escapeHtml(category)}</p>
      <p><b>Phiên bản App:</b> ${escapeHtml(appVersion || 'Web Portal')}</p>
      <p><b>Thời gian:</b> ${escapeHtml(submittedAt)}</p>
      <hr style="border:none;border-top:1px solid #dce3f0;margin:14px 0;" />
      <p style="white-space:pre-wrap;background:#f6f8fc;padding:12px;border-radius:8px;border:1px solid #dce3f0;">${escapeHtml(message)}</p>
    </div>
  `;

  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${RESEND_API_KEY}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      from: RESEND_FROM,
      to: [TARGET_EMAIL],
      ...(email ? { reply_to: email } : {}),
      subject,
      html
    }),
    signal: AbortSignal.timeout(15000)
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Resend HTTP ${res.status}: ${errText.slice(0, 180)}`);
  }
  return { ok: true, provider: 'resend' };
}

async function sendViaFormSubmit({ name, email, category, message, appVersion, submittedAt }) {
  const url = `https://formsubmit.co/ajax/${encodeURIComponent(TARGET_EMAIL)}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      Referer: 'https://rikkei-lms-ai-portal.vercel.app/',
      Origin: 'https://rikkei-lms-ai-portal.vercel.app'
    },
    body: JSON.stringify({
      _subject: `[Rikkei LMS AI - Góp ý] ${category} — ${name}`,
      _template: 'table',
      _captcha: 'false',
      'Họ và tên': name,
      'Email liên hệ': email || 'Không cung cấp',
      'Phân loại': category,
      'Phiên bản': appVersion || 'Web Portal',
      'Thời gian': submittedAt,
      'Nội dung góp ý': message
    }),
    signal: AbortSignal.timeout(15000)
  });

  const text = await res.text().catch(() => '');
  let data = null;
  try {
    data = JSON.parse(text);
  } catch (_) {}

  if (!res.ok || data?.success === 'false' || data?.success === false) {
    throw new Error(data?.message || `FormSubmit HTTP ${res.status}: ${text.slice(0, 160)}`);
  }
  return { ok: true, provider: 'formsubmit', note: data?.message || '' };
}

export async function OPTIONS() {
  return new Response(null, {
    status: 204,
    headers: {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Access-Control-Allow-Methods': 'POST, OPTIONS'
    }
  });
}

export async function POST(request) {
  try {
    const ip =
      request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
      request.headers.get('x-real-ip') ||
      'unknown';

    if (!checkRateLimit(ip)) {
      return jsonResponse(
        { ok: false, error: 'Bạn đã gửi quá nhiều góp ý trong ít phút. Vui lòng thử lại sau.' },
        429
      );
    }

    const body = await request.json().catch(() => null);
    if (!body || typeof body !== 'object') {
      return jsonResponse({ ok: false, error: 'Dữ liệu gửi lên không hợp lệ.' }, 400);
    }

    // Honeypot chống bot
    if (String(body.website || '').trim()) {
      return jsonResponse({ ok: true, message: 'Cảm ơn bạn đã đóng góp ý kiến!' });
    }

    const name = String(body.name || '').trim().slice(0, 120) || 'Người dùng ẩn danh';
    const email = String(body.email || '').trim().slice(0, 160);
    const category = String(body.category || 'Đóng góp chung').trim().slice(0, 80);
    const message = String(body.message || '').trim().slice(0, 4000);
    const appVersion = String(body.appVersion || '').trim().slice(0, 40);
    const submittedAt = new Date().toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' });

    if (message.length < 5) {
      return jsonResponse({ ok: false, error: 'Vui lòng nhập nội dung góp ý (tối thiểu 5 ký tự).' }, 400);
    }

    // Luôn ghi log có cấu trúc trên Vercel Runtime Logs để đảm bảo không bao giờ mất góp ý
    console.log(
      '[feedback-received]',
      JSON.stringify({ to: TARGET_EMAIL, name, email, category, appVersion, submittedAt, message })
    );

    const payload = { name, email, category, message, appVersion, submittedAt };
    let delivery = null;
    let lastErr = '';

    if (RESEND_API_KEY) {
      try {
        delivery = await sendViaResend(payload);
      } catch (err) {
        lastErr = err?.message || String(err);
        console.error('[feedback] Resend error:', lastErr);
      }
    }

    if (!delivery) {
      try {
        delivery = await sendViaFormSubmit(payload);
      } catch (err) {
        lastErr = err?.message || String(err);
        console.error('[feedback] FormSubmit error:', lastErr);
      }
    }

    if (delivery?.ok) {
      return jsonResponse({
        ok: true,
        provider: delivery.provider,
        message: `Đã gửi đóng góp ý kiến thành công tới ${TARGET_EMAIL}. Cảm ơn bạn rất nhiều!`
      });
    }

    const mailtoSubject = encodeURIComponent(`[Rikkei LMS AI - Góp ý] ${category} — ${name}`);
    const mailtoBody = encodeURIComponent(
      `Người gửi: ${name}\nEmail: ${email || 'N/A'}\nPhân loại: ${category}\nPhiên bản: ${appVersion || 'Web'}\n\nNội dung:\n${message}`
    );

    return jsonResponse(
      {
        ok: false,
        error: 'Hệ thống gửi email tự động tạm bận. Bạn có thể bấm nút bên dưới để gửi trực tiếp qua Gmail.',
        mailtoUrl: `mailto:${TARGET_EMAIL}?subject=${mailtoSubject}&body=${mailtoBody}`
      },
      502
    );
  } catch (err) {
    console.error('[feedback] unhandled error:', err);
    return jsonResponse({ ok: false, error: 'Có lỗi xảy ra khi gửi góp ý. Vui lòng thử lại.' }, 500);
  }
}
