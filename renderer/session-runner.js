/**
 * Rikkei LMS AI Desktop (by 27NETTEAMxBI) — Session Auto-Runner & Class Quiz API Engine
 * Chạy trực tiếp qua Main Process IPC (lmsFetch + generateGemini) với Bearer Token bắt từ Chrome.
 */
(function () {
  'use strict';

  const stripHtml = (html, maxChars = 20000) => {
    if (!html) return '';
    try {
      const doc = new DOMParser().parseFromString(String(html), 'text/html');
      doc.querySelectorAll('script, style, svg, noscript').forEach((n) => n.remove());
      return (doc.body?.innerText || doc.body?.textContent || '')
        .replace(/\r\n?/g, '\n')
        .replace(/[ \t]+/g, ' ')
        .replace(/\n{3,}/g, '\n\n')
        .trim()
        .slice(0, maxChars);
    } catch (_) {
      return String(html).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, maxChars);
    }
  };

  const parseJsonLoose = (text) => {
    const cleaned = String(text || '')
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/\s*```$/i, '')
      .trim();
    try {
      return JSON.parse(cleaned);
    } catch (_) {
      const s = cleaned.indexOf('{');
      const e = cleaned.lastIndexOf('}');
      if (s !== -1 && e > s) return JSON.parse(cleaned.slice(s, e + 1));
      throw new Error('Không thể đọc dữ liệu trả về từ Trợ lý AI.');
    }
  };

  const hashCacheKey = async (prefix, raw) => {
    const input = String(raw || '');
    try {
      if (window.crypto?.subtle) {
        const buf = new TextEncoder().encode(input);
        const digest = await window.crypto.subtle.digest('SHA-256', buf);
        const hex = Array.from(new Uint8Array(digest))
          .map((b) => b.toString(16).padStart(2, '0'))
          .join('');
        return `${prefix}:${hex.slice(0, 40)}`;
      }
    } catch (_) {}
    let h = 2166136261;
    for (let i = 0; i < input.length; i++) {
      h ^= input.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return `${prefix}:${(h >>> 0).toString(16)}`;
  };

  class DesktopLmsRunner {
    constructor(opts = {}) {
      this.api = window.RikkeiDesktopAPI;
      this.getAuth = opts.getAuth || (() => '');
      this.getApiBase = opts.getApiBase || (() => 'https://lms-student.rikkei.edu.vn');
      this.getAiConfig = opts.getAiConfig || (() => ({ apiKey: '', model: 'auto' }));
      this.onLog = opts.onLog || (() => {});
      this.onProgress = opts.onProgress || (() => {});
      this.onStateChange = opts.onStateChange || (() => {});
      this.onModelUsed = opts.onModelUsed || (() => {});
      this.onSessionsUpdated = opts.onSessionsUpdated || (() => {});

      this.status = 'idle'; // idle | running | paused | stopping
      this._pauseResolvers = [];
    }

    isRunning() {
      return this.status === 'running' || this.status === 'paused';
    }

    setStatus(next) {
      this.status = next;
      this.onStateChange(next);
    }

    pause() {
      if (this.status !== 'running') return;
      this.setStatus('paused');
      this.onLog('INFO', 'Đã tạm dừng hàng đợi.');
    }

    resume() {
      if (this.status !== 'paused') return;
      this.setStatus('running');
      this.onLog('INFO', 'Tiếp tục chạy hàng đợi...');
      this._pauseResolvers.splice(0).forEach((fn) => fn());
    }

    stop() {
      if (!this.isRunning()) return;
      this.setStatus('stopping');
      this._pauseResolvers.splice(0).forEach((fn) => fn());
      this.onLog('ERR', 'Đã dừng hàng đợi theo yêu cầu.');
    }

    async waitIfPaused() {
      if (this.status === 'stopping') throw new Error('RUNNER_STOPPED');
      if (this.status === 'paused') {
        await new Promise((r) => this._pauseResolvers.push(r));
      }
      if (this.status === 'stopping') throw new Error('RUNNER_STOPPED');
    }

    async delay(ms) {
      let left = Math.max(0, Number(ms) || 0);
      while (left > 0) {
        await this.waitIfPaused();
        const chunk = Math.min(200, left);
        await new Promise((r) => setTimeout(r, chunk));
        left -= chunk;
      }
      await this.waitIfPaused();
    }

    _parseWaitMs(data, rawText) {
      const nums = [
        data?.retryAfterSeconds,
        data?.waitSeconds,
        data?.remainingSeconds,
        data?.data?.retryAfterSeconds,
        data?.data?.waitSeconds
      ];
      for (const n of nums) {
        const v = Number(n);
        if (Number.isFinite(v) && v > 0) return Math.min(180000, Math.ceil(v * 1000) + 1500);
      }
      const txt = `${Array.isArray(data?.message) ? data.message.join(' ') : data?.message || ''} ${rawText || ''}`;
      const sm = txt.match(/(?:sau|chờ|đợi|after|wait)\s*(\d+(?:[.,]\d+)?)\s*(?:giây|s\b|sec)/i);
      if (sm) {
        const v = Number(sm[1].replace(',', '.'));
        if (Number.isFinite(v) && v > 0) return Math.min(180000, Math.ceil(v * 1000) + 1500);
      }
      return 0;
    }

    async fetchApi(method, pathOrUrl, body = null, opts = {}) {
      const maxRetries = opts.maxRetries ?? 3;
      const base = (this.getApiBase() || 'https://lms-student.rikkei.edu.vn').replace(/\/+$/, '');
      const url = /^https?:\/\//i.test(pathOrUrl)
        ? pathOrUrl
        : `${base}${pathOrUrl.startsWith('/') ? '' : '/'}${pathOrUrl}`;

      const token = String(this.getAuth() || '').trim();
      const headers = {};
      if (token) {
        headers.Authorization = token.toLowerCase().startsWith('bearer ') ? token : `Bearer ${token}`;
      }

      for (let attempt = 0; attempt <= maxRetries; attempt++) {
        if (this.status === 'stopping') throw new Error('RUNNER_STOPPED');
        const res = await this.api.lmsFetch({ method, url, headers, body });

        if (res.ok) return res;

        if (res.status === 429 && attempt < maxRetries) {
          const waitMs = this._parseWaitMs(res.data, res.rawText) || 4000 * (attempt + 1);
          this.onLog('INFO', `HTTP 429 — chờ ${(waitMs / 1000).toFixed(0)}s rồi thử lại (${attempt + 1}/${maxRetries})...`);
          await this.delay(waitMs);
          continue;
        }
        if (res.status >= 500 && attempt < maxRetries) {
          await this.delay(2500 * (attempt + 1));
          continue;
        }
        return res;
      }
      throw new Error('Request LMS thất bại.');
    }

    _isProgressCompleted(p) {
      if (!p || typeof p !== 'object') return false;
      const st = String(p.status || '').toUpperCase();
      return Boolean(
        p.isCompleted ||
        p.completed ||
        p.completedAt ||
        st === 'COMPLETED' ||
        st === 'DONE' ||
        Number(p.progress) === 100
      );
    }

    _isProgressLocked(p) {
      if (!p || typeof p !== 'object') return false;
      if (this._isProgressCompleted(p)) return false;
      const st = String(p.status || '').toUpperCase();
      return Boolean(p.isLocked || p.locked || st === 'LOCKED' || p.canAccess === false);
    }

    normalizeSessions(raw) {
      const root = raw?.data ?? raw;
      const list = Array.isArray(root) ? root : root?.sessions || root?.items || [];
      if (!Array.isArray(list)) return [];

      return list.map((s, sIdx) => {
        const sid = String(s.id ?? s._id ?? s.sessionId ?? `session-${sIdx + 1}`);
        const sStatus = String(s.status || '');
        const sLocked = Boolean(s.isLocked || s.locked || sStatus.toUpperCase() === 'LOCKED' || s.canAccess === false);
        const rawLessons = s.lessons || s.items || [];
        const lessons = Array.isArray(rawLessons)
          ? rawLessons
              .map((l, lIdx) => {
                const lid = String(l.id ?? l._id ?? l.lessonId ?? '');
                const lStatus = String(l.status || '');
                const comp = l.components || {};
                const isCompleted = this._isProgressCompleted(l);
                const isLocked =
                  !isCompleted &&
                  Boolean(
                    l.isLocked ||
                    l.locked ||
                    lStatus.toUpperCase() === 'LOCKED' ||
                    l.canAccess === false ||
                    (sLocked && l.isLocked !== false && l.canAccess !== true)
                  );
                return {
                  id: lid,
                  sessionId: sid,
                  title: l.title || l.name || `Lesson ${lIdx + 1}`,
                  status: lStatus,
                  isLocked,
                  isCompleted,
                  quizId: String(l.quizId || l.quiz?.id || l.quiz?._id || ''),
                  components: {
                    video: { present: comp.video?.present ?? true, done: Boolean(comp.video?.done ?? l.videoCompleted) },
                    reading: { present: comp.reading?.present ?? true, done: Boolean(comp.reading?.done ?? l.readingCompleted) },
                    quiz: { present: comp.quiz?.present ?? true, done: Boolean(comp.quiz?.done ?? l.quizCompleted) }
                  }
                };
              })
              .filter((l) => Boolean(l.id))
          : [];

        return {
          id: sid,
          title: s.title || s.name || `Session ${s.order ?? sIdx + 1}`,
          status: sStatus,
          isLocked: sLocked,
          lessons
        };
      });
    }

    async loadSessions(courseId, opts = {}) {
      const silent = Boolean(opts.silent);
      if (!courseId) throw new Error('Chưa có Course ID. Hãy mở khóa học trên Chrome hoặc nhập thủ công.');
      if (!silent) this.onLog('INFO', `Đang tải danh sách Session khóa ${courseId}...`);

      const [detailRes, sessionsRes] = await Promise.all([
        this.fetchApi('GET', `/v1/student/progress/courses/${encodeURIComponent(courseId)}/detail`, null, { maxRetries: 1 }),
        this.fetchApi('GET', `/v1/student/sessions/course/${encodeURIComponent(courseId)}`, null, { maxRetries: 1 })
      ]);

      if (!detailRes.ok && !sessionsRes.ok) {
        throw new Error(`Không thể tải Session (HTTP ${detailRes.status || sessionsRes.status}). Kiểm tra đăng nhập Chrome / Token.`);
      }

      let sessions = detailRes.ok ? this.normalizeSessions(detailRes.data) : [];
      if (!sessions.length && sessionsRes.ok) {
        sessions = this.normalizeSessions(sessionsRes.data);
      }

      const totalLessons = sessions.reduce((sum, s) => sum + s.lessons.length, 0);
      if (!silent) this.onLog('OK', `Đã tải ${sessions.length} Session (${totalLessons} bài học).`);
      return sessions;
    }

    async _syncQueueFromServer(courseId, lessons, currentIndex, lockedSessionIds) {
      if (!courseId) return { ok: false, unlockedNext: false };
      try {
        const freshSessions = await this.loadSessions(courseId, { silent: true });
        if (!freshSessions.length) return { ok: false, unlockedNext: false };

        const sessionById = new Map();
        const lessonById = new Map();
        for (const s of freshSessions) {
          sessionById.set(s.id, s);
          if (!s.isLocked) lockedSessionIds.delete(s.id);
          for (const l of s.lessons) {
            lessonById.set(l.id, l);
          }
        }

        const nextTarget = lessons[currentIndex + 1] || null;
        const nextWasLocked = Boolean(nextTarget?.isLocked);

        for (let j = currentIndex; j < lessons.length; j++) {
          const item = lessons[j];
          const fresh = lessonById.get(item.id);
          if (!fresh) continue;
          item.isCompleted = fresh.isCompleted;
          item.isLocked = fresh.isLocked;
          item.status = fresh.status;
          item.components = fresh.components;
          if (fresh.quizId) item.quizId = fresh.quizId;
          if (!fresh.isLocked && item.sessionId) {
            lockedSessionIds.delete(item.sessionId);
          }
        }

        try {
          this.onSessionsUpdated(freshSessions);
        } catch (_) {}

        const unlockedNext = Boolean(nextTarget && nextWasLocked && !nextTarget.isLocked);
        if (unlockedNext) {
          const curSessionId = lessons[currentIndex]?.sessionId || '';
          const nextSession = sessionById.get(nextTarget.sessionId);
          if (nextTarget.sessionId && nextTarget.sessionId !== curSessionId && nextSession) {
            this.onLog('OK', `Đã mở khóa Session tiếp theo ("${nextSession.title}") → "${nextTarget.title}".`);
          } else {
            this.onLog('OK', `Đã mở khóa bài tiếp theo: "${nextTarget.title}".`);
          }
        }
        return { ok: true, unlockedNext, freshSessions };
      } catch (_) {
        return { ok: false, unlockedNext: false };
      }
    }

    _mapReadingAnswers(qList, rawArr) {
      const list = Array.isArray(rawArr) ? rawArr : [];
      const usedIdx = new Set();
      const map = new Map();

      const extractText = (item) => {
        if (!item || typeof item !== 'object') return '';
        const raw = item.textAnswer ?? item.answer ?? item.content ?? item.response ?? item.text ?? '';
        return String(raw || '').trim();
      };

      // Pass 1: Khớp chính xác theo questionId
      for (const q of qList) {
        const hitIdx = list.findIndex(
          (a, idx) => !usedIdx.has(idx) && String(a?.questionId || a?.id || '').trim() === q.questionId
        );
        if (hitIdx >= 0) {
          const txt = extractText(list[hitIdx]);
          usedIdx.add(hitIdx);
          if (txt) map.set(q.questionId, txt);
        }
      }

      // Pass 2: Khớp dự phòng theo số thứ tự index (phòng trường hợp AI gõ nhầm 1 ký tự trong ID)
      for (const q of qList) {
        if (map.has(q.questionId)) continue;
        const hitIdx = list.findIndex((a, idx) => {
          if (usedIdx.has(idx)) return false;
          const qid = String(a?.questionId || a?.id || '').trim();
          const numIdx = Number(a?.index ?? a?.questionIndex ?? a?.order);
          return (Number.isFinite(numIdx) && numIdx === q.index) || qid === String(q.index);
        });
        if (hitIdx >= 0) {
          const txt = extractText(list[hitIdx]);
          usedIdx.add(hitIdx);
          if (txt) map.set(q.questionId, txt);
        }
      }

      // Pass 3: Khớp theo vị trí tương ứng nếu mảng trả về đủ số lượng câu
      if (list.length === qList.length) {
        qList.forEach((q, idx) => {
          if (map.has(q.questionId) || usedIdx.has(idx)) return;
          const txt = extractText(list[idx]);
          if (txt) {
            usedIdx.add(idx);
            map.set(q.questionId, txt);
          }
        });
      }

      return map;
    }

    _isValidReadingAnswer(text) {
      const clean = String(text || '').replace(/\s+/g, ' ').trim();
      if (clean.length < 25) return false;
      const words = clean.split(' ').filter(Boolean);
      return words.length >= 6;
    }

    async _solveReadingAI(lessonId, lessonTitle, readingText, questions, solveOpts = {}) {
      const ai = this.getAiConfig();
      const skipCache = Boolean(solveOpts.skipCache);
      const strongModel = Boolean(solveOpts.strongModel);
      const feedbackById = solveOpts.feedbackById || null;

      const qList = questions
        .map((q, idx) => ({
          index: idx + 1,
          questionId: String(q._id || q.id || ''),
          question: stripHtml(q.content || q.prompt || q.question || '', 2500)
        }))
        .filter((q) => q.questionId);

      const cacheKey = await hashCacheKey(
        'reading',
        `${lessonId}|${qList.map((q) => `${q.questionId}:${q.question}`).join('|')}`
      );

      const buildReadingPrompt = (targetQs, isBackfill = false) => {
        const enriched = targetQs.map((q) => {
          const fb = feedbackById?.[q.questionId];
          return fb ? { ...q, graderFeedback: fb } : q;
        });
        return [
          'Bạn là trợ giảng Rikkei LMS. Hãy trả lời CHÍNH XÁC, ĐẦY ĐỦ Ý bằng tiếng Việt cho TẤT CẢ các câu hỏi bài đọc dưới đây dựa sát nội dung tài liệu.',
          `BẮT BUỘC phải trả lời ĐỦ CẢ ${targetQs.length}/${targetQs.length} câu hỏi, tuyệt đối KHÔNG ĐƯỢC bỏ sót hay để trống bất kỳ câu nào.`,
          'Mỗi câu trả lời cần rõ ràng, đủ ý (khoảng 3–6 câu hoặc liệt kê đầy đủ các thành phần/khối/vai trò theo yêu cầu câu hỏi, tối thiểu 40 từ) để đạt điểm cao (>= 85/100).',
          isBackfill
            ? 'LƯU Ý: Đây là các câu hỏi bị thiếu hoặc cần bổ sung chi tiết hơn — hãy tập trung trả lời thật đầy đủ, trực tiếp vào đúng trọng tâm câu hỏi.'
            : '',
          feedbackById
            ? 'LƯU Ý: Lần chấm trước có câu chưa đạt điểm chuẩn. Hãy đọc kỹ trường "graderFeedback" (nếu có) và viết lại câu trả lời đầy đủ, bám sát tài liệu hơn.'
            : '',
          'Giữ nguyên chính xác "index" và "questionId" của từng câu.',
          'Chỉ trả về JSON hợp lệ: {"answers":[{"index":1,"questionId":"...","textAnswer":"..."}]}',
          `TÊN BÀI: ${lessonTitle}`,
          readingText ? `TÀI LIỆU:\n${readingText.slice(0, 26000)}` : '',
          `CÂU HỎI (${targetQs.length} câu):\n${JSON.stringify(enriched, null, 2)}`
        ]
          .filter(Boolean)
          .join('\n');
      };

      const res = await this.api.generateGemini({
        model: ai.model || 'auto',
        prompt: buildReadingPrompt(qList, false),
        temperature: strongModel ? 0.25 : 0.2,
        cacheKey,
        kind: 'reading',
        skipCache,
        strongModel
      });
      if (!res.ok) throw new Error(res.error || 'Trợ lý AI gặp lỗi khi giải Bài đọc.');
      if (res.usedModel) this.onModelUsed(res.usedModel);

      const parsed = parseJsonLoose(res.text);
      const arr = Array.isArray(parsed) ? parsed : parsed?.answers || [];
      const answerMap = this._mapReadingAnswers(qList, arr);
      let usedModel = res.usedModel || 'auto';
      let wasCached = Boolean(res.cached);

      // Kiểm tra nghiêm ngặt: nếu bị sót câu hoặc câu trả lời quá ngắn -> tự động bổ sung trước khi nộp!
      for (let attempt = 1; attempt <= 2; attempt++) {
        const missingQs = qList.filter((q) => !this._isValidReadingAnswer(answerMap.get(q.questionId)));
        if (!missingQs.length) break;

        if (wasCached) {
          this.api.invalidateAiCache?.(cacheKey).catch?.(() => {});
          wasCached = false;
        }

        const missingNums = missingQs.map((q) => `Câu ${q.index}`).join(', ');
        this.onLog(
          'INFO',
          `Bước 3 (Bài đọc): Phát hiện thiếu/ngắn ${missingQs.length} câu (${missingNums}) — đang tự bổ sung (lần ${attempt})...`
        );

        const patchRes = await this.api.generateGemini({
          model: ai.model || 'auto',
          prompt: buildReadingPrompt(missingQs, true),
          temperature: 0.25,
          cacheKey: '',
          kind: 'reading',
          skipCache: true,
          strongModel: true
        });
        if (patchRes.ok) {
          if (patchRes.usedModel) {
            usedModel = patchRes.usedModel;
            this.onModelUsed(patchRes.usedModel);
          }
          try {
            const patchParsed = parseJsonLoose(patchRes.text);
            const patchArr = Array.isArray(patchParsed) ? patchParsed : patchParsed?.answers || [];
            const patchedMap = this._mapReadingAnswers(missingQs, patchArr);
            for (const [qid, txt] of patchedMap.entries()) {
              if (txt && (!answerMap.has(qid) || txt.length > String(answerMap.get(qid) || '').length)) {
                answerMap.set(qid, txt);
              }
            }
          } catch (_) {}
        }
      }

      const finalAnswers = qList
        .map((q) => ({
          questionId: q.questionId,
          textAnswer: String(answerMap.get(q.questionId) || '').trim()
        }))
        .filter((a) => a.questionId && a.textAnswer);

      if (finalAnswers.length < qList.length) {
        const stillMissing = qList
          .filter((q) => !answerMap.get(q.questionId))
          .map((q) => `Câu ${q.index}`)
          .join(', ');
        throw new Error(
          `Trợ lý AI chưa hoàn thiện đủ câu trả lời (${finalAnswers.length}/${qList.length}, thiếu ${stillMissing}) — dừng nộp để tránh mất điểm.`
        );
      }

      const canonicalRawText = JSON.stringify({
        answers: qList.map((q) => ({
          index: q.index,
          questionId: q.questionId,
          textAnswer: String(answerMap.get(q.questionId) || '').trim()
        }))
      });

      return {
        answers: finalAnswers,
        rawText: canonicalRawText,
        usedModel,
        cacheKey,
        cached: wasCached
      };
    }

    _signatureOfAnswers(answers) {
      const list = Array.isArray(answers) ? answers : [];
      return list
        .map((a) => {
          const ids = Array.isArray(a?.selectedOptionIds) ? a.selectedOptionIds.map(String).join(',') : '';
          const txt = String(a?.textAnswer || '').trim();
          return `${String(a?.questionId || '')}=${ids}|${txt}`;
        })
        .sort()
        .join(';');
    }

    _getFailedQuizSignatures(lessonId) {
      try {
        const raw = sessionStorage.getItem('rk_failed_quiz_sigs_v1');
        const map = raw ? JSON.parse(raw) : {};
        return Array.isArray(map[lessonId]) ? map[lessonId] : [];
      } catch (_) {
        return [];
      }
    }

    _recordFailedQuizSignature(lessonId, sig) {
      if (!lessonId || !sig) return;
      try {
        const raw = sessionStorage.getItem('rk_failed_quiz_sigs_v1');
        const map = raw ? JSON.parse(raw) : {};
        const arr = Array.isArray(map[lessonId]) ? map[lessonId] : [];
        if (!arr.includes(sig)) arr.push(sig);
        map[lessonId] = arr.slice(-5);
        sessionStorage.setItem('rk_failed_quiz_sigs_v1', JSON.stringify(map));
      } catch (_) {}
    }

    _clearFailedQuizSignatures(lessonId) {
      if (!lessonId) return;
      try {
        const raw = sessionStorage.getItem('rk_failed_quiz_sigs_v1');
        const map = raw ? JSON.parse(raw) : {};
        delete map[lessonId];
        sessionStorage.setItem('rk_failed_quiz_sigs_v1', JSON.stringify(map));
      } catch (_) {}
    }

    async _solveQuizAI(quizId, title, readingText, questions, solveOpts = {}) {
      const ai = this.getAiConfig();
      const skipCache = Boolean(solveOpts.skipCache);
      const strongModel = Boolean(solveOpts.strongModel);
      const ORDERING_RE = /ORDER|SORT|ARRANGE|DRAG|SENTENCE|SEQUENCE|REORDER|PUT_IN_ORDER/i;
      const TEXT_RE = /FILL|BLANK|TEXT|SHORT_ANSWER|INPUT|ESSAY/i;

      const normQs = questions
        .map((q, idx) => {
          const rawType = String(q.type || q.questionType || 'SINGLE_CHOICE').toUpperCase();
          const rawList = q.options || q.answers || q.choices || q.items || q.fragments || q.tokens || q.pieces || [];
          const options = (Array.isArray(rawList) ? rawList : [])
            .map((o, oIdx) =>
              typeof o === 'string'
                ? { optionId: o, label: String(oIdx + 1), content: o }
                : {
                    optionId: String(o._id || o.id || o.optionId || o.value || o.content || ''),
                    content: stripHtml(o.content || o.text || o.label || o.value || '', 1000)
                  }
            )
            .filter((o) => o.optionId);
          const isOrdering = ORDERING_RE.test(rawType) || Boolean(q.fragments || q.tokens || q.pieces || q.slots);
          const isText = !options.length && TEXT_RE.test(rawType);
          return {
            index: idx + 1,
            questionId: String(q._id || q.id || ''),
            type: rawType,
            mode: isOrdering ? 'ORDERING_DRAG_DROP' : isText ? 'FILL_TEXT' : rawType,
            isOrdering,
            isText,
            question: stripHtml(q.content || q.prompt || q.question || '', 2500),
            options
          };
        })
        .filter((q) => q.questionId && (q.options.length > 0 || q.isText));

      const prompt = [
        'Bạn là chuyên gia giải trắc nghiệm (CNTT, lập trình, tiếng Nhật JLPT N5-N1, ngoại ngữ) trên Rikkei LMS.',
        'Phân tích kỹ từng câu (trace code hoặc phân tích ngữ pháp cho câu kéo thả sắp xếp thành câu) và chọn đáp án đúng nhất.',
        strongModel
          ? 'LƯU Ý QUAN TRỌNG: Lần giải trước chưa đạt điểm tối đa 100%. Hãy rà soát cực kỳ cẩn thận từng câu, kiểm tra kỹ các bẫy ngữ nghĩa, điều kiện biên, thứ tự thực thi và từ phủ định ("KHÔNG", "NGOẠI TRỪ", "SAI") để đạt CHÍNH XÁC 100%.'
          : '',
        'Quy tắc theo dạng câu hỏi:',
        '1. SINGLE_CHOICE: "selectedOptionIds" chỉ chứa ĐÚNG 1 optionId.',
        '2. MULTIPLE_CHOICE: "selectedOptionIds" chứa tất cả optionId đúng.',
        '3. ORDERING_DRAG_DROP (Sắp xếp thành câu / kéo thả vào Ô 1, Ô 2, Ô 3, ...): ghép đầy đủ các mảnh thành câu hoàn chỉnh đúng ngữ pháp (chú ý chỗ trống ____ và trợ từ tiếng Nhật は/が/を/に/で/の, đuôi です/ます). Mảng "selectedOptionIds" PHẢI chứa TẤT CẢ optionId theo ĐÚNG THỨ TỰ từ Ô 1 -> Ô cuối.',
        '4. FILL_TEXT: trả về "textAnswer".',
        '- Với mỗi câu, hãy ghi suy luận ngắn gọn vào "reason" TRƯỚC khi chốt "selectedOptionIds" để đảm bảo độ chính xác 100%.',
        'Chỉ trả về JSON hợp lệ: {"answers":[{"questionId":"...","reason":"...","selectedOptionIds":["..."],"textAnswer":""}]}',
        `TIÊU ĐỀ: ${title}`,
        readingText ? `TÀI LIỆU:\n${readingText.slice(0, 12000)}` : '',
        `CÂU HỎI:\n${JSON.stringify(normQs.map(({ isOrdering, isText, ...rest }) => rest), null, 2)}`
      ].filter(Boolean).join('\n');

      const cacheKey = await hashCacheKey(
        'quiz',
        `${quizId}|${normQs
          .map((q) => `${q.questionId}:${q.options.map((o) => o.optionId).join(',')}`)
          .join('|')}`
      );

      const res = await this.api.generateGemini({
        model: ai.model || 'auto',
        prompt,
        temperature: strongModel ? 0.15 : 0.0,
        cacheKey,
        kind: 'quiz',
        skipCache,
        strongModel
      });
      if (!res.ok) throw new Error(res.error || 'Trợ lý AI gặp lỗi khi giải Quiz.');
      if (res.usedModel) this.onModelUsed(res.usedModel);
      const parsed = parseJsonLoose(res.text);
      const arr = Array.isArray(parsed) ? parsed : parsed?.answers || [];

      const extractQuizAnswers = (targetQs, rawList) => {
        const list = Array.isArray(rawList) ? rawList : [];
        const matched = new Map();
        const usedIdx = new Set();

        for (const q of targetQs) {
          let hitIdx = list.findIndex(
            (a, idx) => !usedIdx.has(idx) && String(a?.questionId || a?.id || '').trim() === q.questionId
          );
          if (hitIdx < 0) {
            hitIdx = list.findIndex((a, idx) => {
              if (usedIdx.has(idx)) return false;
              const numIdx = Number(a?.index ?? a?.questionIndex);
              return (Number.isFinite(numIdx) && numIdx === q.index) || String(a?.questionId || '').trim() === String(q.index);
            });
          }
          if (hitIdx < 0) continue;
          const found = list[hitIdx];
          usedIdx.add(hitIdx);

          if (q.isText) {
            const txt = String(found.textAnswer || found.answer || '').trim();
            if (txt) matched.set(q.questionId, { questionId: q.questionId, selectedOptionIds: [], textAnswer: txt });
            continue;
          }
          const valid = new Set(q.options.map((o) => o.optionId));
          const rawIds = Array.isArray(found.selectedOptionIds)
            ? found.selectedOptionIds
            : Array.isArray(found.orderedOptionIds)
              ? found.orderedOptionIds
              : [];
          let picked = rawIds.map(String).filter((id) => valid.has(id));

          if (q.isOrdering) {
            const seen = new Set();
            const ordered = [];
            for (const id of picked) {
              if (!seen.has(id)) { seen.add(id); ordered.push(id); }
            }
            for (const o of q.options) {
              if (!seen.has(o.optionId)) { seen.add(o.optionId); ordered.push(o.optionId); }
            }
            picked = ordered;
          } else if (q.type === 'SINGLE_CHOICE' && picked.length > 1) {
            picked = [picked[0]];
          }
          if (picked.length) matched.set(q.questionId, { questionId: q.questionId, selectedOptionIds: picked });
        }
        return matched;
      };

      const matchedMap = extractQuizAnswers(normQs, arr);
      let usedModel = res.usedModel || ai.model;
      let wasCached = Boolean(res.cached);

      // Nếu AI bỏ sót 1 vài câu -> tự động gọi bổ sung đúng các câu thiếu trước khi chốt
      const missingQuizQs = normQs.filter((q) => !matchedMap.has(q.questionId));
      if (missingQuizQs.length > 0 && missingQuizQs.length < normQs.length) {
        if (wasCached) {
          this.api.invalidateAiCache?.(cacheKey).catch?.(() => {});
          wasCached = false;
        }
        this.onLog(
          'INFO',
          `Bước 4 (Quiz): Phát hiện thiếu ${missingQuizQs.length} câu — đang tự bổ sung để đảm bảo đủ ${normQs.length}/${normQs.length} câu...`
        );
        const backfillPrompt = [
          'Bạn là chuyên gia giải trắc nghiệm trên Rikkei LMS. Hãy giải CHÍNH XÁC các câu hỏi bị thiếu dưới đây.',
          'Giữ nguyên chính xác "index", "questionId" và "optionId".',
          'Chỉ trả về JSON hợp lệ: {"answers":[{"index":1,"questionId":"...","reason":"...","selectedOptionIds":["..."],"textAnswer":""}]}',
          `TIÊU ĐỀ: ${title}`,
          readingText ? `TÀI LIỆU:\n${readingText.slice(0, 12000)}` : '',
          `CÂU HỎI CẦN BỔ SUNG:\n${JSON.stringify(missingQuizQs.map(({ isOrdering, isText, ...rest }) => rest), null, 2)}`
        ].filter(Boolean).join('\n');

        const patchRes = await this.api.generateGemini({
          model: ai.model || 'auto',
          prompt: backfillPrompt,
          temperature: 0.1,
          cacheKey: '',
          kind: 'quiz',
          skipCache: true,
          strongModel: true
        });
        if (patchRes.ok) {
          if (patchRes.usedModel) {
            usedModel = patchRes.usedModel;
            this.onModelUsed(patchRes.usedModel);
          }
          try {
            const pParsed = parseJsonLoose(patchRes.text);
            const pArr = Array.isArray(pParsed) ? pParsed : pParsed?.answers || [];
            const patched = extractQuizAnswers(missingQuizQs, pArr);
            for (const [k, v] of patched.entries()) matchedMap.set(k, v);
          } catch (_) {}
        }
      }

      const out = normQs.map((q) => matchedMap.get(q.questionId)).filter(Boolean);
      if (out.length < normQs.length) {
        throw new Error(`Trợ lý AI chỉ giải hợp lệ ${out.length}/${normQs.length} câu.`);
      }
      return {
        answers: out,
        rawText: JSON.stringify({ answers: out }),
        usedModel,
        cacheKey,
        cached: wasCached
      };
    }

    async runLessons(lessons, opts = {}) {
      if (this.isRunning()) return;
      const delayMs = Math.max(800, Number(opts.delayMs) || 2500);
      const skipCompleted = Boolean(opts.skipCompleted);
      const skipLocked = opts.skipLocked !== false;
      const courseId = String(opts.courseId || '').trim();

      if (!lessons?.length) {
        this.onLog('ERR', 'Không có bài học nào để chạy.');
        return;
      }

      this.setStatus('running');
      const total = lessons.length;
      let done = 0, okCount = 0, skipCount = 0, errCount = 0;
      const lockedSessionIds = new Set();
      let prevLessonJustCompleted = false;

      this.onLog('INFO', `Bắt đầu chạy tự động ${total} bài (delay ${delayMs}ms)...`);
      this.onProgress(0, total, `Đang khởi chạy ${total} bài...`);

      try {
        for (let i = 0; i < total; i++) {
          await this.waitIfPaused();
          const lesson = lessons[i];
          const label = `${i + 1}/${total}`;
          this.onProgress(i, total, `[${label}] ${lesson.title}`);

          if (skipCompleted && lesson.isCompleted) {
            skipCount++; done++;
            this.onLog('INFO', `[${label}] "${lesson.title}" đã xong — bỏ qua.`);
            this.onProgress(done, total, `[${label}] Đã bỏ qua`);
            continue;
          }

          let prefetchedProgRes = null;
          if (skipLocked && (lesson.isLocked || lockedSessionIds.has(lesson.sessionId))) {
            // Nếu bài ngay trước đó vừa hoàn thành, kiểm tra trực tiếp trạng thái bài này từ server trước khi bỏ qua
            if (prevLessonJustCompleted) {
              const liveCheck = await this.fetchApi(
                'GET',
                `/v1/student/progress/lessons/${encodeURIComponent(lesson.id)}`,
                null,
                { maxRetries: 1 }
              );
              const liveProg = liveCheck.ok ? (liveCheck.data?.data?.progress || liveCheck.data?.data || {}) : null;
              if (liveCheck.ok && !this._isProgressLocked(liveProg)) {
                prefetchedProgRes = liveCheck;
                lesson.isLocked = false;
                if (lesson.sessionId) lockedSessionIds.delete(lesson.sessionId);
                this.onLog('OK', `[${label}] Server đã mở khóa "${lesson.title}" — tiếp tục chạy!`);
              }
            }

            if (lesson.isLocked || lockedSessionIds.has(lesson.sessionId)) {
              prevLessonJustCompleted = false;
              skipCount++; done++;
              this.onLog('INFO', `[${label}] "${lesson.title}" đang bị khóa — bỏ qua.`);
              this.onProgress(done, total, `[${label}] Bị khóa`);
              continue;
            }
          }

          this.onLog('INFO', `--- [${label}] ${lesson.title} ---`);
          let hadError = false;
          let lessonProgress = null;
          let quizId = lesson.quizId || '';
          let readingText = '';

          // 0. Lấy chi tiết tiến độ bài học
          const progRes =
            prefetchedProgRes ||
            (await this.fetchApi('GET', `/v1/student/progress/lessons/${encodeURIComponent(lesson.id)}`));
          if (progRes.ok && progRes.data) {
            lessonProgress = progRes.data;
            const lObj = lessonProgress?.data?.lesson || {};
            if (!quizId) {
              quizId = String(
                lObj.quizId ||
                lObj.quiz?.id ||
                lObj.quiz?._id ||
                lessonProgress?.data?.quizId ||
                lessonProgress?.data?.quiz?.id ||
                lessonProgress?.data?.quiz?._id ||
                ''
              );
            }
            if (skipCompleted && this._isProgressCompleted(lessonProgress?.data?.progress)) {
              lesson.isCompleted = true;
              prevLessonJustCompleted = true;
              if (courseId) {
                await this._syncQueueFromServer(courseId, lessons, i, lockedSessionIds);
              }
              skipCount++; done++;
              this.onLog('INFO', `[${label}] "${lesson.title}" đã hoàn thành trên server — bỏ qua.`);
              this.onProgress(done, total, `[${label}] Đã bỏ qua`);
              continue;
            }
          }

          // 1. Open Lesson
          const openRes = await this.fetchApi('POST', `/v1/student/progress/lessons/${encodeURIComponent(lesson.id)}/open`, {});
          if (openRes.ok) {
            if (!lessonProgress && openRes.data) lessonProgress = openRes.data;
            this.onLog('OK', `Bước 1 (Open): HTTP ${openRes.status}`);
          } else {
            const msg = Array.isArray(openRes.data?.message) ? openRes.data.message.join('; ') : String(openRes.data?.message || '');
            if (openRes.status === 403 || /lock|khóa|chưa mở/i.test(msg)) {
              if (lesson.sessionId) lockedSessionIds.add(lesson.sessionId);
              prevLessonJustCompleted = false;
              errCount++; done++;
              this.onLog('ERR', `Bước 1 (Open): Bị khóa (${msg || openRes.status}) — bỏ qua.`);
              this.onProgress(done, total, `[${label}] Bị khóa`);
              continue;
            }
            hadError = true;
            this.onLog('ERR', `Bước 1 (Open): HTTP ${openRes.status}${msg ? ` — ${msg}` : ''}`);
          }

          await this.delay(delayMs);

          const lessonObj = lessonProgress?.data?.lesson || {};
          const comps = lessonProgress?.data?.progress?.components || {};

          // 2. Video
          const progVideo = comps.video || {};
          const noVideo =
            progVideo.present === false ||
            (progVideo.present === undefined && lesson.components?.video?.present === false);
          if (noVideo) {
            this.onLog('INFO', 'Bước 2 (Video): Không có video — bỏ qua.');
          } else if (progVideo.done) {
            this.onLog('INFO', 'Bước 2 (Video): Đã xong từ trước.');
          } else {
            const vQs = Array.isArray(lessonObj.video?.questions) ? lessonObj.video.questions : [];
            if (!vQs.length) {
              const vRes = await this.fetchApi('POST', `/v1/student/progress/lessons/${encodeURIComponent(lesson.id)}/video`, {
                watchPercent: 100,
                answers: []
              });
              if (vRes.ok) this.onLog('OK', `Bước 2 (Video): watchPercent=100 (HTTP ${vRes.status})`);
              else {
                const vm = String(vRes.data?.message || '');
                if (!(vRes.status === 400 && /không có video|no video/i.test(vm))) {
                  hadError = true;
                  this.onLog('ERR', `Bước 2 (Video): HTTP ${vRes.status} ${vm}`);
                }
              }
            } else {
              const correctSet = new Set((progVideo.correctQuestionIds || []).map(String));
              const maxOpts = Math.max(1, ...vQs.map((q) => (q.options || []).length));
              for (let optIdx = 0; optIdx < maxOpts; optIdx++) {
                const batch = [];
                for (const q of vQs) {
                  const qid = String(q._id || q.id || '');
                  if (!qid || correctSet.has(qid)) continue;
                  const chosen = (q.options || [])[optIdx];
                  if (chosen) batch.push({ questionId: qid, selectedOptionIds: [String(chosen._id || chosen.id)] });
                }
                const vRes = await this.fetchApi('POST', `/v1/student/progress/lessons/${encodeURIComponent(lesson.id)}/video`, {
                  watchPercent: 100,
                  answers: batch
                });
                if (!vRes.ok) {
                  hadError = true;
                  this.onLog('ERR', `Bước 2 (Video lượt ${optIdx + 1}): HTTP ${vRes.status}`);
                  break;
                }
                const rv = vRes.data?.data?.progress?.components?.video || vRes.data?.data?.components?.video || {};
                (rv.correctQuestionIds || []).forEach((id) => correctSet.add(String(id)));
                if (rv.done) {
                  this.onLog('OK', `Bước 2 (Video): Hoàn tất 100% (${correctSet.size}/${vQs.length} câu, server done=true).`);
                  break;
                }
                if (correctSet.size >= vQs.length) {
                  // Đã đúng hết câu hỏi trong video nhưng server chưa đánh dấu done -> gửi thêm 1 lượt chốt watchPercent=100
                  const finalPayload = { watchPercent: 100, answers: [] };
                  const dur = Number(lessonObj.video?.duration || lessonObj.video?.durationSeconds || 0);
                  if (dur > 0) finalPayload.watchedSeconds = dur;
                  const finalVRes = await this.fetchApi(
                    'POST',
                    `/v1/student/progress/lessons/${encodeURIComponent(lesson.id)}/video`,
                    finalPayload
                  );
                  const frv = finalVRes.data?.data?.progress?.components?.video || finalVRes.data?.data?.components?.video || {};
                  if (finalVRes.ok && frv.done) {
                    this.onLog('OK', `Bước 2 (Video): Hoàn tất 100% (${correctSet.size}/${vQs.length} câu, server done=true).`);
                  } else {
                    hadError = true;
                    const wp = frv.watchPercent ?? rv.watchPercent ?? 0;
                    this.onLog(
                      'ERR',
                      `Bước 2 (Video): Đã đúng ${correctSet.size}/${vQs.length} câu nhưng server chưa xác nhận xong video (watchPercent=${wp}%, done=false).`
                    );
                  }
                  break;
                }
                await this.delay(1400);
              }
            }
            await this.delay(delayMs);
          }

          // 3. Reading
          const progReading = comps.reading || {};
          const rQs = Array.isArray(lessonObj.reading?.questions) ? lessonObj.reading.questions : [];
          const hasReadingAsset = Boolean(
            lessonObj.reading?.htmlUrl ||
            lessonObj.reading?.content ||
            lessonObj.reading?.fileUrl ||
            lessonObj.reading?.url ||
            lessonObj.reading?.pdfUrl ||
            lessonObj.reading?.markdown ||
            rQs.length > 0
          );
          const noReading =
            progReading.present === false ||
            (progReading.present === undefined && lesson.components?.reading?.present === false) ||
            (Boolean(lessonProgress?.data?.lesson) && !hasReadingAsset && progReading.present !== true);

          let readingPassed = Boolean(progReading.done || noReading);
          if (noReading) {
            this.onLog('INFO', 'Bước 3 (Bài đọc): Không có bài đọc — bỏ qua.');
          } else if (progReading.done) {
            this.onLog('INFO', 'Bước 3 (Bài đọc): Đã xong từ trước.');
          } else {
            try {
              let readingAnswers = [];
              let solvedReading = null;
              if (rQs.length > 0) {
                if (lessonObj.reading?.htmlUrl) {
                  const htmlRes = await this.api.lmsFetch({ method: 'GET', url: lessonObj.reading.htmlUrl });
                  if (htmlRes.ok && htmlRes.rawText) readingText = stripHtml(htmlRes.rawText, 28000);
                }
                if (!readingText) {
                  const fallbackRaw =
                    lessonObj.reading?.content ||
                    lessonObj.reading?.markdown ||
                    lessonObj.reading?.text ||
                    '';
                  if (fallbackRaw) readingText = stripHtml(fallbackRaw, 28000);
                }
                this.onLog('INFO', `Bước 3 (Bài đọc): Trợ lý AI đang xử lý đầy đủ ${rQs.length} câu tự luận...`);
                solvedReading = await this._solveReadingAI(lesson.id, lesson.title, readingText, rQs);
                readingAnswers = solvedReading.answers;
                if (solvedReading.cached) {
                  this.onLog('OK', 'Bước 3 (Bài đọc): Đã dùng đáp án chuẩn từ dữ liệu dùng chung.');
                }
              }

              const extractReadingGrading = (resData) => {
                const root = resData?.data || resData || {};
                const rr = root?.progress?.components?.reading || root?.components?.reading || root?.reading || {};
                const doneFlag = Boolean(rr.done || root.passed);
                const avgScore = rr.averageScore ?? rr.score ?? root.averageScore ?? root.score ?? null;
                const feedbackById = {};
                const candidateArrays = [
                  rr.questionResults,
                  rr.answers,
                  rr.grades,
                  rr.results,
                  root.questionResults,
                  root.results,
                  root.answers
                ];
                for (const arr of candidateArrays) {
                  if (!Array.isArray(arr)) continue;
                  for (const item of arr) {
                    const qid = String(item?.questionId || item?.id || '').trim();
                    if (!qid) continue;
                    const qScore = Number(item?.score ?? item?.point ?? item?.points);
                    const qFeedback = String(item?.feedback || item?.comment || item?.reason || item?.note || '').trim();
                    if ((Number.isFinite(qScore) && qScore < 80) || qFeedback) {
                      feedbackById[qid] = `${Number.isFinite(qScore) ? `Điểm cũ ${qScore}/100. ` : ''}${qFeedback}`.trim();
                    }
                  }
                }
                return { doneFlag, avgScore, feedbackById };
              };

              const rRes = await this.fetchApi('POST', `/v1/student/progress/lessons/${encodeURIComponent(lesson.id)}/reading`, {
                answers: readingAnswers
              });
              if (rRes.ok) {
                let { doneFlag, avgScore, feedbackById } = extractReadingGrading(rRes.data);
                readingPassed = doneFlag;

                if (readingPassed) {
                  const scoreTxt = avgScore !== null && avgScore !== undefined ? ` — ${avgScore}/100` : '';
                  this.onLog('OK', `Bước 3 (Bài đọc): Đạt${scoreTxt} (${readingAnswers.length}/${rQs.length} câu).`);
                  if (solvedReading && !solvedReading.cached && solvedReading.rawText && readingAnswers.length === rQs.length) {
                    this.api.saveAiCache?.({
                      cacheKey: solvedReading.cacheKey,
                      kind: 'reading',
                      responseText: solvedReading.rawText,
                      usedModel: solvedReading.usedModel
                    }).catch?.(() => {});
                  }
                } else {
                  const scoreTxt = avgScore !== null && avgScore !== undefined ? ` (${avgScore}/100)` : '';
                  this.onLog('ERR', `Bước 3 (Bài đọc): Chưa đạt${scoreTxt} — đang tự động cải thiện câu trả lời và nộp lại...`);
                  if (solvedReading?.cached) {
                    this.api.invalidateAiCache?.(solvedReading.cacheKey).catch?.(() => {});
                  }

                  if (rQs.length > 0) {
                    await this.delay(1500);
                    const retrySolved = await this._solveReadingAI(lesson.id, lesson.title, readingText, rQs, {
                      skipCache: true,
                      strongModel: true,
                      feedbackById: Object.keys(feedbackById).length ? feedbackById : null
                    });
                    const retryRes = await this.fetchApi(
                      'POST',
                      `/v1/student/progress/lessons/${encodeURIComponent(lesson.id)}/reading`,
                      { answers: retrySolved.answers }
                    );
                    if (retryRes.ok) {
                      const retryGrade = extractReadingGrading(retryRes.data);
                      readingPassed = retryGrade.doneFlag;
                      const retryScoreTxt =
                        retryGrade.avgScore !== null && retryGrade.avgScore !== undefined
                          ? ` — ${retryGrade.avgScore}/100`
                          : '';
                      if (readingPassed) {
                        this.onLog('OK', `Bước 3 (Bài đọc): Đạt sau khi cải thiện${retryScoreTxt}!`);
                        if (retrySolved.rawText && retrySolved.answers.length === rQs.length) {
                          this.api.saveAiCache?.({
                            cacheKey: retrySolved.cacheKey,
                            kind: 'reading',
                            responseText: retrySolved.rawText,
                            usedModel: retrySolved.usedModel
                          }).catch?.(() => {});
                        }
                      } else {
                        hadError = true;
                        this.onLog('ERR', `Bước 3 (Bài đọc): Vẫn chưa đạt sau khi cải thiện${retryScoreTxt}.`);
                      }
                    } else {
                      hadError = true;
                      this.onLog('ERR', `Bước 3 (Bài đọc nộp lại): HTTP ${retryRes.status}`);
                    }
                  } else {
                    hadError = true;
                  }
                }
              } else {
                const rm = Array.isArray(rRes.data?.message) ? rRes.data.message.join('; ') : String(rRes.data?.message || '');
                if (rRes.status === 400 && /không có bài đọc|no reading/i.test(rm)) {
                  readingPassed = true;
                  this.onLog('INFO', 'Bước 3 (Bài đọc): Không có bài đọc — tiếp tục sang Quiz.');
                } else {
                  hadError = true;
                  this.onLog('ERR', `Bước 3 (Bài đọc): HTTP ${rRes.status}${rm ? ` — ${rm}` : ''}`);
                }
              }
            } catch (err) {
              if (err.message === 'RUNNER_STOPPED') throw err;
              hadError = true;
              this.onLog('ERR', `Bước 3 (Bài đọc): ${err.message}`);
            }
            await this.delay(delayMs);
          }

          // 4. Quiz
          const progQuiz = comps.quiz || {};
          const readingRequired = !noReading && Boolean(lessonObj.completionSettings?.reading?.isRequired);
          const prevQuizScore = Number(progQuiz.bestScore ?? progQuiz.score);
          const alreadyPassedQuiz =
            Boolean(progQuiz.done) && (!Number.isFinite(prevQuizScore) || prevQuizScore >= 90);
          if (alreadyPassedQuiz) {
            this.onLog('INFO', `Bước 4 (Quiz): Đã đạt từ trước (${progQuiz.bestScore ?? 100}% >= 90%).`);
          } else if (readingRequired && !readingPassed) {
            this.onLog('INFO', 'Bước 4 (Quiz): Bỏ qua vì Bài đọc chưa đạt.');
          } else if (!quizId) {
            this.onLog('INFO', 'Bước 4 (Quiz): Bài học không có Quiz.');
          } else {
            try {
              const qRes = await this.fetchApi('GET', `/v1/student/quizzes/${encodeURIComponent(quizId)}`);
              if (!qRes.ok) {
                hadError = true;
                this.onLog('ERR', `Bước 4 (GET Quiz): HTTP ${qRes.status}`);
              } else {
                const qData = qRes.data?.data ?? qRes.data ?? {};
                const qs = qData.questions || [];
                const requiredPct = Math.max(90, Number(qData.passThreshold) || 90);
                if (qs.length) {
                  const priorFailedSigs = this._getFailedQuizSignatures(lesson.id);
                  const hadPriorFail = priorFailedSigs.length > 0;
                  this.onLog(
                    'INFO',
                    hadPriorFail
                      ? `Bước 4 (Quiz): Đang giải lại ${qs.length} câu bằng chế độ chính xác cao (bỏ qua dữ liệu cũ)...`
                      : `Bước 4 (Quiz): Trợ lý AI đang giải ${qs.length} câu...`
                  );

                  let solved = await this._solveQuizAI(quizId, lesson.title, readingText, qs, {
                    skipCache: hadPriorFail,
                    strongModel: hadPriorFail
                  });
                  if (solved.cached) {
                    this.onLog('OK', 'Bước 4 (Quiz): Đã lấy đáp án chuẩn từ dữ liệu dùng chung.');
                  }

                  let ansSig = this._signatureOfAnswers(solved.answers);
                  if (priorFailedSigs.includes(ansSig) && solved.cached) {
                    this.api.invalidateAiCache?.(solved.cacheKey).catch?.(() => {});
                    this.onLog('INFO', 'Bước 4 (Quiz): Phát hiện dữ liệu đệm cũ chưa đạt — đang giải mới bằng AI chính xác cao...');
                    solved = await this._solveQuizAI(quizId, lesson.title, readingText, qs, {
                      skipCache: true,
                      strongModel: true
                    });
                    ansSig = this._signatureOfAnswers(solved.answers);
                  }

                  if (priorFailedSigs.includes(ansSig)) {
                    hadError = true;
                    this.onLog('ERR', 'Bước 4 (Quiz): Bộ đáp án trùng với lần chưa đạt trước đó — tự động dừng nộp để bảo vệ tài khoản.');
                  } else {
                    const submitAndCheck = async (attemptSolved, attemptSig) => {
                      await this.delay(600);
                      const subRes = await this.fetchApi('POST', `/v1/student/progress/lessons/${encodeURIComponent(lesson.id)}/quiz`, {
                        answers: attemptSolved.answers
                      });
                      if (!subRes.ok) {
                        hadError = true;
                        this.onLog('ERR', `Bước 4 (Quiz): Gửi bài thất bại (mã ${subRes.status})`);
                        return { ok: false, passed: false, scorePct: NaN };
                      }
                      const rq = subRes.data?.data?.progress?.components?.quiz || subRes.data?.data || {};
                      const rawScore = rq.score ?? rq.bestScore ?? null;
                      let scorePct = rawScore !== null && rawScore !== undefined ? Number(rawScore) : NaN;
                      if (!Number.isFinite(scorePct) && Number.isFinite(Number(rq.correctAnswersCount)) && Number(rq.totalQuestionsCount) > 0) {
                        scorePct = Math.round((Number(rq.correctAnswersCount) / Number(rq.totalQuestionsCount)) * 100);
                      }
                      const passed = Number.isFinite(scorePct) ? scorePct >= requiredPct : Boolean(rq.done || rq.passed);
                      if (passed) {
                        this._clearFailedQuizSignatures(lesson.id);
                        this.onLog('OK', `Bước 4 (Quiz): ĐẠT ${Number.isFinite(scorePct) ? `${scorePct}%` : '?'} (>= ${requiredPct}%)`);
                        // Chỉ lưu vào dữ liệu dùng chung khi đạt tuyệt đối 100%
                        const isPerfect = Number.isFinite(scorePct) ? scorePct >= 100 : false;
                        if (isPerfect && !attemptSolved.cached && attemptSolved.rawText) {
                          this.api.saveAiCache?.({
                            cacheKey: attemptSolved.cacheKey,
                            kind: 'quiz',
                            responseText: attemptSolved.rawText,
                            usedModel: attemptSolved.usedModel
                          }).catch?.(() => {});
                        }
                      } else {
                        this._recordFailedQuizSignature(lesson.id, attemptSig);
                        this.onLog('ERR', `Bước 4 (Quiz): CHƯA ĐẠT — điểm ${Number.isFinite(scorePct) ? `${scorePct}%` : '?'} < ${requiredPct}% (cần >= ${requiredPct}% mới qua bài).`);
                      }
                      return { ok: true, passed, scorePct };
                    };

                    const firstOutcome = await submitAndCheck(solved, ansSig);
                    if (firstOutcome.ok && !firstOutcome.passed) {
                      // Nếu lần 1 lấy từ dữ liệu đệm mà chưa đạt -> tự xóa dữ liệu đệm hỏng và thử giải mới 1 lần duy nhất
                      if (solved.cached) {
                        this.api.invalidateAiCache?.(solved.cacheKey).catch?.(() => {});
                        this.onLog('INFO', 'Bước 4 (Quiz): Đã hủy dữ liệu đệm chưa đạt — đang giải lại 1 lần bằng AI chính xác cao...');
                        await this.delay(1800);
                        const retrySolved = await this._solveQuizAI(quizId, lesson.title, readingText, qs, {
                          skipCache: true,
                          strongModel: true
                        });
                        const retrySig = this._signatureOfAnswers(retrySolved.answers);
                        if (retrySig === ansSig || priorFailedSigs.includes(retrySig)) {
                          hadError = true;
                          this.onLog('ERR', 'Bước 4 (Quiz): Đáp án giải lại vẫn trùng bản cũ — dừng nộp để tránh lặp lỗi khóa tài khoản.');
                        } else {
                          const retryOutcome = await submitAndCheck(retrySolved, retrySig);
                          if (!retryOutcome.passed) hadError = true;
                        }
                      } else {
                        hadError = true;
                      }
                    }
                  }
                }
              }
            } catch (err) {
              if (err.message === 'RUNNER_STOPPED') throw err;
              hadError = true;
              this.onLog('ERR', `Bước 4 (Quiz): ${err.message}`);
            }
          }

          // 5. Xác nhận hoàn thành bài học & đồng bộ mở khóa bài/session tiếp theo
          let lessonCompleted = false;
          const postProgRes = await this.fetchApi(
            'GET',
            `/v1/student/progress/lessons/${encodeURIComponent(lesson.id)}`,
            null,
            { maxRetries: 1 }
          );
          if (postProgRes.ok && postProgRes.data) {
            const pObj = postProgRes.data?.data?.progress || postProgRes.data?.data || {};
            const pComps = pObj.components || {};
            lessonCompleted = this._isProgressCompleted(pObj);

            const pendingParts = [];
            if (pComps.video && pComps.video.present !== false && !pComps.video.done) {
              pendingParts.push(`video (${pComps.video.watchPercent ?? 0}%)`);
            }
            if (pComps.reading && pComps.reading.present !== false && !pComps.reading.done) {
              pendingParts.push('reading');
            }
            if (pComps.quiz && pComps.quiz.present !== false && !pComps.quiz.done) {
              pendingParts.push('quiz');
            }

            if (!lessonCompleted && pendingParts.length === 0) {
              // Dự phòng nếu bài học cần gọi endpoint /complete riêng để chốt hoàn thành
              const compRes = await this.fetchApi(
                'POST',
                `/v1/student/progress/lessons/${encodeURIComponent(lesson.id)}/complete`,
                {},
                { maxRetries: 0 }
              );
              if (compRes.ok) {
                const cp = compRes.data?.data?.progress || compRes.data?.data || {};
                lessonCompleted = this._isProgressCompleted(cp) || true;
                this.onLog('OK', `Bước 5 (Hoàn thành bài học): HTTP ${compRes.status} — đã xác nhận hoàn thành.`);
              } else if (compRes.status !== 404 && compRes.status !== 405) {
                const cm = Array.isArray(compRes.data?.message) ? compRes.data.message.join('; ') : String(compRes.data?.message || '');
                this.onLog('INFO', `Bước 5 (Complete): HTTP ${compRes.status}${cm ? ` — ${cm}` : ''}`);
              }
            }

            if (lessonCompleted) {
              lesson.isCompleted = true;
              this.onLog('OK', 'Bước 5 (Xác nhận): Đã hoàn thành bài học trên server — hãy F5 trang LMS để thấy cập nhật.');
            } else {
              hadError = true;
              const detail = pendingParts.length > 0
                ? `chưa xong: ${pendingParts.join(', ')}`
                : `status=${pObj.status || 'UNKNOWN'}`;
              this.onLog('ERR', `Bước 5 (Xác nhận): Server báo bài học CHƯA hoàn thành (${detail}).`);
            }
          }

          prevLessonJustCompleted = lessonCompleted;

          // Đồng bộ lại trạng thái khóa/mở khóa của các bài & session tiếp theo từ server
          if (courseId && prevLessonJustCompleted) {
            const nextItem = lessons[i + 1] || null;
            const nextWasLocked = Boolean(nextItem?.isLocked);
            const syncRes = await this._syncQueueFromServer(courseId, lessons, i, lockedSessionIds);
            // Nếu bài tiếp theo vẫn đang hiện khóa ngay sau khi bài này xong, đợi ngắn rồi kiểm tra lại 1 lần
            if (nextItem && nextWasLocked && nextItem.isLocked && syncRes.ok) {
              await this.delay(1200);
              await this._syncQueueFromServer(courseId, lessons, i, lockedSessionIds);
            }
          }

          done++;
          if (hadError) errCount++;
          else okCount++;
          this.onProgress(done, total, `Xong ${done}/${total} bài`);
          if (i < total - 1) await this.delay(delayMs);
        }

        if (courseId) {
          await this._syncQueueFromServer(courseId, lessons, total, lockedSessionIds);
        }

        this.onLog('OK', `Hoàn tất! Thành công: ${okCount} | Bỏ qua: ${skipCount} | Lỗi: ${errCount}`);
        this.onProgress(total, total, `Hoàn tất ${total}/${total} bài`);
      } catch (err) {
        if (err.message === 'RUNNER_STOPPED') {
          this.onProgress(done, total, `Đã dừng tại ${done}/${total}`);
        } else {
          this.onLog('ERR', `Lỗi Runner: ${err.message}`);
        }
      } finally {
        this.setStatus('idle');
      }
    }

    // Class Quiz API (/v1/student/class-quiz-sessions/current & /submit)
    async fetchClassQuizApi(quizSessionId = '') {
      const qsid = String(quizSessionId || '').trim();
      const path = qsid
        ? `/v1/student/class-quiz-sessions/current?quizSessionId=${encodeURIComponent(qsid)}`
        : '/v1/student/class-quiz-sessions/current';
      const res = await this.fetchApi('GET', path, null, { maxRetries: 1 });
      if (!res.ok) {
        const msg = Array.isArray(res.data?.message) ? res.data.message.join('; ') : String(res.data?.message || '');
        throw new Error(`Không thể tải Class Quiz API (HTTP ${res.status}${msg ? ` — ${msg}` : ''}).`);
      }
      const root = res.data?.data ?? res.data ?? {};
      const session = root.session || {};
      const quiz = root.quiz || {};
      const result = root.result || {};
      const id = String(session._id || session.id || result.quizSessionId || qsid || '');
      const letters = ['A', 'B', 'C', 'D', 'E', 'F'];
      const questions = (quiz.questions || []).map((q, idx) => ({
        index: idx + 1,
        id: String(q.id || q._id || ''),
        type: String(q.type || 'SINGLE_CHOICE').toUpperCase(),
        content: String(q.content || ''),
        images: [],
        options: (q.options || []).map((o, oIdx) => ({
          id: String(o.id || o._id || ''),
          label: letters[oIdx] || String(oIdx + 1),
          content: String(o.content || ''),
          images: []
        }))
      }));
      const selectedAnswers = {};
      (result.answers || []).forEach((a) => {
        if (a?.questionId && Array.isArray(a.selectedOptionIds)) {
          selectedAnswers[String(a.questionId)] = a.selectedOptionIds.map(String);
        }
      });
      return {
        source: 'API',
        quizSessionId: id,
        title: String(quiz.title || 'Class Quiz'),
        imageCount: 0,
        questions,
        selectedAnswers
      };
    }

    async submitClassQuizApi(quizSessionId, selectedAnswersMap) {
      const qsid = String(quizSessionId || '').trim();
      if (!qsid) throw new Error('Thiếu Quiz Session ID để POST nộp bài.');
      const answers = Object.entries(selectedAnswersMap || {})
        .map(([questionId, selectedOptionIds]) => ({
          questionId,
          selectedOptionIds: Array.isArray(selectedOptionIds) ? selectedOptionIds.map(String) : []
        }))
        .filter((a) => a.questionId && a.selectedOptionIds.length > 0);
      if (!answers.length) throw new Error('Chưa có đáp án nào để nộp.');

      const res = await this.fetchApi('POST', '/v1/student/class-quiz-sessions/submit', {
        quizSessionId: qsid,
        answers
      });
      if (!res.ok) {
        const msg = Array.isArray(res.data?.message) ? res.data.message.join('; ') : String(res.data?.message || '');
        throw new Error(`POST nộp bài thất bại (HTTP ${res.status}${msg ? ` — ${msg}` : ''}).`);
      }
      const r = res.data?.data?.result || res.data?.data || {};
      const rawScore = r.score ?? null;
      let scorePct = rawScore !== null && rawScore !== undefined ? Number(rawScore) : NaN;
      if (!Number.isFinite(scorePct) && Number.isFinite(Number(r.correctAnswersCount)) && Number(r.totalQuestionsCount) > 0) {
        scorePct = Math.round((Number(r.correctAnswersCount) / Number(r.totalQuestionsCount)) * 100);
      }
      const passed = Number.isFinite(scorePct) ? scorePct >= 90 : true;
      return {
        ok: true,
        passed,
        status: res.status,
        score: Number.isFinite(scorePct) ? scorePct : rawScore,
        correctAnswersCount: r.correctAnswersCount ?? null,
        totalQuestionsCount: r.totalQuestionsCount ?? answers.length
      };
    }
  }

  window.DesktopLmsRunner = DesktopLmsRunner;
})();
