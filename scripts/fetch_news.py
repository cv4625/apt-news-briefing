#!/usr/bin/env python3
"""
공동주택 관리 실무자를 위한 무료 RSS 뉴스 수집·정제 파이프라인
- API 키 불필요 (구글 뉴스 한국어 RSS + 업계 전문지 RSS)
- HTML 제거, 언론사명 분리, 부동산 투자/분양 제외 필터링
- 최근 14일 유지, 링크·제목 유사도 기반 중복 제거
- 저작권 준수를 위해 기사 본문은 저장하지 않고 제목과 원문 링크만 보관
"""

from __future__ import annotations

import difflib
import email.utils
import hashlib
import html
import json
import logging
import re
import ssl
import time
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

try:
    import feedparser  # type: ignore
except ImportError:
    feedparser = None

try:
    import requests  # type: ignore
except ImportError:
    requests = None

# ---------------------------------------------------------------------------
# 기본 설정
# ---------------------------------------------------------------------------
KST = timezone(timedelta(hours=9))
ROOT_DIR = Path(__file__).resolve().parent.parent
OUTPUT_PATH = ROOT_DIR / "data" / "news.json"

REQUEST_TIMEOUT = 15
RETENTION_DAYS = 14
TITLE_SIMILARITY_THRESHOLD = 0.72
TOKEN_JACCARD_THRESHOLD = 0.65

USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) "
    "Chrome/128.0.0.0 Safari/537.36"
)

GOOGLE_NEWS_RSS_TEMPLATE = (
    "https://news.google.com/rss/search?q={query}&hl=ko&gl=KR&ceid=KR:ko"
)

# 1) 구글 뉴스 한국어 RSS 카테고리별 키워드
CATEGORY_KEYWORDS: dict[str, list[str]] = {
    "법령·제도": [
        "공동주택관리법",
        "사업자선정지침",
        "공동주택 과태료",
        "국토부 공동주택",
    ],
    "관리·회계": [
        "아파트 관리비",
        "장기수선충당금",
        "장기수선계획",
        "공동주택 위탁관리",
        "혼합단지 관리",
        "공동주택 회계감사",
    ],
    "시설·안전·노무": [
        "공동주택 소방점검",
        "아파트 기계설비",
        "아파트 경비원",
        "공동주택 하자보수",
        "아파트 승강기",
    ],
    "분쟁·판례": [
        "입주자대표회의",
        "공동주택 관리규약",
        "아파트 관리 판례",
        "공동주택 유권해석",
    ],
}

# 2) 업계 전문지 RSS (직접 RSS + 구글 뉴스 사이트 검색 보조 피드)
#    개별 매체 접속 실패 시에도 예외 처리로 전체 스크립트가 중단되지 않습니다.
TRADE_PRESS_FEEDS: list[dict[str, str]] = [
    {
        "name": "한국아파트신문",
        "url": "https://www.hapt.co.kr/rss/allArticle.xml",
        "type": "direct",
    },
    {
        "name": "아파트관리신문",
        "url": "https://www.aptn.co.kr/rss/allArticle.xml",
        "type": "direct",
    },
    {
        "name": "한국아파트신문",
        "url": GOOGLE_NEWS_RSS_TEMPLATE.format(query=urllib.parse.quote("site:hapt.co.kr")),
        "type": "google_site",
    },
    {
        "name": "아파트관리신문",
        "url": GOOGLE_NEWS_RSS_TEMPLATE.format(query=urllib.parse.quote("site:aptn.co.kr")),
        "type": "google_site",
    },
]

# 제목에 포함 시 자동 제외할 키워드 (부동산 매매·분양·시세 등 관리 실무 외 기사 필터링)
EXCLUDE_KEYWORDS: list[str] = [
    "분양",
    "청약",
    "집값",
    "시세",
    "매매",
    "전세",
    "모델하우스",
    "재건축",
    "재개발",
    "주담대",
    "대출",
    "호가",
    "신고가",
]

