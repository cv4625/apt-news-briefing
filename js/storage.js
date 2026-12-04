import {
  firebaseConfig,
  FIRESTORE_PATHS,
  isFirebaseConfigured,
} from "./firebase-config.js";

const FIREBASE_SDK_VERSION = "10.14.1";
const LS_BOOKMARKS_KEY = "apt_briefing_bookmarks_v1";
const LS_READ_IDS_KEY = "apt_briefing_read_ids_v1";
const MAX_READ_HISTORY = 1500;

export class BriefingStorage {
  constructor() {
    this.mode = "local";
    this.statusMessage = "로컬 저장 모드";
    this.db = null;
    this.fs = null;
    this.unsubscribers = [];

    this.bookmarksMap = new Map();
    this.readIds = new Set();

    this.onBookmarksChange = () => {};
    this.onReadIdsChange = () => {};
    this.onStatusChange = () => {};
  }

  async init({ onBookmarksChange, onReadIdsChange, onStatusChange }) {
    this.onBookmarksChange = onBookmarksChange || (() => {});
    this.onReadIdsChange = onReadIdsChange || (() => {});
    this.onStatusChange = onStatusChange || (() => {});

    this._loadFromLocalStorage();
    this._emitBookmarks();
    this._emitReadIds();

    window.addEventListener("storage", (event) => {
      if (event.key === LS_BOOKMARKS_KEY || event.key === LS_READ_IDS_KEY) {
        this._loadFromLocalStorage();
        this._emitBookmarks();
        this._emitReadIds();
      }
    });

    if (!isFirebaseConfigured()) {
      this._setStatus("local", "로컬 저장 모드 (Firebase 미설정)");
      return;
    }

    this._setStatus("connecting", "클라우드 동기화 연결 중...");
    try {
      const [appMod, fsMod] = await Promise.all([
        import(
          `https://www.gstatic.com/firebasejs/${FIREBASE_SDK_VERSION}/firebase-app.js`
        ),
        import(
          `https://www.gstatic.com/firebasejs/${FIREBASE_SDK_VERSION}/firebase-firestore.js`
        ),
      ]);

      const app = appMod.initializeApp(firebaseConfig);
      this.db = fsMod.getFirestore(app);
      this.fs = fsMod;

      this._attachFirestoreListeners();
    } catch (err) {
      console.warn("[Storage] Firebase 초기화 실패 → localStorage 폴백:", err);
      this._fallbackToLocal("오프라인·로컬 모드 (클라우드 연결 실패)");
    }
  }

  _attachFirestoreListeners() {
    const { collection, doc, onSnapshot } = this.fs;
    let bookmarksReady = false;
    let readHistoryReady = false;

    const markConnectedIfReady = () => {
      if (bookmarksReady && readHistoryReady) {
        this._setStatus("firebase", "실시간 동기화 연결됨");
      }
    };

    const bookmarksRef = collection(this.db, FIRESTORE_PATHS.bookmarksCollection);
    const unsubBookmarks = onSnapshot(
      bookmarksRef,
      (snapshot) => {
        const nextMap = new Map();
        snapshot.forEach((docSnap) => {
          const data = docSnap.data();
          if (data && (data.id || docSnap.id)) {
            const id = data.id || docSnap.id;
            nextMap.set(id, {
              id,
              category: data.category || "관리·회계",
              title: data.title || "",
              source: data.source || "",
              link: data.link || "",
              pubDate: data.pubDate || "",
              savedAt: data.savedAt || new Date().toISOString(),
              memo: typeof data.memo === "string" ? data.memo : "",
            });
          }
        });
        this.bookmarksMap = nextMap;
        this._saveBookmarksToLocal();
        this._emitBookmarks();

        bookmarksReady = true;
        markConnectedIfReady();
      },
      (err) => {
        console.warn("[Storage] bookmarks onSnapshot 오류 → 로컬 폴백:", err);
        this._fallbackToLocal("로컬 저장 모드 (Firestore 권한·네트워크 확인 필요)");
      }
    );

    const readDocRef = doc(
      this.db,
      FIRESTORE_PATHS.metaCollection,
      FIRESTORE_PATHS.readHistoryDoc
    );
    const unsubRead = onSnapshot(
      readDocRef,
      (docSnap) => {
        if (docSnap.exists()) {
          const data = docSnap.data();
          const ids = Array.isArray(data.ids) ? data.ids : [];
          this.readIds = new Set(ids);
        } else {
          this.readIds = new Set();
        }
        this._saveReadIdsToLocal();
        this._emitReadIds();

        readHistoryReady = true;
        markConnectedIfReady();
      },
      (err) => {
        console.warn("[Storage] read_history onSnapshot 오류 → 로컬 폴백:", err);
        this._fallbackToLocal("로컬 저장 모드 (Firestore 권한·네트워크 확인 필요)");
      }
    );

    this.unsubscribers.push(unsubBookmarks, unsubRead);
  }

