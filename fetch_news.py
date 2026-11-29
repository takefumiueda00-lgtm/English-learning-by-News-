#!/usr/bin/env python3
"""Daily English news digest.

RSS取得 -> 重複除外 -> Geminiで選定 -> 英日要約・語彙・会話の導入文を生成 -> JSON保存

標準ライブラリのみで動作します(pip install 不要)。
  python3 fetch_news.py          # 本番(GEMINI_API_KEY が必要。Google AI Studio の無料枠で動きます)
  python3 fetch_news.py --mock   # ネットワークもAPIも使わない動作確認
"""
import argparse
import html
import json
import os
import re
import sys
import time
import urllib.error
import urllib.request
import xml.etree.ElementTree as ET
from datetime import date, datetime

# ---------------------------------------------------------------- 設定
# 無料枠のあるFlash系モデル。先頭から順に試し、使えなければ次へ(同じGoogle内での切り替え)。
# 環境変数 GEMINI_MODELS にカンマ区切りで指定すれば差し替えできます。
MODELS = [m.strip() for m in os.environ.get("GEMINI_MODELS", "gemini-3.8-flash,gemini-3.6-flash,gemini-3.5-flash-lite").split(",") if m.strip()]
MODEL = MODELS[0]
PICKS_PER_CATEGORY = 2          # 1カテゴリあたりの採用数(3カテゴリで計6本)
CANDIDATES_PER_FEED = 10        # 1フィードから見る最大件数

# カテゴリ -> [(媒体名, RSS URL)]。URLは差し替え自由。取得失敗の媒体は警告を出して飛ばします。
FEEDS = {
    "business": [
        ("BBC Business", "https://feeds.bbci.co.uk/news/business/rss.xml"),
        ("NPR Business", "https://feeds.npr.org/1006/rss.xml"),
        ("Guardian Business", "https://www.theguardian.com/uk/business/rss"),
    ],
    "lifestyle": [
        ("Guardian Life & Style", "https://www.theguardian.com/lifeandstyle/rss"),
        ("NPR Arts & Life", "https://feeds.npr.org/1008/rss.xml"),
    ],
    "culture": [
        ("Guardian Culture", "https://www.theguardian.com/culture/rss"),
        ("BBC Entertainment & Arts", "https://feeds.bbci.co.uk/news/entertainment_and_arts/rss.xml"),
    ],
}

UA = "Mozilla/5.0 (english-news-digest/0.1)"


# ---------------------------------------------------------------- RSS
def http_get(url, timeout=15):
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read()


def clean(text):
    text = re.sub(r"<[^>]+>", " ", text or "")
    return re.sub(r"\s+", " ", html.unescape(text)).strip()


def parse_feed(xml_bytes, source):
    """RSS 2.0 と Atom の両方に対応。本文は保存せず、見出しと概要のみ扱う。"""
    root = ET.fromstring(xml_bytes)
    items = []
    for it in root.iter("item"):
        items.append({
            "title": clean(it.findtext("title")),
            "link": (it.findtext("link") or "").strip(),
            "summary": clean(it.findtext("description")),
            "published": (it.findtext("pubDate") or "").strip(),
            "source": source,
        })
    if not items:
        ns = "{http://www.w3.org/2005/Atom}"
        for e in root.iter(ns + "entry"):
            link_el = e.find(ns + "link")
            items.append({
                "title": clean(e.findtext(ns + "title")),
                "link": link_el.get("href", "") if link_el is not None else "",
                "summary": clean(e.findtext(ns + "summary")),
                "published": (e.findtext(ns + "updated") or "").strip(),
                "source": source,
            })
    return items


def fetch_body(url, mock=False, limit=4000):
    """記事ページから本文の段落を取り出す(要約の材料にするだけで、保存・再配布はしない)。
    取れなかった場合は空文字を返し、呼び出し側でRSSの概要にフォールバックする。"""
    if mock:
        return ""
    try:
        page = http_get(url, timeout=20).decode("utf-8", errors="ignore")
    except Exception as e:
        print(f"[warn] 本文取得失敗 {url}: {e}", file=sys.stderr)
        return ""
    page = re.sub(r"(?is)<(script|style|noscript|aside|figure|nav|footer).*?</\1>", " ", page)
    paras = [clean(p) for p in re.findall(r"(?is)<p[^>]*>(.*?)</p>", page)]
    paras = [p for p in paras if len(p) >= 50]
    return " ".join(paras)[:limit]