# 업계 전문지 기사의 자동 카테고리 분류용 키워드 사전
CLASSIFICATION_RULES: dict[str, list[str]] = {
    "법령·제도": [
        "공동주택관리법", "시행령", "시행규칙", "사업자선정지침", "과태료",
        "국토부", "국토교통부", "개정", "입법", "법안", "조례", "지자체",
        "의무화", "제도", "규제", "정책", "행정처분", "지침", "주택관리사",
    ],
    "분쟁·판례": [
        "판례", "판결", "대법원", "법원", "소송", "기소", "무죄", "유죄",
        "벌금", "배상", "분쟁", "입주자대표회의", "입대의", "관리규약",
        "유권해석", "선거관리", "동대표", "해임", "가처분", "탄원서", "고소",
    ],
    "시설·안전·노무": [
        "소방", "화재", "방화문", "기계설비", "경비원", "미화원", "근로",
        "휴게시간", "최저임금", "노무", "산업안전", "중대재해", "안전관리",
        "하자", "누수", "승강기", "엘리베이터", "전기차", "충전", "추락",
        "보수공사", "방수", "난방", "배관", "CCTV", "주차",
    ],
    "관리·회계": [
        "관리비", "장기수선", "충당금", "위탁관리", "자치관리", "혼합단지",
        "회계", "감사", "잡수입", "예산", "결산", "입찰", "재계약", "관리업체",
        "용역", "체납", "부과", "정산", "관리사무소", "소장",
    ],
}

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(message)s",
    datefmt="%Y-%m-%d %H:%M:%S",
)
logger = logging.getLogger("apt_news_fetcher")


# ---------------------------------------------------------------------------
# 정제 및 파싱 유틸리티
# ---------------------------------------------------------------------------
def strip_html(raw: str | None) -> str:
    """HTML 태그를 제거하고 HTML 엔티티 및 공백을 정리합니다."""
    if not raw:
        return ""
    text = html.unescape(raw)
    # 줄바꿈·문단 태그는 공백으로, 인라인 강조 태그는 빈 문자열로 제거해 조사/문장부호 띄어쓰기 보존
    text = re.sub(r"</?(?:br|p|div|li|tr|h[1-6])\b[^>]*>", " ", text, flags=re.IGNORECASE)
    text = re.sub(r"<[^>]+>", "", text)
    text = re.sub(r"[\r\n\t]+", " ", text)
    text = re.sub(r"\s{2,}", " ", text)
    return text.strip()


def extract_title_and_source(
    raw_title: str,
    raw_source: str = "",
    default_source: str = "",
) -> tuple[str, str]:
    """구글 뉴스 제목 끝의 ' - 언론사명'을 분리하고 깔끔한 제목과 언론사명을 반환합니다."""
    cleaned_title = strip_html(raw_title)
    source = strip_html(raw_source) or default_source

    # 구글 뉴스 RSS 특유의 "기사 제목 - 언론사명" 패턴 분리
    if " - " in cleaned_title:
        head, tail = cleaned_title.rsplit(" - ", 1)
        tail_stripped = tail.strip()
        # 끝부분이 실제 언론사명 형태(길이 1~35자, 문장부호 없음)일 때만 분리
        if head.strip() and 1 <= len(tail_stripped) <= 35 and not re.search(r"[.?!]", tail_stripped):
            cleaned_title = head.strip()
            if not source or source.lower() in {"google news", "구글 뉴스"}:
                source = tail_stripped

    if not source:
        source = "언론사 미상"

    return cleaned_title, source


def is_excluded_title(title: str) -> bool:
    """제외 키워드가 제목에 포함되어 있으면 True를 반환합니다."""
    return any(kw in title for kw in EXCLUDE_KEYWORDS)