  async saveBookmark(article) {
    const existing = this.bookmarksMap.get(article.id);
    const record = {
      id: article.id,
      category: article.category || "관리·회계",
      title: article.title || "",
      source: article.source || "",
      link: article.link || "",
      pubDate: article.pubDate || "",
      savedAt: existing?.savedAt || new Date().toISOString(),
      memo: existing?.memo || "",
    };

    this.bookmarksMap.set(record.id, record);
    this._saveBookmarksToLocal();
    this._emitBookmarks();

    if (this.mode === "firebase" && this.db && this.fs) {
      try {
        const { doc, setDoc } = this.fs;
        const ref = doc(
          this.db,
          FIRESTORE_PATHS.bookmarksCollection,
          record.id
        );
        await setDoc(ref, record, { merge: true });
      } catch (err) {
        console.warn("[Storage] Firestore 북마크 저장 실패:", err);
        this._fallbackToLocal("로컬 저장 모드 (클라우드 저장 오류)");
      }
    }
    return record;
  }

  async removeBookmark(articleId) {
    this.bookmarksMap.delete(articleId);
    this._saveBookmarksToLocal();
    this._emitBookmarks();

    if (this.mode === "firebase" && this.db && this.fs) {
      try {
        const { doc, deleteDoc } = this.fs;
        const ref = doc(
          this.db,
          FIRESTORE_PATHS.bookmarksCollection,
          articleId
        );
        await deleteDoc(ref);
      } catch (err) {
        console.warn("[Storage] Firestore 북마크 삭제 실패:", err);
        this._fallbackToLocal("로컬 저장 모드 (클라우드 삭제 오류)");
      }
    }
  }

  async updateBookmarkMemo(articleId, memoText) {
    const existing = this.bookmarksMap.get(articleId);
    if (!existing) return;

    const trimmed = (memoText || "").trim();
    const updated = {
      ...existing,
      memo: trimmed,
      memoUpdatedAt: new Date().toISOString(),
    };

    this.bookmarksMap.set(articleId, updated);
    this._saveBookmarksToLocal();
    this._emitBookmarks();

    if (this.mode === "firebase" && this.db && this.fs) {
      try {
        const { doc, setDoc } = this.fs;
        const ref = doc(
          this.db,
          FIRESTORE_PATHS.bookmarksCollection,
          articleId
        );
        await setDoc(
          ref,
          { memo: trimmed, memoUpdatedAt: updated.memoUpdatedAt },
          { merge: true }
        );
      } catch (err) {
        console.warn("[Storage] Firestore 메모 저장 실패:", err);
        this._fallbackToLocal("로컬 저장 모드 (클라우드 메모 저장 오류)");
      }
    }
  }

