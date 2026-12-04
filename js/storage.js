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
        const { doc, setDoc } =