def canonicalize_link(url: str) -> str:
    """중복 비교 및 고유 ID 생성을 위해 추적 파라미터(utm_* 등)를 제거합니다."""
    url = url.strip()
    if not url:
        return ""
    try:
        parsed = urllib.parse.urlsplit(url)
        query_pairs = urllib.parse.parse_qsl(parsed.query, keep_blank_values=False)
        filtered_pairs = [
            (k, v)
            for k, v in query_pairs
            if not k.lower().startswith(("utm_", "fbclid", "gclid", "oc"))
        ]
        new_query = urllib.parse.urlencode(filtered_pairs)
        clean_path = parsed.path.rstrip("/") or "/"
        return urllib.parse.urlunsplit(
            (parsed.scheme.lower(), parsed.netloc.lower(), clean_path, new_query, "")
        )
    except Exception:
        return url


def generate_article_id(link: str) -> str:
    """정규화된 링크의 SHA-256 해시 앞 16자리를 고유 ID로 부여합니다."""
    canonical = canonicalize_link(link)
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()[:16]


def normalize_title_for_dedup(title: str) -> str:
    """제목 유사도 비교를 위해 대괄호 말머리, 특수문자, 공백을 정규화합니다."""
    t = title.lower()
    t = re.sub(r"\[[^\]]*\]", " ", t)  # [단독], [기획] 등 말머리 제거
    t = re.sub(r"[^0-9a-z가-힣\s]", " ", t)
    t = re.sub(r"\s+", " ", t).strip()
    return t


def is_similar_title(norm_a: str, norm_b: str) -> bool:
    """두 정규화 제목이 실질적으로 동일한 기사인지 판단합니다."""
    if not norm_a or not norm_b:
        return False
    if norm_a == norm_b:
        return True

    compact_a = norm_a.replace(" ", "")
    compact_b = norm_b.replace(" ", "")
    if compact_a == compact_b:
        return True

    ratio = difflib.SequenceMatcher(None, compact_a, compact_b).ratio()
    if ratio >= TITLE_SIMILARITY_THRESHOLD:
        return True

    tokens_a = {tok for tok in norm_a.split() if len(tok) >= 2}
    tokens_b = {tok for tok in norm_b.split() if len(tok) >= 2}
    if tokens_a and tokens_b:
        jaccard = len(tokens_a & tokens_b) / len(tokens_a | tokens_b)
        if jaccard >= TOKEN_JACCARD_THRESHOLD:
            return True

    return False


def parse_pub_date(raw_date: str | None, parsed_struct: Any = None) -> datetime | None:
    """다양한 RSS 날짜 형식을 KST timezone-aware datetime으로 변환합니다."""
    if parsed_struct is not None:
        try:
            dt = datetime(*parsed_struct[:6], tzinfo=timezone.utc)
            return dt.astimezone(KST)
        except Exception:
            pass

    if not raw_date:
        return None

    date_str = raw_date.strip()

    # 1) RFC 2822 (예: Thu, 04 Dec 2026 02:15:00 GMT)
    try:
        dt = email.utils.parsedate_to_datetime(date_str)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=KST)
        return dt.astimezone(KST)
    except Exception:
        pass

    # 2) ISO 8601 (예: 2026-12-04T07:15:00+09:00)
    try:
        iso_candidate = date_str.replace("Z", "+00:00")
        dt = datetime.fromisoformat(iso_candidate)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=KST)
        return dt.astimezone(KST)
    except Exception:
        pass

    # 3) 국내 신문사 커스텀 포맷 (예: 2026-12-04 09:30:00, 2026.12.04 09:30)
    for fmt in (
        "%Y-%m-%d %H:%M:%S",
        "%Y-%m-%d %H:%M",
        "%Y.%m.%d %H:%M:%S",
        "%Y.%m.%d %H:%M",
        "%Y-%m-%d",
        "%Y.%m.%d",
    ):
        try:
            dt = datetime.strptime(date_str[:19], fmt).replace(tzinfo=KST)
            return dt
        except ValueError:
            continue

    return None


