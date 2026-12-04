import { BriefingStorage } from "./storage.js";

const NEWS_DATA_URL = "./data/news.json";
const CATEGORIES = [
  { key: "전체", label: "전체" },
  { key: "법령·제도", label: "법령·제도" },
  { key: "관리·회계", label: "관리·회계" },
  { key: "시설·안전·노무", label: "시설·안전·노무" },
  { key: "분쟁·판례", label: "분쟁·판례" },
  { key: "스크랩", label: "스크랩 ⭐", isScrap: true },
];

const state = {
  articles: [],
  articleIdSet: new Set(),
  updatedAt: null,
  loading: true,
  loadError: null,

  bookmarks: [],
  readIds: new Set(),
  syncStatus: { mode: "local", message: "로컬 저장 모드" },

  activeCategory: "전체",
  activePeriod: "all",
  searchQuery: "",
  unreadOnly: false,
  memoDrafts: new Map(),
};

const storage = new BriefingStorage();
let toastTimer = null;

const els = {
  todayDate: document.getElementById("today-date"),
  lastUpdated: document.getElementById("last-updated"),
  syncPill: document.getElementById("sync-pill"),
  syncPillText: document.getElementById("sync-pill-text"),
  searchInput: document.getElementById("search-input"),
  searchClearBtn: document.getElementById("search-clear-btn"),
  periodGroup: document.getElementById("period-group"),
  categoryTabs: document.getElementById("category-tabs"),
  feedSummaryText: document.getElementById("feed-summary-text"),
  feedActions: document.getElementById("feed-actions"),
  scrapNotice: document.getElementById("scrap-notice"),
  newsList: document.getElementById("news-list"),
  toast: document.getElementById("toast"),
  syncModal: document.getElementById("sync-modal"),
  syncModalBody: document.getElementById("sync-modal-body"),
  syncModalClose: document.getElementById("sync-modal-close"),
};

async function bootstrap() {
  renderTodayDate();
  bindStaticEvents();
  renderSkeleton();

  storage.init({
    onBookmarksChange: (bookmarks) => {
      state.bookmarks = bookmarks;
      renderCategoryTabs();
      renderFeed();
    },
    onReadIdsChange: (readIds) => {
      state.readIds = readIds;
      renderFeed();
    },
    onStatusChange: (status) => {
      state.syncStatus = status;
      renderSyncStatus();
    },
  });

  await loadNewsData();
}

