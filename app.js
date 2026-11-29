'use strict';
(function () {
  // ------------------------------------------------------------------ config
  const CATS = [['business', 'Business'], ['lifestyle', 'Lifestyle'], ['culture', 'Culture']];
  const CAP = 30;            // 語彙帳の上限
  const NIGHT_HOUR = 20;     // 「当日夜」の出題時刻
  const MORNING_HOUR = 6;    // 「翌日」「3日後」の出題時刻
  const DATA_URLS = ['latest.json', 'output/latest.json'];
  const STEP_LABELS = ['当日夜の復習', '翌日の復習', '3日後の復習'];

  const ICONS = {
    today: [['path', { d: 'M5 4h11a2 2 0 012 2v13H7a2 2 0 01-2-2V4zM18 9h2v8a2 2 0 01-2 2M8 8h7M8 12h7M8 16h4' }]],
    words: [['path', { d: 'M4 19.5A2.5 2.5 0 016.5 17H20' }], ['path', { d: 'M6.5 2H20v20H6.5A2.5 2.5 0 014 19.5v-15A2.5 2.5 0 016.5 2z' }]],
    quiz: [['polygon', { points: '12 2 2 7 12 12 22 7 12 2' }], ['polyline', { points: '2 17 12 22 22 17' }], ['polyline', { points: '2 12 12 17 22 12' }]],
    check: [['path', { d: 'M5 12l5 5 9-10' }]],
    trash: [['path', { d: 'M3 6h18M8 6V4a2 2 0 012-2h4a2 2 0 012 2v2m3 0v14a2 2 0 01-2 2H7a2 2 0 01-2-2V6h14zM10 11v6M14 11v6' }]],
    speaker: [['path', { d: 'M11 5L6 9H2v6h4l5 4V5zM15.5 8.5a5 5 0 010 7M19 5a9 9 0 010 14' }]],
    back: [['path', { d: 'M15 18l-6-6 6-6' }]],
    external: [['path', { d: 'M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 01-1 1H5a1 1 0 01-1-1V7a1 1 0 011-1h5' }]],
    bookmark: [['path', { d: 'M6 3h12v18l-6-4-6 4V3z' }]]
  };

  // ------------------------------------------------------------------ helpers
  const $ = (s, el) => (el || document).querySelector(s);

  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach((k) => {
        const v = attrs[k];
        if (v == null || v === false) return;
        if (k === 'class') el.className = v;
        else if (k === 'text') el.textContent = v;
        else if (k.slice(0, 2) === 'on' && typeof v === 'function') el.addEventListener(k.slice(2), v);
        else el.setAttribute(k, v === true ? '' : String(v));
      });
    }
    const add = (c) => {
      if (c == null || c === false) return;
      if (Array.isArray(c)) c.forEach(add);
      else el.append(c.nodeType ? c : document.createTextNode(String(c)));
    };
    kids.forEach(add);
    return el;
  }

  function icon(name, size, sw) {
    const ns = 'http://www.w3.org/2000/svg';
    const s = document.createElementNS(ns, 'svg');
    const set = { width: size || 24, height: size || 24, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': sw || 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' };
    Object.keys(set).forEach((k) => s.setAttribute(k, set[k]));
    ICONS[name].forEach((p) => {
      const e = document.createElementNS(ns, p[0]);
      Object.keys(p[1]).forEach((k) => e.setAttribute(k, p[1][k]));
      s.appendChild(e);
    });
    return s;
  }

  const store = {
    get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* 保存できない環境では何もしない */ } }
  };

  const safeUrl = (u) => (typeof u === 'string' && /^https?:\/\//i.test(u) ? u : '');
  const str = (v) => (typeof v === 'string' ? v : '');

  // ------------------------------------------------------------------ date logic
  const now = () => new Date();
  const startOfDay = (d) => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; };
  const atHour = (d, hour) => { const x = new Date(d); x.setHours(hour, 0, 0, 0); return x; };
  const dayDiff = (a, b) => Math.round((startOfDay(a) - startOfDay(b)) / 86400000);
  const pad = (n) => (n < 10 ? '0' : '') + n;
  const todayStr = () => { const d = now(); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); };

  // 保存した当日の夜。夜を過ぎていたら、すぐ出題の対象にする
  function firstDue() { const n = now(); const t = atHour(n, NIGHT_HOUR); return (t > n ? t : n).toISOString(); }
  // 翌日(step 1)、3日後(step 2)。起点は保存日(間違えたらその時点に戻る)
  function dueFor(word, step) {
    const d = startOfDay(new Date(word.anchor));
    d.setDate(d.getDate() + (step === 1 ? 1 : 3));
    d.setHours(MORNING_HOUR, 0, 0, 0);
    return (d < now() ? now() : d).toISOString();
  }
  function retryDue() {
    const n = now();
    const t = atHour(n, NIGHT_HOUR);
    const soon = new Date(n.getTime() + 30 * 60000);
    return (t > soon ? t : soon).toISOString();
  }
  const isDue = (w) => new Date(w.due) <= now();
  function dueLabel(iso) {
    const d = new Date(iso);
    const n = now();
    if (d <= n) return '今日';
    const diff = dayDiff(d, n);
    if (diff === 0) return '今夜';
    if (diff === 1) return '明日';
    return diff + '日後';
  }
  const dueClass = (label) => (label === '今日' ? 'now' : (label === '今夜' || label === '明日') ? 'soon' : 'later');

  // ------------------------------------------------------------------ state
  let words = store.get('en.words', []);
  if (!Array.isArray(words)) words = [];
  let articlesByDate = store.get('en.articles', {});
  if (!articlesByDate || typeof articlesByDate !== 'object') articlesByDate = {};
  let prefs = Object.assign({ lang: 'both', cat: 'all' }, store.get('en.prefs', {}));
  let data = null;           // 表示中の1日分
  let status = 'loading';    // loading | ok | offline | none
  let lastLoad = 0;
  let selectedId = null;
  let quiz = null;

  const persistWords = () => store.set('en.words', words);
  const persistPrefs = () => store.set('en.prefs', prefs);

  // ------------------------------------------------------------------ data
  function clean(d) {
    if (!d || typeof d !== 'object' || !d.categories || typeof d.categories !== 'object') return null;
    const out = { date: str(d.date), model: str(d.model), categories: {} };
    CATS.forEach((c) => {
      const arr = Array.isArray(d.categories[c[0]]) ? d.categories[c[0]] : [];
      out.categories[c[0]] = arr.map((a) => ({
        title: str(a.title), link: safeUrl(a.link), source: str(a.source), published: str(a.published),
        headline_ja: str(a.headline_ja), ja_summary: str(a.ja_summary), level: str(a.level), discussion_starter: str(a.discussion_starter),
        en_summary: (Array.isArray(a.en_summary) ? a.en_summary : []).map(str).filter(Boolean),
        vocab: (Array.isArray(a.vocab) ? a.vocab : []).map((v) => ({ word: str(v && v.word), meaning_ja: str(v && v.meaning_ja), example_en: str(v && v.example_en) })).filter((v) => v.word)
      })).filter((a) => a.title);
    });
    return out;
  }

  async function loadData() {
    let fresh = null;
    for (let i = 0; i < DATA_URLS.length && !fresh; i++) {
      try {
        const r = await fetch(DATA_URLS[i] + '?t=' + Date.now(), { cache: 'no-store' });
        if (r.ok) fresh = clean(await r.json());
      } catch (e) { /* 次の候補へ */ }
    }
    if (fresh && fresh.date) {
      articlesByDate[fresh.date] = fresh;
      Object.keys(articlesByDate).sort().reverse().slice(2).forEach((k) => { delete articlesByDate[k]; });   // 2日分だけ残す
      store.set('en.articles', articlesByDate);
    }
    const dates = Object.keys(articlesByDate).sort().reverse();
    data = dates.length ? articlesByDate[dates[0]] : null;
    status = fresh ? 'ok' : (data ? 'offline' : 'none');
    lastLoad = Date.now();
  }

  function flat() {
    if (!data) return [];
    const out = [];
    CATS.forEach((c) => {
      (data.categories[c[0]] || []).forEach((a, i) => {
        out.push(Object.assign({}, a, { id: data.date + ':' + c[0] + ':' + i, cat: c[0] }));
      });
    });
    return out;
  }
  const filtered = () => flat().filter((a) => prefs.cat === 'all' || a.cat === prefs.cat);
  const findArticle = (id) => flat().find((a) => a.id === id);

  // ------------------------------------------------------------------ words
  function saveWord(v, art) {
    const id = v.word.toLowerCase();
    const i = words.findIndex((w) => w.id === id);
    if (i >= 0) { removeWord(id, '「' + v.word + '」を語彙帳から外しました'); return; }
    if (words.length >= CAP) { toast('語彙帳が上限(' + CAP + '語)です。先に復習してください'); return; }
    const t = now().toISOString();
    words.push({ id, word: v.word, ja: v.meaning_ja, example: v.example_en, src: art.title, link: art.link, savedAt: t, anchor: t, step: 0, due: firstDue() });
    persistWords();
    toast('「' + v.word + '」を保存しました');
    render(true);
  }

  function removeWord(id, message) {
    const i = words.findIndex((w) => w.id === id);
    if (i < 0) return;
    const w = words.splice(i, 1)[0];
    persistWords();
    toast(message || '「' + w.word + '」を外しました', {
      label: '元に戻す',
      fn: () => { words.splice(Math.min(i, words.length), 0, w); persistWords(); render(true); }
    });
    render(true);
  }

  function answer(w, ok) {
    if (ok) {
      if (w.step >= 2) {
        words.splice(words.indexOf(w), 1);   // 卒業
        quiz.grads += 1;
      } else {
        w.step += 1;
        w.due = dueFor(w, w.step);
      }
      quiz.known += 1;
    } else {
      w.step = 0;
      w.anchor = now().toISOString();
      w.due = retryDue();
      quiz.again += 1;
    }
    persistWords();
  }

  // ------------------------------------------------------------------ speech
  let speakingKey = null;
  let voices = [];
  function loadVoices() { if ('speechSynthesis' in window) voices = window.speechSynthesis.getVoices() || []; }
  loadVoices();
  if ('speechSynthesis' in window) window.speechSynthesis.addEventListener('voiceschanged', loadVoices);

  function pickVoice() {
    const en = voices.filter((v) => /^en[-_]US/i.test(v.lang));
    const pref = en.find((v) => /Samantha|Ava|Allison|Nicky|Evan|Zoe/i.test(v.name)) || en.find((v) => v.localService) || en[0];
    return pref || voices.find((v) => /^en/i.test(v.lang)) || null;
  }
  function updateSpeakButtons() {
    document.querySelectorAll('[data-speak]').forEach((b) => b.setAttribute('aria-pressed', String(b.getAttribute('data-speak') === speakingKey)));
  }
  function stopSpeak() {
    if ('speechSynthesis' in window) window.speechSynthesis.cancel();
    speakingKey = null;
  }
  function speak(text, key) {
    if (!('speechSynthesis' in window)) { toast('この端末では読み上げが使えません'); return; }
    if (speakingKey === key) { stopSpeak(); updateSpeakButtons(); return; }
    stopSpeak();
    const u = new SpeechSynthesisUtterance(text);
    u.lang = 'en-US';
    u.rate = 0.95;
    const v = pickVoice();
    if (v) u.voice = v;
    const done = () => { if (speakingKey === key) { speakingKey = null; updateSpeakButtons(); } };
    u.onend = done;
    u.onerror = done;
    speakingKey = key;
    window.speechSynthesis.speak(u);
    updateSpeakButtons();
  }
  const speakBtn = (text, key, label, cls) =>
    h('button', { type: 'button', class: cls || 'iconbtn', 'data-speak': key, 'aria-pressed': 'false', 'aria-label': label, onclick: () => speak(text, key) }, icon('speaker', 20));

  // ------------------------------------------------------------------ toast
  let toastTimer = null;
  function hideToast() { const t = $('#toast'); t.hidden = true; t.textContent = ''; }
  function toast(msg, action) {
    const t = $('#toast');
    t.textContent = '';
    t.append(h('span', { text: msg }));
    if (action) t.append(h('button', { type: 'button', text: action.label, onclick: () => { hideToast(); action.fn(); } }));
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(hideToast, action ? 6000 : 3000);
  }

  // ------------------------------------------------------------------ routing
  function route() {
    const hs = (location.hash || '').replace(/^#\/?/, '');
    const parts = hs.split('/');
    if (parts[0] === 'words') return { name: 'words' };
    if (parts[0] === 'quiz') return { name: 'quiz' };
    if (parts[0] === 'article' && parts[1]) return { name: 'article', id: decodeURIComponent(parts.slice(1).join('/')) };
    return { name: 'today' };
  }
  const wide = () => window.matchMedia('(min-width: 1000px)').matches;
  const page = (...kids) => h('div', { class: 'page' }, kids);

  function pubLabel(s) {
    if (!s) return '';
    const d = new Date(s);
    if (isNaN(d)) return '';
    return (d.getMonth() + 1) + '月' + d.getDate() + '日';
  }

  // 英語要約の中で、Key wordsの語に印をつける(語形が変わっていても拾う)
  function highlight(text, vocab) {
    const ws = (vocab || []).map((v) => v.word).filter(Boolean).sort((a, b) => b.length - a.length)
      .map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    if (!ws.length) return text;
    const re = new RegExp('\\b(?:' + ws.join('|') + ')[A-Za-z]*', 'gi');
    const out = [];
    let last = 0;
    let m;
    while ((m = re.exec(text)) !== null) {
      if (m.index > last) out.push(text.slice(last, m.index));
      out.push(h('mark', { class: 'kw', text: m[0] }));
      last = m.index + m[0].length;
      if (m[0].length === 0) re.lastIndex++;
    }
    if (last < text.length) out.push(text.slice(last));
    return out;
  }

  function tag(cat) { const c = CATS.find((x) => x[0] === cat); return h('span', { class: 'tag ' + cat, text: c ? c[1] : cat }); }

  // ------------------------------------------------------------------ views: Today / Article
  function banners() {
    const out = [];
    if (data && data.model === 'sample') out.push(h('p', { class: 'banner', text: 'これはサンプルの記事です。毎朝の自動生成を設定すると、本物の記事に置き換わります。' }));
    if (data && data.date !== todayStr()) out.push(h('p', { class: 'banner', text: '今日の記事はまだありません。' + data.date + ' の記事を表示しています' + (status === 'offline' ? '(オフライン)' : '') + '。' }));
    return out;
  }

  function todayList(isWide) {
    const list = filtered();
    const d = data ? new Date(data.date + 'T00:00:00') : now();
    const dateLabel = d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
    const sel = isWide ? (list.find((a) => a.id === selectedId) || list[0]) : null;
    return page(
      h('header', { class: 'head' },
        h('div', null, h('p', { class: 'sub', text: dateLabel }), h('h1', { class: 'title', text: "Today's Brief" })),
        h('p', { class: 'count', text: list.length + ' stories' })),
      banners(),
      h('div', { class: 'chips', role: 'group', 'aria-label': 'Category' },
        [['all', 'All']].concat(CATS).map((c) =>
          h('button', { type: 'button', class: 'chip', 'aria-pressed': String(prefs.cat === c[0]), text: c[1], onclick: () => { prefs.cat = c[0]; persistPrefs(); render(true); } }))),
      status === 'none' ? h('div', { class: 'empty' }, h('strong', { text: '記事がまだありません' }), h('span', { text: '通信できる場所で開き直してください。' })) : null,
      h('div', { class: 'list' }, list.map((a) =>
        h('a', {
          class: 'card', href: '#/article/' + encodeURIComponent(a.id), 'aria-current': sel && sel.id === a.id ? 'true' : null,
          onclick: isWide ? (e) => { e.preventDefault(); selectedId = a.id; render(true); } : null
        },
          h('div', { class: 'row' }, tag(a.cat), h('span', { class: 'meta', text: a.level })),
          h('h2', { text: a.title }),
          a.headline_ja ? h('p', { class: 'ja', text: a.headline_ja }) : null,
          h('p', { class: 'src', text: a.source })))),
      data && data.model !== 'sample' ? h('p', { class: 'note foot', text: 'ニュースの出どころ: BBC News、NPR、The Guardian のRSS。要約はAIが元記事から作成しています。' }) : null);
  }

  function articleDetail(art, showBack) {
    const saved = new Set(words.map((w) => w.id));
    const lang = prefs.lang;
    const langs = [['en', 'English'], ['ja', '日本語'], ['both', '併記']];
    return page(
      showBack ? h('button', { type: 'button', class: 'back', onclick: () => { location.hash = '#/today'; } }, icon('back'), h('span', { text: 'Today' })) : null,
      h('div', { class: 'a-meta' }, tag(art.cat), h('span', { text: art.source + ' · ' + art.level })),
      h('h1', { class: 'a-title', text: art.title }),
      art.headline_ja ? h('p', { class: 'note', text: art.headline_ja }) : null,
      h('div', { class: 'seg', role: 'group', 'aria-label': 'Summary language' },
        langs.map((l) => h('button', { type: 'button', 'aria-pressed': String(lang === l[0]), text: l[1], onclick: () => { prefs.lang = l[0]; persistPrefs(); render(true); } }))),
      lang !== 'ja' && art.en_summary.length ? h('section', { class: 'section' },
        h('div', { class: 'head-row' }, h('h2', { class: 'label', text: 'Summary' }), speakBtn(art.en_summary.join(' '), 'sum:' + art.id, 'Read the summary aloud')),
        h('ul', { class: 'en-list' }, art.en_summary.map((s) => h('li', null, highlight(s, art.vocab))))) : null,
      lang !== 'en' && art.ja_summary ? h('section', { class: 'section' },
        h('h2', { class: 'label', text: '日本語の要約' }), h('p', { class: 'ja-text', text: art.ja_summary })) : null,
      h('section', { class: 'hero' },
        h('h2', { class: 'label', text: 'Talk about it' }),
        h('p', { text: art.discussion_starter || 'What do you think about this story?' }),
        h('button', { type: 'button', class: 'cta', disabled: true, 'aria-disabled': 'true', text: 'Start the conversation' }),
        h('p', { class: 'hint', text: '音声での会話は、次の段階で使えるようになります。' })),
      art.vocab.length ? h('section', { class: 'vocab' },
        h('h2', { class: 'label', text: 'Key words' }),
        art.vocab.map((v) => {
          const on = saved.has(v.word.toLowerCase());
          return h('div', { class: 'v-item' },
            h('div', { class: 'v-main' },
              h('div', { class: 'v-top' }, h('span', { class: 'v-word', text: v.word }), h('span', { class: 'v-ja', text: v.meaning_ja })),
              v.example_en ? h('p', { class: 'v-ex', text: v.example_en }) : null),
            h('div', { class: 'v-actions' },
              speakBtn(v.word + '. ' + v.example_en, 'v:' + art.id + ':' + v.word, 'Play pronunciation'),
              h('button', { type: 'button', class: 'iconbtn' + (on ? ' saved' : ''), 'aria-pressed': String(on), 'aria-label': on ? 'Remove from words' : 'Save word', onclick: () => saveWord(v, art) }, icon(on ? 'check' : 'bookmark', 20))));
        })) : null,
      h('section', { class: 'source-box' },
        h('h2', { class: 'label', text: '出典' }),
        h('p', { class: 'src-name', text: art.source || '不明' }),
        h('p', { class: 'note', text: (pubLabel(art.published) ? pubLabel(art.published) + ' 公開。' : '') + (data && data.model === 'sample' ? 'これは架空のサンプルです。実在の記事ではありません。' : '要約は、元記事をもとにAIが作成しています。正確な内容は元記事で確認してください。') }),
        art.link && data && data.model !== 'sample'
          ? h('a', { class: 'ext', href: art.link, target: '_blank', rel: 'noopener noreferrer' }, h('span', { text: '元記事を開く(' + (art.source || 'source') + ')' }), icon('external', 16))
          : null));
  }

  function renderToday() { return todayList(false); }

  function renderSplit() {
    const list = filtered();
    const art = list.find((a) => a.id === selectedId) || list[0];
    return h('div', { class: 'split' },
      h('div', { class: 'pane pane-list' }, todayList(true)),
      h('div', { class: 'pane pane-detail' }, art ? articleDetail(art, false) : page(h('div', { class: 'empty' }, h('strong', { text: '記事がありません' })))));
  }

  function renderArticlePage(id) {
    const art = findArticle(id);
    if (!art) return page(h('button', { type: 'button', class: 'back', onclick: () => { location.hash = '#/today'; } }, icon('back'), h('span', { text: 'Today' })), h('div', { class: 'empty' }, h('strong', { text: '記事が見つかりません' })));
    return articleDetail(art, true);
  }

  // ------------------------------------------------------------------ views: Words
  function renderWords() {
    const sorted = words.slice().sort((a, b) => new Date(a.due) - new Date(b.due));
    const due = words.filter(isDue).length;
    return page(
      h('header', { class: 'head' }, h('h1', { class: 'title', text: 'Words' }), h('p', { class: 'count', text: words.length + ' / ' + CAP + ' words' })),
      h('div', null,
        h('div', { class: 'bar' }, h('i', { style: 'width:' + Math.round(words.length / CAP * 100) + '%' })),
        h('p', { class: 'note', style: 'margin-top:6px', text: words.length >= CAP ? '上限です。新しい単語を保存する前に、復習してください' : 'あと' + (CAP - words.length) + '語まで保存できます' })),
      due > 0 ? h('section', { class: 'due-card' },
        h('div', null, h('h2', { class: 'label', text: '今日の復習' }), h('p', { class: 'big', text: due + '語' })),
        h('a', { class: 'btn light', href: '#/quiz', text: '復習を始める' })) : null,
      words.length === 0 ? h('div', { class: 'empty' }, h('strong', { text: '語彙帳は空です' }), h('span', { text: '記事のKey wordsの保存ボタンを押すと、ここに追加されます。' })) : null,
      h('ul', { class: 'words-grid' }, sorted.map((w) => {
        const label = dueLabel(w.due);
        return h('li', { class: 'w-card' },
          h('div', { class: 'w-top' }, h('span', { class: 'w-word', text: w.word }), h('span', { class: 'chip-due ' + dueClass(label), text: label })),
          h('p', { class: 'w-ja', text: w.ja }),
          w.example ? h('p', { class: 'w-ex', text: w.example }) : null,
          h('p', { class: 'w-src', text: w.src }),
          h('div', { class: 'w-actions' },
            speakBtn(w.word + '. ' + w.example, 'w:' + w.id, 'Play pronunciation'),
            h('button', { type: 'button', class: 'pill', onclick: () => removeWord(w.id, '「' + w.word + '」を覚えた語として外しました') }, icon('check', 18), h('span', { text: '覚えた' })),
            h('button', { type: 'button', class: 'iconbtn', 'aria-label': 'Delete word', onclick: () => removeWord(w.id) }, icon('trash', 20))));
      })));
  }

  // ------------------------------------------------------------------ views: Quiz
  function buildQuiz() {
    quiz = { queue: words.filter(isDue).sort((a, b) => new Date(a.due) - new Date(b.due)).map((w) => w.id), idx: 0, revealed: false, known: 0, again: 0, grads: 0 };
  }

  function renderQuiz() {
    if (!quiz) buildQuiz();
    const total = quiz.queue.length;
    const head = (label) => h('header', { class: 'head' }, h('h1', { class: 'title', text: 'Quiz' }), h('p', { class: 'count', text: label }));

    if (total === 0) {
      const next = words.slice().sort((a, b) => new Date(a.due) - new Date(b.due))[0];
      return page(head('0 / 0'), h('div', { class: 'empty' },
        h('strong', { text: '今日の復習はありません' }),
        h('span', { text: next ? '次の出題は「' + next.word + '」など、' + dueLabel(next.due) + 'です。' : '記事のKey wordsを保存すると、ここで復習できます。' }),
        h('a', { class: 'btn', href: '#/today', text: 'Todayへ' })));
    }

    if (quiz.idx >= total) {
      return page(head(total + ' / ' + total),
        h('div', { class: 'q-wrap' },
          h('section', { class: 'q-card' },
            h('h2', { class: 'label', text: '今日の復習は終わりです' }),
            h('p', { class: 'q-score', text: quiz.known + ' / ' + total }),
            h('p', { class: 'q-hint', text: 'わかった語の数' }),
            h('div', { class: 'q-lines' },
              h('p', { text: quiz.grads > 0 ? quiz.grads + '語が卒業し、語彙帳から外れました' : '今日卒業した語はありません' }),
              h('p', { text: quiz.again > 0 ? '「まだ」の' + quiz.again + '語は、今夜もう一度出ます' : '「まだ」の語はありません' }))),
          h('div', { class: 'q-actions' },
            h('button', { type: 'button', class: 'btn big ghost', onclick: () => { buildQuiz(); render(); }, text: 'もう一度' }),
            h('a', { class: 'btn big', href: '#/words', text: 'Wordsへ' }))));
    }

    const w = words.find((x) => x.id === quiz.queue[quiz.idx]);
    if (!w) { quiz.idx += 1; return renderQuiz(); }
    const stage = h('span', { class: 'q-badge', text: STEP_LABELS[Math.min(w.step, 2)] });
    const respond = (ok) => { answer(w, ok); quiz.idx += 1; quiz.revealed = false; render(); };

    if (!quiz.revealed) {
      return page(head((quiz.idx + 1) + ' / ' + total),
        h('div', { class: 'bar' }, h('i', { style: 'width:' + Math.round(quiz.idx / total * 100) + '%' })),
        h('div', { class: 'q-wrap' },
          h('section', { class: 'q-card' }, stage, h('p', { class: 'q-word', text: w.word }),
            speakBtn(w.word, 'quiz:' + w.id, 'Play pronunciation', 'pill'),
            h('p', { class: 'q-hint', text: '意味を思い出してから、答えを見ます' })),
          h('div', { class: 'q-actions' }, h('button', { type: 'button', class: 'btn big', text: '答えを見る', onclick: () => { quiz.revealed = true; render(); } }))));
    }
    return page(head((quiz.idx + 1) + ' / ' + total),
      h('div', { class: 'bar' }, h('i', { style: 'width:' + Math.round(quiz.idx / total * 100) + '%' })),
      h('div', { class: 'q-wrap' },
        h('section', { class: 'q-card' }, stage,
          h('p', { class: 'q-word small', text: w.word }),
          h('p', { class: 'q-ja', text: w.ja }),
          w.example ? h('p', { class: 'q-ex', text: w.example }) : null,
          w.step >= 2 ? h('p', { class: 'q-grad', text: '「わかった」で卒業し、語彙帳から外れます' }) : null),
        h('div', { class: 'q-actions' },
          h('button', { type: 'button', class: 'btn big ghost', text: 'まだ', onclick: () => respond(false) }),
          h('button', { type: 'button', class: 'btn big', text: 'わかった', onclick: () => respond(true) }))));
  }

  // ------------------------------------------------------------------ tabs + render
  function renderTabs(r) {
    const tabs = [['today', 'Today', '#/today'], ['words', 'Words', '#/words'], ['quiz', 'Quiz', '#/quiz']];
    const dueCount = words.filter(isDue).length;
    const nav = $('#tabbar');
    nav.textContent = '';
    nav.append(h('div', { class: 'tabs' }, tabs.map((t) => {
      const active = r.name === t[0] || (r.name === 'article' && t[0] === 'today');
      return h('a', { href: t[2], 'aria-current': active ? 'page' : null },
        h('span', { class: 'ico' }, icon(t[0], 24, active ? 2.4 : 2), t[0] === 'quiz' && dueCount > 0 ? h('span', { class: 'badge', text: String(dueCount), 'aria-label': dueCount + ' due' }) : null),
        h('span', { text: t[1] }));
    })));
  }

  function render(keep) {
    const view = $('#view');
    const els = [view].concat(Array.from(view.querySelectorAll('.pane')));
    const saved = keep ? els.map((e) => e.scrollTop) : null;
    const r = route();
    const isWide = wide();
    if (r.name !== 'quiz' && quiz) quiz = null;
    if (r.name === 'article' && isWide) selectedId = r.id;

    let node;
    let split = false;
    if (status === 'loading') node = page(h('p', { class: 'note', text: '読み込み中…' }));
    else if (r.name === 'words') node = renderWords();
    else if (r.name === 'quiz') node = renderQuiz();
    else if (r.name === 'article' && !isWide) node = renderArticlePage(r.id);
    else if (isWide) { node = renderSplit(); split = true; }
    else node = renderToday();

    view.textContent = '';
    view.classList.toggle('split-mode', split);
    view.append(node);
    renderTabs(r);
    const after = [view].concat(Array.from(view.querySelectorAll('.pane')));
    after.forEach((e, i) => { e.scrollTop = saved && saved[i] != null ? saved[i] : 0; });
    updateSpeakButtons();
  }

  window.addEventListener('hashchange', () => { stopSpeak(); hideToast(); render(); });
  window.matchMedia('(min-width: 1000px)').addEventListener('change', () => render(true));
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    if (Date.now() - lastLoad > 20 * 60000 && !quiz) loadData().then(() => render(true));
    else if (!quiz) render(true);
  });

  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
    navigator.serviceWorker.register('sw.js').catch(() => { /* なくても動く */ });
  }

  render();
  loadData().then(() => render());

  // 動作確認用(画面の操作には使わない)
  window.__app = { get words() { return words; }, setWords(w) { words = w; persistWords(); render(); } };
})();