def classify_trade_article(title: str) -> str:
    """업계 전문지 기사를 제목 키워드 가중치에 따라 4개 카테고리로 분류합니다."""
    scores: dict[str, int] = {cat: 0 for cat in CLASSIFICATION_RULES}
    for cat, keywords in CLASSIFICATION_RULES.items():
        for kw in keywords:
            if kw in title:
                scores[cat] += 1

    best_cat, best_score = max(scores.items(), key=lambda kv: kv[1])
    if best_score > 0:
        return best_cat
    return "관리·회계"


# ---------------------------------------------------------------------------
# HTTP 요청 및 RSS 파싱 (feedparser 우선, 미설치 시 표준 라이브러리 폴백)
# ---------------------------------------------------------------------------
def fetch_url_bytes(url: str) -> bytes:
    """주어진 URL에서 바이트 데이터를 안전하게 가져옵니다."""
    headers = {
        "User-Agent": USER_AGENT,
        "Accept": "application/rss+xml, application/xml, text/xml;q=0.9, */*;q=0.8",
        "Accept-Language": "ko-KR,ko;q=0.9,en-US;q=0.8",
    }

    if requests is not None:
        resp = requests.get(url, headers=headers, timeout=REQUEST_TIMEOUT)
        resp.raise_for_status()
        return resp.content

    req = urllib.request.Request(url, headers=headers)
    ctx = ssl.create_default_context()
    with urllib.request.urlopen(req, timeout=REQUEST_TIMEOUT, context=ctx) as resp:
        return resp.read()


def parse_rss_entries(content: bytes) -> list[dict[str, Any]]:
    """RSS/Atom XML 바이트를 항목 리스트로 파싱합니다."""
    if feedparser is not None:
        parsed = feedparser.parse(content)
        entries: list[dict[str, Any]] = []
        for entry in parsed.entries:
            source_title = ""
            if hasattr(entry, "source") and isinstance(entry.source, dict):
                source_title = entry.source.get("title", "")
            entries.append(
                {
                    "title": entry.get("title", ""),
                    "link": entry.get("link", ""),
                    "source": source_title,
                    "published": entry.get("published") or entry.get("updated") or "",
                    "published_parsed": entry.get("published_parsed") or entry.get("updated_parsed"),
                }
            )
        return entries

    # 표준 라이브러리 XML 파서 폴백 (UTF-8 / CP949 자동 감지)
    xml_text = ""
    for enc in ("utf-8-sig", "utf-8", "cp949", "euc-kr"):
        try:
            xml_text = content.decode(enc)
            break
        except UnicodeDecodeError:
            continue
    if not xml_text:
        xml_text = content.decode("utf-8", errors="replace")

    root = ET.fromstring(xml_text)
    entries = []

    # RSS 2.0 <item>
    for item in root.findall(".//item"):
        title = item.findtext("title") or ""
        link = item.findtext("link") or ""
        source_el = item.find("source")
        source_title = source_el.text.strip() if (source_el is not None and source_el.text) else ""
        pub_date = (
            item.findtext("pubDate")
            or item.findtext("{http://purl.org/dc/elements/1.1/}date")
            or ""
        )
        entries.append(
            {
                "title": title,
                "link": link,
                "source": source_title,
                "published": pub_date,
                "published_parsed": None,
            }
        )

    # Atom <entry> 지원
    if not entries:
        atom_ns = "{http://www.w3.org/2005/Atom}"
        for entry in root.findall(f".//{atom_ns}entry"):
            title = entry.findtext(f"{atom_ns}title") or ""
            link_el = entry.find(f"{atom_ns}link")
            link = link_el.attrib.get("href", "") if link_el is not None else ""
            pub_date = (
                entry.findtext(f"{atom_ns}published")
                or entry.findtext(f"{atom_ns}updated")
                or ""
            )
            entries.append(
                {
                    "title": title,
                    "link": link,
                    "source": "",
                    "published": pub_date,
                    "published_parsed": None,
                }
            )

    return entries