def collect(category, seen, mock):
    """カテゴリ内の候補記事を集める。同一タイトル・既出リンクは除外。"""
    items, seen_titles = [], set()
    for source, url in FEEDS[category]:
        try:
            raw = mock_feed(category, source) if mock else http_get(url)
            parsed = parse_feed(raw, source)
        except Exception as e:  # 1媒体の失敗で全体を止めない
            print(f"[warn] {source}: {e}", file=sys.stderr)
            continue
        for it in parsed[:CANDIDATES_PER_FEED]:
            key = re.sub(r"[^a-z0-9]", "", it["title"].lower())
            if not it["title"] or not it["link"] or key in seen_titles:
                continue
            if it["link"] in seen:
                continue
            seen_titles.add(key)
            items.append(it)
    return items


# ---------------------------------------------------------------- Gemini
GEMINI_URL = "https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
_used_model = [None]
_dead = set()                  # この実行で使えなかったモデル(以後は飛ばす)
START = time.time()
DEADLINE_SEC = 11 * 60         # 全体の持ち時間。超えたら諦めて、取れた分だけ保存する


class GeminiError(Exception):
    pass


def _gemini_once(model, key, system, user, max_tokens):
    body = json.dumps({
        "systemInstruction": {"parts": [{"text": system}]},
        "contents": [{"role": "user", "parts": [{"text": user}]}],
        "generationConfig": {
            "maxOutputTokens": max_tokens,
            "temperature": 0.4,
            "responseMimeType": "application/json",
        },
    }).encode()
    req = urllib.request.Request(
        GEMINI_URL.format(model=model),
        data=body,
        headers={"content-type": "application/json", "x-goog-api-key": key},
    )
    with urllib.request.urlopen(req, timeout=75) as r:
        data = json.load(r)
    cands = data.get("candidates") or []
    if not cands:
        raise RuntimeError("回答が空でした: " + json.dumps(data.get("promptFeedback", data), ensure_ascii=False)[:300])
    parts = (cands[0].get("content") or {}).get("parts") or []
    text = "".join(p.get("text", "") for p in parts if not p.get("thought"))
    if not text.strip():
        raise RuntimeError("回答が空でした(finishReason=%s)" % cands[0].get("finishReason"))
    return text


def call_gemini(kind, system, user, max_tokens=3000):
    key = os.environ.get("GEMINI_API_KEY")
    if not key:
        sys.exit("GEMINI_API_KEY が未設定です(動作確認だけなら --mock)")
    last = None
    for model in MODELS:
        if model in _dead:
            continue
        for attempt in range(2):
            if time.time() - START > DEADLINE_SEC:
                raise GeminiError("持ち時間を超えました: " + str(last))
            try:
                text = _gemini_once(model, key, system, user, max_tokens)
                _used_model[0] = model
                time.sleep(5)          # 無料枠の「1分あたりの回数」に当たらないよう間隔をあける
                return text
            except urllib.error.HTTPError as e:
                detail = e.read().decode("utf-8", errors="ignore")[:200].replace("\n", " ")
                last = f"{model}: HTTP {e.code} {detail}"
                print(f"[warn] {last}", file=sys.stderr)
                if e.code in (429, 500, 503) and attempt == 0:
                    time.sleep(15)
                    continue
            except Exception as e:
                last = f"{model}: {e}"
                print(f"[warn] {last}", file=sys.stderr)
                if attempt == 0:
                    time.sleep(10)
                    continue
            _dead.add(model)           # 2回続けて失敗したモデルは、この実行では使わない
            print(f"[warn] {model} は今回は使わず、次のモデルに切り替えます", file=sys.stderr)
            break
    raise GeminiError("Geminiの呼び出しに失敗しました: " + str(last))


def extract_json(text):
    start, end = text.find("{"), text.rfind("}")
    if start < 0 or end < 0:
        raise ValueError("JSONが見つかりません: " + text[:200])
    return json.loads(text[start:end + 1])


