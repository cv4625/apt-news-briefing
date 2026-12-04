/**
 * Firebase 실시간 동기화 설정 (PC ↔ 스마트폰)
 * - Firebase 콘솔에서 발급받은 firebaseConfig 값을 아래 따옴표 안에 붙여넣으세요.
 * - 아직 설정하지 않으셨어도 자동으로 localStorage 모드로 안전하게 동작합니다.
 */

export const firebaseConfig = {
  apiKey: "AIzaSyCc1x_p_uqAOri5GwkL4QMeEO7q6wxx3hI",
  authDomain: "apt-news-briefing.firebaseapp.com",
  projectId: "apt-news-briefing",
  storageBucket: "apt-news-briefing.firebasestorage.app",
  messagingSenderId: "679161112230",
  appId: "1:679161112230:web:2dbb64a3a30be987bdb667",
};

export const FIRESTORE_PATHS = {
  bookmarksCollection: "bookmarks",
  metaCollection: "meta",
  readHistoryDoc: "read_history",
};

export function isFirebaseConfigured() {
  if (!firebaseConfig || !firebaseConfig.apiKey || !firebaseConfig.projectId) {
    return false;
  }
  const hasPlaceholder =
    firebaseConfig.apiKey.includes("YOUR_") ||
    firebaseConfig.projectId.includes("YOUR_");
  return !hasPlaceholder;
}