# ---------------------------------------------------------------------------
# 메인 수집 파이프라인
# ---------------------------------------------------------------------------
def collect_all_articles(now_kst: datetime) -> list[dict[str, Any]]:
    """구글 뉴스 RSS와 업계 전문지 RSS에서 기사를 수집·필터링·중복제거합니다."""
    cutoff_dt = now_kst - timedelta(days=RETENTION_DAYS)
    future_limit = now_kst + timedelta(days=1)
    fetched_at_iso = now_kst.isoformat(timespec="seconds")

    raw_candidates: list[dict[str, Any]] = []

    # 1) 업계 전문지 RSS 먼저 수집 (전문지 원문 링크 우선 보존)
    for feed in TRADE_PRESS_FEEDS:
        feed_name = feed["name"]
        feed_url = feed["url"]
        feed_type = feed["type"]
        priority = 0 if feed_type == "direct" else 1

        try:
            logger.info("[전문지] 수집 시도: %s (%s)", feed_name, feed_type)
            content = fetch_url_bytes(feed_url)
            entries = parse_rss_entries(content)
            added = 0
            for entry in entries:
                title, source = extract_title_and_source(
                    entry.get("title", ""),
                    entry.get("source", ""),
                    default_source=feed_name,
                )
                link = (entry.get("link") or "").strip()
                if not title or not link:
                    continue
                if is_excluded_title(title):
                    continue

                pub_dt = parse_pub_date(
                    entry.get("published"),
                    entry.get("published_parsed"),
                )
                if pub_dt is None:
                    continue
                if not (cutoff_dt <= pub_dt <= future_limit):
                    continue

                category = classify_trade_article(title)
                raw_candidates.append(
                    {
                        "priority": priority,
                        "id": generate_article_id(link),
                        "category": category,
                        "title": title,
                        # 저작권 준수: 기사 본문은 저장하지 않음
                        "description": "",
                        "link": link,
                        "canonical_link": canonicalize_link(link),
                        "source": source,
                        "pub_dt": pub_dt,
                        "pubDate": pub_dt.isoformat(timespec="seconds"),
                        "fetchedAt": fetched_at_iso,
                    }
                )
                added += 1

            logger.info("[전문지] 수집 완료: %s (%s) → %d건", feed_name, feed_type, added)
        except Exception as exc:
            # 특정 매체 수집 실패 시 로그만 남기고 계속 진행
            logger.warning("[전문지] 수집 실패 (무시하고 진행): %s - %s", feed_name, exc)

        time.sleep(0.3)

    # 2) 구글 뉴스 한국어 RSS 카테고리별 키워드 수집
    for category, keywords in CATEGORY_KEYWORDS.items():
        for kw in keywords:
            query_url = GOOGLE_NEWS_RSS_TEMPLATE.format(query=urllib.parse.quote(kw))
            try:
                logger.info("[구글뉴스] 수집 시도: [%s] %s", category, kw)
                content = fetch_url_bytes(query_url)
                entries = parse_rss_entries(content)
                added = 0
                for entry in entries:
                    title, source = extract_title_and_source(
                        entry.get("title", ""),
                        entry.get("source", ""),
                    )
                    link = (entry.get("link") or "").strip()
                    if not title or not link:
                        continue
                    if is_excluded_title(title):
                        continue

                    pub_dt = parse_pub_date(
                        entry.get("published"),
                        entry.get("published_parsed"),
                    )
                    if pub_dt is None:
                        continue
                    if not (cutoff_dt <= pub_dt <= future_limit):
                        continue

                    raw_candidates.append(
                        {
                            "priority": 2,
                            "id": generate_article_id(link),
                            "category": category,
                            "title": title,
                            # 저작권 준수: 기사 본문은 저장하지 않음
                            "description": "",
                            "link": link,
                            "canonical_link": canonicalize_link(link),
                            "source": source,
                            "pub_dt": pub_dt,
                            "pubDate": pub_dt.isoformat(timespec="seconds"),
                            "fetchedAt": fetched_at_iso,
                        }
                    )
                    added += 1

                logger.info("[구글뉴스] 수집 완료: [%s] %s → %d건", category, kw, added)
            except Exception as exc:
                logger.warning("[구글뉴스] 수집 실패 (무시하고 진행): [%s] %s - %s", category, kw, exc)

            time.sleep(0.3)

    return deduplicate_and_sort(raw_candidates)