SELECT_SYSTEM = (
    "You are an editor curating a daily English news digest for a Japanese finance "
    "professional who wants to stay informed and improve business English. Reply with JSON only."
)

SUMMARY_SYSTEM = (
    "You write study-friendly digests of English news for a Japanese business professional "
    "(upper-intermediate English). Use ONLY the title and text given; never invent facts, "
    "numbers or quotes. If the text is thin, keep the summary short rather than guessing. Reply with JSON only."
)


def select(category, items, n, llm):
    listing = "\n".join(f"{i}. {it['title']} - {it['summary'][:200]}" for i, it in enumerate(items))
    prompt = (
        f"Category: {category}\n"
        f"Pick the {n} most important or interesting stories. Do not pick two stories about the same event. "
        f"Prefer stories with enough substance to discuss.\n\n{listing}\n\n"
        'Return JSON: {"picks": [indices]}'
    )
    data = extract_json(llm("select", SELECT_SYSTEM, prompt))
    picks = [i for i in data.get("picks", []) if isinstance(i, int) and 0 <= i < len(items)]
    picks = list(dict.fromkeys(picks))[:n]
    return picks or list(range(min(n, len(items))))


def _find_sentence(word, sentences):
    pat = re.compile(r"(?<![A-Za-z])" + re.escape(word.lower()) + r"[a-z]*", re.I)
    for sent in sentences:
        if pat.search(sent):
            return sent
    return None


def align_vocab(article):
    """語彙は、必ず英語要約の中に出てくる語だけにする。例文は、その語を含む要約の文にそろえる。"""
    sentences = [x for x in article.get("en_summary", []) if isinstance(x, str)]
    out, used = [], set()
    for v in article.get("vocab", []):
        w = (v.get("word") or "").strip()
        key = w.lower()
        if not w or key in used:
            continue
        sent = _find_sentence(w, sentences)
        if sent is None:
            print(f"[warn] 要約に出てこない語を外しました: {w}", file=sys.stderr)
            continue
        used.add(key)
        out.append({"word": w, "meaning_ja": v.get("meaning_ja", ""), "example_en": sent})
    article["vocab"] = out
    return article


def summarize(picked, llm):
    blocks = "\n".join(
        f"### {i + 1}\nTitle: {it['title']}\nSource: {it['source']}\n"
        f"Text: {(it.get('body') or it['summary'])[:4000]}\n"
        for i, it in enumerate(picked)
    )
    prompt = (
        f"{blocks}\n"
        "For each article, in the same order, return JSON:\n"
        '{"articles": [{"headline_ja": "日本語の見出し",'
        ' "en_summary": ["sentence 1", "sentence 2", "sentence 3", "sentence 4", "sentence 5", "sentence 6"],'
        ' "ja_summary": "日本語の要約(5〜6文、300字前後)",'
        ' "vocab": [{"word": "...", "meaning_ja": "...", "example_en": "..."}],'
        ' "level": "B1|B2|C1",'
        ' "discussion_starter": "An open English question to start a conversation"}]}\n'
        "en_summary: about 6 short sentences in your own words (B1-B2 level), covering what happened, "
        "the key numbers or facts, who is involved, the reason or background, and what may come next. "
        "Do not copy sentences from the text. If the text is too thin for 6 sentences, write fewer rather than guess.\n"
        "vocab: exactly 5 useful words or short phrases (business or everyday English). EVERY vocab word must "
        "appear in that article's en_summary, as written there or in a simple inflected form. Never pick a word "
        "that is not in the summary. example_en must be the en_summary sentence that contains the word."
    )
    data = extract_json(llm("summarize", SUMMARY_SYSTEM, prompt, max_tokens=6000))
    return [align_vocab(a) for a in data.get("articles", []) if isinstance(a, dict)]


# ---------------------------------------------------------------- モック(オフライン確認用)
def mock_feed(category, source):
    src = html.escape(source)
    rows = "".join(
        f"<item><title>[Mock] {category} story {i} from {src}</title>"
        f"<link>https://example.com/{category}/{re.sub(r'[^A-Za-z0-9]+', '-', source)}/{i}</link>"
        f"<description>&lt;p&gt;Sample snippet {i} about {category}.&lt;/p&gt;</description>"
        f"<pubDate>Sat, 28 Nov 2026 06:00:00 GMT</pubDate></item>"
        for i in range(3)
    )
    return f"<rss><channel>{rows}</channel></rss>".encode()