  async markAsRead(articleId) {
    if (!articleId || this.readIds.has(articleId)) return;

    this.readIds.add(articleId);
    this._trimReadHistory();
    this._saveReadIdsToLocal();
    this._emitReadIds();

    if (this.mode === "firebase" && this.db && this.fs) {
      try {
        const { doc, setDoc, arrayUnion } = this.fs;
        const ref = doc(
          this.db,
          FIRESTORE_PATHS.metaCollection,
          FIRESTORE_PATHS.readHistoryDoc
        );
        await setDoc(
          ref,
          {
            ids: arrayUnion(articleId),
            updatedAt: new Date().toISOString(),
          },
          { merge: true }
        );
      } catch (err) {
        console.warn("[Storage] Firestore 읽음 표시 저장 실패:", err);
        this._fallbackToLocal("로컬 저장 모드 (클라우드 읽음 저장 오류)");
      }
    }
  }

  async markAsUnread(articleId) {
    if (!articleId || !this.readIds.has(articleId)) return;

    this.readIds.delete(articleId);
    this._saveReadIdsToLocal();
    this._emitReadIds();

    if (this.mode === "firebase" && this.db && this.fs) {
      try {
        const { doc, setDoc, arrayRemove } = this.fs;
        const ref = doc(
          this.db,
          FIRESTORE_PATHS.metaCollection,
          FIRESTORE_PATHS.readHistoryDoc
        );
        await setDoc(
          ref,
          {
            ids: arrayRemove(articleId),
            updatedAt: new Date().toISOString(),
          },
          { merge: true }
        );
      } catch (err) {
        console.warn("[Storage] Firestore 읽음 해제 실패:", err);
      }
    }
  }

  getBookmarksList() {
    return Array.from(this.bookmarksMap.values()).sort((a, b) =>
      (b.savedAt || "").localeCompare(a.savedAt || "")
    );
  }

  isBookmarked(articleId) {
    return this.bookmarksMap.has(articleId);
  }

  isRead(articleId) {
    return this.readIds.has(articleId);
  }

  _fallbackToLocal(message) {
    this._cleanupListeners();
    this._setStatus("fallback", message);
  }

  _cleanupListeners() {
    while (this.unsubscribers.length > 0) {
      const unsub = this.unsubscribers.pop();
      try {
        unsub();
      } catch {}
    }
  }

  _setStatus(mode, message) {
    this.mode = mode;
    this.statusMessage = message;
    this.onStatusChange({ mode, message });
  }

  _emitBookmarks() {
    this.onBookmarksChange(this.getBookmarksList());
  }

  _emitReadIds() {
    this.onReadIdsChange(new Set(this.readIds));
  }

  _trimReadHistory() {
    if (this.readIds.size > MAX_READ_HISTORY) {
      const arr = Array.from(this.readIds);
      this.readIds = new Set(arr.slice(arr.length - MAX_READ_HISTORY));
    }
  }

  _loadFromLocalStorage() {
    try {
      const rawBookmarks = localStorage.getItem(LS_BOOKMARKS_KEY);
      if (rawBookmarks) {
        const parsed = JSON.parse(rawBookmarks);
        if (Array.isArray(parsed)) {
          this.bookmarksMap = new Map(
            parsed.filter((item) => item && item.id).map((item) => [item.id, item])
          );
        }
      }
    } catch {
      this.bookmarksMap = new Map();
    }

    try {
      const rawRead = localStorage.getItem(LS_READ_IDS_KEY);
      if (rawRead) {
        const parsed = JSON.parse(rawRead);
        if (Array.isArray(parsed)) {
          this.readIds = new Set(parsed);
        }
      }
    } catch {
      this.readIds = new Set();
    }
  }

  _saveBookmarksToLocal() {
    try {
      localStorage.setItem(
        LS_BOOKMARKS_KEY,
        JSON.stringify(this.getBookmarksList())
      );
    } catch {}
  }

  _saveReadIdsToLocal() {
    try {
      localStorage.setItem(
        LS_READ_IDS_KEY,
        JSON.stringify(Array.from(this.readIds))
      );
    } catch {}
  }
}