def deduplicate_and_sort(candidates: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """링크 및 제목 유사도 기준으로 중복 기사를 제거하고 최신순으로 정렬합니다."""
    # 전문지 원문 우선, 동일 우선순위 내에서는 최신 기사 우선
    candidates.sort(key=lambda x: (x["priority"], -x["pub_dt"].timestamp()))

    seen_links: set[str] = set()
    seen_ids: set[str] = set()
    accepted_norm_titles: list[str] = []
    unique_articles: list[dict[str, Any]] = []

    for item in candidates:
        c_link = item["canonical_link"]
        article_id = item["id"]
        if c_link in seen_links or article_id in seen_ids:
            continue

        norm_title = normalize_title_for_dedup(item["title"])
        if any(is_similar_title(norm_title, prev) for prev in accepted_norm_titles):
            continue

        seen_links.add(c_link)
        seen_ids.add(article_id)
        accepted_norm_titles.append(norm_title)

        unique_articles.append(
            {
                "id": article_id,
                "category": item["category"],
                "title": item["title"],
                "description": item["description"],
                "link": item["link"],
                "source": item["source"],
                "pubDate": item["pubDate"],
                "fetchedAt": item["fetchedAt"],
            }
        )

    # 최종 출력은 발행 시각(pubDate) 최신순 정렬
    unique_articles.sort(key=lambda x: x["pubDate"], reverse=True)
    return unique_articles


def load_existing_recent_articles(now_kst: datetime) -> list[dict[str, Any]]:
    """네트워크 장애로 수집 결과가 0건일 때 기존 14일 이내 기사를 보존합니다."""
    if not OUTPUT_PATH.exists():
        return []
    try:
        data = json.loads(OUTPUT_PATH.read_text(encoding="utf-8"))
        articles = data.get("articles", []) if isinstance(data, dict) else data
        cutoff = now_kst - timedelta(days=RETENTION_DAYS)
        kept = []
        for art in articles:
            pub_dt = parse_pub_date(art.get("pubDate"))
            if pub_dt and pub_dt >= cutoff:
                kept.append(art)
        return kept
    except Exception:
        return []


def save_news_json(articles: list[dict[str, Any]], now_kst: datetime) -> None:
    """수집된 뉴스를 data/news.json에 저장합니다."""
    OUTPUT_PATH.parent.mkdir(parents=True, exist_ok=True)
    payload = {
        "updatedAt": now_kst.isoformat(timespec="seconds"),
        "totalCount": len(articles),
        "articles": articles,
    }
    OUTPUT_PATH.write_text(
        json.dumps(payload, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    logger.info("저장 완료: %s (총 %d건)", OUTPUT_PATH, len(articles))


def main() -> None:
    now_kst = datetime.now(KST)
    logger.info("=== 공동주택 관리 뉴스 수집 시작 (%s) ===", now_kst.strftime("%Y-%m-%d %H:%M:%S KST"))

    articles = collect_all_articles(now_kst)

    if not articles:
        fallback = load_existing_recent_articles(now_kst)
        if fallback:
            logger.warning(
                "신규 수집 기사가 0건입니다. 일시적 네트워크 장애에 대비해 기존 최근 14일 기사(%d건)를 유지합니다.",
                len(fallback),
            )
            articles = fallback

    save_news_json(articles, now_kst)
    logger.info("=== 공동주택 관리 뉴스 수집 종료 ===")


if __name__ == "__main__":
    main()
