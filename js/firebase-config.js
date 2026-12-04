/**
 * Firebase 실시간 동기화 설정 (PC ↔ 스마트폰)
 * - Firebase 콘솔에서 발급받은 firebaseConfig 값을 아래 따옴표 안에 붙여넣으세요.
 * - 아직 설정하지 않으셨어도 자동으로 localStorage 모드로 안전하게 동작합니다.
 */

export const firebaseConfig = {
  apiKey: "YOUR_API_KEY",
  authDomain: "YOUR_PROJECT_ID.firebaseapp.com",
  projectId: "YOUR_PROJECT_ID",
  storageBucket: "YOUR_PROJECT_ID.firebasestorage.app",
  messagingSenderId: "YOUR_MESSAGING_SENDER_ID",
  appId: "YOUR_APP_ID",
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
