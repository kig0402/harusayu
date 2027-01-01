(() => {
  'use strict';

  const STORAGE_ENTRIES_KEY = 'harusayu-entries-v1';
  const STORAGE_SETTINGS_KEY = 'harusayu-settings-v1';
  const STORAGE_TODAY_Q_KEY = 'harusayu-today-q-v1';
  const STORAGE_AI_KEY = 'harusayu-gemini-key-v1';
  const STORAGE_AI_MODEL = 'harusayu-gemini-model-v1';
  const STORAGE_ADVICE_CACHE_KEY = 'harusayu-advice-v1';
  const STORAGE_TODAY_DRAFT_KEY = 'harusayu-today-draft-v1';
  const FB_PENDING_KEY = 'harusayu-fb-pending-v1';

  const WEEKDAYS_KO = ['일', '월', '화', '수', '목', '금', '토'];
  const WEEKDAYS_FULL_KO = ['일요일', '월요일', '화요일', '수요일', '목요일', '금요일', '토요일'];
  const SUBVIEWS = ['list', 'calendar', 'memory'];

  // ---------------- 유틸리티 ----------------
  function pad2(n) {
    return String(n).padStart(2, '0');
  }

  function toDateKey(date) {
    return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
  }

  function parseDateKey(key) {
    const [y, m, d] = String(key).split('-').map(Number);
    return new Date(y, (m || 1) - 1, d || 1);
  }

  function formatFullDateKo(dateKey) {
    const d = parseDateKey(dateKey);
    return `${d.getFullYear()}년 ${d.getMonth() + 1}월 ${d.getDate()}일`;
  }

  function formatTimeKo(ts) {
    if (!ts) return '';
    const d = new Date(ts);
    if (Number.isNaN(d.getTime())) return '';
    return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  }

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  // ---------------- 주제(category) 표기: '직접씀' → '자유소재' ----------------
  // [harusayu-free-topic] v1.8.5
  // '자유소재' = 앱 기본 질문이 아니라 '질문 직접 쓰기'로 내가 직접 쓴 질문으로 쓴 글의 주제.
  // 기존 저장 데이터(Firestore/localStorage)에는 category: '직접씀'이 남아 있으므로
  // 판정·표시는 두 값을 모두 자유소재로 취급하고, 새로 저장하는 값만 '자유소재'로 통일한다.
  const FREE_TOPIC_CATEGORY = '자유소재';
  const LEGACY_CUSTOM_CATEGORY = '직접씀';
  function isFreeTopicCategory(cat) {
    const v = String(cat || '').trim();
    return v === FREE_TOPIC_CATEGORY || v === LEGACY_CUSTOM_CATEGORY;
  }
  function displayCategory(cat) {
    const v = String(cat || '').trim();
    if (!v) return '사유';
    return isFreeTopicCategory(v) ? FREE_TOPIC_CATEGORY : v;
  }

  // ---------------- 모달을 막 표시한 입력창에 안전하게 포커스 주기 ----------------
  // [harusayu-focus-after-reveal] v1.8.5
  // Android WebView(Chromium)에서는 display:none / visibility:hidden 상태였다가 막 보이게 된
  // 입력창에 같은 태스크(클릭 핸들러 안)에서 focus()를 부르면, 포커스 이벤트는 지나가지만
  // 레이아웃·페인트가 아직이라 WebView가 IME를 붙이지 못하는 경우가 있다. 그 결과 키보드가
  // 올라오지 않고 글자를 쳐도 입력되지 않으며(이미 FocusedElement가 되어 버려 재차 focus()도
  // no-op), 손으로 한 번 더 눌러야만 살아난다. 그래서 표시 후 두 프레임(레이아웃·페인트 완료) 뒤에
  // 포커스하고, rAF가 멈춘 환경을 위해 짧은 지연 재시도를 한 번 둔다.
  function focusInputAfterReveal(input, { caretAtEnd = false } = {}) {
    if (!input) return;
    const timers = [];
    const tryFocus = () => {
      const modal = input.closest ? input.closest('.modal-backdrop') : null;
      if (modal && modal.classList.contains('hidden')) return false;
      if (input.disabled || input.readOnly) return false;
      if (document.activeElement !== input) {
        try { input.focus(); } catch (_) {}
      }
      const focused = document.activeElement === input;
      if (focused && caretAtEnd) {
        const len = String(input.value || '').length;
        try { input.setSelectionRange(len, len); } catch (_) {}
      }
      return focused;
    };
    const prev = input.__haruFocusTimers || [];
    prev.forEach((id) => { cancelAnimationFrame(id); clearTimeout(id); });
    const raf1 = requestAnimationFrame(() => {
      const raf2 = requestAnimationFrame(() => { tryFocus(); });
      timers.push(raf2);
    });
    const fallback = setTimeout(() => {
      if (document.activeElement !== input) tryFocus();
    }, 180);
    timers.push(raf1, fallback);
    input.__haruFocusTimers = timers;
  }

  let toastTimer = null;
  function showToast(msg) {
    const el = document.getElementById('toast');
    if (!el) return;
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add('hidden'), 2600);
  }

  // ---------------- 상태 ----------------
  let entries = loadJSON(STORAGE_ENTRIES_KEY, {});
  let settings = Object.assign(
    { theme: 'auto', fontSize: 'md', reminders: [], updatedAt: 0 },
    loadJSON(STORAGE_SETTINGS_KEY, {})
  );
  if (!Array.isArray(settings.reminders)) settings.reminders = [];
  if (!localStorage.getItem('harusayu-theme-auto-v1')) {
    if (settings.theme === 'light' || !settings.theme) settings.theme = 'auto';
    try { localStorage.setItem('harusayu-theme-auto-v1', '1'); } catch {}
    saveSettingsLocal();
  }

  let activeTab = 'today';
  let activeSubview = 'list';
  let calYear = new Date().getFullYear();
  let calMonth = new Date().getMonth();
  let selectedCalDateKey = toDateKey(new Date());

  // 추억 뷰에서 보고 있는 월/일 (기본 오늘)
  let memoryRefDate = new Date();

  // 현재 상세 모달에서 편집 중인 날짜 키
  let modalEditingDateKey = null;

  // 오늘의 질문 상태
  let todayQuestion = resolveTodayQuestion();

  function loadJSON(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      if (!raw) return fallback;
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : fallback;
    } catch {
      return fallback;
    }
  }

  function saveEntriesLocal() {
    try {
      localStorage.setItem(STORAGE_ENTRIES_KEY, JSON.stringify(entries));
    } catch (e) {
      console.error('Local save failed:', e);
    }
  }

  function saveSettingsLocal() {
    try {
      localStorage.setItem(STORAGE_SETTINGS_KEY, JSON.stringify(settings));
    } catch {}
  }

  // ---------------- 질문 선택 로직 ----------------
  function getQuestionsPool() {
    return Array.isArray(window.HARU_QUESTIONS) && window.HARU_QUESTIONS.length
      ? window.HARU_QUESTIONS
      : [{ id: 'q001', category: '사유', text: '오늘 내가 얻은 작은 발견은 무엇인가요?' }];
  }

  function hashString(str) {
    let h = 2166136261;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return Math.abs(h);
  }

  function getDeterministicQuestionForDate(dateKey) {
    const pool = getQuestionsPool();
    const idx = hashString(dateKey) % pool.length;
    return pool[idx];
  }

  function resolveTodayQuestion() {
    const todayKey = toDateKey(new Date());
    // 이미 오늘 기록이 저장되어 있으면 그 질문을 우선 사용
    if (entries[todayKey] && entries[todayKey].questionText) {
      return {
        id: entries[todayKey].questionId || 'custom',
        category: displayCategory(entries[todayKey].category),
        text: entries[todayKey].questionText
      };
    }
    // 오늘 날짜로 셔플해둔 질문이 있으면 사용
    const saved = loadJSON(STORAGE_TODAY_Q_KEY, null);
    if (saved && saved.date === todayKey && saved.text) {
      return {
        id: saved.id || 'q',
        category: displayCategory(saved.category),
        text: saved.text
      };
    }
    // 기본 날짜 시드 랜덤 질문
    const q = getDeterministicQuestionForDate(todayKey);
    saveTodayQuestionState(todayKey, q);
    return q;
  }

  function saveTodayQuestionState(dateKey, q) {
    try {
      localStorage.setItem(
        STORAGE_TODAY_Q_KEY,
        JSON.stringify({ date: dateKey, id: q.id, category: q.category, text: q.text })
      );
    } catch {}
  }

  function shuffleTodayQuestion() {
    const todayKey = toDateKey(new Date());
    if (entries[todayKey] && (entries[todayKey].answer || '').trim()) {
      showToast('이미 작성한 글의 질문은 변경할 수 없어요.');
      return;
    }
    const pool = getQuestionsPool();
    const candidates = pool.filter((q) => q.text !== todayQuestion.text);
    const next = candidates.length
      ? candidates[Math.floor(Math.random() * candidates.length)]
      : pool[0];

    todayQuestion = { ...next };
    saveTodayQuestionState(todayKey, todayQuestion);

    renderTodayTab();
    showToast('새로운 질문을 가져왔어요.');
  }

  // ---------------- 오늘 탭 렌더링 & 임시 저장 ----------------
  let autosaveTimer = null;
  let todayEditMode = false;

  function loadTodayDraft() {
    try {
      const raw = localStorage.getItem(STORAGE_TODAY_DRAFT_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : null;
    } catch {
      return null;
    }
  }

  function saveTodayDraft(textOverride) {
    try {
      const todayKey = toDateKey(new Date());
      const textarea = document.getElementById('todayAnswerInput');
      const text = textOverride !== undefined ? textOverride : (textarea ? textarea.value : '');
      if (!text || !text.trim()) {
        localStorage.removeItem(STORAGE_TODAY_DRAFT_KEY);
        return;
      }
      localStorage.setItem(
        STORAGE_TODAY_DRAFT_KEY,
        JSON.stringify({
          date: todayKey,
          questionId: todayQuestion?.id || 'q',
          questionText: todayQuestion?.text || '',
          category: todayQuestion?.category || '사유',
          text,
          updatedAt: Date.now()
        })
      );
    } catch {}
  }

  function clearTodayDraft() {
    try {
      localStorage.removeItem(STORAGE_TODAY_DRAFT_KEY);
    } catch {}
  }

  function renderTodayTab() {
    const now = new Date();
    const todayKey = toDateKey(now);
    const existing = entries[todayKey];
    const draft = loadTodayDraft();
    const isDraftNewer = Boolean(
      draft &&
      draft.date === todayKey &&
      (!existing || (draft.updatedAt || 0) > (existing.updatedAt || 0))
    );
    if (draft && draft.date === todayKey && !isDraftNewer) {
      clearTodayDraft();
    }
    const hasDraftForToday = Boolean(
      isDraftNewer &&
      (draft.text || '').trim().length > 0 &&
      draft.text !== (existing?.answer || '')
    );
    const hasTodayEntry = Boolean(existing && (existing.answer || '').trim().length > 0);

    document.getElementById('todayDateLabel').textContent = formatFullDateKo(todayKey);
    document.getElementById('todayWeekdayLabel').textContent = WEEKDAYS_FULL_KO[now.getDay()];

    if (hasDraftForToday && draft.questionText) {
      todayQuestion = {
        id: draft.questionId || 'custom',
        category: displayCategory(draft.category),
        text: draft.questionText
      };
      todayEditMode = true;
    } else if (existing && existing.questionText) {
      todayQuestion = {
        id: existing.questionId || 'custom',
        category: displayCategory(existing.category),
        text: existing.questionText
      };
    }

    document.getElementById('questionCategoryBadge').textContent = displayCategory(todayQuestion.category);
    document.getElementById('todayQuestionText').textContent = todayQuestion.text;

    // 이미 쓴 글이 있으면 질문 변경 버튼(다른 질문 받기 / 직접 쓰기) 숨김
    const qActions = document.getElementById('todayQuestionActions');
    if (qActions) qActions.classList.toggle('hidden', hasTodayEntry && !hasDraftForToday);

    const textarea = document.getElementById('todayAnswerInput');
    const answerText = hasDraftForToday ? draft.text : (existing ? existing.answer || '' : '');
    if (textarea.value !== answerText && document.activeElement !== textarea) {
      textarea.value = answerText;
    }

    // 초기 작성 중이거나 '수정' 버튼을 눌렀을 때(또는 임시 저장 복원 시) 편집 가능 + '저장하기' 표시
    const isEditing = !hasTodayEntry || todayEditMode || hasDraftForToday;
    textarea.readOnly = !isEditing;

    const btnSave = document.getElementById('btnSaveToday');
    const btnEdit = document.getElementById('btnEditToday');
    if (btnSave) btnSave.classList.toggle('hidden', !isEditing);
    if (btnEdit) btnEdit.classList.toggle('hidden', isEditing);

    updateTodayCharCount(textarea.value);

    const statusEl = document.getElementById('todaySaveStatus');
    if (hasDraftForToday) {
      statusEl.textContent = '임시 저장됨 (이어 쓰기)';
      statusEl.classList.add('saved');
    } else if (existing && existing.updatedAt) {
      statusEl.textContent = `${formatTimeKo(existing.updatedAt)} 저장됨`;
      statusEl.classList.add('saved');
    } else {
      statusEl.textContent = '작성 시작하기';
      statusEl.classList.remove('saved');
    }
  }

  function updateTodayCharCount(text) {
    document.getElementById('todayCharCount').textContent = String((text || '').length);
  }

  function saveTodayAnswer(showFeedback = false) {
    const todayKey = toDateKey(new Date());
    const textarea = document.getElementById('todayAnswerInput');
    const text = textarea.value;
    const trimmed = text.trim();

    if (!trimmed) {
      if (entries[todayKey]) {
        delete entries[todayKey];
        saveEntriesLocal();
        scheduleFirebaseSync([todayKey], true);
      }
      document.getElementById('todaySaveStatus').textContent = '작성 시작하기';
      document.getElementById('todaySaveStatus').classList.remove('saved');
      if (showFeedback) showToast('오늘의 기록을 비웠어요.');
      updateStats();
      return;
    }

    const nowTs = Date.now();
    const prev = entries[todayKey];
    entries[todayKey] = {
      date: todayKey,
      questionId: todayQuestion.id || 'q',
      questionText: todayQuestion.text,
      category: todayQuestion.category || '사유',
      answer: text,
      advice: prev?.advice || null,
      createdAt: prev?.createdAt || nowTs,
      updatedAt: nowTs
    };

    saveEntriesLocal();
    scheduleFirebaseSync([todayKey]);
    if (showFeedback) {
      clearTodayDraft();
    } else {
      saveTodayDraft(text);
    }

    const statusEl = document.getElementById('todaySaveStatus');
    statusEl.textContent = showFeedback ? `${formatTimeKo(nowTs)} 저장됨` : '임시 저장됨';
    statusEl.classList.add('saved');
    updateStats();

    if (showFeedback) {
      showToast('오늘의 사유를 저장했어요.');
    }
  }

  // ---------------- 탭 & 서브뷰 전환 ----------------
  function switchTab(tabName) {
    if (activeTab === 'today' && tabName !== 'today') {
      const todayInput = document.getElementById('todayAnswerInput');
      if (todayInput && !todayInput.readOnly && todayInput.value.trim()) {
        saveTodayDraft(todayInput.value);
      }
    }
    if (tabName !== 'settings') lastNonSettingsTab = tabName;
    activeTab = tabName;
    document.querySelectorAll('.tab-panel').forEach((el) => el.classList.remove('active'));

    if (tabName === 'today') {
      todayEditMode = false;
      document.getElementById('tabToday').classList.add('active');
      renderTodayTab();
      if (isDesktopMode()) {
        selectedPcDateKey = null;
        renderPcDetailPane();
      }
    } else if (tabName === 'records') {
      document.getElementById('tabRecords').classList.add('active');
      renderActiveSubview();
      if (isDesktopMode()) renderPcDetailPane();
    } else if (tabName === 'stats') {
      document.getElementById('tabStats').classList.add('active');
      updateStats();
      if (isDesktopMode()) renderPcDetailPane();
    } else if (tabName === 'settings') {
      document.getElementById('tabSettings').classList.add('active');
      updateFirebaseUI();
      updateAiSettingsUI();
      renderReminders();
      if (isDesktopMode()) renderPcDetailPane();
    }
    syncBottomNavActive();
    syncPcSidebarActive();
    navSyncView();
  }

  let lastNonSettingsTab = 'today';

  function syncBottomNavActive() {
    document.querySelectorAll('#bottomNavMain .bottom-nav-btn').forEach((btn) => {
      const t = btn.dataset.tab;
      const sv = btn.dataset.subview;
      const isActive = t === 'records' ? (activeTab === 'records' && activeSubview === sv) : activeTab === t;
      btn.classList.toggle('active', isActive);
    });
    const settingsBtn = document.getElementById('btnSettingsOpen');
    if (settingsBtn) settingsBtn.classList.toggle('active', activeTab === 'settings');
  }

  function switchSubview(subviewName) {
    if (!SUBVIEWS.includes(subviewName)) return;
    activeSubview = subviewName;
    document.querySelectorAll('.subview-panel').forEach((p) => p.classList.remove('active'));
    if (subviewName === 'list') document.getElementById('subviewList').classList.add('active');
    if (subviewName === 'calendar') document.getElementById('subviewCalendar').classList.add('active');
    if (subviewName === 'memory') document.getElementById('subviewMemory').classList.add('active');
    renderActiveSubview();
    syncBottomNavActive();
    syncPcSidebarActive();
    navSyncView();
  }

  function resetSubviewToToday(subviewName) {
    const n = new Date();
    if (subviewName === 'calendar') {
      scrollToCalendarMonth(`${n.getFullYear()}-${pad2(n.getMonth() + 1)}`, true);
      showToast('오늘 날짜로 이동했어요.');
    } else if (subviewName === 'memory') {
      memoryRefDate = n;
      renderMemoryView();
      showToast('오늘 날짜의 추억으로 이동했어요.');
    } else if (subviewName === 'list') {
      selectedThemeCategory = '전체';
      selectedThemeKeyword = '';
      renderListView();
      const listPanel = document.getElementById('subviewList');
      if (listPanel) listPanel.scrollTo({ top: 0, behavior: 'smooth' });
      showToast('최신 기록으로 이동했어요.');
    }
  }

  function renderActiveSubview() {
    if (activeSubview === 'list') renderListView();
    else if (activeSubview === 'calendar') renderCalendarView();
    else if (activeSubview === 'memory') renderMemoryView();
  }

  // ---------------- 기록 1: 목록 뷰 (Day One 스타일) ----------------
  function getSortedEntries() {
    return Object.values(entries)
      .filter((e) => e && e.date && (e.answer || '').trim().length > 0)
      .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
  }

  let selectedThemeCategory = '전체';
  let selectedThemeKeyword = '';

  const THEME_KEYWORDS = [
    { id: '일·번아웃', terms: ['일', '직장', '워라밸', '번아웃', '회복', '보람', '도전'] },
    { id: '돈·소비', terms: ['돈', '소비', '사치', '가치', '자산', '물건', '비움'] },
    { id: '관계·거리', terms: ['관계', '사람', '타인', '대화', '거리', '배려', '미움', '사과', '칭찬'] },
    { id: '가족', terms: ['부모', '가족', '어른', '집'] },
    { id: '나·자존감', terms: ['나답', '비교', '완벽', '용기', '원칙', '선택', '후회', '행복'] },
    { id: '불안·쉼', terms: ['불안', '걱정', '고독', '외로움', '여백', '잠', '밤', '쉼', '디톡스'] },
    { id: '여행·계절', terms: ['여행', '계절', '풍경', '산책', '비', '날씨', '바다'] },
    { id: '책·취향', terms: ['책', '영화', '음악', '취향', '소울푸드', '커피', '글', '단어'] },
    { id: '기억·시간', terms: ['기억', '시간', '추억', '과거', '미래', '나이', '10년'] }
  ];

  function renderListThemeFilterBar(allList) {
    const filterBar = document.getElementById('listThemeFilterBar');
    if (!filterBar) return;
    if (allList.length === 0) {
      filterBar.innerHTML = '';
      filterBar.classList.add('hidden');
      return;
    }
    filterBar.classList.remove('hidden');

    const catCounts = new Map();
    allList.forEach((item) => {
      // 기존 '직접씀' 데이터와 새 '자유소재' 데이터를 같은 칩으로 합산한다.
      const cat = displayCategory(item.category);
      catCounts.set(cat, (catCounts.get(cat) || 0) + 1);
    });

    const baseCats = ['에세이', '관점', '사유', '발견', '일상', '취향', '관계', '기억'];
    const extraCats = Array.from(catCounts.keys()).filter((c) => !baseCats.includes(c));
    const orderedCats = ['전체', ...baseCats.filter((c) => catCounts.has(c)), ...extraCats];

    const catChipsHtml = orderedCats
      .map((cat) => {
        const count = cat === '전체' ? allList.length : (catCounts.get(cat) || 0);
        const active = selectedThemeCategory === cat ? ' active' : '';
        return `<button type="button" class="theme-chip${active}" data-theme-cat="${escapeHtml(cat)}">${escapeHtml(cat)} (${count})</button>`;
      })
      .join('');

    const kwChipsHtml = THEME_KEYWORDS.map((kw) => {
      const active = selectedThemeKeyword === kw.id ? ' active' : '';
      return `<button type="button" class="theme-kw-chip${active}" data-theme-kw="${escapeHtml(kw.id)}">#${escapeHtml(kw.id)}</button>`;
    }).join('');

    filterBar.innerHTML = `
      <div class="theme-chip-row">${catChipsHtml}</div>
      <div class="theme-chip-row">${kwChipsHtml}</div>
    `;

    filterBar.querySelectorAll('.theme-chip').forEach((btn) => {
      btn.addEventListener('click', () => {
        selectedThemeCategory = btn.dataset.themeCat || '전체';
        renderListView();
      });
    });

    filterBar.querySelectorAll('.theme-kw-chip').forEach((btn) => {
      btn.addEventListener('click', () => {
        const kw = btn.dataset.themeKw || '';
        selectedThemeKeyword = selectedThemeKeyword === kw ? '' : kw;
        renderListView();
      });
    });
  }

  // [harusayu-list-score-pill] 목록 카드 우측 배지(자유소재 태그 + AI 평가 점수)
  function getEntryAdviceScoreValue(advice) {
    const raw = advice?.score;
    if (raw === null || raw === undefined || raw === '' || typeof raw === 'boolean') return null;
    const n = Number(raw);
    if (!Number.isFinite(n) || n < 0 || n > 100) return null;
    return Math.round(n);
  }

  function buildEntryCardBadgesHtml(item) {
    const score = getEntryAdviceScoreValue(item?.advice);
    // [harusayu-free-topic] 구 데이터 '직접씀'도 자유소재로 판정·표시한다.
    const isCustom = isFreeTopicCategory(item?.category);
    if (score === null && !isCustom) return '';
    return `<div class="entry-card-badges">${isCustom ? `<span class="entry-card-tag">${FREE_TOPIC_CATEGORY}</span>` : ''}${score !== null ? `<span class="top5-score-pill entry-score-pill">${score}점</span>` : ''}</div>`;
  }

  function renderListView() {
    const container = document.getElementById('listEntriesContainer');
    const allList = getSortedEntries();
    renderListThemeFilterBar(allList);

    if (allList.length === 0) {
      container.innerHTML = `
        <div class="empty-state">
          <div class="empty-state-icon">✍️</div>
          <p class="empty-state-title">아직 남긴 사유가 없어요</p>
          <p class="empty-state-desc">‘오늘’ 탭에서 가벼운 질문 하나에<br/>짧은 생각을 적어보세요.</p>
        </div>
      `;
      navSyncView();
      return;
    }

    let list = allList;
    if (selectedThemeCategory !== '전체') {
      // '자유소재' 칩은 기존 '직접씀' 저장 글도 함께 보여 준다.
      const wantCat = displayCategory(selectedThemeCategory);
      list = list.filter((item) => displayCategory(item.category) === wantCat);
    }
    if (selectedThemeKeyword) {
      const kwObj = THEME_KEYWORDS.find((k) => k.id === selectedThemeKeyword);
      const terms = kwObj ? kwObj.terms : [selectedThemeKeyword];
      list = list.filter((item) => {
        const hay = `${item.questionText || ''} ${item.answer || ''} ${item.category || ''} ${displayCategory(item.category)}`;
        return terms.some((t) => hay.includes(t));
      });
    }

    if (list.length === 0) {
      container.innerHTML = `
        <div class="empty-state">
          <div class="empty-state-icon">🏷️</div>
          <p class="empty-state-title">해당 주제·키워드의 기록이 아직 없어요</p>
          <p class="empty-state-desc">다른 태그를 선택하거나 ‘전체’를 눌러보세요.</p>
        </div>
      `;
      navSyncView();
      return;
    }

    // 월별 그룹핑
    const groups = new Map();
    list.forEach((item) => {
      const [y, m] = item.date.split('-');
      const ymKey = `${y}년 ${Number(m)}월`;
      if (!groups.has(ymKey)) groups.set(ymKey, []);
      groups.get(ymKey).push(item);
    });

    let html = '';
    groups.forEach((items, ymLabel) => {
      html += `<section class="month-group-section"><h2 class="month-group-title">${escapeHtml(ymLabel)}</h2><div class="entry-list">`;
      items.forEach((item) => {
        const d = parseDateKey(item.date);
        const weekday = WEEKDAYS_KO[d.getDay()];
        const dayStr = pad2(d.getDate());
        const timeStr = formatTimeKo(item.updatedAt || item.createdAt);
        const charLen = (item.answer || '').trim().length;
        const badgesHtml = buildEntryCardBadgesHtml(item);
        const categoryLabel = isFreeTopicCategory(item.category) ? '' : ` · ${escapeHtml(item.category || '사유')}`;
        html += `
          <article class="entry-card" data-date="${escapeHtml(item.date)}">
            <div class="entry-date-badge">
              <span class="badge-weekday">${weekday}</span>
              <span class="badge-day">${dayStr}</span>
            </div>
            <div class="entry-card-content">
              <div class="entry-card-head">
                <p class="entry-card-question">${escapeHtml(item.questionText || '')}</p>
                ${badgesHtml}
              </div>
              <p class="entry-card-answer">${escapeHtml(item.answer || '')}</p>
              <div class="entry-card-meta">${timeStr ? timeStr + ' · ' : ''}${charLen}자${categoryLabel}</div>
            </div>
          </article>
        `;
      });
      html += '</div></section>';
    });

    container.innerHTML = html;
    container.querySelectorAll('.entry-card').forEach((card) => {
      card.addEventListener('click', () => openEntryModal(card.dataset.date));
    });

    requestAnimationFrame(() => {
      const listPanel = document.getElementById('subviewList');
      const filterBar = listPanel?.querySelector('.theme-filter-bar');
      if (listPanel && filterBar) {
        listPanel.style.setProperty('--list-filter-h', `${filterBar.offsetHeight}px`);
      }
    });
    navSyncView();
  }

  // ---------------- 기록 2: 캘린더 뷰 (Day One 상하 스크롤 월별 구분 + 년월 점프) ----------------
  let calRangeStart = null;
  let calRangeEnd = null;
  let pickerYear = new Date().getFullYear();

  function scrollToCalendarMonth(ymKey, smooth = false) {
    const panel = document.getElementById('subviewCalendar');
    const target = panel?.querySelector(`.cal-month-section[data-ym="${ymKey}"]`);
    if (!panel || !target) return;
    const stickyHeader = panel.querySelector('.sticky-weekdays');
    const offset = stickyHeader ? stickyHeader.offsetHeight + 4 : 0;
    panel.scrollTo({
      top: Math.max(0, target.offsetTop - offset),
      behavior: smooth ? 'smooth' : 'auto'
    });
  }

  function renderCalendarView(targetYm = null) {
    const container = document.getElementById('calendarMonthsContainer');
    const now = new Date();
    const todayKey = toDateKey(now);
    const currentYm = `${now.getFullYear()}-${pad2(now.getMonth() + 1)}`;

    // 시작 월: 앱 시작 월(2026년 12월)부터, 더 오래된 기록이 실제로 있으면 그 월까지 포함
    const defaultStart = new Date(2026, 11, 1);
    if (!calRangeStart || calRangeStart > defaultStart) {
      calRangeStart = defaultStart;
    }
    const defaultEnd = new Date(now.getFullYear(), now.getMonth() + 1, 1);
    if (!calRangeEnd || calRangeEnd < defaultEnd) {
      calRangeEnd = defaultEnd;
    }

    const sorted = getSortedEntries();
    if (sorted.length > 0) {
      const oldest = parseDateKey(sorted[sorted.length - 1].date);
      const oldestMonth = new Date(oldest.getFullYear(), oldest.getMonth(), 1);
      if (oldestMonth < calRangeStart) calRangeStart = oldestMonth;
      const newest = parseDateKey(sorted[0].date);
      const newestMonth = new Date(newest.getFullYear(), newest.getMonth(), 1);
      if (newestMonth > calRangeEnd) calRangeEnd = newestMonth;
    }

    if (targetYm) {
      const [ty, tm] = targetYm.split('-').map(Number);
      const tDate = new Date(ty, tm - 1, 1);
      if (tDate < calRangeStart) calRangeStart = tDate;
      if (tDate > calRangeEnd) calRangeEnd = tDate;
    }

    let html = '';
    const cursor = new Date(calRangeStart.getFullYear(), calRangeStart.getMonth(), 1);
    while (cursor <= calRangeEnd) {
      const y = cursor.getFullYear();
      const m = cursor.getMonth();
      const ymKey = `${y}-${pad2(m + 1)}`;
      const firstDay = new Date(y, m, 1).getDay();
      const daysInMonth = new Date(y, m + 1, 0).getDate();

      html += `<section class="cal-month-section" data-ym="${ymKey}">`;
      html += `<button type="button" class="cal-month-title" data-ym="${ymKey}">${y}년 ${m + 1}월 <span class="cal-month-caret">▾</span></button>`;
      html += `<div class="calendar-grid">`;

      for (let i = 0; i < firstDay; i++) {
        html += '<div class="cal-cell empty"></div>';
      }
      for (let day = 1; day <= daysInMonth; day++) {
        const key = `${ymKey}-${pad2(day)}`;
        const hasEntry = Boolean(entries[key] && (entries[key].answer || '').trim());
        const isToday = key === todayKey;
        const classes = ['cal-cell'];
        if (hasEntry) classes.push('has-entry');
        if (isToday) classes.push('is-today');
        html += `<button type="button" class="${classes.join(' ')}" data-date="${key}">${day}</button>`;
      }

      html += `</div></section>`;
      cursor.setMonth(cursor.getMonth() + 1);
    }

    container.innerHTML = html;
    container.querySelectorAll('.cal-cell.has-entry[data-date]').forEach((btn) => {
      btn.addEventListener('click', () => openEntryModal(btn.dataset.date));
    });
    container.querySelectorAll('.cal-month-title').forEach((btn) => {
      btn.addEventListener('click', () => {
        const [y] = btn.dataset.ym.split('-').map(Number);
        openMonthPicker(y);
      });
    });

    const scrollTarget = targetYm || currentYm;
    requestAnimationFrame(() => scrollToCalendarMonth(scrollTarget, Boolean(targetYm)));
  }

  function openMonthPicker(initialYear) {
    pickerYear = initialYear || new Date().getFullYear();
    renderMonthPicker();
    document.getElementById('monthPickerModal').classList.remove('hidden');
  }

  function renderMonthPicker() {
    document.getElementById('pickerYearLabel').textContent = `${pickerYear}년`;
    const grid = document.getElementById('pickerMonthsGrid');
    const now = new Date();
    const curY = now.getFullYear();
    const curM = now.getMonth() + 1;

    // 해당 연도에 기록이 있는 월 체크
    const monthsWithEntries = new Set();
    Object.values(entries).forEach((e) => {
      if (e && e.date && (e.answer || '').trim()) {
        const [ey, em] = e.date.split('-').map(Number);
        if (ey === pickerYear) monthsWithEntries.add(em);
      }
    });

    let html = '';
    for (let m = 1; m <= 12; m++) {
      const classes = ['picker-month-btn'];
      if (pickerYear === curY && m === curM) classes.push('is-current');
      if (monthsWithEntries.has(m)) classes.push('has-entries');
      html += `<button type="button" class="${classes.join(' ')}" data-month="${m}">${m}월</button>`;
    }
    grid.innerHTML = html;

    grid.querySelectorAll('.picker-month-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const m = Number(btn.dataset.month);
        const ymKey = `${pickerYear}-${pad2(m)}`;
        document.getElementById('monthPickerModal').classList.add('hidden');
        renderCalendarView(ymKey);
      });
    });
  }

  // ---------------- 기록 3: 추억 뷰 (5년 일기장 · 끊김 없는 캐러셀) ----------------
  function getMemoriesForMonthDay(month, day) {
    const suffix = `-${pad2(month)}-${pad2(day)}`;
    return Object.values(entries)
      .filter((e) => e && e.date && e.date.endsWith(suffix) && (e.answer || '').trim())
      .map((e) => ({
        ...e,
        year: Number(e.date.slice(0, 4))
      }))
      .sort((a, b) => b.year - a.year); // 올해 -> 과거 년도 순
  }

  function buildMemorySlideHtml(dateObj) {
    const m = dateObj.getMonth() + 1;
    const d = dateObj.getDate();
    const memories = getMemoriesForMonthDay(m, d);
    const currentYear = new Date().getFullYear();

    if (memories.length === 0) {
      return `
        <div class="empty-state">
          <div class="empty-state-icon">🕰️</div>
          <p class="empty-state-title">${m}월 ${d}일의 기록이 아직 없어요</p>
          <p class="empty-state-desc">좌우로 스와이프해 다른 날짜의 추억을 보거나,<br/>오늘의 생각을 남기면 내년 이맘때 다시 만날 수 있어요.</p>
        </div>
      `;
    }

    return memories
      .map((item) => {
        const diff = currentYear - item.year;
        const agoText = diff === 0 ? '올해' : diff > 0 ? `${diff}년 전 오늘` : `${Math.abs(diff)}년 후`;
        return `
          <article class="memory-year-card" data-date="${escapeHtml(item.date)}">
            <div class="memory-year-top">
              <span class="memory-year-badge">${item.year}년</span>
              <span class="memory-years-ago">${agoText}</span>
            </div>
            <p class="memory-question">Q. ${escapeHtml(item.questionText || '')}</p>
            <p class="memory-answer">${escapeHtml(item.answer)}</p>
          </article>
        `;
      })
      .join('');
  }

  function bindMemorySlideClicks(slideEl) {
    if (!slideEl) return;
    slideEl.querySelectorAll('.memory-year-card').forEach((card) => {
      card.addEventListener('click', () => openEntryModal(card.dataset.date));
    });
  }

  let memAnimating = false;

  function isMemoryAtOrAfterToday() {
    return toDateKey(memoryRefDate) >= toDateKey(new Date());
  }

  function renderMemoryView() {
    const today = new Date();
    if (toDateKey(memoryRefDate) > toDateKey(today)) {
      memoryRefDate = new Date(today.getFullYear(), today.getMonth(), today.getDate());
    }
    const atToday = isMemoryAtOrAfterToday();

    const prevDate = new Date(memoryRefDate.getFullYear(), memoryRefDate.getMonth(), memoryRefDate.getDate() - 1);
    const nextDate = new Date(memoryRefDate.getFullYear(), memoryRefDate.getMonth(), memoryRefDate.getDate() + 1);

    const m = memoryRefDate.getMonth() + 1;
    const d = memoryRefDate.getDate();
    document.getElementById('memDateTitle').textContent = `${m}월 ${d}일`;

    const nextBtn = document.getElementById('btnMemNextDay');
    if (nextBtn) nextBtn.disabled = atToday;

    const prevSlide = document.getElementById('memSlidePrev');
    const currSlide = document.getElementById('memSlideCurr');
    const nextSlide = document.getElementById('memSlideNext');
    const track = document.getElementById('memoryCarouselTrack');

    if (prevSlide && currSlide && nextSlide && track) {
      prevSlide.innerHTML = buildMemorySlideHtml(prevDate);
      currSlide.innerHTML = buildMemorySlideHtml(memoryRefDate);
      nextSlide.innerHTML = atToday ? '' : buildMemorySlideHtml(nextDate);
      bindMemorySlideClicks(currSlide);

      track.classList.remove('is-animating');
      track.style.transform = 'translate3d(-33.333333%, 0, 0)';
    }
    navSyncView();
  }

  function animateMemoryShift(deltaDays) {
    if (memAnimating) return;
    if (deltaDays > 0 && isMemoryAtOrAfterToday()) return;
    const track = document.getElementById('memoryCarouselTrack');
    if (!track) return;

    memAnimating = true;
    track.classList.add('is-animating');
    // deltaDays < 0 (어제): 왼쪽 슬라이드(0%)가 들어옴
    // deltaDays > 0 (내일): 오른쪽 슬라이드(-66.666667%)가 들어옴
    track.style.transform = deltaDays < 0 ? 'translate3d(0%, 0, 0)' : 'translate3d(-66.666667%, 0, 0)';

    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      track.removeEventListener('transitionend', finish);
      memoryRefDate = new Date(
        memoryRefDate.getFullYear(),
        memoryRefDate.getMonth(),
        memoryRefDate.getDate() + deltaDays
      );
      renderMemoryView();
      memAnimating = false;
    };
    track.addEventListener('transitionend', finish);
    setTimeout(finish, 260);
  }

  // ---------------- 스와이프 제스처 (부드러운 1:1 드래그 캐러셀, 스프링 없음) ----------------
  function setupSwipeGestures() {
    const viewport = document.getElementById('memoryCarouselViewport');
    const track = document.getElementById('memoryCarouselTrack');
    if (!viewport || !track) return;

    let startX = 0;
    let startY = 0;
    let currentDx = 0;
    let lockMode = null; // 'h' | 'v' | null
    let tracking = false;

    viewport.addEventListener(
      'touchstart',
      (e) => {
        if (memAnimating || e.touches.length !== 1) return;
        startX = e.touches[0].clientX;
        startY = e.touches[0].clientY;
        currentDx = 0;
        lockMode = null;
        tracking = true;
        track.classList.remove('is-animating');
      },
      { passive: true }
    );

    viewport.addEventListener(
      'touchmove',
      (e) => {
        if (!tracking || e.touches.length !== 1) return;
        const dx = e.touches[0].clientX - startX;
        const dy = e.touches[0].clientY - startY;

        if (!lockMode) {
          if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
          lockMode = Math.abs(dx) > Math.abs(dy) * 1.1 ? 'h' : 'v';
        }
        if (lockMode !== 'h') return;

        // 오늘 날짜에서는 미래(다음 날) 방향 스와이프 차단
        if (dx < 0 && isMemoryAtOrAfterToday()) {
          currentDx = 0;
          track.style.transform = 'translate3d(-33.333333%, 0, 0)';
          return;
        }

        currentDx = dx;
        track.style.transform = `translate3d(calc(-33.333333% + ${dx}px), 0, 0)`;
      },
      { passive: true }
    );

    const endDrag = () => {
      if (!tracking) return;
      tracking = false;
      if (lockMode !== 'h') return;

      const threshold = Math.min(80, viewport.clientWidth * 0.2);
      if (currentDx > threshold) {
        // 좌 -> 우 드래그: 왼쪽에 있던 어제(-1일)로 이동
        animateMemoryShift(-1);
      } else if (currentDx < -threshold && !isMemoryAtOrAfterToday()) {
        // 우 -> 좌 드래그: 오른쪽에 있던 내일(+1일)로 이동 (오늘 이후 차단)
        animateMemoryShift(1);
      } else {
        // 임계치 미만: 현재 위치로 부드럽게 복귀 (튕김 없음)
        track.classList.add('is-animating');
        track.style.transform = 'translate3d(-33.333333%, 0, 0)';
      }
    };

    viewport.addEventListener('touchend', endDrag, { passive: true });
    viewport.addEventListener('touchcancel', endDrag, { passive: true });
  }

  // ---------------- 모달: 기록 상세 / 편집 ----------------
  function autoResizeQuestionTextarea() {
    const qInput = document.getElementById('entryModalQuestionInput');
    if (!qInput) return;
    qInput.style.height = 'auto';
    qInput.style.height = `${Math.max(24, qInput.scrollHeight)}px`;
  }

  function setEntryModalEditMode(isEditing) {
    const modal = document.getElementById('entryModal');
    const qInput = document.getElementById('entryModalQuestionInput');
    const aInput = document.getElementById('entryModalAnswerInput');
    const btnEdit = document.getElementById('btnEditEntryModal');
    const btnSave = document.getElementById('btnSaveEntryModal');

    if (modal) modal.classList.toggle('is-editing', isEditing);
    if (qInput) qInput.readOnly = true; // 한 번 쓴 글의 질문은 고정 유지
    if (aInput) aInput.readOnly = !isEditing;
    if (btnEdit) btnEdit.classList.toggle('hidden', isEditing);
    if (btnSave) btnSave.classList.toggle('hidden', !isEditing);
    if (isEditing) requestAnimationFrame(autoResizeQuestionTextarea);
  }

  function openEntryModal(dateKey) {
    // PC 3단 레이아웃에서는 우측 상세 패널에 바로 표시
    if (isDesktopMode()) {
      selectedPcDateKey = dateKey;
      pcDetailEditMode = false;
      highlightPcSelectedDate();
      renderPcDetailPane();
      navSyncView();
      return;
    }

    modalEditingDateKey = dateKey;
    const entry = entries[dateKey];
    const hasEntry = Boolean(entry && (entry.answer || '').trim());
    const d = parseDateKey(dateKey);

    document.getElementById('entryModalDate').textContent = `${formatFullDateKo(dateKey)} (${WEEKDAYS_KO[d.getDay()]})`;

    const qBox = document.querySelector('#entryModal .entry-modal-question-box');
    const qInput = document.getElementById('entryModalQuestionInput');
    const aInput = document.getElementById('entryModalAnswerInput');

    if (hasEntry && entry.questionText) {
      qBox?.classList.remove('hidden');
      document.getElementById('entryModalCategory').textContent = displayCategory(entry.category);
      qInput.value = entry.questionText;
    } else {
      qBox?.classList.add('hidden');
      document.getElementById('entryModalCategory').textContent = '자유';
      qInput.value = '';
    }

    aInput.value = entry?.answer || '';
    document.getElementById('btnDeleteEntry').classList.toggle('hidden', !entry);

    // 쓴 글을 열람할 때는 기본 읽기 모드 + '수정' 버튼 표시
    setEntryModalEditMode(!hasEntry);

    updateEntryModalMeta();
    document.getElementById('entryModal').classList.remove('hidden');
    requestAnimationFrame(autoResizeQuestionTextarea);

    if (!hasEntry) {
      // [harusayu-focus-after-reveal] 막 보인 모달 입력창은 다음 프레임(레이아웃·페인트 뒤)에 포커스한다.
      focusInputAfterReveal(aInput, { caretAtEnd: true });
    }
  }

  function updateEntryModalMeta() {
    const val = document.getElementById('entryModalAnswerInput').value;
    document.getElementById('entryModalMeta').textContent = `${val.length}자`;
  }

  function closeEntryModal() {
    document.getElementById('entryModal').classList.add('hidden');
    modalEditingDateKey = null;
  }

  // ---------------- 모달: 질문 직접 쓰기 (오늘 탭) ----------------
  // [harusayu-focus-after-reveal] 모달을 열 때는 열기 → 다음 프레임에 포커스 순으로 진행한다.
  function openCustomQModal() {
    const modal = document.getElementById('customQModal');
    const input = document.getElementById('customQInput');
    if (!modal || !input) return;
    // 모달이 열려 있는 동안에는 글쓰기 집중 모드(body.kb-open)로 전환하지 않는다.
    // (키보드가 올라올 때 배경 헤더·탭·질문 영역이 display:none으로 숨겨지며
    //  리플로우가 일어나 입력 포커스가 끊기는 Android WebView 문제 방지)
    document.body.classList.remove('kb-open');
    // 모달을 열 때마다 입력이 막혀 있지 않은지 명시적으로 보장한다.
    input.disabled = false;
    input.readOnly = false;
    input.value = todayQuestion.text;
    modal.classList.remove('hidden');
    // v1.8.2의 '클릭 핸들러 안 동기 focus'는 모달이 display:none → flex로 바뀐 같은 태스크라
    // Android WebView에서 포커스/IME가 붙지 않는 사례가 있었다(키보드 안 올라옴·글자 안 침).
    // v1.8.5부터는 모달이 화면에 나타난 다음 두 프레임 뒤에 포커스하고 커서를 끝으로 옮긴다.
    focusInputAfterReveal(input, { caretAtEnd: true });
  }

  function blurCustomQInput() {
    const input = document.getElementById('customQInput');
    if (input && document.activeElement === input) {
      try { input.blur(); } catch (_) {}
    }
  }

  function closeCustomQModal() {
    const modal = document.getElementById('customQModal');
    if (modal) modal.classList.add('hidden');
    blurCustomQInput();
  }

  function saveEntryModal() {
    if (!modalEditingDateKey) return;
    const qText = document.getElementById('entryModalQuestionInput').value.trim();
    const aText = document.getElementById('entryModalAnswerInput').value;
    const prev = entries[modalEditingDateKey];

    if (!aText.trim()) {
      delete entries[modalEditingDateKey];
      saveEntriesLocal();
      scheduleFirebaseSync([modalEditingDateKey], true);
      showToast('빈 기록을 삭제했어요.');
    } else {
      const nowTs = Date.now();
      entries[modalEditingDateKey] = {
        date: modalEditingDateKey,
        questionId: prev?.questionId || 'custom',
        questionText: qText,
        category: document.getElementById('entryModalCategory').textContent || '사유',
        answer: aText,
        advice: prev?.advice || null,
        createdAt: prev?.createdAt || nowTs,
        updatedAt: nowTs
      };
      saveEntriesLocal();
      scheduleFirebaseSync([modalEditingDateKey]);
      showToast('기록을 저장했어요.');
    }

    if (modalEditingDateKey === toDateKey(new Date())) {
      clearTimeout(autosaveTimer);
      clearTodayDraft();
      todayEditMode = false;
      renderTodayTab();
    }
    if (activeTab === 'records') {
      renderActiveSubview();
    }
    updateStats();
    closeEntryModal();
  }

  let pendingDeleteCallback = null;

  function openDeleteConfirmModal(dateKey, onConfirm) {
    const modal = document.getElementById('deleteConfirmModal');
    const descEl = document.getElementById('deleteConfirmDesc');
    if (!modal) {
      if (confirm('이 날의 기록을 정말 삭제할까요?')) onConfirm();
      return;
    }
    const d = parseDateKey(dateKey);
    if (descEl) {
      descEl.innerHTML = `${escapeHtml(formatFullDateKo(dateKey))} (${WEEKDAYS_KO[d.getDay()]})의 기록을 삭제합니다.<br/>삭제한 글은 되돌릴 수 없습니다.`;
    }
    pendingDeleteCallback = onConfirm;
    modal.classList.remove('hidden');
  }

  function closeDeleteConfirmModal() {
    const modal = document.getElementById('deleteConfirmModal');
    if (modal) modal.classList.add('hidden');
    pendingDeleteCallback = null;
  }

  function deleteEntryModal() {
    if (!modalEditingDateKey || !entries[modalEditingDateKey]) return;
    const targetKey = modalEditingDateKey;
    openDeleteConfirmModal(targetKey, () => {
      if (!entries[targetKey]) return;
      delete entries[targetKey];
      saveEntriesLocal();
      scheduleFirebaseSync([targetKey], true);

      if (targetKey === toDateKey(new Date())) {
        clearTimeout(autosaveTimer);
        clearTodayDraft();
        todayEditMode = false;
        renderTodayTab();
      }
      if (activeTab === 'records') renderActiveSubview();
      updateStats();
      closeEntryModal();
      showToast('기록을 삭제했어요.');
    });
  }

  // ---------------- 검색 모달 ----------------
  function openSearchModal() {
    document.getElementById('searchModal').classList.remove('hidden');
    const input = document.getElementById('searchInput');
    input.value = '';
    document.getElementById('btnSearchClear').classList.add('hidden');
    renderSearchResults('');
    // [harusayu-focus-after-reveal] 막 보인 모달 입력창은 다음 프레임에 포커스한다.
    focusInputAfterReveal(input);
  }

  function renderSearchResults(query) {
    const container = document.getElementById('searchResultsContainer');
    const q = query.trim().toLowerCase();
    const all = getSortedEntries();

    const filtered = q
      ? all.filter(
          (e) =>
            (e.questionText || '').toLowerCase().includes(q) ||
            (e.answer || '').toLowerCase().includes(q) ||
            (e.date || '').includes(q) ||
            (e.category || '').toLowerCase().includes(q) ||
            displayCategory(e.category).toLowerCase().includes(q)
        )
      : all.slice(0, 20);

    if (filtered.length === 0) {
      container.innerHTML = `
        <div class="empty-state">
          <div class="empty-state-icon">🔍</div>
          <p class="empty-state-title">검색 결과가 없어요</p>
          <p class="empty-state-desc">다른 단어나 연도(예: 2025)로 검색해 보세요.</p>
        </div>
      `;
      return;
    }

    container.innerHTML = filtered
      .map((item) => {
        const d = parseDateKey(item.date);
        return `
          <article class="entry-card" data-date="${escapeHtml(item.date)}">
            <div class="entry-date-badge">
              <span class="badge-weekday">${WEEKDAYS_KO[d.getDay()]}</span>
              <span class="badge-day">${pad2(d.getDate())}</span>
            </div>
            <div class="entry-card-content">
              <div class="entry-card-head">
                <p class="entry-card-question">${escapeHtml(item.date)} · ${escapeHtml(item.questionText || '')}</p>
                ${buildEntryCardBadgesHtml(item)}
              </div>
              <p class="entry-card-answer">${escapeHtml(item.answer || '')}</p>
            </div>
          </article>
        `;
      })
      .join('');

    container.querySelectorAll('.entry-card').forEach((card) => {
      card.addEventListener('click', () => {
        document.getElementById('searchModal').classList.add('hidden');
        openEntryModal(card.dataset.date);
      });
    });
  }

  // ---------------- 통계 & 테마 설정 ----------------
  let selectedStatsYear = 'all'; // 'all' (누적) 또는 '2026' 등 연도 문자열

  function calcMaxStreakInList(list) {
    if (!list.length) return 0;
    const sortedAsc = [...new Set(list.map((e) => e.date))].sort();
    let maxS = 1;
    let curS = 1;
    for (let i = 1; i < sortedAsc.length; i++) {
      const prev = parseDateKey(sortedAsc[i - 1]);
      const curr = parseDateKey(sortedAsc[i]);
      const diffDays = Math.round((curr - prev) / 86400000);
      if (diffDays === 1) {
        curS++;
        if (curS > maxS) maxS = curS;
      } else {
        curS = 1;
      }
    }
    return maxS;
  }

  function updateStats() {
    const allList = getSortedEntries();

    // 연도 목록 구성 (올해 + 기록이 존재하는 모든 연도, 내림차순)
    const yearSet = new Set([String(new Date().getFullYear())]);
    allList.forEach((e) => {
      if (e.date && e.date.length >= 4) yearSet.add(e.date.slice(0, 4));
    });
    const years = Array.from(yearSet).sort((a, b) => Number(b) - Number(a));
    if (selectedStatsYear !== 'all' && !yearSet.has(selectedStatsYear)) {
      selectedStatsYear = 'all';
    }

    // 상단 연도 선택 칩 렌더링
    const tabsEl = document.getElementById('statsYearTabs');
    if (tabsEl) {
      const chips = [
        { key: 'all', label: '전체 누적' },
        ...years.map((y) => ({ key: y, label: `${y}년` }))
      ];
      tabsEl.innerHTML = chips
        .map(
          (c) =>
            `<button type="button" class="stats-year-chip ${selectedStatsYear === c.key ? 'active' : ''}" data-year="${c.key}">${c.label}</button>`
        )
        .join('');
      tabsEl.querySelectorAll('.stats-year-chip').forEach((btn) => {
        btn.addEventListener('click', () => {
          selectedStatsYear = btn.dataset.year;
          updateStats();
        });
      });
    }

    const list =
      selectedStatsYear === 'all'
        ? allList
        : allList.filter((e) => e.date.startsWith(`${selectedStatsYear}-`));

    const totalDays = list.length;
    const totalChars = list.reduce((sum, e) => sum + (e.answer || '').trim().length, 0);

    // 전체 누적: 현재 연속 일수 / 특정 연도: 해당 연도 최장 연속 일수
    let streak = 0;
    const streakLabelEl = document.getElementById('statStreakLabel');
    if (selectedStatsYear === 'all') {
      const dateSet = new Set(allList.map((e) => e.date));
      const cursor = new Date();
      if (!dateSet.has(toDateKey(cursor))) {
        cursor.setDate(cursor.getDate() - 1);
      }
      while (dateSet.has(toDateKey(cursor))) {
        streak++;
        cursor.setDate(cursor.getDate() - 1);
      }
      if (streakLabelEl) streakLabelEl.textContent = '연속 일수';
    } else {
      streak = calcMaxStreakInList(list);
      if (streakLabelEl) streakLabelEl.textContent = '최장 연속';
    }

    document.getElementById('statTotalDays').textContent = String(totalDays);
    document.getElementById('statStreak').textContent = `${streak}일`;
    document.getElementById('statTotalChars').textContent = totalChars.toLocaleString();

    // AI 평가 점수 통계 & TOP 5 랭킹 (선택된 기간 기준)
    const top5TitleEl = document.getElementById('top5Title');
    if (top5TitleEl) {
      top5TitleEl.textContent =
        selectedStatsYear === 'all'
          ? '🏆 AI 평가 고득점 TOP 5 (전체)'
          : `🏆 ${selectedStatsYear}년 고득점 TOP 5`;
    }

    const scored = list
      .filter((e) => e.advice && typeof e.advice.score === 'number' && !Number.isNaN(e.advice.score))
      .sort((a, b) => b.advice.score - a.advice.score || (a.date < b.date ? 1 : -1));

    const avgRow = document.getElementById('statAvgScoreRow');
    const avgEl = document.getElementById('statAvgScore');
    if (avgRow && avgEl) {
      if (scored.length > 0) {
        const avg = (scored.reduce((s, e) => s + e.advice.score, 0) / scored.length).toFixed(1);
        avgEl.textContent = `${avg}점 (${scored.length}편)`;
        avgRow.classList.remove('hidden');
      } else {
        avgRow.classList.add('hidden');
      }
    }

    const top5Box = document.getElementById('top5List');
    if (!top5Box) {
      navSyncView();
      return;
    }
    if (scored.length === 0) {
      top5Box.innerHTML = `
        <div class="top5-empty">
          아직 AI 점수가 매겨진 글이 없어요.<br/>
          오늘 탭이나 기록에서 <b>[조언]</b> 버튼을 누르면<br/>
          100점 만점 평가와 함께 TOP 5가 기록됩니다.
        </div>
      `;
      navSyncView();
      return;
    }

    const medals = ['🥇', '🥈', '🥉'];
    top5Box.innerHTML = scored
      .slice(0, 5)
      .map((item, idx) => {
        const rankLabel = medals[idx] || String(idx + 1);
        const rankClass = idx < 3 ? `rank-${idx + 1}` : '';
        return `
          <article class="top5-item" data-date="${escapeHtml(item.date)}">
            <div class="top5-rank ${rankClass}">${rankLabel}</div>
            <div class="top5-body">
              <div class="top5-meta">
                <span class="top5-date">${escapeHtml(formatFullDateKo(item.date))}</span>
                <span class="top5-score-pill">${item.advice.score}점</span>
              </div>
              <p class="top5-question">${escapeHtml(item.questionText || '오늘의 사유')}</p>
              <p class="top5-answer">${escapeHtml(item.answer || '')}</p>
            </div>
          </article>
        `;
      })
      .join('');

    top5Box.querySelectorAll('.top5-item').forEach((el) => {
      el.addEventListener('click', () => openEntryModal(el.dataset.date));
    });
    navSyncView();
  }

  const systemDarkQuery = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;

  function isDeviceDarkMode() {
    if (window.HaruSayuAndroid && typeof window.HaruSayuAndroid.isSystemDark === 'function') {
      try {
        return Boolean(window.HaruSayuAndroid.isSystemDark());
      } catch {}
    }
    return Boolean(systemDarkQuery && systemDarkQuery.matches);
  }

  function resolveEffectiveTheme() {
    const mode = settings.theme || 'auto';
    if (mode === 'auto') {
      return isDeviceDarkMode() ? 'dark' : 'light';
    }
    return mode;
  }

  function applySettingsToDOM() {
    const mode = settings.theme || 'auto';
    const effective = resolveEffectiveTheme();
    document.documentElement.setAttribute('data-theme', effective);
    document.documentElement.setAttribute('data-font-size', settings.fontSize || 'md');

    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) {
      metaTheme.content =
        effective === 'dark' ? '#15202B' : effective === 'sepia' ? '#7A5C38' : '#2AA8F2';
    }
    if (window.HaruSayuAndroid && typeof window.HaruSayuAndroid.setTheme === 'function') {
      try { window.HaruSayuAndroid.setTheme(effective); } catch {}
    }

    document.querySelectorAll('#themeControl button').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.theme === mode);
    });
    document.querySelectorAll('#fontSizeControl button').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.size === (settings.fontSize || 'md'));
    });
  }

  window.onNativeThemeChanged = () => {
    if ((settings.theme || 'auto') === 'auto') applySettingsToDOM();
  };

  if (systemDarkQuery && typeof systemDarkQuery.addEventListener === 'function') {
    systemDarkQuery.addEventListener('change', () => {
      if ((settings.theme || 'auto') === 'auto') applySettingsToDOM();
    });
  }

  // ---------------- JSON 백업 / 복원 / 샘플 ----------------
  function exportBackupJson() {
    const payload = {
      app: 'harusayu',
      exportedAt: new Date().toISOString(),
      entries,
      settings
    };
    const json = JSON.stringify(payload, null, 2);
    const fileName = `harusayu-backup-${toDateKey(new Date())}.json`;

    // 1) 안드로이드 앱(APK): 네이티브 브릿지로 '내 파일 > 다운로드' 폴더에 직접 저장
    if (window.HaruSayuAndroid && typeof window.HaruSayuAndroid.saveToDownloads === 'function') {
      try {
        const result = window.HaruSayuAndroid.saveToDownloads(fileName, json);
        if (result === 'ok') {
          showToast(`다운로드 폴더에 저장했어요: ${fileName}`);
        } else {
          showToast(`저장 실패: ${result}`);
        }
      } catch (err) {
        showToast('저장 중 오류가 발생했어요.');
      }
      return;
    }

    // 2) 브라우저(PC/모바일 웹): 일반 파일 다운로드
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
    showToast('백업 파일을 다운로드했어요.');
  }

  function importBackupJson(file) {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result || '{}'));
        const importedEntries = parsed.entries || parsed;
        if (!importedEntries || typeof importedEntries !== 'object') throw new Error('Invalid');
        let count = 0;
        const changedKeys = [];
        Object.entries(importedEntries).forEach(([k, v]) => {
          if (/^\d{4}-\d{2}-\d{2}$/.test(k) && v && typeof v.answer === 'string') {
            if (!entries[k] || (v.updatedAt || 0) >= (entries[k].updatedAt || 0)) {
              entries[k] = v;
              changedKeys.push(k);
              count++;
            }
          }
        });
        saveEntriesLocal();
        if (changedKeys.length) scheduleFirebaseSync(changedKeys);
        renderTodayTab();
        if (activeTab === 'records') renderActiveSubview();
        updateStats();
        showToast(`${count}개의 기록을 불러왔어요.`);
      } catch {
        showToast('올바른 백업 파일이 아니에요.');
      }
    };
    reader.readAsText(file);
  }

  function seedSampleMemories() {
    const now = new Date();
    const m = pad2(now.getMonth() + 1);
    const d = pad2(now.getDate());
    const y = now.getFullYear();

    const yPrev1 = `${y - 1}-${m}-${d}`;
    const yPrev2 = `${y - 2}-${m}-${d}`;
    const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
    const yKey = toDateKey(yesterday);

    const samples = [
      {
        date: yPrev1,
        questionId: 'q001',
        category: '관점',
        questionText: '‘기다림’에 관하여, 나만의 생각과 관점은 무엇인가요?',
        answer: '예전에는 기다림이 그저 시간 낭비라고 생각했는데, 요즘은 무언가가 무르익기 위해 반드시 필요한 여백 같다는 생각이 든다. 조급함을 조금 내려놓으니 풍경이 보이기 시작했다.',
        createdAt: Date.now() - 86400000 * 365,
        updatedAt: Date.now() - 86400000 * 365
      },
      {
        date: yPrev2,
        questionId: 'q021',
        category: '사유',
        questionText: '요즘 내 머릿속을 제일 자주 맴도는 단어는 무엇인가요?',
        answer: '‘균형’. 일도 중요하지만 내 마음의 온도를 돌보는 시간도 똑같이 중요하다는 걸 올해 들어 부쩍 많이 떠올린다.',
        createdAt: Date.now() - 86400000 * 730,
        updatedAt: Date.now() - 86400000 * 730
      },
      {
        date: yKey,
        questionId: 'q022',
        category: '발견',
        questionText: '오늘 내가 얻은 작은 발견은 무엇인가요?',
        answer: '퇴근길에 평소와 다른 골목으로 걸어봤는데, 조용한 가로등 아래 서점이 하나 있었다. 익숙한 길만 고집할 필요는 없구나.',
        createdAt: yesterday.getTime(),
        updatedAt: yesterday.getTime()
      }
    ];

    const changedKeys = [];
    samples.forEach((s) => {
      if (!entries[s.date]) {
        entries[s.date] = s;
        changedKeys.push(s.date);
      }
    });

    saveEntriesLocal();
    if (changedKeys.length) scheduleFirebaseSync(changedKeys);
    renderTodayTab();
    updateStats();
    showToast('과거 샘플 기록을 추가했어요! 추억 뷰를 확인해보세요.');
  }

  // ---------------- Firebase 클라우드 자동동기화 (하루투두와 동일 프로젝트) ----------------
  const FIREBASE_CONFIG = {
    apiKey: 'AIzaSyC2NldXqWXiAXWoekIJBFnNuxy6LJVm_xo',
    authDomain: 'harutodo-bf5c7.firebaseapp.com',
    projectId: 'harutodo-bf5c7',
    storageBucket: 'harutodo-bf5c7.firebasestorage.app',
    messagingSenderId: '638228683055',
    appId: '1:638228683055:web:67a7b6f007a54d86d7e9da'
  };

  let fbApp = null;
  let fbAuth = null;
  let fbDb = null;
  let fbUser = null;
  let fbReady = false;
  let fbSaving = false;
  let fbUnsubs = [];
  let fbSyncTimer = null;
  let fbLastStatus = '';
  let pendingUpsertKeys = new Set();
  let pendingDeleteKeys = new Set();

  function fbUserRef() {
    if (!fbDb || !fbUser) return null;
    return fbDb.collection('haru_users').doc(fbUser.uid);
  }

  function fbClearUnsubs() {
    fbUnsubs.forEach((fn) => { try { fn(); } catch {} });
    fbUnsubs = [];
  }

  function firebaseErrorMsg(err) {
    const code = String(err?.code || '');
    if (code.includes('invalid-credential') || code.includes('wrong-password') || code.includes('user-not-found')) {
      return '이메일 또는 비밀번호가 올바르지 않아요.';
    }
    if (code.includes('email-already-in-use')) {
      return '이미 가입된 이메일입니다. [로그인]을 눌러 주세요.';
    }
    if (code.includes('weak-password')) return '비밀번호는 6자 이상이어야 해요.';
    if (code.includes('invalid-email')) return '올바른 이메일 형식을 입력해 주세요.';
    if (code.includes('network-request-failed')) return '네트워크 연결을 확인해 주세요.';
    return err?.message || 'Firebase 연결 중 오류가 발생했어요.';
  }

  function updateFirebaseUI(note) {
    if (note) fbLastStatus = note;
    const connected = Boolean(fbReady && fbUser);
    const avatarBtn = document.getElementById('btnFirebaseAccount');
    const avatarText = document.getElementById('headerAvatarText');
    const syncDot = document.getElementById('headerSyncDot');
    const settingsStatus = document.getElementById('settingsFbStatus');
    const settingsSyncBtn = document.getElementById('btnFbSyncNowSettings');
    const authForm = document.getElementById('fbAuthForm');
    const loggedInView = document.getElementById('fbLoggedInView');
    const emailText = document.getElementById('fbUserEmailText');
    const detailText = document.getElementById('fbSyncDetailText');

    if (avatarBtn) {
      avatarBtn.classList.toggle('connected', connected);
      avatarBtn.classList.toggle('syncing', connected && fbSaving);
    }
    if (avatarText) {
      avatarText.textContent = connected && fbUser.email ? fbUser.email[0].toUpperCase() : '?';
    }
    if (syncDot) {
      syncDot.classList.toggle('hidden', !connected);
    }
    if (settingsStatus) {
      settingsStatus.textContent = connected
        ? `연결됨: ${fbUser.email || ''} · ${fbLastStatus || '실시간 자동동기화 활성'}`
        : '하루투두 계정으로 로그인하면 모든 기기에서 내 에세이가 실시간 동기화됩니다.';
    }
    if (settingsSyncBtn) settingsSyncBtn.classList.toggle('hidden', !connected);
    if (authForm && loggedInView) {
      authForm.classList.toggle('hidden', connected);
      loggedInView.classList.toggle('hidden', !connected);
    }
    if (emailText && connected) emailText.textContent = fbUser.email || fbUser.uid;
    if (detailText && connected) detailText.textContent = fbLastStatus || '실시간 자동동기화 활성';

    const pcAccBtn = document.getElementById('pcBtnAccount');
    const pcAccText = document.getElementById('pcAccountText');
    if (pcAccBtn) pcAccBtn.classList.toggle('connected', connected);
    if (pcAccText) pcAccText.textContent = connected ? (fbUser.email || '연결됨') : '클라우드 로그인';
  }

  function scheduleFirebaseSync(keys = [], isDelete = false) {
    keys.forEach((k) => {
      if (isDelete) {
        pendingDeleteKeys.add(k);
        pendingUpsertKeys.delete(k);
      } else {
        pendingUpsertKeys.add(k);
        pendingDeleteKeys.delete(k);
      }
    });
    try { localStorage.setItem(FB_PENDING_KEY, '1'); } catch {}

    if (!fbUser || !fbReady) return;
    clearTimeout(fbSyncTimer);
    fbSyncTimer = setTimeout(() => flushFirebaseSync(), 500);
  }

  async function flushFirebaseSync(syncAllLocal = false) {
    if (!fbDb || !fbUser || !fbReady) return;
    const uRef = fbUserRef();
    if (!uRef) return;

    const entriesCol = uRef.collection('harusayu_entries');
    const metaRef = uRef.collection('harusayu_meta').doc('state');

    fbSaving = true;
    updateFirebaseUI('클라우드 저장 중...');
    try {
      const upserts = syncAllLocal ? Object.keys(entries) : Array.from(pendingUpsertKeys);
      const deletes = Array.from(pendingDeleteKeys);

      const batch = fbDb.batch();
      let ops = 0;

      upserts.forEach((k) => {
        if (entries[k]) {
          batch.set(entriesCol.doc(k), entries[k], { merge: true });
          ops++;
        }
      });

      deletes.forEach((k) => {
        batch.delete(entriesCol.doc(k));
        ops++;
      });

      batch.set(metaRef, { settings, updatedAt: Date.now() }, { merge: true });
      ops++;

      if (ops > 0) await batch.commit();

      pendingUpsertKeys.clear();
      pendingDeleteKeys.clear();
      try { localStorage.removeItem(FB_PENDING_KEY); } catch {}
      updateFirebaseUI(`동기화 완료 (${formatTimeKo(Date.now())})`);
    } catch (err) {
      console.warn('Firebase sync error:', err);
      updateFirebaseUI('동기화 대기 중 (오프라인)');
    } finally {
      fbSaving = false;
      updateFirebaseUI();
    }
  }

  async function pullFirebaseCloud() {
    if (!fbDb || !fbUser) return;
    const uRef = fbUserRef();
    try {
      updateFirebaseUI('클라우드 불러오는 중...');
      const [eSnap, mDoc] = await Promise.all([
        uRef.collection('harusayu_entries').get(),
        uRef.collection('harusayu_meta').doc('state').get()
      ]);

      let mergedChanged = false;
      const localOnlyKeys = [];

      const cloudMap = {};
      eSnap.forEach((doc) => {
        const data = doc.data();
        if (data && data.date) cloudMap[data.date] = data;
      });

      // 클라우드 -> 로컬 병합 (최신 updatedAt 우선)
      Object.entries(cloudMap).forEach(([k, cVal]) => {
        const lVal = entries[k];
        if (!lVal || (cVal.updatedAt || 0) > (lVal.updatedAt || 0)) {
          entries[k] = cVal;
          mergedChanged = true;
        }
      });

      // 로컬에만 있는 최신 기록 클라우드로 업로드
      Object.entries(entries).forEach(([k, lVal]) => {
        const cVal = cloudMap[k];
        if (!cVal || (lVal.updatedAt || 0) > (cVal.updatedAt || 0)) {
          localOnlyKeys.push(k);
        }
      });

      if (mDoc.exists) {
        const mData = mDoc.data();
        if (mData?.settings && (mData.settings.updatedAt || 0) > (settings.updatedAt || 0)) {
          settings = Object.assign(settings, mData.settings);
          saveSettingsLocal();
          applySettingsToDOM();
        }
      }

      if (mergedChanged) {
        saveEntriesLocal();
        renderTodayTab();
        if (activeTab === 'records') renderActiveSubview();
        updateStats();
      }

      if (localOnlyKeys.length > 0 || localStorage.getItem(FB_PENDING_KEY) === '1') {
        localOnlyKeys.forEach((k) => pendingUpsertKeys.add(k));
        await flushFirebaseSync(false);
      } else {
        updateFirebaseUI(`최신 상태 (${formatTimeKo(Date.now())})`);
      }
    } catch (err) {
      console.warn('Firebase pull error:', err);
      updateFirebaseUI('불러오기 오류');
    }
  }

  function subscribeFirebaseRealtime() {
    fbClearUnsubs();
    const uRef = fbUserRef();
    if (!uRef) return;

    const unsubEntries = uRef.collection('harusayu_entries').onSnapshot(
      (snap) => {
        if (snap.metadata.hasPendingWrites) return;
        let changed = false;
        snap.docChanges().forEach((change) => {
          const data = change.doc.data();
          const key = change.doc.id;
          if (change.type === 'removed') {
            if (entries[key]) {
              delete entries[key];
              changed = true;
            }
          } else if (data && data.date) {
            const local = entries[key];
            if (!local || (data.updatedAt || 0) > (local.updatedAt || 0)) {
              entries[key] = data;
              changed = true;
            }
          }
        });
        if (changed) {
          saveEntriesLocal();
          renderTodayTab();
          if (activeTab === 'records') renderActiveSubview();
          updateStats();
          updateFirebaseUI(`실시간 반영 (${formatTimeKo(Date.now())})`);
        }
      },
      (err) => console.warn('Realtime listener error:', err)
    );
    fbUnsubs.push(unsubEntries);
  }

  function initFirebase(attempt = 0) {
    if (!window.firebase || !window.firebase.auth || !window.firebase.firestore) {
      if (attempt < 20) setTimeout(() => initFirebase(attempt + 1), 250);
      return;
    }
    try {
      fbApp = firebase.apps.length ? firebase.app() : firebase.initializeApp(FIREBASE_CONFIG);
      fbAuth = firebase.auth();
      fbDb = firebase.firestore();

      fbAuth.onAuthStateChanged(async (user) => {
        fbClearUnsubs();
        if (!user) {
          fbUser = null;
          fbReady = false;
          updateFirebaseUI();
          return;
        }
        fbUser = user;
        fbReady = true;
        updateFirebaseUI('연결됨');
        await pullFirebaseCloud();
        subscribeFirebaseRealtime();
      });
    } catch (err) {
      console.warn('Firebase init error:', err);
    }
  }

  // ---------------- 이벤트 바인딩 ----------------
  function bindEvents() {
    // 하단 5개 탭 네비게이션 (오늘 · 목록 · 캘린더 · 추억 · 통계)
    document.querySelectorAll('#bottomNavMain .bottom-nav-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tab = btn.dataset.tab;
        const sub = btn.dataset.subview;
        if (tab === 'records' && sub) {
          if (activeTab === 'records' && activeSubview === sub) {
            // 같은 탭을 다시 누르면 필터·날짜를 오늘로 되돌린다 → 화면 안에서 되돌아가는 동작이므로 이전 항목을 다시 사용
            if (sub !== 'calendar') navBackIntent = true;
            resetSubviewToToday(sub);
            navBackIntent = false;
          } else {
            activeSubview = sub;
            switchTab('records');
            switchSubview(sub);
          }
        } else if (tab) {
          switchTab(tab);
        }
      });
    });

    // 상단 우측 톱니바퀴 설정 버튼
    document.getElementById('btnSettingsOpen')?.addEventListener('click', () => {
      if (activeTab === 'settings') {
        navBackIntent = true;
        switchTab(lastNonSettingsTab || 'today');
        navBackIntent = false;
      } else {
        switchTab('settings');
      }
    });

    // 오늘 탭: 질문 교체 & 직접 쓰기
    document.getElementById('btnShuffleQuestion').addEventListener('click', shuffleTodayQuestion);

    document.getElementById('btnCustomQuestion').addEventListener('click', openCustomQModal);

    document.getElementById('customQInput').addEventListener('keydown', (e) => {
      // 한글 조합 중에는 Enter를 적용으로 처리하지 않는다(조합 확정 키).
      if (e.key !== 'Enter' || e.isComposing || e.keyCode === 229) return;
      e.preventDefault();
      document.getElementById('btnConfirmCustomQ').click();
    });

    // 직접 쓰기 모달: 다이얼로그 여백을 누르면 입력창으로 포커스(물리 탭 경로 보강).
    // 입력창 자체를 누른 경우는 브라우저 기본 포커스·커서 위치를 건드리지 않는다.
    document.getElementById('customQModal').addEventListener('click', (e) => {
      const input = document.getElementById('customQInput');
      const dialog = document.querySelector('#customQModal .modal-dialog');
      if (!input || e.target === input || e.target === document.getElementById('customQModal')) return;
      if (e.target === dialog || dialog?.contains(e.target)) {
        if (document.activeElement !== input && !e.target.closest('button')) {
          try { input.focus(); } catch (_) {}
        }
      }
    });

    document.getElementById('btnCancelCustomQ').addEventListener('click', closeCustomQModal);

    document.getElementById('btnConfirmCustomQ').addEventListener('click', () => {
      const val = document.getElementById('customQInput').value.trim();
      if (!val) return;
      const todayKey = toDateKey(new Date());
      todayQuestion = { id: 'custom', category: FREE_TOPIC_CATEGORY, text: val };
      saveTodayQuestionState(todayKey, todayQuestion);
      if (entries[todayKey]) {
        entries[todayKey].questionId = 'custom';
        entries[todayKey].questionText = val;
        entries[todayKey].category = FREE_TOPIC_CATEGORY;
        entries[todayKey].updatedAt = Date.now();
        saveEntriesLocal();
        scheduleFirebaseSync([todayKey]);
      }
      closeCustomQModal();
      renderTodayTab();
      showToast('질문을 변경했어요.');
    });

    // 오늘 탭: 에디터 입력 & 수정/저장 (실시간 임시 저장 포함)
    const todayInput = document.getElementById('todayAnswerInput');
    todayInput.addEventListener('input', () => {
      todayEditMode = true;
      updateTodayCharCount(todayInput.value);
      saveTodayDraft(todayInput.value);
      document.getElementById('todaySaveStatus').textContent = '임시 저장됨';
      document.getElementById('todaySaveStatus').classList.add('saved');
      clearTimeout(autosaveTimer);
      autosaveTimer = setTimeout(() => saveTodayAnswer(false), 600);
    });

    const flushDraftOnLeave = () => {
      if (todayInput && !todayInput.readOnly && todayInput.value.trim()) {
        saveTodayDraft(todayInput.value);
      }
    };
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) flushDraftOnLeave();
    });
    window.addEventListener('pagehide', flushDraftOnLeave);
    window.addEventListener('beforeunload', flushDraftOnLeave);

    document.getElementById('btnEditToday').addEventListener('click', () => {
      todayEditMode = true;
      renderTodayTab();
      todayInput.focus();
      const len = todayInput.value.length;
      todayInput.setSelectionRange(len, len);
    });

    document.getElementById('btnSaveToday').addEventListener('click', () => {
      clearTimeout(autosaveTimer);
      saveTodayAnswer(true);
      if (todayInput.value.trim()) {
        todayEditMode = false;
        todayInput.blur();
        renderTodayTab();
      }
    });

    // 추억 뷰 날짜 이동 버튼 (부드러운 캐러셀 전환)
    document.getElementById('btnMemPrevDay').addEventListener('click', () => animateMemoryShift(-1));
    document.getElementById('btnMemNextDay').addEventListener('click', () => animateMemoryShift(1));

    // 캘린더 년월 이동 팝업
    document.getElementById('btnCloseMonthPicker').addEventListener('click', () => {
      document.getElementById('monthPickerModal').classList.add('hidden');
    });
    document.getElementById('btnPickerPrevYear').addEventListener('click', () => {
      pickerYear--;
      renderMonthPicker();
    });
    document.getElementById('btnPickerNextYear').addEventListener('click', () => {
      pickerYear++;
      renderMonthPicker();
    });
    document.getElementById('btnPickerThisMonth').addEventListener('click', () => {
      const n = new Date();
      const ymKey = `${n.getFullYear()}-${pad2(n.getMonth() + 1)}`;
      document.getElementById('monthPickerModal').classList.add('hidden');
      renderCalendarView(ymKey);
    });

    // 기록 상세 모달
    document.getElementById('btnCloseEntryModal').addEventListener('click', closeEntryModal);
    document.getElementById('btnEditEntryModal').addEventListener('click', () => {
      setEntryModalEditMode(true);
      const aInput = document.getElementById('entryModalAnswerInput');
      // 수정 모드로 바뀌면 시트 레이아웃(전체화면)이 바뀌므로 다음 프레임에 포커스한다.
      if (aInput) focusInputAfterReveal(aInput, { caretAtEnd: true });
    });
    document.getElementById('btnSaveEntryModal').addEventListener('click', saveEntryModal);
    document.getElementById('btnDeleteEntry').addEventListener('click', deleteEntryModal);
    document.getElementById('btnCancelDeleteConfirm')?.addEventListener('click', closeDeleteConfirmModal);
    document.getElementById('btnOkDeleteConfirm')?.addEventListener('click', () => {
      const cb = pendingDeleteCallback;
      closeDeleteConfirmModal();
      if (typeof cb === 'function') cb();
    });
    document.getElementById('btnAdviceEntryModal').addEventListener('click', () => {
      if (!modalEditingDateKey) return;
      const qVal = document.getElementById('entryModalQuestionInput').value.trim() || '오늘의 사유';
      const aVal = document.getElementById('entryModalAnswerInput').value;
      if (aVal.trim().length >= 10) {
        const prev = entries[modalEditingDateKey];
        const cat = document.getElementById('entryModalCategory')?.textContent || prev?.category || '사유';
        if (!prev || prev.answer !== aVal || (prev.questionText || '') !== qVal) {
          const nowTs = Date.now();
          entries[modalEditingDateKey] = {
            date: modalEditingDateKey,
            questionId: prev?.questionId || 'custom',
            questionText: qVal,
            category: cat,
            answer: aVal,
            advice: prev?.advice || null,
            createdAt: prev?.createdAt || nowTs,
            updatedAt: nowTs
          };
          saveEntriesLocal();
          scheduleFirebaseSync([modalEditingDateKey]);
          if (modalEditingDateKey === toDateKey(new Date())) {
            clearTimeout(autosaveTimer);
            clearTodayDraft();
            todayEditMode = false;
            renderTodayTab();
          }
          if (activeTab === 'records') renderActiveSubview();
          updateStats();
        }
        setEntryModalEditMode(false);
      }
      openAdviceModalFor(modalEditingDateKey, qVal, aVal, false);
    });
    document.getElementById('entryModalAnswerInput').addEventListener('input', updateEntryModalMeta);
    document.getElementById('entryModalQuestionInput').addEventListener('input', autoResizeQuestionTextarea);

    // 검색 모달
    document.getElementById('btnSearchOpen').addEventListener('click', openSearchModal);
    document.getElementById('btnSearchClose').addEventListener('click', () => {
      document.getElementById('searchModal').classList.add('hidden');
    });
    const searchInput = document.getElementById('searchInput');
    searchInput.addEventListener('input', () => {
      document.getElementById('btnSearchClear').classList.toggle('hidden', !searchInput.value);
      renderSearchResults(searchInput.value);
    });
    document.getElementById('btnSearchClear').addEventListener('click', () => {
      searchInput.value = '';
      document.getElementById('btnSearchClear').classList.add('hidden');
      renderSearchResults('');
      searchInput.focus();
    });

    // 설정: 테마 & 폰트 크기
    document.querySelectorAll('#themeControl button').forEach((btn) => {
      btn.addEventListener('click', () => {
        settings.theme = btn.dataset.theme;
        settings.updatedAt = Date.now();
        saveSettingsLocal();
        applySettingsToDOM();
        scheduleFirebaseSync([]);
      });
    });

    document.querySelectorAll('#fontSizeControl button').forEach((btn) => {
      btn.addEventListener('click', () => {
        settings.fontSize = btn.dataset.size;
        settings.updatedAt = Date.now();
        saveSettingsLocal();
        applySettingsToDOM();
        scheduleFirebaseSync([]);
      });
    });

    // 백업 / 복원 / 새로고침
    document.getElementById('btnExportJson').addEventListener('click', exportBackupJson);
    document.getElementById('importJsonInput').addEventListener('change', (e) => {
      importBackupJson(e.target.files?.[0]);
      e.target.value = '';
    });
    document.getElementById('btnForceRefresh').addEventListener('click', async () => {
      showToast('최신 버전을 불러오는 중...');
      try {
        if ('caches' in window) {
          const keys = await caches.keys();
          await Promise.all(keys.map((k) => caches.delete(k)));
        }
        if ('serviceWorker' in navigator) {
          const regs = await navigator.serviceWorker.getRegistrations();
          await Promise.all(regs.map((r) => r.update().catch(() => {})));
        }
      } catch {}
      location.replace(location.pathname + '?refresh=' + Date.now());
    });

    // 글쓰기 알림 추가 모달
    document.getElementById('btnAddReminder').addEventListener('click', () => {
      document.getElementById('reminderTimeInput').value = '21:30';
      document.getElementById('reminderLabelInput').value = '';
      document.getElementById('reminderModal').classList.remove('hidden');
    });
    document.getElementById('btnCancelReminder').addEventListener('click', () => {
      document.getElementById('reminderModal').classList.add('hidden');
    });
    document.getElementById('btnConfirmReminder').addEventListener('click', () => {
      const timeVal = document.getElementById('reminderTimeInput').value;
      const labelVal = document.getElementById('reminderLabelInput').value.trim();
      if (!timeVal) return showToast('시간을 선택해 주세요.');
      addReminder(timeVal, labelVal);
      document.getElementById('reminderModal').classList.add('hidden');
    });

    // AI 글쓰기 조언 버튼 & 모달 & 설정
    document.getElementById('btnAdviceToday').addEventListener('click', () => {
      const todayKey = toDateKey(new Date());
      const ans = document.getElementById('todayAnswerInput')?.value || '';
      openAdviceModalFor(todayKey, todayQuestion.text, ans, false);
    });
    document.getElementById('btnCloseAdviceModal').addEventListener('click', () => {
      document.getElementById('adviceModal').classList.add('hidden');
    });
    document.getElementById('btnAdviceRetry').addEventListener('click', () => {
      if (!adviceContext) return;
      openAdviceModalFor(adviceContext.dateKey, adviceContext.questionText, adviceContext.answerText, true);
    });
    document.getElementById('btnAdviceKeySetting').addEventListener('click', () => {
      document.getElementById('adviceModal').classList.add('hidden');
      switchTab('settings');
      setTimeout(() => document.getElementById('geminiApiKeyInput')?.focus(), 80);
    });
    document.getElementById('btnSaveGeminiKey').addEventListener('click', async () => {
      const raw = document.getElementById('geminiApiKeyInput').value;
      const cleaned = raw.replace(/\s+/g, '');
      if (!cleaned) return showToast('API 키를 입력해 주세요.');
      localStorage.setItem(STORAGE_AI_KEY, cleaned);
      try {
        localStorage.removeItem(STORAGE_AI_MODEL);
        localStorage.removeItem(STORAGE_AI_BLOCKED);
      } catch {}
      const status = document.getElementById('settingsAiStatus');
      if (status) status.textContent = 'API 키 연결 확인 중...';
      try {
        const modelUsed = await testGeminiKey(cleaned);
        aiForceEditMode = false;
        document.getElementById('geminiApiKeyInput').value = '';
        updateAiSettingsUI(`연결 확인 완료 (${modelUsed})`);
        showToast('Gemini AI 연결에 성공했어요!');
      } catch (err) {
        aiForceEditMode = true;
        updateAiSettingsUI(`연결 오류: ${err?.message || '키를 확인해 주세요'}`);
        showToast(`연결 확인 실패: ${err?.message || '키를 확인해 주세요'}`);
      }
    });
    document.getElementById('btnResetGeminiKey').addEventListener('click', () => {
      aiForceEditMode = true;
      document.getElementById('geminiApiKeyInput').value = '';
      updateAiSettingsUI('새 Gemini API 키를 입력하고 저장을 눌러주세요.');
      setTimeout(() => document.getElementById('geminiApiKeyInput')?.focus(), 50);
    });
    document.getElementById('btnClearGeminiKey').addEventListener('click', () => {
      localStorage.removeItem(STORAGE_AI_KEY);
      try {
        localStorage.removeItem(STORAGE_AI_MODEL);
        localStorage.removeItem(STORAGE_AI_BLOCKED);
      } catch {}
      aiForceEditMode = false;
      document.getElementById('geminiApiKeyInput').value = '';
      updateAiSettingsUI();
      showToast('API 키 연결을 해제했어요.');
    });

    // Firebase 모달
    const openFbModal = () => {
      document.getElementById('fbAuthError').textContent = '';
      updateFirebaseUI();
      document.getElementById('fbAccountModal').classList.remove('hidden');
    };
    document.getElementById('btnFirebaseAccount').addEventListener('click', openFbModal);
    document.getElementById('btnOpenFbModalSettings').addEventListener('click', openFbModal);
    document.getElementById('btnCloseFbModal').addEventListener('click', () => {
      document.getElementById('fbAccountModal').classList.add('hidden');
    });

    document.getElementById('btnFbLogin').addEventListener('click', async () => {
      if (!fbAuth) return;
      const email = document.getElementById('fbEmailInput').value.trim();
      const pw = document.getElementById('fbPasswordInput').value;
      const errEl = document.getElementById('fbAuthError');
      errEl.textContent = '로그인 중...';
      try {
        await fbAuth.signInWithEmailAndPassword(email, pw);
        document.getElementById('fbAccountModal').classList.add('hidden');
        showToast('Firebase 로그인 완료! 클라우드 동기화를 시작합니다.');
      } catch (err) {
        errEl.textContent = firebaseErrorMsg(err);
      }
    });

    document.getElementById('btnFbSignup').addEventListener('click', async () => {
      if (!fbAuth) return;
      const email = document.getElementById('fbEmailInput').value.trim();
      const pw = document.getElementById('fbPasswordInput').value;
      const errEl = document.getElementById('fbAuthError');
      if (pw.length < 6) {
        errEl.textContent = '비밀번호는 6자 이상으로 설정해 주세요.';
        return;
      }
      errEl.textContent = '계정 생성 중...';
      try {
        await fbAuth.createUserWithEmailAndPassword(email, pw);
        document.getElementById('fbAccountModal').classList.add('hidden');
        showToast('계정을 생성하고 클라우드 동기화를 시작했어요!');
      } catch (err) {
        errEl.textContent = firebaseErrorMsg(err);
      }
    });

    document.getElementById('btnFbLogout').addEventListener('click', async () => {
      if (!fbAuth) return;
      await fbAuth.signOut();
      document.getElementById('fbAccountModal').classList.add('hidden');
      showToast('로그아웃했어요.');
    });

    const manualSync = async () => {
      if (!fbReady || !fbUser) return showToast('먼저 로그인해 주세요.');
      await flushFirebaseSync(true);
      await pullFirebaseCloud();
      showToast('클라우드 동기화를 완료했어요.');
    };
    document.getElementById('btnFbSyncNowModal').addEventListener('click', manualSync);
    document.getElementById('btnFbSyncNowSettings').addEventListener('click', manualSync);

    // 모달 배경 클릭 닫기
    document.querySelectorAll('.modal-backdrop').forEach((backdrop) => {
      backdrop.addEventListener('click', (e) => {
        if (e.target === backdrop) {
          backdrop.classList.add('hidden');
          if (backdrop.id === 'customQModal') blurCustomQInput();
        }
      });
    });
  }

  // ---------------- AI 글쓰기 조언 ----------------
  let aiForceEditMode = false;

  function getGeminiKey() {
    try { return (localStorage.getItem(STORAGE_AI_KEY) || '').replace(/\s+/g, ''); } catch { return ''; }
  }

  function updateAiSettingsUI(customMsg = '') {
    const key = getGeminiKey();
    const connectedView = document.getElementById('aiConnectedView');
    const keyForm = document.getElementById('aiKeyForm');
    const status = document.getElementById('settingsAiStatus');
    const clearBtn = document.getElementById('btnClearGeminiKey');

    const showConnected = Boolean(key) && !aiForceEditMode;
    if (connectedView) connectedView.classList.toggle('hidden', !showConnected);
    if (keyForm) keyForm.classList.toggle('hidden', showConnected);

    if (status) {
      status.textContent = customMsg || '무료 Gemini API 키를 연결하면 AI가 내 글의 좋은 점과 표현 다듬기를 조언해 줍니다.';
    }
    if (clearBtn) clearBtn.classList.toggle('hidden', !key);
  }

  // ===== Gemini 호출 엔진 (모델 자동 탐색 + 실패 모델 기억 + 시간 예산) =====
  const STORAGE_AI_BLOCKED = 'harusayu-gemini-blocked-v1';
  const FALLBACK_GEMINI_MODELS = ['gemini-2.5-flash', 'gemini-2.5-flash-lite', 'gemini-2.0-flash'];
  const AI_TOTAL_BUDGET_MS = 60000;   // 조언 1회에 쓰는 최대 시간
  const AI_PER_MODEL_TIMEOUT_MS = 35000;

  function loadBlockedModels() {
    const raw = loadJSON(STORAGE_AI_BLOCKED, {});
    const now = Date.now();
    const clean = {};
    Object.entries(raw || {}).forEach(([m, until]) => {
      if (Number(until) > now) clean[m] = Number(until);
    });
    return clean;
  }

  function blockModel(model, ms) {
    const blocked = loadBlockedModels();
    blocked[model] = Date.now() + ms;
    try { localStorage.setItem(STORAGE_AI_BLOCKED, JSON.stringify(blocked)); } catch {}
  }

  function getPinnedModel() {
    try { return localStorage.getItem(STORAGE_AI_MODEL) || ''; } catch { return ''; }
  }

  function setPinnedModel(model) {
    try {
      if (model) localStorage.setItem(STORAGE_AI_MODEL, model);
      else localStorage.removeItem(STORAGE_AI_MODEL);
    } catch {}
  }

  // 오류를 사람이 읽을 수 있는 짧은 한국어로 분류
  function classifyAiError(err) {
    const msg = String(err?.message || '');
    const status = err?.status || 0;
    if (err?.kind === 'timeout') return { kind: 'timeout', text: '응답 지연' };
    if (err?.kind === 'network') return { kind: 'network', text: '인터넷 연결 오류' };
    if (/API key not valid|API_KEY_INVALID|permission|PERMISSION_DENIED/i.test(msg) || status === 401 || status === 403) {
      return { kind: 'key', text: 'API 키가 유효하지 않음' };
    }
    if (status === 429 || /quota|RESOURCE_EXHAUSTED|rate limit/i.test(msg)) {
      return { kind: 'quota', text: '무료 사용량 초과' };
    }
    if (status === 404 || /not found|not supported|is not available/i.test(msg)) {
      return { kind: 'unsupported', text: '이 키로 쓸 수 없는 모델' };
    }
    if (status >= 500) return { kind: 'server', text: 'Google 서버 일시 오류' };
    return { kind: 'other', text: msg.slice(0, 80) || '알 수 없는 오류' };
  }

  async function fetchWithTimeout(url, options = {}, timeoutMs = 15000) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await fetch(url, { ...options, signal: controller.signal });
    } catch (err) {
      const e = new Error(err?.name === 'AbortError' ? '응답 시간 초과' : '네트워크 오류');
      e.kind = err?.name === 'AbortError' ? 'timeout' : 'network';
      throw e;
    } finally {
      clearTimeout(timer);
    }
  }

  async function discoverGeminiModels(apiKey) {
    const url = `https://generativelanguage.googleapis.com/v1beta/models?pageSize=200&key=${encodeURIComponent(apiKey)}`;
    const res = await fetchWithTimeout(url, {}, 10000);
    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      const err = new Error(errData?.error?.message || `HTTP ${res.status}`);
      err.status = res.status;
      throw err;
    }
    const data = await res.json();
    const models = (data?.models || [])
      .filter((m) => Array.isArray(m.supportedGenerationMethods) && m.supportedGenerationMethods.includes('generateContent'))
      .map((m) => String(m.name || '').replace(/^models\//, ''))
      .filter((name) => name && /gemini/i.test(name))
      .filter((name) => !/(embedding|aqa|imagen|veo|tts|audio|live|robotics|computer-use|image|omni)/i.test(name));

    // 무료 티어에서 빠르고 한도가 넉넉한 Flash / Flash-Lite 정식 모델 최우선
    const score = (n) => {
      let s = 0;
      if (/flash/i.test(n)) s += 100;
      if (/lite/i.test(n)) s += 20;           // lite 모델은 무료 한도가 넉넉하고 응답이 매우 빠름
      if (/pro/i.test(n)) s -= 60;            // Pro는 무료 한도가 매우 작거나 0인 경우가 많음
      if (/(exp|preview|alpha|thinking)/i.test(n)) s -= 40;
      if (/latest/i.test(n)) s -= 10;
      const ver = parseFloat((n.match(/(\d+(?:\.\d+)?)/) || [0, 0])[1]) || 0;
      s += ver * 4;
      return s;
    };
    models.sort((a, b) => score(b) - score(a));
    return models;
  }

  async function requestGeminiEndpoint(model, apiKey, payload, timeoutMs = AI_PER_MODEL_TIMEOUT_MS) {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const res = await fetchWithTimeout(
      url,
      { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) },
      timeoutMs
    );
    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      const err = new Error(errData?.error?.message || `HTTP ${res.status}`);
      err.status = res.status;
      throw err;
    }
    const data = await res.json();
    const block = data?.promptFeedback?.blockReason;
    if (block) {
      const err = new Error(`안전 필터로 차단됨 (${block})`);
      err.status = 400;
      err.code = 'SAFETY_BLOCK';
      throw err;
    }
    return data;
  }

  async function buildCandidateModels(apiKey) {
    const blocked = loadBlockedModels();
    let discovered = [];
    try {
      discovered = await discoverGeminiModels(apiKey);
    } catch (err) {
      const c = classifyAiError(err);
      if (c.kind === 'key') throw err;     // 키 문제는 바로 알림
      discovered = [];                      // 목록 조회 실패 시 기본 목록으로 시도
    }
    const pinned = getPinnedModel();
    const ordered = Array.from(new Set([
      ...(pinned ? [pinned] : []),
      ...discovered,
      ...(discovered.length ? [] : FALLBACK_GEMINI_MODELS)
    ]));
    const usable = ordered.filter((m) => !blocked[m]);
    // 전부 차단돼 있으면 차단을 무시하고 다시 시도 (시간이 지나 풀렸을 수 있음)
    return usable.length ? usable : ordered;
  }

  // 일부 구형 모델은 thinkingConfig · responseSchema · responseMimeType 를 거부(400)할 수 있다.
  // 같은 모델에서 옵션을 하나씩 덜어낸 변형을 준비해 두었다가 400일 때만 순서대로 재시도한다.
  function buildRelaxedGeminiPayloads(payload) {
    const list = [payload];
    const gc = payload?.generationConfig;
    if (!gc) return list;
    const cur = { ...gc };
    if (cur.thinkingConfig) {
      delete cur.thinkingConfig;
      list.push({ ...payload, generationConfig: { ...cur } });
    }
    if (cur.responseSchema) {
      delete cur.responseSchema;
      list.push({ ...payload, generationConfig: { ...cur } });
    }
    if (cur.responseMimeType) {
      delete cur.responseMimeType;
      list.push({ ...payload, generationConfig: { ...cur } });
    }
    return list;
  }

  async function requestGeminiWithSchemaFallback(model, apiKey, payload, timeoutMs) {
    const variants = buildRelaxedGeminiPayloads(payload);
    let lastErr = null;
    for (let i = 0; i < variants.length; i++) {
      try {
        return await requestGeminiEndpoint(model, apiKey, variants[i], timeoutMs);
      } catch (err) {
        lastErr = err;
        const canRelax = err?.status === 400 && err?.code !== 'SAFETY_BLOCK' && i < variants.length - 1;
        if (!canRelax) throw err;
      }
    }
    throw lastErr;
  }

  // 여러 모델을 순서대로 시도하되, 실패 원인별로 빠르게 다음 모델로 넘어감
  async function runWithModelFallback(apiKey, payload, { maxModels = 15, onTry } = {}) {
    const started = Date.now();
    const candidates = await buildCandidateModels(apiKey);
    const attempts = [];

    for (const model of candidates.slice(0, maxModels)) {
      const remaining = AI_TOTAL_BUDGET_MS - (Date.now() - started);
      if (remaining < 3000) break;
      if (onTry) onTry(model, attempts.length + 1);
      try {
        const data = await requestGeminiWithSchemaFallback(model, apiKey, payload, Math.min(AI_PER_MODEL_TIMEOUT_MS, remaining));
        setPinnedModel(model);
        return { data, model, attempts };
      } catch (err) {
        const c = classifyAiError(err);
        attempts.push({ model, ...c });
        if (c.kind === 'key') {
          const e = new Error('API 키가 유효하지 않아요. 설정에서 키를 다시 입력해 주세요.');
          e.attempts = attempts;
          e.kind = 'key';
          throw e;
        }
        if (model === getPinnedModel()) setPinnedModel('');
        if (c.kind === 'quota') blockModel(model, 3 * 60 * 60 * 1000);          // 3시간 동안 건너뜀
        else if (c.kind === 'unsupported') blockModel(model, 7 * 24 * 60 * 60 * 1000);
        else if (c.kind === 'network') {
          const e = new Error('인터넷 연결을 확인해 주세요.');
          e.attempts = attempts;
          e.kind = 'network';
          throw e;
        }
      }
    }

    const e = new Error('사용 가능한 Gemini 모델에서 응답을 받지 못했어요.');
    e.attempts = attempts;
    e.kind = attempts.every((a) => a.kind === 'quota') && attempts.length ? 'quota' : 'all-failed';
    throw e;
  }

  async function testGeminiKey(apiKey) {
    const { model } = await runWithModelFallback(apiKey, {
      contents: [{ parts: [{ text: '한 단어로 인사해 주세요.' }] }],
      generationConfig: { maxOutputTokens: 256 }
    });
    return model;
  }

  function extractGeminiText(data) {
    const parts = data?.candidates?.[0]?.content?.parts;
    if (!Array.isArray(parts)) return '';
    const nonThought = parts.filter((p) => !p.thought && typeof p.text === 'string').map((p) => p.text).join('\n');
    if (nonThought.trim()) return nonThought;
    return parts.map((p) => p.text || '').join('\n');
  }

  const ADVICE_BREAKDOWN_ITEMS = [
    { key: 'sincerity', label: '진솔함' },
    { key: 'depth', label: '사유의 깊이' },
    { key: 'expression', label: '표현력' },
    { key: 'relevance', label: '질문 연결성' }
  ];

  // 4개 항목 점수(각 0~25)를 검증·정수 보정한다. 하나라도 유효한 숫자가 아니면 null.
  function normalizeAdviceBreakdown(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const out = {};
    for (const { key } of ADVICE_BREAKDOWN_ITEMS) {
      const v = raw[key];
      if (v === null || v === undefined || v === '' || typeof v === 'boolean') return null;
      const n = Number(v);
      if (!Number.isFinite(n)) return null;
      out[key] = Math.min(25, Math.max(0, Math.round(n)));
    }
    return out;
  }

  function sumAdviceBreakdown(breakdown) {
    return ADVICE_BREAKDOWN_ITEMS.reduce((sum, { key }) => sum + breakdown[key], 0);
  }

  // [harusayu-advice-resilient-json] 잘리거나 따옴표가 깨진 JSON 문자열에서 필드 하나를 건져 올린다.
  // - \" 처럼 정상 이스케이프는 해제하고, 문장 안의 이스케이프되지 않은 " 는 글자로 살린다.
  // - 응답이 중간에 잘려 닫는 따옴표가 없으면 truncated=true 로 알려 준다.
  function extractAdviceStringField(text, key) {
    const re = new RegExp(`"${key}"\\s*:\\s*"`);
    const m = re.exec(text);
    if (!m) return null;
    let i = m.index + m[0].length;
    let out = '';
    while (i < text.length) {
      const ch = text[i];
      if (ch === '\\') {
        const nx = text[i + 1];
        if (nx === undefined) { i = text.length; break; }
        if (nx === 'n') out += '\n';
        else if (nx === 't') out += '\t';
        else if (nx === 'u' && /^[0-9a-fA-F]{4}$/.test(text.slice(i + 2, i + 6))) {
          out += String.fromCharCode(parseInt(text.slice(i + 2, i + 6), 16));
          i += 6;
          continue;
        } else if (nx !== 'r') out += nx;
        i += 2;
        continue;
      }
      if (ch === '"') {
        // 진짜 닫는 따옴표인지 판단: 뒤가 텍스트 끝 · '}' 이거나, ',' 뒤에 JSON 속성/값이 이어질 때만 닫는다.
        const rest = text.slice(i + 1);
        const ws = (rest.match(/^\s*/) || [''])[0].length;
        const after = rest.slice(ws);
        let closes = false;
        if (after === '') closes = true;
        else if (after[0] === '}') closes = true;
        else if (after[0] === ',') {
          const afterComma = after.slice(1).replace(/^\s+/, '');
          closes = afterComma === '' || /^(?:"|\{|\}|\[|-?\d|true|false|null)/.test(afterComma);
        }
        if (closes) return { value: out, truncated: false };
        out += '"';
        i++;
        continue;
      }
      if (ch === '\n' || ch === '\r') { out += ' '; i++; continue; }
      out += ch;
      i++;
    }
    return { value: out, truncated: true };
  }

  function parseAdviceJson(rawText, meta = {}) {
    const cleaned = String(rawText || '').replace(/```json\s*/gi, '').replace(/```/g, '').trim();
    if (!cleaned) throw new Error('AI 응답이 비어 있습니다.');
    const finishReason = String(meta?.finishReason || '').toUpperCase();
    const looksLikeJson = cleaned.startsWith('{') || /"(breakdown|good|improve|rewrite|score)"\s*:/.test(cleaned);

    const fromObject = (obj) => {
      if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
      if (!(obj.good || obj.improve || obj.rewrite)) return null;
      const breakdown = normalizeAdviceBreakdown(obj.breakdown);
      const hasRawScore = obj.score !== undefined && obj.score !== null && obj.score !== '' && typeof obj.score !== 'boolean';
      const rawScore = Number(obj.score);
      // 4개 항목이 모두 유효하면 LLM 산술 오류를 막기 위해 코드에서 직접 합산한다.
      const score = breakdown
        ? sumAdviceBreakdown(breakdown)
        : (hasRawScore && Number.isFinite(rawScore) ? Math.min(100, Math.max(0, Math.round(rawScore))) : null);
      const result = {
        isAi: true,
        score,
        good: String(obj.good || ''),
        improve: String(obj.improve || ''),
        rewrite: String(obj.rewrite || '')
      };
      if (breakdown) result.breakdown = breakdown;
      return result;
    };

    if (looksLikeJson) {
      // 1) 정상 JSON 우선 — 전체 문자열 → 첫 '{' ~ 마지막 '}' 구간 (중첩 중괄호 때문에 잘못 자르지 않도록)
      const start = cleaned.indexOf('{');
      const end = cleaned.lastIndexOf('}');
      const candidates = [cleaned];
      if (start !== -1 && end > start) candidates.push(cleaned.slice(start, end + 1));
      for (const candidate of candidates) {
        try {
          const res = fromObject(JSON.parse(candidate));
          if (res) return res;
        } catch {}
      }

      // 2) JSON.parse 실패(MAX_TOKENS 잘림 · 따옴표 미이스케이프) → 필드별 정규식 복구.
      //    생 JSON 텍스트를 good에 그대로 넣어 화면에 노출하는 일은 절대 없다.
      const pickNum = (key) => {
        const m = new RegExp(`"${key}"\\s*:\\s*(-?\\d+(?:\\.\\d+)?)`).exec(cleaned);
        return m ? Number(m[1]) : null;
      };
      const nums = { sincerity: pickNum('sincerity'), depth: pickNum('depth'), expression: pickNum('expression'), relevance: pickNum('relevance') };
      let breakdown = null;
      if (Object.values(nums).every((n) => typeof n === 'number' && Number.isFinite(n))) {
        breakdown = normalizeAdviceBreakdown(nums);
      }
      const finishCut = (field) => {
        if (!field) return '';
        if (field.truncated) {
          const t = field.value.replace(/[\s\\]+$/, '');
          if (!t) return '';
          return /[…\.!?]$/.test(t) ? t : `${t}…`;
        }
        return field.value.trim();
      };
      const goodF = extractAdviceStringField(cleaned, 'good');
      const improveF = extractAdviceStringField(cleaned, 'improve');
      const rewriteF = extractAdviceStringField(cleaned, 'rewrite');
      const good = finishCut(goodF);
      const improve = finishCut(improveF);
      const rewrite = finishCut(rewriteF);
      const scoreNum = pickNum('score');
      const score = breakdown
        ? sumAdviceBreakdown(breakdown)
        : (scoreNum !== null ? Math.min(100, Math.max(0, Math.round(scoreNum))) : null);

      if (good || improve || rewrite || breakdown || score !== null) {
        const result = { isAi: true, score, good, improve, rewrite };
        if (breakdown) result.breakdown = breakdown;
        const anyTruncated = [goodF, improveF, rewriteF].some((f) => f && f.truncated) || finishReason === 'MAX_TOKENS';
        if (anyTruncated) result.truncated = true;
        return result;
      }

      // 3) JSON 형태인데 건질 수 있는 필드가 하나도 없음 → 생 JSON 대신 친절한 한국어 안내 오류
      const err = new Error("AI 응답이 중간에 끊겼어요. '다시 조언 받기'를 한 번 더 눌러 주세요.");
      err.kind = 'truncated';
      throw err;
    }

    // 4) JSON이 아닌 순수 조언 텍스트(구형 응답 등) → 기존처럼 plaintext 조언으로 표시
    return { isAi: true, score: null, good: cleaned, improve: '', rewrite: '' };
  }

  // Gemini 구조화 출력 스키마 — 4항목 점수 + 총점 + 3개 조언 문자열
  const ADVICE_RESPONSE_SCHEMA = {
    type: 'object',
    properties: {
      breakdown: {
        type: 'object',
        properties: {
          sincerity: { type: 'integer' },
          depth: { type: 'integer' },
          expression: { type: 'integer' },
          relevance: { type: 'integer' }
        },
        required: ['sincerity', 'depth', 'expression', 'relevance'],
        propertyOrdering: ['sincerity', 'depth', 'expression', 'relevance']
      },
      score: { type: 'integer' },
      good: { type: 'string' },
      improve: { type: 'string' },
      rewrite: { type: 'string' }
    },
    required: ['breakdown', 'score', 'good', 'improve', 'rewrite'],
    propertyOrdering: ['breakdown', 'score', 'good', 'improve', 'rewrite']
  };

  async function callGeminiAdvice(question, answer, apiKey, onTry) {
    const cleanKey = String(apiKey || '').replace(/\s+/g, '');
    const prompt = [
      '당신은 따뜻하고 통찰력 있는 한국어 에세이 편집자입니다.',
      '사용자가 하루에 하나씩 가벼운 철학적 질문에 답하며 글쓰기 연습을 하고 있습니다.',
      '아래 질문과 사용자의 글을 꼼꼼히 읽고, 반드시 이 글의 실제 내용과 문장을 근거로 한국어 조언과 4개 항목별 점수를 작성하세요.',
      '일반론이나 다른 글에도 해당될 법한 말은 피하고, 사용자의 표현을 직접 인용해 짚어 주세요.',
      '문장을 인용할 때는 큰따옴표(") 대신 한국어 낫표(「 」)나 작은따옴표(\' \')를 쓰세요. 큰따옴표가 꼭 필요하면 JSON 문자열 규칙대로 \\" 처럼 이스케이프하세요.',
      '',
      `[오늘의 질문] ${question}`,
      `[사용자의 글] ${answer}`,
      '',
      '## 채점 항목 (항목마다 25점 만점, 4개 항목 합계 100점)',
      '- sincerity (진솔함, 0~25): 자기 경험·감정의 구체성과 솔직함',
      '- depth (사유의 깊이, 0~25): 표면적 감상을 넘어선 관점·성찰·질문 확장',
      '- expression (표현력, 0~25): 문장 리듬, 어휘 선택, 구체적 묘사, 간결함',
      '- relevance (질문 연결성, 0~25): 오늘의 질문 핵심을 정확히 건드렸는지',
      '',
      '## 항목별 점수대 기준 (네 항목 모두 같은 기준을 적용)',
      '- 0~10: 메모·단답 수준이거나 미완성',
      '- 11~15: 평범하거나 추상적·일반론적인 감상',
      '- 16~19: 괜찮지만 구체성·깊이 중 한 가지가 부족함',
      '- 20~22: 뚜렷한 강점이 있음',
      '- 23~25: 매우 인상적이고 문학적임',
      '',
      '## 채점 원칙',
      '- 각 항목은 다른 항목과 독립적으로, 위 점수대 기준에 맞춰 0~25 사이의 정수로 매기세요.',
      '- 글 길이만으로 점수를 높이지 말고, 실제 내용과 문장의 질로만 판단하세요.',
      '- 짧은 단답이나 추상적인 감상에 습관적으로 20~22점을 주지 마세요.',
      '- 보통 수준의 글은 항목당 14~19점(합계 56~76점)이 자연스럽고, 정말 뛰어난 글에만 20점 이상을 주세요.',
      '- score는 반드시 sincerity + depth + expression + relevance 의 합으로 계산하세요.',
      '',
      '반드시 아래 JSON 객체 하나만 출력하세요 (코드블록 없이, 점수 자리표시자를 실제 정수로 바꿔 채울 것):',
      '{',
      '  "breakdown": {',
      '    "sincerity": <0~25 정수>,',
      '    "depth": <0~25 정수>,',
      '    "expression": <0~25 정수>,',
      '    "relevance": <0~25 정수>',
      '  },',
      '  "score": <위 네 항목 점수의 합, 0~100 정수>,',
      '  "good": "이 글에서 좋았던 점 — 실제 문장/표현을 인용하며 2~3문장",',
      '  "improve": "보완하거나 더 펼쳐보면 좋을 부분 — 구체적으로 2~3문장",',
      '  "rewrite": "원문 문장 1~2개를 골라 「원문」 → 「수정 제안」 형식으로 보여주고 이유를 한 문장"',
      '}'
    ].join('\n');

    const { data, model } = await runWithModelFallback(
      cleanKey,
      {
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        generationConfig: {
          temperature: 0.7,
          maxOutputTokens: 4096,
          responseMimeType: 'application/json',
          responseSchema: ADVICE_RESPONSE_SCHEMA,
          thinkingConfig: { thinkingBudget: 1024 }
        }
      },
      { onTry }
    );
    const finishReason = data?.candidates?.[0]?.finishReason || '';
    const parsed = parseAdviceJson(extractGeminiText(data), { finishReason });
    parsed.model = model;
    return parsed;
  }

  function buildAdviceScoreCardHtml(result) {
    if (typeof result.score !== 'number' || Number.isNaN(result.score)) return '';
    const breakdown = normalizeAdviceBreakdown(result.breakdown);
    const breakdownHtml = breakdown
      ? `
        <div class="advice-breakdown" aria-label="항목별 점수">
          ${ADVICE_BREAKDOWN_ITEMS.map(({ key, label }) => {
            const value = breakdown[key];
            const pct = Math.round((value / 25) * 100);
            return `
            <div class="advice-breakdown-item">
              <div class="advice-breakdown-head">
                <span class="advice-breakdown-label">${label}</span>
                <span class="advice-breakdown-score">${value}<small>/25</small></span>
              </div>
              <div class="advice-breakdown-bar">
                <div class="advice-breakdown-bar-fill" style="width: ${pct}%;"></div>
              </div>
            </div>`;
          }).join('')}
        </div>
      `
      : '';
    const totalPct = Math.min(100, Math.max(0, result.score));
    return `
          <div class="advice-score-card">
            <div class="advice-score-top">
              <span class="advice-score-label">✨ AI 에세이 평가 점수</span>
              <span class="advice-score-num">${result.score}<small>/ 100점</small></span>
            </div>
            <div class="advice-score-bar">
              <div class="advice-score-bar-fill" style="width: ${totalPct}%;"></div>
            </div>
            ${breakdownHtml}
          </div>
        `;
  }

  function renderAdviceResult(result, isFromSaved = false) {
    const body = document.getElementById('adviceModalBody');
    const bannerHtml = isFromSaved && result.savedAt
      ? `<div class="advice-banner">저장된 AI 조언 (${formatTimeKo(result.savedAt)}) · 새로 받으려면 아래 <b>다시 조언 받기</b>를 누르세요.</div>`
      : '';
    const scoreHtml = buildAdviceScoreCardHtml(result);
    const section = (title, text) =>
      text && String(text).trim()
        ? `<section class="advice-section"><h4 class="advice-section-title">${title}</h4><p class="advice-section-text">${escapeHtml(text)}</p></section>`
        : '';
    const hasStructured = result.improve || result.rewrite;

    body.innerHTML = `
      ${bannerHtml}
      ${scoreHtml}
      ${hasStructured ? section('👍 좋았던 점', result.good) : section('✨ AI 조언', result.good)}
      ${section('💡 보완하면 좋을 점', result.improve)}
      ${section('✍️ 이런 표현은 어떨까요?', result.rewrite)}
      ${result.truncated ? `<p class="advice-truncated-note">⚠️ 응답이 중간에 끊겨 받은 부분까지 표시했어요. 전체 조언이 필요하면 아래 <b>다시 조언 받기</b>를 눌러 주세요.</p>` : ''}
      ${result.model ? `<p class="advice-model-note">모델: ${escapeHtml(result.model)}</p>` : ''}
    `;
  }

  function renderAdviceError(err) {
    const body = document.getElementById('adviceModalBody');
    let title = 'AI 조언을 받지 못했어요';
    let desc = '잠시 후 아래 <b>다시 조언 받기</b>를 눌러 주세요.';
    if (err?.kind === 'key') {
      title = 'API 키를 확인해 주세요';
      desc = '키가 만료되었거나 잘못 입력된 것 같아요. 아래 <b>API 키 설정</b>에서 다시 입력해 주세요.';
    } else if (err?.kind === 'network') {
      title = '인터넷 연결을 확인해 주세요';
      desc = 'Wi-Fi/데이터 연결 상태를 확인한 뒤 다시 시도해 주세요.';
    } else if (err?.kind === 'quota') {
      title = '오늘 무료 사용량을 모두 썼어요';
      desc = 'Gemini 무료 키는 모델별로 하루/분당 사용 한도가 있어요. 잠시 후(분당 한도) 또는 내일(일일 한도) 다시 시도해 주세요.';
    } else if (err?.kind === 'truncated') {
      title = 'AI 응답이 중간에 끊겼어요';
      desc = "응답이 완성되지 않았어요. 잠시 후 아래 <b>다시 조언 받기</b>를 한 번 더 눌러 주세요.";
    }
    const attempts = Array.isArray(err?.attempts) ? err.attempts : [];
    const detail = attempts.length
      ? `<ul class="advice-attempts">${attempts.map((a) => `<li><code>${escapeHtml(a.model)}</code> — ${escapeHtml(a.text)}</li>`).join('')}</ul>`
      : '';
    body.innerHTML = `
      <div class="advice-error-card">
        <p class="advice-error-title">⚠️ ${title}</p>
        <p class="advice-error-desc">${desc}</p>
        ${detail}
      </div>
    `;
  }

  function renderAdviceNeedKey() {
    const body = document.getElementById('adviceModalBody');
    body.innerHTML = `
      <div class="advice-error-card">
        <p class="advice-error-title">🔑 Gemini API 키가 필요해요</p>
        <p class="advice-error-desc">AI가 내 글을 직접 읽고 조언하려면 무료 Gemini API 키를 연결해야 해요. 아래 <b>API 키 설정</b>을 눌러 주세요.</p>
      </div>
    `;
  }

  function getSavedAdvice(dateKey) {
    const fromEntry = entries[dateKey]?.advice;
    if (fromEntry && fromEntry.isAi && (fromEntry.good || fromEntry.improve || fromEntry.rewrite)) return fromEntry;
    const cached = loadJSON(STORAGE_ADVICE_CACHE_KEY, null);
    if (cached && cached.date === dateKey && cached.advice && cached.advice.isAi) return cached.advice;
    return null;
  }

  function saveAdviceForDate(dateKey, adviceObj) {
    const payload = { ...adviceObj, savedAt: Date.now() };
    try {
      localStorage.setItem(STORAGE_ADVICE_CACHE_KEY, JSON.stringify({ date: dateKey, advice: payload }));
    } catch {}
    if (entries[dateKey]) {
      entries[dateKey].advice = payload;
      entries[dateKey].updatedAt = Date.now();
      saveEntriesLocal();
      scheduleFirebaseSync([dateKey]);
      updateStats();
      if (isDesktopMode()) renderPcDetailPane();
    }
    return payload;
  }

  let adviceContext = null;
  let adviceInFlight = false;

  async function openAdviceModalFor(dateKey, questionText, answerText, forceRefresh = false) {
    const rawAnswer = String(answerText || '');
    const answer = rawAnswer.trim();
    if (answer.length < 10) {
      showToast('조언을 받으려면 생각을 10자 이상 적어주세요.');
      return;
    }
    if (adviceInFlight) return; // 중복 클릭으로 요청이 여러 번 나가 사용량을 낭비하지 않도록

    // 조언 요청 직전, 전달된 최신 본문이 아직 저장되지 않았으면 해당 날짜 기록에 먼저 저장
    // (오늘 탭이 아닌 다른 탭에서 수정한 경우 #todayAnswerInput의 이전 글로 덮어쓰지 않도록 전달받은 rawAnswer 기준 저장)
    const existingEntry = entries[dateKey];
    if (!existingEntry || existingEntry.answer !== rawAnswer) {
      const nowTs = Date.now();
      const isToday = dateKey === toDateKey(new Date());
      entries[dateKey] = {
        date: dateKey,
        questionId: existingEntry?.questionId || (isToday ? (todayQuestion?.id || 'q') : 'custom'),
        questionText: questionText || existingEntry?.questionText || (isToday ? todayQuestion?.text : '') || '',
        category: existingEntry?.category || (isToday ? (todayQuestion?.category || '사유') : '사유'),
        answer: rawAnswer,
        advice: existingEntry?.advice || null,
        createdAt: existingEntry?.createdAt || nowTs,
        updatedAt: nowTs
      };
      saveEntriesLocal();
      scheduleFirebaseSync([dateKey]);
      if (isToday) {
        clearTimeout(autosaveTimer);
        clearTodayDraft();
        todayEditMode = false;
        renderTodayTab();
      }
      if (activeTab === 'records') renderActiveSubview();
      updateStats();
    }

    adviceContext = { dateKey, questionText, answerText: rawAnswer };
    document.getElementById('adviceModal').classList.remove('hidden');

    const saved = !forceRefresh ? getSavedAdvice(dateKey) : null;
    if (saved) {
      renderAdviceResult(saved, true);
      return;
    }

    const apiKey = getGeminiKey();
    if (!apiKey) {
      renderAdviceNeedKey();
      return;
    }

    const body = document.getElementById('adviceModalBody');
    const setLoading = (model, n) => {
      body.innerHTML = `<div class="advice-loading">✨ AI가 그날의 사유를 읽고<br/>맞춤 글쓰기 조언을 정리하고 있어요...${
        model ? `<br/><small class="advice-model-note">${n > 1 ? `다른 모델로 재시도 중 (${n}) · ` : ''}${escapeHtml(model)}</small>` : ''
      }</div>`;
    };
    setLoading('', 1);

    const retryBtn = document.getElementById('btnAdviceRetry');
    adviceInFlight = true;
    if (retryBtn) retryBtn.disabled = true;
    try {
      const aiResult = await callGeminiAdvice(questionText, answer, apiKey, setLoading);
      const savedResult = saveAdviceForDate(dateKey, aiResult);
      renderAdviceResult(savedResult);
    } catch (err) {
      renderAdviceError(err);
    } finally {
      adviceInFlight = false;
      if (retryBtn) retryBtn.disabled = false;
    }
  }

  // ---------------- 글쓰기 알림 관리 (다중 알림 + 안드로이드 네이티브 스케줄링) ----------------
  function formatReminderTimeKo(hhmm) {
    const [hStr, mStr] = String(hhmm || '21:30').split(':');
    const h = Number(hStr);
    const m = Number(mStr);
    const ampm = h < 12 ? '오전' : '오후';
    const h12 = h % 12 === 0 ? 12 : h % 12;
    return `${ampm} ${h12}:${pad2(m)}`;
  }

  function syncRemindersToNative() {
    const list = Array.isArray(settings.reminders) ? settings.reminders : [];
    const active = list.filter((r) => r && r.enabled);
    if (window.HaruSayuAndroid && typeof window.HaruSayuAndroid.syncReminders === 'function') {
      try {
        window.HaruSayuAndroid.syncReminders(JSON.stringify(active));
      } catch (e) {
        console.warn('Native reminder sync failed:', e);
      }
    }
  }

  function renderReminders() {
    const container = document.getElementById('reminderList');
    if (!container) return;
    const list = Array.isArray(settings.reminders) ? settings.reminders : [];

    if (list.length === 0) {
      container.innerHTML = '<div class="reminder-empty">등록된 알림이 없어요. 상단의 [+ 추가]를 눌러 설정해 보세요.</div>';
      return;
    }

    const sorted = [...list].sort((a, b) => String(a.time).localeCompare(String(b.time)));
    container.innerHTML = sorted
      .map(
        (r) => `
      <div class="reminder-item" data-id="${escapeHtml(r.id)}">
        <div class="reminder-info">
          <span class="reminder-time">${escapeHtml(formatReminderTimeKo(r.time))}</span>
          <span class="reminder-label">${escapeHtml(r.label || '오늘의 사유를 적어볼 시간이에요')}</span>
        </div>
        <div class="reminder-actions">
          <button type="button" class="reminder-toggle ${r.enabled ? 'on' : ''}" data-toggle-id="${escapeHtml(r.id)}" aria-label="알림 켜고 끄기"></button>
          <button type="button" class="reminder-del-btn" data-del-id="${escapeHtml(r.id)}" aria-label="알림 삭제">✕</button>
        </div>
      </div>
    `
      )
      .join('');

    container.querySelectorAll('[data-toggle-id]').forEach((btn) => {
      btn.addEventListener('click', () => toggleReminder(btn.dataset.toggleId));
    });
    container.querySelectorAll('[data-del-id]').forEach((btn) => {
      btn.addEventListener('click', () => deleteReminder(btn.dataset.delId));
    });
  }

  function requestBrowserNotificationIfNeeded() {
    if (!window.HaruSayuAndroid && 'Notification' in window && Notification.permission === 'default') {
      Notification.requestPermission().catch(() => {});
    }
  }

  function addReminder(time, label) {
    requestBrowserNotificationIfNeeded();
    if (!Array.isArray(settings.reminders)) settings.reminders = [];
    settings.reminders.push({
      id: 'rem_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5),
      time,
      label: label || '',
      enabled: true
    });
    settings.updatedAt = Date.now();
    saveSettingsLocal();
    renderReminders();
    syncRemindersToNative();
    scheduleFirebaseSync([]);
    showToast(`${formatReminderTimeKo(time)} 알림을 추가했어요.`);
  }

  function toggleReminder(id) {
    const target = (settings.reminders || []).find((r) => r.id === id);
    if (!target) return;
    target.enabled = !target.enabled;
    if (target.enabled) requestBrowserNotificationIfNeeded();
    settings.updatedAt = Date.now();
    saveSettingsLocal();
    renderReminders();
    syncRemindersToNative();
    scheduleFirebaseSync([]);
  }

  function deleteReminder(id) {
    settings.reminders = (settings.reminders || []).filter((r) => r.id !== id);
    settings.updatedAt = Date.now();
    saveSettingsLocal();
    renderReminders();
    syncRemindersToNative();
    scheduleFirebaseSync([]);
    showToast('알림을 삭제했어요.');
  }

  // ---------------- 키보드 표시 감지 (글쓰기 집중 모드) ----------------
  function setupKeyboardMode() {
    const todayInput = document.getElementById('todayAnswerInput');
    let baseHeight = window.innerHeight;
    let blurTimer = null;

    // [harusayu-customq-ime] 모달(질문 직접 쓰기 등)이 열려 있는 동안에는 kb-open 집중 모드를 켜지 않는다.
    // 모달 안에서 키보드가 올라오면 visualViewport 높이가 줄어 heightShrank가 되는데, 그때 배경의
    // 헤더·하단 탭·질문 메타가 display:none으로 숨겨지며 레이아웃이 크게 흔들려 입력이 깨진다.
    const hasOpenModal = () => !!document.querySelector('.modal-backdrop:not(.hidden)');

    const updateKbState = () => {
      const currH = window.visualViewport ? window.visualViewport.height : window.innerHeight;
      if (currH > baseHeight) baseHeight = currH;
      if (hasOpenModal()) {
        document.body.classList.remove('kb-open');
        return;
      }
      const heightShrank = baseHeight - currH > 120;
      const todayFocused = document.activeElement === todayInput && !todayInput?.readOnly;
      document.body.classList.toggle('kb-open', todayFocused || heightShrank);
    };

    if (todayInput) {
      todayInput.addEventListener('focus', () => {
        if (todayInput.readOnly) return;
        if (hasOpenModal()) return;
        clearTimeout(blurTimer);
        document.body.classList.add('kb-open');
      });
      todayInput.addEventListener('blur', () => {
        clearTimeout(blurTimer);
        blurTimer = setTimeout(updateKbState, 120);
      });
    }

    if (window.visualViewport) {
      window.visualViewport.addEventListener('resize', updateKbState);
    }
    window.addEventListener('resize', updateKbState);
  }

  // ---------------- PC 3단 레이아웃 (데스크톱/맥북) ----------------
  let selectedPcDateKey = null;
  let pcDetailEditMode = false;

  function isDesktopMode() {
    return window.innerWidth >= 960;
  }

  function syncPcSidebarActive() {
    document.querySelectorAll('#pcSidebar .pc-nav-btn').forEach((btn) => {
      const t = btn.dataset.pcTab;
      const sv = btn.dataset.pcSubview;
      const isActive = t === 'records' ? (activeTab === 'records' && activeSubview === sv) : activeTab === t;
      btn.classList.toggle('active', isActive);
    });
  }

  function highlightPcSelectedDate() {
    document.querySelectorAll('.pc-selected').forEach((el) => el.classList.remove('pc-selected'));
    if (!selectedPcDateKey) return;
    document.querySelectorAll(`[data-date="${selectedPcDateKey}"]`).forEach((el) => {
      el.classList.add('pc-selected');
    });
  }

  function buildAdviceCardsHtml(result, isFromSaved = false) {
    const bannerHtml = isFromSaved && result.savedAt
      ? `<div class="advice-banner">저장된 AI 조언 (${formatTimeKo(result.savedAt)})</div>`
      : '';
    const scoreHtml = buildAdviceScoreCardHtml(result);
    const section = (title, text) =>
      text && String(text).trim()
        ? `<section class="advice-section"><h4 class="advice-section-title">${title}</h4><p class="advice-section-text">${escapeHtml(text)}</p></section>`
        : '';
    const hasStructured = result.improve || result.rewrite;

    return `
      ${bannerHtml}
      ${scoreHtml}
      ${hasStructured ? section('👍 좋았던 점', result.good) : section('✨ AI 조언', result.good)}
      ${section('💡 보완하면 좋을 점', result.improve)}
      ${section('✍️ 이런 표현은 어떨까요?', result.rewrite)}
      ${result.truncated ? `<p class="advice-truncated-note">⚠️ 응답이 중간에 끊겨 받은 부분까지 표시했어요. 전체 조언이 필요하면 <b>다시 조언 받기</b>를 눌러 주세요.</p>` : ''}
      ${result.model ? `<p class="advice-model-note">모델: ${escapeHtml(result.model)}</p>` : ''}
    `;
  }

  function renderPcDetailPane() {
    const container = document.getElementById('pcDetailContent');
    if (!container || !isDesktopMode()) return;

    // 1) 선택된 과거/특정 날짜 글이 있는 경우: 상세 보기 + 수정 + AI 조언
    if (selectedPcDateKey && entries[selectedPcDateKey] && (entries[selectedPcDateKey].answer || '').trim()) {
      const dateKey = selectedPcDateKey;
      const entry = entries[dateKey];
      const d = parseDateKey(dateKey);
      const dateTitle = `${formatFullDateKo(dateKey)} (${WEEKDAYS_KO[d.getDay()]})`;
      const savedAdvice = getSavedAdvice(dateKey);

      container.innerHTML = `
        <div class="pc-detail-header">
          <span class="pc-detail-date">${escapeHtml(dateTitle)}</span>
          <button id="pcDetailDeleteBtn" class="btn-danger-text" type="button">삭제</button>
        </div>
        <div class="pc-detail-scroll">
          ${entry.questionText ? `
            <div class="pc-detail-question-box">
              <span class="category-badge">${escapeHtml(displayCategory(entry.category))}</span>
              <p class="pc-detail-question-text">${escapeHtml(entry.questionText)}</p>
            </div>
          ` : ''}
          <textarea id="pcDetailAnswerInput" class="pc-detail-textarea" ${pcDetailEditMode ? '' : 'readonly'}>${escapeHtml(entry.answer || '')}</textarea>
          ${savedAdvice ? `
            <div class="pc-detail-advice-wrap">
              <div class="pc-detail-advice-head">
                <h4 class="pc-detail-advice-title">✨ AI 글쓰기 조언</h4>
                <button id="pcDetailAdviceRetry" class="btn-text-subtle" type="button">다시 조언 받기</button>
              </div>
              ${buildAdviceCardsHtml(savedAdvice, true)}
            </div>
          ` : ''}
        </div>
        <div class="pc-detail-footer">
          <span id="pcDetailCharMeta" class="entry-modal-meta">${(entry.answer || '').length}자</span>
          <div class="editor-btn-group">
            <button id="pcDetailAdviceBtn" class="btn-advice-sm" type="button">조언</button>
            <button id="pcDetailEditBtn" class="btn-ghost-sm ${pcDetailEditMode ? 'hidden' : ''}" type="button">수정</button>
            <button id="pcDetailSaveBtn" class="btn-primary-sm ${pcDetailEditMode ? '' : 'hidden'}" type="button">저장</button>
          </div>
        </div>
      `;

      const textarea = document.getElementById('pcDetailAnswerInput');
      textarea?.addEventListener('input', () => {
        const meta = document.getElementById('pcDetailCharMeta');
        if (meta) meta.textContent = `${textarea.value.length}자`;
      });

      document.getElementById('pcDetailEditBtn')?.addEventListener('click', () => {
        pcDetailEditMode = true;
        renderPcDetailPane();
        const ta = document.getElementById('pcDetailAnswerInput');
        if (ta) {
          ta.focus();
          const len = ta.value.length;
          ta.setSelectionRange(len, len);
        }
      });

      document.getElementById('pcDetailSaveBtn')?.addEventListener('click', () => {
        const aText = document.getElementById('pcDetailAnswerInput')?.value || '';
        const prev = entries[dateKey];
        if (!aText.trim()) {
          delete entries[dateKey];
          saveEntriesLocal();
          scheduleFirebaseSync([dateKey], true);
          selectedPcDateKey = null;
          showToast('빈 기록을 삭제했어요.');
        } else {
          const nowTs = Date.now();
          entries[dateKey] = {
            ...prev,
            date: dateKey,
            answer: aText,
            updatedAt: nowTs
          };
          saveEntriesLocal();
          scheduleFirebaseSync([dateKey]);
          showToast('기록을 저장했어요.');
        }
        pcDetailEditMode = false;
        if (dateKey === toDateKey(new Date())) {
          clearTimeout(autosaveTimer);
          clearTodayDraft();
          todayEditMode = false;
          renderTodayTab();
        }
        if (activeTab === 'records') renderActiveSubview();
        updateStats();
        renderPcDetailPane();
        navSyncView();
      });

      document.getElementById('pcDetailDeleteBtn')?.addEventListener('click', () => {
        openDeleteConfirmModal(dateKey, () => {
          if (!entries[dateKey]) return;
          delete entries[dateKey];
          saveEntriesLocal();
          scheduleFirebaseSync([dateKey], true);
          selectedPcDateKey = null;
          pcDetailEditMode = false;
          if (dateKey === toDateKey(new Date())) {
            clearTimeout(autosaveTimer);
            clearTodayDraft();
            todayEditMode = false;
            renderTodayTab();
          }
          if (activeTab === 'records') renderActiveSubview();
          updateStats();
          renderPcDetailPane();
          navSyncView();
          showToast('기록을 삭제했어요.');
        });
      });

      document.getElementById('pcDetailAdviceBtn')?.addEventListener('click', () => {
        const ta = document.getElementById('pcDetailAnswerInput');
        const aVal = ta ? ta.value : (entry.answer || '');
        if (aVal.trim().length >= 10) pcDetailEditMode = false;
        openAdviceModalFor(dateKey, entry.questionText || '오늘의 사유', aVal, false);
        if (isDesktopMode()) renderPcDetailPane();
      });

      document.getElementById('pcDetailAdviceRetry')?.addEventListener('click', () => {
        const ta = document.getElementById('pcDetailAnswerInput');
        const aVal = ta ? ta.value : (entry.answer || '');
        if (aVal.trim().length >= 10) pcDetailEditMode = false;
        openAdviceModalFor(dateKey, entry.questionText || '오늘의 사유', aVal, true);
        if (isDesktopMode()) renderPcDetailPane();
      });
      return;
    }

    // 2) 오늘 탭을 보고 있을 때: 오늘의 AI 조언이 있으면 우측에 바로 표시
    if (activeTab === 'today') {
      const todayKey = toDateKey(new Date());
      const todayAdvice = getSavedAdvice(todayKey);
      if (todayAdvice) {
        container.innerHTML = `
          <div class="pc-detail-header">
            <span class="pc-detail-date">✨ 오늘의 AI 글쓰기 조언</span>
            <button id="pcTodayAdviceRetry" class="btn-ghost-sm" type="button">다시 조언 받기</button>
          </div>
          <div class="pc-detail-scroll">
            ${buildAdviceCardsHtml(todayAdvice, true)}
          </div>
        `;
        document.getElementById('pcTodayAdviceRetry')?.addEventListener('click', () => {
          const ans = document.getElementById('todayAnswerInput')?.value || '';
          openAdviceModalFor(todayKey, todayQuestion.text, ans, true);
        });
        return;
      }

      container.innerHTML = `
        <div class="pc-detail-empty">
          <div class="pc-detail-empty-icon">✍️</div>
          <p class="pc-detail-empty-title">오늘의 사유 공간</p>
          <p class="pc-detail-empty-desc">
            가운데에서 오늘의 질문에 생각을 적어보세요.<br/>
            <b>[조언]</b> 버튼을 누르면 이곳에 AI 평가 점수와<br/>
            맞춤 글쓰기 조언이 표시됩니다.
          </p>
        </div>
      `;
      return;
    }

    // 3) 기록/통계/설정 탭에서 아직 선택한 글이 없을 때
    container.innerHTML = `
      <div class="pc-detail-empty">
        <div class="pc-detail-empty-icon">📖</div>
        <p class="pc-detail-empty-title">기록을 선택해 보세요</p>
        <p class="pc-detail-empty-desc">
          목록·캘린더·추억 또는 고득점 TOP 5에서<br/>
          글을 클릭하면 이곳에 상세 내용과<br/>
          AI 조언이 바로 표시됩니다.
        </p>
      </div>
    `;
  }

  function setupPcSidebarEvents() {
    document.getElementById('pcBtnSearch')?.addEventListener('click', openSearchModal);
    document.getElementById('pcBtnAccount')?.addEventListener('click', () => {
      document.getElementById('fbAuthError').textContent = '';
      updateFirebaseUI();
      document.getElementById('fbAccountModal').classList.remove('hidden');
    });

    document.querySelectorAll('#pcSidebar .pc-nav-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tab = btn.dataset.pcTab;
        const sub = btn.dataset.pcSubview;
        if (tab === 'records' && sub) {
          if (activeTab === 'records' && activeSubview === sub) {
            if (sub !== 'calendar') navBackIntent = true;
            resetSubviewToToday(sub);
            navBackIntent = false;
          } else {
            switchTab('records');
            switchSubview(sub);
          }
        } else if (tab) {
          switchTab(tab);
        }
      });
    });

    window.addEventListener('resize', () => {
      if (isDesktopMode()) renderPcDetailPane();
    });
  }

  // ---------------- 엣지 스와이프 · 뒤로가기(popstate) 내비게이션 ----------------
  /* [harusayu-nav-back] 시작
     갤럭시 엣지 스와이프와 Android 뒤로가기는 MainActivity의 WebView.goBack() → window popstate 로 들어온다.
     1) 모달이 열려 있으면 가장 위에 있는 모달부터 앱의 원래 닫기 동작(닫기 버튼과 같은 처리)으로 닫는다.
     2) 모달이 없으면 직전에 보던 탭/서브뷰(목록·캘린더·추억)/목록 필터/추억 날짜/통계 연도/PC 상세 선택으로 되돌아간다.
     3) 최초 화면(오늘 탭, 기본 상태)에서 한 번 더 스와이프하면 WebView가 앱을 종료한다.
     닫기 버튼 등 UI로 닫거나 화면 안에서 되돌아가면 브라우저 히스토리도 같은 만큼 맞춰
     다음 스와이프가 한 번에 올바른 곳으로 가게 한다. */
  let navReady = false;
  let navSeq = 0;
  let navViewStack = [];      // 화면 스택 [{id, key, snap}] — 아래가 최초 화면
  let navOverlayStack = [];   // 열린 모달 [{id, el}] — 마지막이 가장 위
  let navHistIds = [0];       // 브라우저 히스토리 항목과 1:1인 논리 항목 id (navHistIds[0] = 최초 항목)
  let navHistPos = 0;
  let navGoPending = false;
  let navApplyingPop = false;
  let navReconcileQueued = false;
  let navBackIntent = false;
  const NAV_MARK = 'haruSayuNav';
  // 모달별 원래 닫기 동작 (닫기 버튼과 같은 처리)
  const NAV_OVERLAY_CLOSERS = {
    searchModal: () => document.getElementById('searchModal')?.classList.add('hidden'),
    entryModal: closeEntryModal,
    customQModal: closeCustomQModal,
    fbAccountModal: () => document.getElementById('fbAccountModal')?.classList.add('hidden'),
    monthPickerModal: () => document.getElementById('monthPickerModal')?.classList.add('hidden'),
    reminderModal: () => document.getElementById('reminderModal')?.classList.add('hidden'),
    adviceModal: () => document.getElementById('adviceModal')?.classList.add('hidden'),
    deleteConfirmModal: closeDeleteConfirmModal
  };

  function navStateOf(id) {
    const o = {};
    o[NAV_MARK] = 1;
    o.id = id;
    return o;
  }

  function navStateId(st) {
    return st && typeof st === 'object' && st[NAV_MARK] === 1 && typeof st.id === 'number' ? st.id : -1;
  }

  function navViewKey() {
    let k = activeTab;
    if (activeTab === 'records') {
      k += `|sub:${activeSubview}`;
      if (activeSubview === 'list') {
        if (selectedThemeCategory && selectedThemeCategory !== '전체') k += `|cat:${selectedThemeCategory}`;
        if (selectedThemeKeyword) k += `|kw:${selectedThemeKeyword}`;
      } else if (activeSubview === 'memory') {
        k += `|day:${toDateKey(memoryRefDate)}`;
      }
    } else if (activeTab === 'stats') {
      if (selectedStatsYear && selectedStatsYear !== 'all') k += `|year:${selectedStatsYear}`;
    }
    if (selectedPcDateKey) k += `|pc:${selectedPcDateKey}`;
    return k;
  }

  function navViewSnap() {
    return {
      tab: activeTab,
      subview: activeSubview,
      cat: selectedThemeCategory,
      kw: selectedThemeKeyword,
      memDay: toDateKey(memoryRefDate),
      statsYear: selectedStatsYear,
      pcDate: selectedPcDateKey || null
    };
  }

  function navApplyViewSnap(snap) {
    if (!snap) return;
    const prevPc = selectedPcDateKey;
    const prevCat = selectedThemeCategory;
    const prevKw = selectedThemeKeyword;
    const prevMemDay = toDateKey(memoryRefDate);
    const prevStatsYear = selectedStatsYear;
    selectedThemeCategory = snap.cat || '전체';
    selectedThemeKeyword = snap.kw || '';
    if (snap.memDay) memoryRefDate = parseDateKey(snap.memDay);
    selectedStatsYear = snap.statsYear || 'all';
    selectedPcDateKey = snap.pcDate || null;

    const tab = snap.tab;
    const sub = snap.subview || 'list';
    const tabChanged = activeTab !== tab;
    const subChanged = tab === 'records' && activeSubview !== sub;
    if (tabChanged) switchTab(tab);
    if (tab === 'records' && subChanged) switchSubview(sub);
    if (!tabChanged && !subChanged) {
      // 탭·서브뷰는 그대로이고 안쪽 상태(목록 필터·추억 날짜·통계 연도)만 되돌아간 경우에만 다시 그린다
      if (tab === 'records') {
        if (activeSubview === 'list' && (prevCat !== selectedThemeCategory || prevKw !== selectedThemeKeyword)) {
          renderListView();
        } else if (activeSubview === 'memory' && prevMemDay !== toDateKey(memoryRefDate)) {
          renderMemoryView();
        }
      } else if (tab === 'stats' && prevStatsYear !== selectedStatsYear) {
        updateStats();
      }
    }
    if (isDesktopMode() && (prevPc !== selectedPcDateKey || tabChanged || subChanged)) {
      highlightPcSelectedDate();
      renderPcDetailPane();
    }
  }

  function navDesiredIds() {
    const out = [];
    for (let i = 0; i < navViewStack.length; i++) out.push(navViewStack[i].id);
    for (let i = 0; i < navOverlayStack.length; i++) out.push(navOverlayStack[i].id);
    return out;
  }

  function navScheduleReconcile() {
    if (navReconcileQueued) return;
    navReconcileQueued = true;
    Promise.resolve().then(() => {
      navReconcileQueued = false;
      navReconcile();
    });
  }

  function navReconcile() {
    if (!navReady || navGoPending) return;
    const desired = navDesiredIds();
    if (!desired.length) return;
    if (navHistIds[0] !== desired[0]) navHistIds[0] = desired[0];
    const lim = Math.min(desired.length, navHistPos + 1);
    let p = 0;
    while (p < lim && navHistIds[p] === desired[p]) p++;
    if (p === navHistPos + 1) {
      if (p === desired.length) return;
      navHistIds.length = navHistPos + 1;
      for (let i = p; i < desired.length; i++) {
        history.pushState(navStateOf(desired[i]), '');
        navHistIds.push(desired[i]);
        navHistPos = i;
      }
      return;
    }
    if (p === navHistPos && desired.length === navHistPos + 1) {
      history.replaceState(navStateOf(desired[navHistPos]), '');
      navHistIds[navHistPos] = desired[navHistPos];
      return;
    }
    const target = Math.max(0, p - 1);
    if (target >= navHistPos) return;
    navGoPending = true;
    history.go(target - navHistPos);
  }

  function navCloseOverlayEntry(entry) {
    const el = entry && entry.el;
    if (!el || !el.isConnected || el.classList.contains('hidden')) return;
    const closer = NAV_OVERLAY_CLOSERS[el.id];
    if (typeof closer === 'function') {
      try { closer(); } catch (_) {}
    } else {
      // 알려지지 않은 모달은 앱의 '여백 터치 닫기' 와 같은 클릭을 보낸다.
      try { el.click(); } catch (_) {}
      if (!el.classList.contains('hidden')) {
        setTimeout(() => {
          try { if (el.isConnected && !el.classList.contains('hidden')) el.classList.add('hidden'); } catch (_) {}
        }, 350);
      }
    }
  }

  function navCloseOverlaysAbove(keepIndex) {
    for (let i = navOverlayStack.length - 1; i > keepIndex; i--) navCloseOverlayEntry(navOverlayStack[i]);
  }

  function navApplyLogicalIndex(ti) {
    navApplyingPop = true;
    try {
      if (ti < navViewStack.length) {
        navCloseOverlaysAbove(-1);
        navOverlayStack.length = 0;
        if (navViewStack.length > ti + 1) navViewStack.length = ti + 1;
        navApplyViewSnap(navViewStack[ti].snap);
      } else {
        const oi = ti - navViewStack.length;
        navCloseOverlaysAbove(oi);
        navOverlayStack.length = oi + 1;
      }
    } finally {
      navApplyingPop = false;
    }
  }

  function navOnPopState(ev) {
    if (!navReady) return;
    const sid = navStateId(ev && ev.state);
    const idx = sid < 0 ? -1 : navHistIds.indexOf(sid);
    if (idx < 0) return; // 이 컨트롤러가 만든 항목이 아님(새로고침 전 세션 등) → 화면을 건드리지 않는다
    if (navGoPending) {
      navGoPending = false;
      navHistPos = idx;
      navHistIds.length = idx + 1;
      navReconcile();
      return;
    }
    navHistPos = idx;
    const desired = navDesiredIds();
    const ti = desired.indexOf(sid);
    if (ti < 0) return;
    navApplyLogicalIndex(ti);
    navReconcile();
  }

  function navOverlayIndex(el) {
    for (let i = 0; i < navOverlayStack.length; i++) {
      if (navOverlayStack[i].el === el) return i;
    }
    return -1;
  }

  function navSyncOverlayState(el) {
    if (!navReady || !el || el.nodeType !== 1 || !el.classList || !el.classList.contains('modal-backdrop')) return;
    const idx = navOverlayIndex(el);
    const open = !el.classList.contains('hidden');
    if (open && idx < 0) {
      navOverlayStack.push({ id: ++navSeq, el });
      navScheduleReconcile();
    } else if (!open && idx >= 0) {
      navOverlayStack.splice(idx);
      navScheduleReconcile();
    }
  }

  function navSyncView() {
    if (!navReady || navApplyingPop) return;
    const backIntent = navBackIntent;
    navBackIntent = false;
    const key = navViewKey();
    const snap = navViewSnap();
    const top = navViewStack[navViewStack.length - 1];
    if (top && top.key === key) {
      top.snap = snap;
      return;
    }
    if (backIntent) {
      // 설정 토글·같은 탭 재탭처럼 화면 안에서 되돌아가는 동작 → 같은 화면의 이전 항목을 다시 사용한다
      for (let i = navViewStack.length - 2; i >= 0; i--) {
        if (navViewStack[i].key === key) {
          navViewStack.length = i + 1;
          navViewStack[i].snap = snap;
          navScheduleReconcile();
          return;
        }
      }
    }
    navViewStack.push({ id: ++navSeq, key, snap });
    navScheduleReconcile();
  }

  function initHaruSayuBackNavigation() {
    if (navReady) return;
    navSeq = 0;
    navViewStack = [{ id: 0, key: navViewKey(), snap: navViewSnap() }];
    navOverlayStack = [];
    navHistIds = [0];
    navHistPos = 0;
    navGoPending = false;
    navApplyingPop = false;
    navReconcileQueued = false;
    navReady = true;
    try { history.replaceState(navStateOf(0), ''); } catch (_) {}
    document.querySelectorAll('.modal-backdrop').forEach((el) => {
      if (el.classList.contains('hidden')) return;
      navOverlayStack.push({ id: ++navSeq, el });
    });
    try {
      const mo = new MutationObserver((records) => {
        for (let i = 0; i < records.length; i++) {
          const rec = records[i];
          if (rec.type !== 'attributes') continue;
          navSyncOverlayState(rec.target);
        }
      });
      mo.observe(document.body, { attributes: true, attributeFilter: ['class'], subtree: true });
    } catch (_) {}
    window.addEventListener('popstate', navOnPopState);
    if (navOverlayStack.length) navScheduleReconcile();
  }
  /* [harusayu-nav-back] 끝 */

  // ---------------- 외부 앱 인용 초안 가져오기 (URL ?draft=&source=) ----------------
  /* [harusayu-draft-import] 시작
     독서로그 등 외부 앱이 https://kig0402.github.io/harusayu/?draft=<인코딩된 문장>&source=<앱 이름> 으로 열면
     그 문장을 '오늘의 한 줄' 임시 초안에만 이어 넣는다. entries 저장·Firebase 동기화는 하지 않으며
     사용자가 직접 '저장하기'를 눌러야 확정된다. 오늘 이미 쓴 글이나 초안이 있으면 덮어쓰지 않고
     빈 줄(\n\n) 뒤에 이어 붙인다(이미 같은 문장이 들어 있으면 중복 추가를 생략). */
  const DRAFT_URL_MAX_LEN = 2000;
  const DRAFT_URL_SOURCE_MAX_LEN = 40;

  function capDraftUrlText(text, maxLen) {
    if (text.length <= maxLen) return text;
    let cut = text.slice(0, maxLen);
    // 서로게이트 쌍(이모지 등) 중간에서 잘리지 않도록 마지막 하이 서로게이트를 덜어낸다
    if (/[\uD800-\uDBFF]$/.test(cut)) cut = cut.slice(0, -1);
    return cut;
  }

  function stripDraftQueryFromUrl() {
    try {
      // 쿼리만 제거하고 경로·해시·히스토리 state(뒤로가기 컨트롤러 navStateOf)는 그대로 둔다
      const cleanUrl = window.location.pathname + (window.location.hash || '');
      window.history.replaceState(window.history.state, '', cleanUrl);
    } catch (_) {}
  }

  function applyDraftImportFromUrl() {
    let params;
    try {
      params = new URLSearchParams(window.location.search || '');
    } catch (_) {
      return false;
    }
    const rawDraft = params.get('draft');
    if (rawDraft === null) return false;

    const source = capDraftUrlText(
      String(params.get('source') || '').replace(/\s+/g, ' ').trim(),
      DRAFT_URL_SOURCE_MAX_LEN
    ).trim();

    let incoming = String(rawDraft).replace(/\r\n?/g, '\n').trim();
    if (!incoming) return false;
    incoming = capDraftUrlText(incoming, DRAFT_URL_MAX_LEN).trim();
    if (!incoming) return false;

    const todayKey = toDateKey(new Date());
    const existing = entries[todayKey];
    const existingAnswer = (existing && existing.answer) || '';
    const draft = loadTodayDraft();
    const draftForToday = draft && draft.date === todayKey ? draft : null;
    const draftIsCurrent = Boolean(
      draftForToday &&
      (draftForToday.text || '').trim() &&
      (!existing || (draftForToday.updatedAt || 0) > (existing.updatedAt || 0))
    );
    const baseText = draftIsCurrent ? draftForToday.text : existingAnswer;

    // 오늘 탭 편집 화면으로 전환 (switchTab은 todayEditMode를 꺼 버리므로 직접 전환)
    if (activeTab !== 'today') {
      activeTab = 'today';
      document.querySelectorAll('.tab-panel').forEach((el) => el.classList.remove('active'));
      document.getElementById('tabToday')?.classList.add('active');
      if (isDesktopMode()) selectedPcDateKey = null;
      syncBottomNavActive();
      syncPcSidebarActive();
    }

    const alreadyIncluded = baseText.includes(incoming);
    if (!alreadyIncluded) {
      // 기존 글·초안은 그대로 두고 빈 줄 하나를 사이에 넣어 뒤에 이어 붙인다
      const head = baseText.replace(/\n+$/, '');
      const merged = head ? `${head}\n\n${incoming}` : incoming;
      saveTodayDraft(merged); // 임시 초안(localStorage)에만 기록 — entries 저장·Firebase 동기화 없음
    }

    todayEditMode = true;
    renderTodayTab(); // textarea#todayAnswerInput에 합친 내용을 바로 표시
    stripDraftQueryFromUrl(); // 새로고침·뒤로가기로 같은 문장이 다시 유입되지 않게 쿼리만 제거

    if (alreadyIncluded) {
      showToast(source ? `${source}에서 가져온 문장이 이미 초안에 있어요` : '이미 초안에 있는 문장이에요');
    } else {
      showToast(
        source
          ? `${source}에서 문장을 가져왔어요 · 저장을 눌러 확정해 주세요`
          : '문장을 초안에 가져왔어요 · 저장을 눌러 확정해 주세요'
      );
    }
    return true;
  }
  /* [harusayu-draft-import] 끝 */

  // ---------------- [haru-sayu-auto-backup] 매월 1일 자동 백업 ----------------
  // 앱을 열거나 포그라운드로 돌아왔을 때, Asia/Seoul 기준 이번 달(YYYY-MM) 자동 백업이 아직 없으면
  // Download/Harusayu/harusayu-latest-backup.json 을 안드로이드 브리지(MediaStore)로 조용히 1회 덮어쓴다.
  // 실제 기록(답이 있는 일기)이 1건 이상일 때만 실행 — 빈 세션·샘플 데이터로 기존 백업을 덮어쓰지 않는다.
  const AUTO_BACKUP_FILE = 'harusayu-latest-backup.json';
  const AUTO_BACKUP_DIR = 'Download/Harusayu';
  const AUTO_BACKUP_MONTH_KEY = 'harusayu-lastAutoBackupMonth-v1';
  const AUTO_BACKUP_ON_KEY = 'harusayu-auto-backup-on-v1';
  const AUTO_BACKUP_LAST_KEY = 'harusayu-last-auto-backup-v1';
  const AUTO_BACKUP_CHUNK = 49152; // 3의 배수(UTF-8 바이트) — 청크마다 base64 패딩 없이 분할
  let autoBackupBusy = false;

  function autoBackupSeoulParts(d) {
    const t = d || new Date();
    try {
      const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', hour12: false
      }).formatToParts(t);
      const o = {};
      parts.forEach((p) => { if (p.type !== 'literal') o[p.type] = p.value; });
      if (o.hour === '24') o.hour = '00';
      return o;
    } catch (_) {
      const x = new Date(t.getTime() + 9 * 3600 * 1000);
      const p = (n) => String(n).padStart(2, '0');
      return { year: String(x.getUTCFullYear()), month: p(x.getUTCMonth() + 1), day: p(x.getUTCDate()), hour: p(x.getUTCHours()), minute: p(x.getUTCMinutes()) };
    }
  }
  function autoBackupSeoulYM(d) { const p = autoBackupSeoulParts(d); return `${p.year}-${p.month}`; }
  function autoBackupSeoulLabel(iso) {
    const t = iso ? new Date(iso) : new Date();
    if (Number.isNaN(t.getTime())) return '';
    const p = autoBackupSeoulParts(t);
    return `${p.year}.${p.month}.${p.day} ${p.hour}:${p.minute}`;
  }
  function autoBackupEnabled() { try { return localStorage.getItem(AUTO_BACKUP_ON_KEY) !== 'false'; } catch (_) { return true; } }
  function setAutoBackupEnabled(on) { try { localStorage.setItem(AUTO_BACKUP_ON_KEY, on ? 'true' : 'false'); } catch (_) {} }
  function autoBackupLast() {
    try { const v = JSON.parse(localStorage.getItem(AUTO_BACKUP_LAST_KEY) || 'null'); return (v && typeof v === 'object') ? v : null; } catch (_) { return null; }
  }
  function autoBackupLastMonth() { try { return localStorage.getItem(AUTO_BACKUP_MONTH_KEY) || ''; } catch (_) { return ''; } }

  function buildAutoBackupPayload() {
    return { app: 'harusayu', exportedAt: new Date().toISOString(), entries, settings };
  }

  /* 실제 기록 수 — 답이 있는 일기만 센다. 빈 세션은 0 → 자동 백업 차단 */
  function autoBackupRecordCount() {
    let n = 0;
    Object.keys(entries || {}).forEach((k) => {
      const e = entries[k];
      if (e && typeof e.answer === 'string' && e.answer.trim()) n++;
    });
    return n;
  }

  function autoBackupBridge() {
    const nb = window.HaruSayuAndroid;
    if (!nb) return null;
    if (typeof nb.startBackupOverwrite !== 'function') return null;
    if (typeof nb.appendBackupChunk !== 'function') return null;
    if (typeof nb.finishBackupOverwrite !== 'function') return null;
    return nb;
  }
  function bytesToBase64(u8) {
    let s = '';
    for (let i = 0; i < u8.length; i += 0x8000) {
      s += String.fromCharCode.apply(null, u8.subarray(i, Math.min(u8.length, i + 0x8000)));
    }
    return btoa(s);
  }
  function writeNativeBackupJson(nb, fileName, jsonStr) {
    let token = '';
    try {
      const bytes = new TextEncoder().encode(jsonStr);
      token = nb.startBackupOverwrite(fileName, 'application/json');
      if (!token) return false;
      for (let i = 0; i < bytes.length; i += AUTO_BACKUP_CHUNK) {
        const part = bytes.subarray(i, Math.min(bytes.length, i + AUTO_BACKUP_CHUNK));
        if (!nb.appendBackupChunk(token, bytesToBase64(part))) {
          try { if (nb.abortBackupOverwrite) nb.abortBackupOverwrite(token); } catch (_) {}
          return false;
        }
      }
      return !!nb.finishBackupOverwrite(token);
    } catch (_) {
      try { if (token && nb.abortBackupOverwrite) nb.abortBackupOverwrite(token); } catch (_) {}
      return false;
    }
  }

  /* 네이티브 덮어쓰기 백업 실행 (trigger: 'monthly' | 'manual') */
  function runAutoBackup(trigger) {
    if (autoBackupBusy) return false;
    const nb = autoBackupBridge();
    if (!nb) return false;
    const records = autoBackupRecordCount();
    if (!records) return false;
    autoBackupBusy = true;
    try {
      const jsonStr = JSON.stringify(buildAutoBackupPayload(), null, 2);
      const ok = writeNativeBackupJson(nb, AUTO_BACKUP_FILE, jsonStr);
      if (!ok) {
        if (trigger !== 'monthly') showToast('백업 파일을 저장하지 못했어요 · 저장 공간을 확인해 주세요');
        return false;
      }
      const nowIso = new Date().toISOString();
      const ym = autoBackupSeoulYM();
      if (trigger === 'monthly') { try { localStorage.setItem(AUTO_BACKUP_MONTH_KEY, ym); } catch (_) {} }
      try {
        localStorage.setItem(AUTO_BACKUP_LAST_KEY, JSON.stringify({
          at: nowIso, ym, trigger, path: `${AUTO_BACKUP_DIR}/${AUTO_BACKUP_FILE}`, records, bytes: jsonStr.length
        }));
      } catch (_) {}
      showToast(`${trigger === 'monthly' ? '매월 1일 자동 백업 완료' : 'JSON 덮어쓰기 백업 완료'} · ${AUTO_BACKUP_DIR}/${AUTO_BACKUP_FILE}`);
      refreshAutoBackupUI();
      return true;
    } catch (_) {
      return false;
    } finally {
      autoBackupBusy = false;
    }
  }

  function autoBackupDue() {
    if (!autoBackupEnabled()) return false;
    if (!autoBackupBridge()) return false;
    if (!autoBackupRecordCount()) return false;
    return autoBackupLastMonth() !== autoBackupSeoulYM();
  }
  function maybeRunAutoBackup() {
    if (!autoBackupDue()) return false;
    return runAutoBackup('monthly');
  }

  /* 수동 1탭: 지금 JSON 덮어쓰기 백업 (브리지 없는 웹/구 APK는 일반 다운로드로 폴백) */
  function runManualAutoBackup() {
    const records = autoBackupRecordCount();
    if (!records) { showToast('백업할 기록이 없어요'); return false; }
    if (autoBackupBridge()) return runAutoBackup('manual');
    try {
      const jsonStr = JSON.stringify(buildAutoBackupPayload(), null, 2);
      // 구 APK(새 덮어쓰기 브리지 없음): 기존 saveToDownloads 로 내려받기
      if (window.HaruSayuAndroid && typeof window.HaruSayuAndroid.saveToDownloads === 'function') {
        const result = window.HaruSayuAndroid.saveToDownloads(AUTO_BACKUP_FILE, jsonStr);
        showToast(result === 'ok' ? `다운로드 폴더에 저장했어요: ${AUTO_BACKUP_FILE}` : `저장 실패: ${result}`);
        return result === 'ok';
      }
      const blob = new Blob([jsonStr], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = AUTO_BACKUP_FILE;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      showToast(`JSON 백업 다운로드 · ${AUTO_BACKUP_FILE}`);
      return true;
    } catch (_) {
      showToast('백업 파일을 만들지 못했어요');
      return false;
    }
  }

  function autoBackupLastLine() {
    const last = autoBackupLast();
    if (!last || !last.at) return '아직 자동 백업 기록이 없어요';
    return `최근 백업: ${autoBackupSeoulLabel(last.at)} (${last.trigger === 'monthly' ? '자동' : '수동'}) · ${last.path || (AUTO_BACKUP_DIR + '/' + AUTO_BACKUP_FILE)}${last.records ? ` · 기록 ${last.records}건` : ''}`;
  }

  function refreshAutoBackupUI() {
    try {
      const on = autoBackupEnabled();
      const label = document.getElementById('autoBackupStateLabel');
      if (label) label.textContent = on ? '매월 자동 백업 ON' : '매월 자동 백업 OFF';
      document.querySelectorAll('#autoBackupControl button').forEach((btn) => {
        btn.classList.toggle('active', (btn.dataset.autoBackupOn === 'on') === on);
      });
      const desc = document.getElementById('autoBackupDesc');
      if (desc) {
        desc.textContent = autoBackupBridge()
          ? '앱을 열면 그 달 첫 실행 때 Download/Harusayu/harusayu-latest-backup.json 파일을 자동으로 덮어써요. (실제 기록이 있을 때만)'
          : '매월 자동 백업은 하루사유 안드로이드 앱 최신 APK에서 동작해요 · 아래 버튼은 지금 JSON 파일을 내려받아요';
      }
      const lastEl = document.getElementById('autoBackupLast');
      if (lastEl) lastEl.textContent = autoBackupLastLine();
    } catch (_) {}
  }

  function initAutoBackupUI() {
    try {
      const control = document.getElementById('autoBackupControl');
      if (control && !control.dataset.bound) {
        control.dataset.bound = '1';
        control.querySelectorAll('button[data-auto-backup-on]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const on = btn.dataset.autoBackupOn === 'on';
            setAutoBackupEnabled(on);
            refreshAutoBackupUI();
            if (on) {
              const ran = maybeRunAutoBackup();
              if (!ran) showToast(autoBackupBridge() ? '매월 1일 자동 백업을 켰어요' : '매월 자동 백업은 안드로이드 앱 최신 APK에서 동작해요');
            } else {
              showToast('매월 1일 자동 백업을 껐어요');
            }
          });
        });
      }
      const nowBtn = document.getElementById('btnAutoBackupNow');
      if (nowBtn && !nowBtn.dataset.bound) {
        nowBtn.dataset.bound = '1';
        nowBtn.addEventListener('click', () => runManualAutoBackup());
      }
      refreshAutoBackupUI();
    } catch (_) {}
  }

  window.__haruSayuOnAutoBackupResult = function () { try { refreshAutoBackupUI(); } catch (_) {} };

  /* 자동 트리거: 앱 실행 후 · 포그라운드 복귀 시 · 화면이 보이는 동안 주기적으로 확인(데이터가 늦게 와도 잡도록) */
  function scheduleAutoBackupTriggers() {
    const kick = () => { try { maybeRunAutoBackup(); } catch (_) {} };
    setTimeout(kick, 1500);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) setTimeout(kick, 700); });
    window.addEventListener('focus', () => { setTimeout(kick, 700); });
    setInterval(() => { if (!document.hidden) kick(); }, 20000);
  }
  /* [haru-sayu-auto-backup] 끝 */

  // ---------------- 초기화 ----------------
  function init() {
    applySettingsToDOM();
    bindEvents();
    setupPcSidebarEvents();
    setupSwipeGestures();
    setupKeyboardMode();
    renderTodayTab();
    updateStats();
    renderReminders();
    syncRemindersToNative();
    syncPcSidebarActive();
    if (isDesktopMode()) renderPcDetailPane();
    initHaruSayuBackNavigation();
    applyDraftImportFromUrl();
    initFirebase();
    initAutoBackupUI();
    scheduleAutoBackupTriggers();

    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    }
  }

  document.addEventListener('DOMContentLoaded', init);
})();