def mock_llm(kind, system, prompt, max_tokens=0):
    if kind == "select":
        return json.dumps({"picks": [0, 1]})
    n = len(re.findall(r"^### ", prompt, re.M))
    art = {
        "headline_ja": "(モック)見出し",
        "en_summary": [f"Mock sentence {k}." for k in range(1, 7)],
        "ja_summary": "(モック)要約です。" * 5,
        "vocab": [{"word": f"word{k}", "meaning_ja": "意味", "example_en": "Example."} for k in range(5)],
        "level": "B2",
        "discussion_starter": "What do you think about this story?",
    }
    return json.dumps({"articles": [art] * n})


# ---------------------------------------------------------------- main
def today_str():
    try:
        from zoneinfo import ZoneInfo
        return datetime.now(ZoneInfo("Asia/Tokyo")).date().isoformat()
    except Exception:
        return date.today().isoformat()


def load_seen(path):
    try:
        with open(path, encoding="utf-8") as f:
            data = json.load(f)
        return data if isinstance(data, dict) else {}
    except Exception:
        return {}


def save_seen(path, seen, day, keep_days=14):
    """既出リンクの記録。古いものは捨てて、ファイルが大きくならないようにする。"""
    cutoff = date.fromisoformat(day).toordinal() - keep_days
    kept = {k: v for k, v in seen.items() if date.fromisoformat(v).toordinal() >= cutoff}
    with open(path, "w", encoding="utf-8") as f:
        json.dump(kept, f, ensure_ascii=False, indent=0, sort_keys=True)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--mock", action="store_true", help="ネットワークとAPIを使わず動作確認")
    ap.add_argument("--out-dir", default="output")
    ap.add_argument("--seen", default="seen.json", help="既出リンクの記録ファイル")
    ap.add_argument("--latest-only", action="store_true", help="日付別ファイルを作らず latest.json だけ保存")
    ap.add_argument("--per-category", type=int, default=PICKS_PER_CATEGORY)
    args = ap.parse_args()

    llm = mock_llm if args.mock else call_gemini
    os.makedirs(args.out_dir, exist_ok=True)
    seen = load_seen(args.seen)

    day = today_str()
    result = {"date": day, "model": "mock" if args.mock else "gemini", "categories": {}}

    for category in FEEDS:
        items = collect(category, seen, args.mock)
        if not items:
            print(f"[warn] {category}: 候補なし", file=sys.stderr)
            result["categories"][category] = []
            continue
        try:
            picks = select(category, items, args.per_category, llm)
            picked = [items[i] for i in picks]
            for it in picked:
                it["body"] = fetch_body(it["link"], args.mock)
            summaries = summarize(picked, llm)
        except GeminiError as e:       # 1カテゴリが失敗しても、他のカテゴリは続ける
            print(f"[warn] {category}: 作れませんでした ({e})", file=sys.stderr)
            result["categories"][category] = []
            continue
        articles = []
        for it, s in zip(picked, summaries):
            articles.append({
                "title": it["title"], "link": it["link"], "source": it["source"],
                "published": it["published"], **s,
            })
            seen[it["link"]] = day
        result["categories"][category] = articles
        print(f"[ok] {category}: {len(articles)} 本")

    if not args.mock and _used_model[0]:
        result["model"] = _used_model[0]
    total = sum(len(v) for v in result["categories"].values())
    if total == 0:
        sys.exit("記事が1本も作れませんでした。latest.json は更新しません")

    save_seen(args.seen, seen, day)
    names = ("latest.json",) if args.latest_only else (f"{day}.json", "latest.json")
    for name in names:
        with open(os.path.join(args.out_dir, name), "w", encoding="utf-8") as f:
            json.dump(result, f, ensure_ascii=False, indent=2)
    print(f"保存: {args.out_dir}/latest.json({total} 本)")


if __name__ == "__main__":
    main()