async function loadNewsData() {
  state.loading = true;
  state.loadError = null;
  renderSkeleton();

  try {
    const res = await fetch(`${NEWS_DATA_URL}?t=${Date.now()}`, {
      cache: "no-store",
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    const raw = await res.json();

    const list = Array.isArray(raw) ? raw : Array.isArray(raw.articles) ? raw.articles : [];
    state.articles = list
      .filter((item) => item && item.id && item.title && item.link)
      .sort((a, b) => (b.pubDate || "").localeCompare(a.pubDate || ""));

    state.articleIdSet = new Set(state.articles.map((a) => a.id));
    state.updatedAt =
      (!Array.isArray(raw) && raw.updatedAt) ||
      (state.articles[0] && state.articles[0].fetchedAt) ||
      null;

    state.loading = false;
    renderLastUpdated();
    renderCategoryTabs();
    renderFeed();
  } catch (err) {
    console.error("[App] news.json 로드 실패:", err);
    state.loading = false;
    state.loadError =
      "뉴스 데이터를 불러오지 못했습니다. GitHub Actions 첫 실행이 완료되었는지 확인해 주세요.";
    renderLastUpdated();
    renderCategoryTabs();
    renderFeed();
  }
}

function bindStaticEvents() {
  els.searchInput.addEventListener("input", (e) => {
    state.searchQuery = e.target.value;
    els.searchClearBtn.hidden = state.searchQuery.length === 0;
    renderFeed();
  });

  els.searchClearBtn.addEventListener("click", () => {
    state.searchQuery = "";
    els.searchInput.value = "";
    els.searchClearBtn.hidden = true;
    els.searchInput.focus();
    renderFeed();
  });

  els.periodGroup.addEventListener("click", (e) => {
    const btn = e.target.closest(".period-btn");
    if (!btn) return;
    const period = btn.dataset.period;
    if (!period || period === state.activePeriod) return;

    state.activePeriod = period;
    els.periodGroup.querySelectorAll(".period-btn").forEach((b) => {
      const active = b.dataset.period === period;
      b.classList.toggle("is-active", active);
      b.setAttribute("aria-pressed", String(active));
    });
    renderCategoryTabs();
    renderFeed();
  });

  els.categoryTabs.addEventListener("click", (e) => {
    const tab = e.target.closest(".cat-tab");
    if (!tab) return;
    const cat = tab.dataset.category;
    if (!cat || cat === state.activeCategory) return;

    state.activeCategory = cat;
    renderCategoryTabs();
    renderFeed();

    tab.scrollIntoView({ behavior: "smooth", inline: "center", block: "nearest" });
  });

  els.syncPill.addEventListener("click", openSyncModal);
  els.syncModalClose.addEventListener("click", closeSyncModal);
  els.syncModal.addEventListener("click", (e) => {
    if (e.target === els.syncModal) closeSyncModal();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !els.syncModal.hidden) {
      closeSyncModal();
    }
  });
}

function renderTodayDate() {
  const now = new Date();
  const formatted = new Intl.DateTimeFormat("ko-KR", {
    timeZone: "Asia/Seoul",
    year: "numeric",
    month: "long",
    day: "numeric",
    weekday: "short",
  }).format(now);
  els.todayDate.textContent = formatted;
}

function renderLastUpdated() {
  if (!state.updatedAt) {
    els.lastUpdated.textContent = "업데이트 대기 중";
    return;
  }
  const dt = new Date(state.updatedAt);
  if (Number.isNaN(dt.getTime())) {
    els.lastUpdated.textContent = "업데이트 일시 미확인";
    return;
  }
  const formatted = new Intl.DateTimeFormat("ko-KR", {
    timeZone: "Asia/Seoul",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(dt);
  els.lastUpdated.textContent = `마지막 업데이트 ${formatted}`;
}

function getKstDateKey(date) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Seoul",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const y = parts.find((p) => p.type === "year")?.value;
  const m = parts.find((p) => p.type === "month")?.value;
  const d = parts.find((p) => p.type === "day")?.value;
  return `${y}-${m}-${d}`;
}

function matchesPeriod(pubDateStr, period) {
  if (period === "all") return true;
  if (!pubDateStr) return false;
  const dt = new Date(pubDateStr);
  if (Number.isNaN(dt.getTime())) return false;

  const now = new Date();
  if (period === "today") {
    return getKstDateKey(dt) === getKstDateKey(now);
  }
  if (period === "3days") {
    const threeDaysMs = 3 * 24 * 60 * 60 * 1000;
    return now.getTime() - dt.getTime() <= threeDaysMs;
  }
  return true;
}

function matchesSearch(item, rawQuery, includeMemo = false) {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return true;
  const keywords = q.split(/\s+/).filter(Boolean);
  const haystack = [
    item.title || "",
    item.source || "",
    item.category || "",
    includeMemo ? item.memo || "" : "",
  ]
    .join(" ")
    .toLowerCase();
  return keywords.every((kw) => haystack.includes(kw));
}

function formatRelativeTime(isoStr) {
  if (!isoStr) return "";
  const dt = new Date(isoStr);
  if (Number.isNaN(dt.getTime())) return "";

  const diffMs = Date.now() - dt.getTime();
  const diffMin = Math.floor(diffMs / 60000);
  if (diffMin < 1) return "방금 전";
  if (diffMin < 60) return `${diffMin}분 전`;

  const diffHours = Math.floor(diffMin / 60);
  if (diffHours < 24) return `${diffHours}시간 전`;

  const diffDays = Math.floor(diffHours / 24);
  if (diffDays === 1) return "어제";
  if (diffDays < 14) return `${diffDays}일 전`;

  return new Intl.DateTimeFormat("ko-KR", {
    timeZone: "Asia/Seoul",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(dt);
}

function formatShortDate(isoStr) {
  if (!isoStr) return "";
  const dt = new Date(isoStr);
  if (Number.isNaN(dt.getTime())) return "";
  return new Intl.DateTimeFormat("ko-KR", {
    timeZone: "Asia/Seoul",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(dt);
}

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function renderSyncStatus() {
  const { mode, message } = state.syncStatus;
  els.syncPill.className = `sync-pill is-${mode}`;
  if (mode === "firebase") {
    els.syncPillText.textContent = "실시간 동기화";
  } else if (mode === "connecting") {
    els.syncPillText.textContent = "동기화 연결 중";
  } else if (mode === "fallback") {
    els.syncPillText.textContent = "로컬 모드 (폴백)";
  } else {
    els.syncPillText.textContent = "로컬 저장 모드";
  }
  els.syncPill.title = message;
}

function renderCategoryTabs() {
  const periodArticles = state.articles.filter((a) =>
    matchesPeriod(a.pubDate, state.activePeriod)
  );

  const counts = {
    전체: periodArticles.length,
    "법령·제도": 0,
    "관리·회계": 0,
    "시설·안전·노무": 0,
    "분쟁·판례": 0,
    스크랩: state.bookmarks.length,
  };

  for (const art of periodArticles) {
    if (Object.prototype.hasOwnProperty.call(counts, art.category)) {
      counts[art.category] += 1;
    }
  }

  els.categoryTabs.innerHTML = CATEGORIES.map((cat) => {
    const isActive = state.activeCategory === cat.key;
    const count = counts[cat.key] ?? 0;
    const extraClass = cat.isScrap ? " cat-tab-scrap" : "";
    return `
      <button
        type="button"
        role="tab"
        id="tab-${cat.key}"
        class="cat-tab${extraClass}${isActive ? " is-active" : ""}"
        data-category="${escapeHtml(cat.key)}"
        aria-selected="${isActive}"
      >
        <span>${escapeHtml(cat.label)}</span>
        <span class="tab-count">${count}</span>
      </button>
    `;
  }).join("");
}

function renderSkeleton() {
  els.newsList.innerHTML = Array.from({ length: 5 })
    .map(
      () => `
      <div class="skeleton-card" aria-hidden="true">
        <div class="skeleton-line w-35"></div>
        <div class="skeleton-line w-90"></div>
        <div class="skeleton-line w-65"></div>
      </div>
    `
    )
    .join("");
}

function renderFeed() {
  if (state.loading) {
    renderSkeleton();
    return;
  }

  const activeEl = document.activeElement;
  let focusedMemoId = null;
  let selectionStart = null;
  let selectionEnd = null;
  if (activeEl && activeEl.classList.contains("memo-input")) {
    focusedMemoId = activeEl.dataset.articleId || null;
    selectionStart = activeEl.selectionStart;
    selectionEnd = activeEl.selectionEnd;
  }

  const isScrapTab = state.activeCategory === "스크랩";
  els.scrapNotice.hidden = !isScrapTab;

  let items = [];
  if (isScrapTab) {
    items = state.bookmarks.filter((bm) =>
      matchesSearch(bm, state.searchQuery, true)
    );
  } else {
    items = state.articles.filter((art) => {
      if (state.activeCategory !== "전체" && art.category !== state.activeCategory) {
        return false;
      }
      if (!matchesPeriod(art.pubDate, state.activePeriod)) {
        return false;
      }
      if (!matchesSearch(art, state.searchQuery, false)) {
        return false;
      }
      if (state.unreadOnly && state.readIds.has(art.id)) {
        return false;
      }
      return true;
    });
  }

  renderFeedSummaryBar(isScrapTab, items.length);

  if (!isScrapTab && state.loadError && state.articles.length === 0) {
    els.newsList.innerHTML = `
      <div class="state-box">
        <p class="state-title">뉴스를 불러올 수 없습니다</p>
        <p class="state-desc">${escapeHtml(state.loadError)}</p>
        <button type="button" class="state-action-btn" id="retry-load-btn">다시 불러오기</button>
      </div>
    `;
    document
      .getElementById("retry-load-btn")
      ?.addEventListener("click", loadNewsData);
    return;
  }

  if (items.length === 0) {
    renderEmptyState(isScrapTab);
    return;
  }

  els.newsList.innerHTML = items
    .map((item) => renderArticleCard(item, isScrapTab))
    .join("");

  bindCardEvents(isScrapTab);

  if (focusedMemoId) {
    const input = els.newsList.querySelector(
      `.memo-input[data-article-id="${CSS.escape(focusedMemoId)}"]`
    );
    if (input) {
      input.focus();
      if (selectionStart !== null && selectionEnd !== null) {
        try {
          input.setSelectionRange(selectionStart, selectionEnd);
        } catch {}
      }
    }
  }
}

function renderFeedSummaryBar(isScrapTab, count) {
  if (isScrapTab) {
    els.feedSummaryText.innerHTML = `영구 보관 스크랩 <strong>${count}건</strong>`;
    els.feedActions.innerHTML = `
      <button
        type="button"
        id="backup-json-btn"
        class="btn-backup"
        ${state.bookmarks.length === 0 ? "disabled" : ""}
      >
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/>
          <polyline points="7 10 12 15 17 10"/>
          <line x1="12" y1="15" x2="12" y2="3"/>
        </svg>
        <span>스크랩 JSON 백업 다운로드</span>
      </button>
    `;
    document
      .getElementById("backup-json-btn")
      ?.addEventListener("click", downloadBookmarksBackup);
  } else {
    const periodLabels = {
      today: "오늘",
      "3days": "최근 3일",
      all: "최근 14일",
    };
    const periodLabel = periodLabels[state.activePeriod] || "전체";
    const querySuffix = state.searchQuery.trim()
      ? ` · 검색 "${escapeHtml(state.searchQuery.trim())}"`
      : "";
    els.feedSummaryText.innerHTML = `${escapeHtml(state.activeCategory)} · ${periodLabel}${querySuffix} <strong>${count}건</strong>`;

    els.feedActions.innerHTML = `
      <button
        type="button"
        id="unread-toggle-btn"
        class="unread-toggle${state.unreadOnly ? " is-active" : ""}"
        aria-pressed="${state.unreadOnly}"
      >
        <span>안 읽은 기사만</span>
      </button>
    `;
    document
      .getElementById("unread-toggle-btn")
      ?.addEventListener("click", () => {
        state.unreadOnly = !state.unreadOnly;
        renderFeed();
      });
  }
}

function renderEmptyState(isScrapTab) {
  if (isScrapTab) {
    const hasSearch = state.searchQuery.trim().length > 0;
    els.newsList.innerHTML = `
      <div class="state-box">
        <p class="state-title">${
          hasSearch
            ? "검색어와 일치하는 스크랩 기사가 없습니다"
            : "아직 스크랩한 기사가 없습니다"
        }</p>
        <p class="state-desc">${
          hasSearch
            ? "다른 키워드로 검색하거나 검색어를 지워 보세요."
            : "중요한 법령·판례 기사의 별표(☆)를 누르면 14일이 지나도 이곳에 영구 보관되며 한 줄 실무 메모를 남길 수 있습니다."
        }</p>
      </div>
    `;
    return;
  }

  const canResetFilter =
    state.activePeriod !== "all" ||
    state.searchQuery.trim().length > 0 ||
    state.unreadOnly;

  els.newsList.innerHTML = `
    <div class="state-box">
      <p class="state-title">조건에 맞는 기사가 없습니다</p>
      <p class="state-desc">기간 필터를 '전체'로 넓히거나 다른 카테고리를 확인해 보세요.</p>
      ${
        canResetFilter
          ? `<button type="button" class="state-action-btn" id="reset-filters-btn">필터 초기화</button>`
          : ""
      }
    </div>
  `;

  document
    .getElementById("reset-filters-btn")
    ?.addEventListener("click", () => {
      state.activePeriod = "all";
      state.searchQuery = "";
      state.unreadOnly = false;
      els.searchInput.value = "";
      els.searchClearBtn.hidden = true;
      els.periodGroup.querySelectorAll(".period-btn").forEach((b) => {
        const active = b.dataset.period === "all";
        b.classList.toggle("is-active", active);
        b.setAttribute("aria-pressed", String(active));
      });
      renderCategoryTabs();
      renderFeed();
    });
}

function renderArticleCard(item, isScrapTab) {
  const isRead = state.readIds.has(item.id);
  const isSaved = storage.isBookmarked(item.id);
  const relTime = formatRelativeTime(item.pubDate);
  const shortDate = formatShortDate(item.pubDate);
  const isArchivedOnly = isScrapTab && !state.articleIdSet.has(item.id);

  const storedMemo = item.memo || "";
  const draftMemo = state.memoDrafts.has(item.id)
    ? state.memoDrafts.get(item.id)
    : storedMemo;
  const isDirty = draftMemo !== storedMemo;

  const starSvg = isSaved
    ? `<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 2.5l2.93 5.94 6.56.95-4.74 4.62 1.12 6.53L12 17.45l-5.87 3.09 1.12-6.53-4.74-4.62 6.56-.95L12 2.5z"/></svg>`
    : `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true"><path d="M12 2.5l2.93 5.94 6.56.95-4.74 4.62 1.12 6.53L12 17.45l-5.87 3.09 1.12-6.53-4.74-4.62 6.56-.95L12 2.5z"/></svg>`;

  const memoHtml = isScrapTab
    ? `
      <div class="memo-section">
        <div class="memo-label">
          <span>한 줄 실무 메모</span>
          ${
            item.savedAt
              ? `<span class="memo-saved-at">스크랩 ${escapeHtml(
                  formatShortDate(item.savedAt)
                )}</span>`
              : ""
          }
        </div>
        <form class="memo-form" data-article-id="${escapeHtml(item.id)}">
          <input
            type="text"
            class="memo-input"
            data-article-id="${escapeHtml(item.id)}"
            value="${escapeHtml(draftMemo)}"
            maxlength="120"
            placeholder="예: 입대의 보고 참고, 장기수선계획 검토"
            aria-label="한 줄 실무 메모 입력"
          />
          <button
            type="submit"
            class="memo-save-btn${isDirty ? " is-dirty" : ""}"
            data-article-id="${escapeHtml(item.id)}"
          >저장</button>
        </form>
      </div>
    `
    : "";

  return `
    <article class="news-card${isRead ? " is-read" : ""}" data-article-id="${escapeHtml(
      item.id
    )}">
      <div class="card-main">
        <div class="card-body">
          <div class="card-meta">
            <span class="cat-badge" data-cat="${escapeHtml(
              item.category
            )}">${escapeHtml(item.category)}</span>
            <span class="card-source">${escapeHtml(item.source)}</span>
            ${
              relTime
                ? `<span class="card-time">${escapeHtml(relTime)}</span>`
                : ""
            }
            ${
              shortDate
                ? `<span class="card-date-exact">${escapeHtml(shortDate)}</span>`
                : ""
            }
            ${
              isArchivedOnly
                ? `<span class="archived-badge" title="14일이 지난 기사도 스크랩 탭에서 영구 보관됩니다">영구 보관</span>`
                : ""
            }
            ${
              isRead
                ? `<button type="button" class="read-badge" data-unread-id="${escapeHtml(
                    item.id
                  )}" title="클릭하면 읽음 표시를 해제합니다">읽음</button>`
                : ""
            }
          </div>
          <a
            href="${escapeHtml(item.link)}"
            target="_blank"
            rel="noopener noreferrer"
            class="card-title-link"
            data-read-id="${escapeHtml(item.id)}"
          >
            <h2 class="card-title">${escapeHtml(
              item.title
            )}<svg class="external-hint" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg></h2>
          </a>
        </div>
        <button
          type="button"
          class="star-btn${isSaved ? " is-saved" : ""}"
          data-bookmark-id="${escapeHtml(item.id)}"
          aria-label="${isSaved ? "스크랩 해제" : "기사 스크랩"}"
          aria-pressed="${isSaved}"
          title="${isSaved ? "스크랩 해제" : "스크랩에 영구 보관"}"
        >
          ${starSvg}
        </button>
      </div>
      ${memoHtml}
    </article>
  `;
}

function bindCardEvents(isScrapTab) {
  els.newsList.querySelectorAll(".card-title-link").forEach((linkEl) => {
    linkEl.addEventListener("click", () => {
      const id = linkEl.dataset.readId;
      if (id) {
        storage.markAsRead(id);
      }
    });
  });

  els.newsList.querySelectorAll(".read-badge").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const id = btn.dataset.unreadId;
      if (id) {
        storage.markAsUnread(id);
        showToast("읽음 표시를 해제했습니다.");
      }
    });
  });

  els.newsList.querySelectorAll(".star-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.dataset.bookmarkId;
      if (!id) return;

      if (storage.isBookmarked(id)) {
        state.memoDrafts.delete(id);
        await storage.removeBookmark(id);
        showToast("스크랩에서 삭제했습니다.");
      } else {
        const target =
          state.articles.find((a) => a.id === id) ||
          state.bookmarks.find((b) => b.id === id);
        if (target) {
          await storage.saveBookmark(target);
          showToast("스크랩에 영구 보관했습니다.");
        }
      }
    });
  });

  if (isScrapTab) {
    els.newsList.querySelectorAll(".memo-input").forEach((input) => {
      input.addEventListener("input", () => {
        const id = input.dataset.articleId;
        if (!id) return;
        state.memoDrafts.set(id, input.value);
        const stored =
          state.bookmarks.find((b) => b.id === id)?.memo || "";
        const saveBtn = input
          .closest(".memo-form")
          ?.querySelector(".memo-save-btn");
        if (saveBtn) {
          saveBtn.classList.toggle("is-dirty", input.value !== stored);
          saveBtn.textContent = "저장";
          saveBtn.classList.remove("is-saved-flash");
        }
      });
    });

    els.newsList.querySelectorAll(".memo-form").forEach((form) => {
      form.addEventListener("submit", async (e) => {
        e.preventDefault();
        const id = form.dataset.articleId;
        const input = form.querySelector(".memo-input");
        const saveBtn = form.querySelector(".memo-save-btn");
        if (!id || !input) return;

        const value = input.value.trim();
        state.memoDrafts.delete(id);
        await storage.updateBookmarkMemo(id, value);

        if (saveBtn) {
          saveBtn.classList.remove("is-dirty");
          saveBtn.classList.add("is-saved-flash");
          saveBtn.textContent = "저장됨 ✓";
          setTimeout(() => {
            saveBtn.classList.remove("is-saved-flash");
            saveBtn.textContent = "저장";
          }, 1500);
        }
        showToast("한 줄 실무 메모를 저장했습니다.");
      });
    });
  }
}

function downloadBookmarksBackup() {
  const bookmarks = storage.getBookmarksList();
  if (bookmarks.length === 0) {
    showToast("백업할 스크랩 기사가 없습니다.");
    return;
  }

  const now = new Date();
  const dateStamp = getKstDateKey(now).replace(/-/g, "");
  const payload = {
    app: "공동주택 관리 브리핑",
    exportedAt: now.toISOString(),
    totalBookmarks: bookmarks.length,
    bookmarks: bookmarks.map((b) => ({
      id: b.id,
      category: b.category,
      title: b.title,
      source: b.source,
      link: b.link,
      pubDate: b.pubDate,
      savedAt: b.savedAt,
      memo: b.memo || "",
    })),
  };

  const blob = new Blob([JSON.stringify(payload, null, 2)], {
    type: "application/json;charset=utf-8",
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `apt-news-bookmarks-${dateStamp}.json`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);

  showToast(`스크랩 ${bookmarks.length}건을 JSON 파일로 저장했습니다.`);
}

function openSyncModal() {
  const { mode, message } = state.syncStatus;
  let detailHtml = "";

  if (mode === "firebase") {
    detailHtml = `
      <p><strong>현재 상태:</strong> Firebase Firestore 실시간 동기화 연결됨</p>
      <p>PC와 스마트폰에서 스크랩한 기사, 한 줄 실무 메모, 읽음 표시가 즉시 서로 동기화됩니다.</p>
      <p>스크랩 기사는 <code>bookmarks</code> 컬렉션에, 읽음 이력은 <code>meta/read_history</code> 문서에 저장됩니다.</p>
    `;
  } else if (mode === "fallback") {
    detailHtml = `
      <p><strong>현재 상태:</strong> ${escapeHtml(message)}</p>
      <p>네트워크 연결이 불안정하거나 Firestore 보안 규칙·설정에 오류가 있어 현재 브라우저 저장소(<code>localStorage</code>)로 안전하게 동작 중입니다.</p>
      <p>Firebase 콘솔의 Firestore 규칙과 <code>js/firebase-config.js</code> 설정값을 확인해 주세요.</p>
    `;
  } else {
    detailHtml = `
      <p><strong>현재 상태:</strong> 로컬 저장 모드 (Firebase 미설정)</p>
      <p>현재 기기의 브라우저 저장소(<code>localStorage</code>)에 스크랩·메모·읽음 표시가 안전하게 저장됩니다.</p>
      <p>PC와 스마트폰 간 실시간 동기화를 사용하려면 <code>js/firebase-config.js</code> 파일에 본인 Firebase 프로젝트의 <code>firebaseConfig</code> 값을 입력해 주세요.</p>
    `;
  }

  els.syncModalBody.innerHTML = detailHtml;
  els.syncModal.hidden = false;
}

function closeSyncModal() {
  els.syncModal.hidden = true;
}

function showToast(message) {
  els.toast.textContent = message;
  els.toast.classList.add("is-visible");
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    els.toast.classList.remove("is-visible");
  }, 2400);
}

bootstrap();
