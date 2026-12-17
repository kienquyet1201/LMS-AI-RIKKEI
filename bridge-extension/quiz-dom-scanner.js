/**
 * Rikkei LMS AI Study Assistant (by 27NETTEAMxBI) — DOM Quiz Scanner & Auto-Click Applier
 * Remake sạch cho Windows/Chrome MV3:
 * - Quét trực tiếp bảng Quiz trên trang LMS (#lms-content-panel), hỗ trợ cả câu hỏi có hình ảnh (JPEG base64 cho Gemini Vision)
 * - Tự động click chọn đáp án trực tiếp lên giao diện LMS và xác minh trạng thái đã chọn
 * - Hỗ trợ tùy chọn tự bấm nút "Nộp bài" ngay trên trang LMS
 */
(function () {
  'use strict';

  if (window.RikkeiQuizDomScanner) return;

  const QUIZ_PANE_SELECTOR = '#lms-content-panel';
  const KEY_RE = /^(?:[A-Z]|[1-9]\d?)$/u;
  const TIMER_RE = /^(\d{2,3}):([0-5]\d)$/u;
  const PROGRESS_RE = /^Đã trả lời (\d+)\/(\d+) câu$/u;
  const REVIEW_TITLE_RE = /^Xem lại bài làm · Lần \d+$/u;
  const QUIZ_KINDS = new Set(['Quiz đầu giờ', 'Quiz giữa giờ', 'Quiz cuối giờ']);
  const CLOSED_STATUSES = new Set(['Chưa mở', 'Chưa bắt đầu', 'Đã đóng']);

  const LIMITS = {
    questions: 60,
    options: 26,
    title: 500,
    prompt: 8000,
    option: 4000,
    images: 24,
    imageBytes: 3 * 1024 * 1024,
    singleImageBytes: 180 * 1024
  };

  const IMAGE_PENDING = Symbol('IMAGE_PENDING');
  const nodeIds = new WeakMap();
  const imageSamples = new WeakMap();
  const fallbackLoads = new Map();
  let nextNodeId = 0;
  let lastScanRecord = null;

  const normalizeSpace = (val) => String(val ?? '').replace(/\s+/gu, ' ').trim();
  const readInnerText = (node) => (node?.innerText ?? node?.textContent ?? '').replace(/\r\n?/gu, '\n').trim();
  const readLabel = (node) => normalizeSpace(readInnerText(node));
  const uniqueMatch = (arr) => (arr.length === 1 ? arr[0] : null);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  function isVisible(node) {
    if (!node?.isConnected || !node.getClientRects?.().length) return false;
    if (node.closest('[hidden],[inert],[aria-hidden="true"]')) return false;
    if (typeof node.checkVisibility === 'function') {
      return node.checkVisibility({ visibilityProperty: true, opacityProperty: true });
    }
    for (let cur = node; cur; cur = cur.parentElement) {
      const style = getComputedStyle(cur);
      if (style.display === 'none' || style.visibility !== 'visible' || style.opacity === '0') {
        return false;
      }
    }
    return true;
  }

  const queryVisible = (root, selector) =>
    Array.from(root?.querySelectorAll(selector) ?? []).filter(isVisible);

  const isEnabled = (node) =>
    isVisible(node) && !node.disabled && node.getAttribute('aria-disabled') !== 'true';

  const isModalOpen = () =>
    queryVisible(document, '[role="dialog"][aria-modal="true"],div.fixed.inset-0.z-overlay').length > 0;

  const getNodeId = (node, prefix) => {
    if (!nodeIds.has(node)) {
      nodeIds.set(node, `dom-quiz-${prefix}-${++nextNodeId}`);
    }
    return nodeIds.get(node);
  };

  const isOptionSelected = (button) =>
    button.classList.contains('border-brand-500') &&
    button.classList.contains('bg-brand-50') &&
    button.classList.contains('text-brand-500');

  // =========================================================================
  // IMAGE EXTRACTOR (Canvas JPEG downscale cho Gemini Vision)
  // =========================================================================
  const VISUAL_SELECTOR = 'img,video,canvas,iframe,svg:not(.katex svg)';

  function hashString(str) {
    let code = 2166136261;
    for (let i = 0; i < str.length; i++) {
      code = Math.imul(code ^ str.charCodeAt(i), 16777619);
    }
    return `${str.length}:${(code >>> 0).toString(36)}`;
  }

  function encodeImageToJpeg(img) {
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) return null;
    const width = img.naturalWidth;
    const height = img.naturalHeight;
    if (!width || !height || width * height > 40_000_000) return null;

    for (const maxSize of [1400, 1024, 768]) {
      const scale = Math.min(1, maxSize / Math.max(width, height));
      canvas.width = Math.max(1, Math.round(width * scale));
      canvas.height = Math.max(1, Math.round(height * scale));
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      const dataUrl = canvas.toDataURL('image/jpeg', 0.84);
      if (dataUrl.startsWith('data:image/jpeg;base64,') && dataUrl.length <= LIMITS.singleImageBytes) {
        return { value: dataUrl, key: hashString(dataUrl) };
      }
    }
    return null;
  }

  function loadCrossOriginImage(src) {
    const cached = fallbackLoads.get(src);
    if (cached) return cached;
    if (!/^https:\/\//iu.test(src)) return null;
    if (fallbackLoads.size >= 48) {
      fallbackLoads.delete(fallbackLoads.keys().next().value);
    }
    const entry = { pending: true, sample: null };
    fallbackLoads.set(src, entry);
    const copy = new Image();
    copy.crossOrigin = 'anonymous';
    copy.referrerPolicy = 'no-referrer';
    copy.onload = () => {
      try {
        entry.sample = encodeImageToJpeg(copy);
      } catch (_) {}
      entry.pending = false;
    };
    copy.onerror = () => {
      entry.pending = false;
    };
    copy.src = src;
    return entry;
  }

  function sampleImageElement(img) {
    const src = img.currentSrc || img.src;
    if (!img.complete) {
      const copy = img.loading === 'lazy' && src ? loadCrossOriginImage(src) : null;
      return copy?.sample || { pending: true };
    }
    if (!src || !img.naturalWidth) return null;
    const cached = imageSamples.get(img);
    if (cached && cached.src === src && cached.width === img.naturalWidth && cached.height === img.naturalHeight) {
      return cached.sample;
    }
    let result = null;
    try {
      result = encodeImageToJpeg(img);
    } catch (err) {
      if (err?.name !== 'SecurityError') return null;
      const copy = loadCrossOriginImage(src);
      if (copy?.pending) return { pending: true };
      result = copy?.sample || null;
    }
    imageSamples.set(img, {
      src,
      width: img.naturalWidth,
      height: img.naturalHeight,
      sample: result
    });
    return result;
  }

  function readNodeContent(node, maxLength) {
    if (!isVisible(node)) return null;
    const text = readInnerText(node);
    const mediaNodes = [
      ...(node.matches(VISUAL_SELECTOR) ? [node] : []),
      ...node.querySelectorAll(VISUAL_SELECTOR)
    ].filter(isVisible);

    if (mediaNodes.length > 6 || mediaNodes.some((el) => el.localName !== 'img')) {
      return null;
    }

    const images = [];
    const keys = [];
    for (const img of mediaNodes) {
      const sampled = sampleImageElement(img);
      if (sampled?.pending) return IMAGE_PENDING;
      if (!sampled) return null;
      images.push(sampled.value);
      keys.push(sampled.key);
    }

    if ((!text && !images.length) || text.length > maxLength) return null;
    return { text, images, keys };
  }

  // =========================================================================
  // DOM BOARD DETECTION (#lms-content-panel)
  // =========================================================================
  function findQuizPane() {
    if (location.origin !== 'https://lms-student.rikkei.edu.vn') return null;
    const pane = uniqueMatch(queryVisible(document, QUIZ_PANE_SELECTOR));
    if (!pane) return null;
    const header = uniqueMatch(queryVisible(pane, ':scope > div > header'));
    if (!header || readLabel(uniqueMatch(queryVisible(header, 'h2'))) !== 'Quiz') return null;
    const content = header.nextElementSibling;
    return content?.matches('div') && isVisible(content) ? content : null;
  }

  function parseActiveCard(card, idx) {
    const [prompt, row, extra] = card.children;
    if (!isVisible(card) || !row?.matches('div.flex.flex-col.gap-2') || extra || !isVisible(row)) {
      return null;
    }
    const buttons = Array.from(row.children);
    if (buttons.length < 2 || buttons.length > LIMITS.options) return null;

    const letters = new Set();
    const options = [];
    const controls = new Map();
    let qType = '';

    for (const button of buttons) {
      const [letter, body, checkbox, trailing] = button.children;
      const key = readLabel(letter);
      const kind = checkbox ? 'MULTIPLE_CHOICE' : 'SINGLE_CHOICE';
      if (
        !button.matches('button[type="button"]') ||
        !isVisible(button) ||
        !letter?.matches('span') ||
        button.getAttribute('aria-label') !== `Chọn đáp án ${key}` ||
        !KEY_RE.test(key) ||
        letters.has(key) ||
        trailing ||
        (checkbox && !checkbox.matches('div.rounded-md.border-2')) ||
        (qType && qType !== kind)
      ) {
        return null;
      }

      const content = readNodeContent(body, LIMITS.option);
      if (!content || content === IMAGE_PENDING) return content;

      qType = kind;
      letters.add(key);
      const optId = getNodeId(button, 'opt');
      controls.set(optId, button);
      options.push({
        id: optId,
        label: key,
        content: content.text || `[Ảnh đáp án ${key}]`,
        images: content.images,
        imageKeys: content.keys,
        selected: isOptionSelected(button)
      });
    }

    const promptContent = readNodeContent(prompt, LIMITS.prompt);
    if (!promptContent || promptContent === IMAGE_PENDING) return promptContent;

    const qId = getNodeId(card, 'q');
    return {
      question: {
        index: idx + 1,
        id: qId,
        content: promptContent.text || `[Câu hỏi hình ảnh #${idx + 1}]`,
        type: qType || 'SINGLE_CHOICE',
        images: promptContent.images,
        imageKeys: promptContent.keys,
        options
      },
      controls
    };
  }

  function readAllCards(cards) {
    const entries = [];
    let imageCount = 0;
    let imageBytes = 0;
    let pending = false;

    for (let i = 0; i < cards.length; i++) {
      const row = parseActiveCard(cards[i], i);
      if (row === IMAGE_PENDING) {
        pending = true;
        continue;
      }
      if (!row) continue;

      for (const item of [row.question, ...row.question.options]) {
        const imgs = item.images || [];
        imageCount += imgs.length;
        imageBytes += imgs.reduce((s, img) => s + img.length, 0);
      }

      if (imageCount > LIMITS.images || imageBytes > LIMITS.imageBytes) {
        return {
          entries: [],
          warning: 'Quiz có quá nhiều ảnh hoặc ảnh quá lớn để quét trong một lượt.'
        };
      }
      entries.push(row);
    }

    if (pending) {
      return {
        entries: [],
        warning: 'Ảnh trong Quiz đang tải. Hãy đợi 1-2 giây rồi nhấn Quét lại.'
      };
    }
    return { entries, imageCount };
  }

  function detectActiveBoard(container) {
    const lists = queryVisible(container, 'div > ol').filter(
      (list) => !list.parentElement?.closest('ol')
    );

    const candidates = lists.flatMap((list) => {
      const scroll = list.parentElement;
      const root = scroll?.parentElement;
      if (!root || !container.contains(root) || root.children.length !== 4 || root.children[2] !== scroll) {
        return [];
      }
      const [header, progress, , submit] = root.children;
      const heading = uniqueMatch(queryVisible(header, ':scope > h2'));
      const countMatch = PROGRESS_RE.exec(readLabel(progress));
      const timerMatch = TIMER_RE.exec(readLabel(uniqueMatch(queryVisible(header, ':scope > span'))));
      const title = readLabel(heading);
      const cards = Array.from(list.children);

      if (
        !heading ||
        !progress.matches('p') ||
        !countMatch ||
        !timerMatch ||
        !title ||
        title.length > LIMITS.title ||
        !submit.matches('button[type="button"]') ||
        !isVisible(submit) ||
        !['Nộp bài', 'Đang nộp bài...'].includes(readLabel(submit)) ||
        !cards.length ||
        cards.length > LIMITS.questions ||
        cards.some((c) => !c.matches('li')) ||
        Number(countMatch[2]) !== cards.length ||
        Number(countMatch[1]) > cards.length
      ) {
        return [];
      }

      const remainingSeconds = Number(timerMatch[1]) * 60 + Number(timerMatch[2]);
      return [{ root, submit, title, cards, remainingSeconds }];
    });

    const current = uniqueMatch(candidates);
    if (!current) return null;

    if (!current.remainingSeconds) {
      return {
        root: current.root,
        title: current.title,
        state: 'closed',
        entries: [],
        canApply: false,
        remainingSeconds: 0,
        warnings: ['Quiz đã hết giờ.']
      };
    }

    const { entries, warning, imageCount = 0 } = readAllCards(current.cards);
    const unavailable = current.cards.length - entries.length;
    const warnings = [];
    if (warning) warnings.push(warning);
    else if (unavailable > 0) {
      warnings.push(`${unavailable} câu có ảnh không đọc được hoặc kiểu trả lời chưa hỗ trợ.`);
    }

    return {
      ...current,
      state: 'active',
      entries,
      imageCount,
      canApply: !unavailable && isEnabled(current.submit) && current.remainingSeconds > 2 && !isModalOpen(),
      warnings
    };
  }

  function detectOverviewState(container) {
    if (queryVisible(container, 'button[type="button"]').some((b) => isEnabled(b) && readLabel(b) === 'Mở đề')) {
      return { state: 'ready', warnings: ['Quiz đã mở. Hãy bấm nút "Mở đề" trên trang LMS trước khi quét.'] };
    }
    if (queryVisible(container, 'p').some((p) => REVIEW_TITLE_RE.test(readLabel(p)))) {
      return { state: 'review', warnings: ['Bạn đang ở màn hình Xem lại bài làm.'] };
    }
    const cards = queryVisible(container, '[role="button"]').flatMap((card) => {
      const tags = queryVisible(card, 'span').filter((n) => !n.children.length).map(readLabel);
      return tags.some((t) => QUIZ_KINDS.has(t)) ? tags : [];
    });
    const submitted = cards.includes('Đã nộp') || queryVisible(container, 'p').some((n) => readLabel(n) === 'Kết quả bài kiểm tra');
    if (cards.some((t) => CLOSED_STATUSES.has(t))) {
      return {
        state: 'closed',
        warnings: ['Quiz chưa mở hoặc đã đóng. Hãy đợi giảng viên mở phiên.']
      };
    }
    if (submitted) {
      return { state: 'submitted', warnings: ['Bài Quiz này đã được nộp.'] };
    }
    return {
      state: 'unsupported',
      warnings: ['Chưa thấy bảng câu hỏi Quiz đang mở. Hãy mở mục Quiz trên trang khóa học rồi quét lại.']
    };
  }

  function getCurrentBoard() {
    const container = findQuizPane();
    if (!container) {
      return {
        state: 'inactive',
        warnings: ['Hãy mở mục Quiz trên trang chi tiết khóa học (lms-student.rikkei.edu.vn/courses/...).']
      };
    }
    return detectActiveBoard(container) || detectOverviewState(container);
  }

  function buildBoardStamp(board) {
    return JSON.stringify([
      getNodeId(board.root, 'board'),
      location.href,
      board.title,
      board.state,
      (board.entries || []).map(({ question }) => [
        question.id,
        question.content,
        question.type,
        question.imageKeys || [],
        question.options.map((o) => [o.id, o.label, o.content, o.imageKeys || []])
      ])
    ]);
  }

  async function waitForCondition(checkFn, timeoutMs = 1600) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      if (checkFn()) return true;
      await sleep(45);
    }
    return Boolean(checkFn());
  }

  // =========================================================================
  // PUBLIC API
  // =========================================================================
  function scan() {
    const board = getCurrentBoard();
    const entries = board.entries || [];
    if (!entries.length) {
      lastScanRecord = null;
      const msg = board.warnings?.[0] || 'Không tìm thấy câu hỏi Quiz nào trên trang.';
      return { ok: false, error: msg, state: board.state, warnings: board.warnings || [] };
    }

    const stamp = buildBoardStamp(board);
    const fingerprint =
      lastScanRecord && lastScanRecord.stamp === stamp
        ? lastScanRecord.fingerprint
        : typeof crypto?.randomUUID === 'function'
          ? crypto.randomUUID()
          : `dom-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

    lastScanRecord = { stamp, fingerprint };

    const questions = entries.map(({ question }) => ({
      index: question.index,
      id: question.id,
      content: question.content,
      type: question.type,
      images: question.images || [],
      options: question.options.map((o) => ({
        id: o.id,
        label: o.label,
        content: o.content,
        images: o.images || [],
        selected: Boolean(o.selected)
      }))
    }));

    const selectedAnswers = {};
    for (const q of questions) {
      const picked = q.options.filter((o) => o.selected).map((o) => o.id);
      if (picked.length) selectedAnswers[q.id] = picked;
    }

    const durationMinutes = board.remainingSeconds
      ? Math.max(1, Math.ceil(board.remainingSeconds / 60))
      : 0;

    return {
      ok: true,
      data: {
        source: 'DOM',
        quizSessionId: '',
        fingerprint,
        canApply: Boolean(board.canApply),
        imageCount: board.imageCount || 0,
        remainingSeconds: board.remainingSeconds || 0,
        warnings: board.warnings || [],
        session: {
          id: fingerprint,
          status: board.state === 'active' ? 'ACTIVE' : String(board.state || '').toUpperCase(),
          durationMinutes,
          questionCount: questions.length
        },
        quiz: {
          id: fingerprint,
          title: board.title || 'Quiz trên trang LMS',
          durationMinutes,
          questionCount: questions.length,
          questions
        },
        result: {
          status: 'DOING',
          score: null,
          answers: selectedAnswers
        }
      },
      selectedAnswers
    };
  }

  async function applyAnswers(answersInput, options = {}) {
    if (!lastScanRecord) {
      throw new Error('Hãy bấm "Quét trang (DOM)" trước khi điền đáp án lên LMS.');
    }

    const verifyBoard = () => {
      const board = getCurrentBoard();
      if (board.state !== 'active' || !board.canApply || buildBoardStamp(board) !== lastScanRecord.stamp) {
        throw new Error('Trang Quiz đã thay đổi hoặc hết giờ. Hãy quét lại trước khi điền.');
      }
      return board;
    };

    const board = verifyBoard();
    const entriesMap = new Map(board.entries.map((row) => [row.question.id, row]));

    let pairs = [];
    if (Array.isArray(answersInput)) {
      pairs = answersInput.map((a) => [
        String(a?.questionId || ''),
        Array.isArray(a?.selectedOptionIds)
          ? a.selectedOptionIds.map(String)
          : Array.isArray(a?.optionIds)
            ? a.optionIds.map(String)
            : []
      ]);
    } else if (answersInput && typeof answersInput === 'object') {
      pairs = Object.entries(answersInput).map(([qid, ids]) => [
        String(qid),
        Array.isArray(ids) ? ids.map(String) : ids ? [String(ids)] : []
      ]);
    }

    const plan = new Map();
    for (const [qid, optIds] of pairs) {
      const row = entriesMap.get(qid);
      if (!row || !optIds.length) continue;
      const validIds = optIds.filter((id) => row.controls.has(id));
      if (!validIds.length) continue;
      plan.set(qid, new Set(row.question.type === 'SINGLE_CHOICE' ? [validIds[0]] : validIds));
    }

    if (!plan.size) {
      throw new Error('Không có đáp án hợp lệ khớp với câu hỏi đang mở trên trang.');
    }

    const appliedIds = [];
    const getRow = (qid) => verifyBoard().entries.find((r) => r.question.id === qid);

    for (const [qid, wantedSet] of plan) {
      const initialQ = getRow(qid)?.question;
      if (!initialQ) continue;

      for (const opt of initialQ.options) {
        const liveRow = getRow(qid);
        const liveOpt = liveRow.question.options.find((c) => c.id === opt.id);
        const desired = wantedSet.has(opt.id);
        if (liveOpt.selected === desired || (!desired && liveRow.question.type === 'SINGLE_CHOICE')) {
          continue;
        }
        const button = liveRow.controls.get(opt.id);
        if (!isEnabled(button)) {
          throw new Error('Một lựa chọn trên LMS đang bị khóa, không thể click.');
        }
        button.scrollIntoView({ behavior: 'instant', block: 'nearest' });
        button.click();
        const ok = await waitForCondition(
          () => getRow(qid)?.question.options.find((c) => c.id === opt.id)?.selected === desired,
          1600
        );
        if (!ok) {
          throw new Error('LMS chưa xác nhận lựa chọn vừa bấm. Hãy kiểm tra lại trên trang.');
        }
      }
      appliedIds.push(qid);
    }

    let submittedOnPage = false;
    if (options.submitOnPage) {
      const finalBoard = verifyBoard();
      if (isEnabled(finalBoard.submit)) {
        finalBoard.submit.scrollIntoView({ behavior: 'instant', block: 'nearest' });
        finalBoard.submit.click();
        submittedOnPage = true;
      }
    }

    return {
      ok: true,
      appliedCount: appliedIds.length,
      totalRequested: plan.size,
      submittedOnPage
    };
  }

  window.RikkeiQuizDomScanner = {
    scan,
    applyAnswers
  };
})();
