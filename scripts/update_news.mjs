import fs from 'node:fs';
import path from 'node:path';

const GEMINI_API_KEY = process.env.GEMINI_API_KEY;
if (!GEMINI_API_KEY) {
  console.error('Missing GEMINI_API_KEY environment variable.');
  process.exit(1);
}

const FEEDS = [
  { url: 'https://news.google.com/rss/headlines/section/topic/NATION?hl=ja&gl=JP&ceid=JP:ja', defaultCategory: '社會' },
  { url: 'https://news.google.com/rss/headlines/section/topic/TECHNOLOGY?hl=ja&gl=JP&ceid=JP:ja', defaultCategory: '科技' },
  { url: 'https://news.google.com/rss/headlines/section/topic/BUSINESS?hl=ja&gl=JP&ceid=JP:ja', defaultCategory: '經濟' },
  { url: 'https://news.google.com/rss/headlines/section/topic/WORLD?hl=ja&gl=JP&ceid=JP:ja', defaultCategory: '國際' },
  { url: 'https://news.google.com/rss/headlines/section/topic/SPORTS?hl=ja&gl=JP&ceid=JP:ja', defaultCategory: '體育' },
  { url: 'https://news.google.com/rss/headlines/section/topic/ENTERTAINMENT?hl=ja&gl=JP&ceid=JP:ja', defaultCategory: '娛樂' }
];

const JLPT_RANK = { N5: 1, N4: 2, N3: 3, N2: 4, N1: 5 };

function normalizeJlptLevel(val, fallback = 'N3') {
  const m = String(val || '').toUpperCase().match(/N[1-5]/);
  return m ? m[0] : fallback;
}

function filterItemsByMinLevel(items = [], minLevel = 'N3') {
  const floorRank = JLPT_RANK[normalizeJlptLevel(minLevel, 'N3')] || 3;
  return (Array.isArray(items) ? items : []).filter(item => {
    if (!item) return false;
    const itemLv = normalizeJlptLevel(item.level, minLevel);
    return (JLPT_RANK[itemLv] || 3) >= floorRank;
  }).map(item => ({
    ...item,
    level: normalizeJlptLevel(item.level, minLevel)
  }));
}

const jstFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Tokyo',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit'
});

function toJstDateString(dateObj) {
  return jstFormatter.format(dateObj);
}

function addDaysToIso(isoDate, deltaDays) {
  const dt = new Date(`${isoDate}T12:00:00+09:00`);
  dt.setDate(dt.getDate() + deltaDays);
  return toJstDateString(dt);
}

function decodeXmlEntities(str = '') {
  return str
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .trim();
}

function cleanJapaneseRubySpacing(html = '') {
  let s = String(html || '');
  s = s.replace(/<(?!\/?(?:ruby|rt|rp)\b)[^>]*>/gi, '');
  s = s.replace(/<ruby>([^<]+)<\/ruby>\s*(?:<rp>[^<]*<\/rp>\s*)?<rt>([^<]+)<\/rt>(?:\s*<rp>[^<]*<\/rp>)?/gi, '<ruby>$1<rt>$2</rt></ruby>');
  s = s.replace(/<ruby>([^<]+)<rt>([^<]+)<\/ruby>/gi, '<ruby>$1<rt>$2</rt></ruby>');
  s = s.replace(/(?<!<ruby>)([\u4E00-\u9FFF々]+)<rt>([^<]+)<\/rt>(?!<\/ruby>)/gi, '<ruby>$1<rt>$2</rt></ruby>');
  s = s.replace(/<ruby>([\s\S]*?)<\/ruby>|(<\/?(?:ruby|rt|rp)\b[^>]*>)/gi, (m, inner, stray) => stray ? '' : m);
  return s
    .replace(/([\u3000-\u30FF\u4E00-\u9FFF\uFF00-\uFFEF>])[ \t\u3000]+([\u3000-\u30FF\u4E00-\u9FFF\uFF00-\uFFEF<])/g, '$1$2')
    .replace(/([\u3000-\u30FF\u4E00-\u9FFF\uFF00-\uFFEF>])[ \t\u3000]+([\u3000-\u30FF\u4E00-\u9FFF\uFF00-\uFFEF<])/g, '$1$2')
    .trim();
}

function stripRubyToPlainJp(html = '') {
  return cleanJapaneseRubySpacing(String(html || '').replace(/<rt>[\s\S]*?<\/rt>/gi, '').replace(/<[^>]+>/g, ''));
}

function hasJapaneseKana(str = '') {
  return /[\u3040-\u30FF]/.test(String(str || ''));
}

function normalizeForMatch(str = '') {
  return stripRubyToPlainJp(str).replace(/[\s「」『』、。！？!?（）()・]/g, '');
}

function extractPlainSentences(paragraphs = []) {
  const sentences = [];
  for (const p of paragraphs) {
    const plain = stripRubyToPlainJp(p?.jp || '');
    for (const s of plain.split(/(?<=[。！？!?])/)) {
      const trimmed = s.trim();
      if (trimmed) sentences.push(trimmed);
    }
  }
  return sentences;
}

const TARGET_LEVEL_CYCLE = ['N2', 'N3', 'N1', 'N2', 'N3', 'N1', 'N2', 'N4', 'N3', 'N5'];
const LEVEL_LABELS = {
  N5: 'JLPT N5・入門',
  N4: 'JLPT N4・初級',
  N3: 'JLPT N3・中級',
  N2: 'JLPT N2・中上級',
  N1: 'JLPT N1・上級'
};

function filterAndBindGrammarToArticle(grammarList = [], paragraphs = []) {
  const sentences = extractPlainSentences(paragraphs);
  if (!sentences.length) return grammarList;
  const normalizedSentences = sentences.map(s => ({ raw: s, norm: normalizeForMatch(s) }));
  const kept = [];

  for (const g of Array.isArray(grammarList) ? grammarList : []) {
    if (!g || !g.pattern) continue;
    const rawEx = g.example ? cleanJapaneseRubySpacing(fixCommonRubyMistakes(g.example)) : '';
    const normSrc = normalizeForMatch(stripRubyToPlainJp(g.sourceSentence || ''));
    const normEx = normalizeForMatch(stripRubyToPlainJp(g.example || ''));

    // 1. Check explicit sourceSentence against article sentences
    let matched = normSrc && normalizedSentences.find(s => s.norm.includes(normSrc) || normSrc.includes(s.norm));
    // 2. Fallback: legacy example matches article sentence
    if (!matched && normEx) {
      matched = normalizedSentences.find(s => s.norm.includes(normEx) || normEx.includes(s.norm));
    }
    // 3. Fallback: extract core kana/kanji stem from pattern (e.g. "〜のために" -> "のために")
    if (!matched) {
      const candidates = String(g.pattern)
        .split(/[/／・、]/)
        .map(part => part.replace(/[〜～~（）()名詞動詞い形な形辞書形て形ない形た形普通形+＋\s]/g, '').trim())
        .flatMap(tok => tok.length >= 3 && /[るうくぐすつぬぶむ]$/.test(tok) ? [tok, tok.slice(0, -1)] : [tok])
        .filter(tok => tok.length >= 2);
      matched = normalizedSentences.find(s => candidates.some(tok => s.norm.includes(tok)));
    }
    if (matched) {
      kept.push({
        ...g,
        sourceSentence: matched.raw,
        example: rawEx || matched.raw
      });
    }
  }
  return kept.length > 0 ? kept : grammarList;
}

function countUnannotatedKanji(html = '') {
  const withoutRuby = String(html || '').replace(/<ruby>[\s\S]*?<\/ruby>/gi, '');
  const matches = withoutRuby.match(/[\u4E00-\u9FFF々]/g);
  return matches ? matches.length : 0;
}

function articleNeedsFuriganaRepair(art) {
  if (!art || !Array.isArray(art.paragraphs) || art.paragraphs.length === 0) return false;
  if (countUnannotatedKanji(art.titleJp) > 0) return true;
  return art.paragraphs.some(p => countUnannotatedKanji(p?.jp) > 0);
}

function articleNeedsStudyUpgrade(art) {
  if (!art || !Array.isArray(art.paragraphs) || art.paragraphs.length === 0) return false;
  const quizBad = !Array.isArray(art.quiz) || art.quiz.length === 0 || art.quiz.some(q =>
    !hasJapaneseKana(q?.question) ||
    countUnannotatedKanji(q?.question) > 0 ||
    !Array.isArray(q?.options) ||
    q.options.length !== 4 ||
    q.options.some(opt => !hasJapaneseKana(opt) || countUnannotatedKanji(opt) > 0)
  );
  const sentences = extractPlainSentences(art.paragraphs).map(normalizeForMatch);
  const grammarBad = !Array.isArray(art.grammar) || art.grammar.some(g => {
    const srcText = stripRubyToPlainJp(g?.sourceSentence || g?.example || '');
    const ne = normalizeForMatch(srcText);
    return !ne || !sentences.some(s => s.includes(ne) || ne.includes(s));
  });
  const missingItemLevels = !Array.isArray(art.vocab) || art.vocab.some(v => !v?.level) || !Array.isArray(art.grammar) || art.grammar.some(g => !g?.level);
  const vocabSparse = missingItemLevels || art.vocab.length <= 6;
  return quizBad || grammarBad || vocabSparse;
}

function articleNeedsQualityUpgrade(art) {
  return articleNeedsFuriganaRepair(art) || articleNeedsStudyUpgrade(art);
}


const COMMON_RUBY_FIXES = [
  ['建物', 'たてもの'],
  ['甘粛省', 'かんしゅくしょう'],
  ['大勢', 'おおぜい'],
  ['一日中', 'いちにちじゅう'],
  ['今年中', 'ことしじゅう'],
  ['世界中', 'せかいじゅう'],
  ['日本中', 'にほんじゅう'],
  ['市場', 'しじょう'],
  ['十分', 'じゅうぶん'],
  ['今日', 'きょう'],
  ['明日', 'あした'],
  ['昨日', 'きのう'],
  ['今年', 'ことし']
];

function fixCommonRubyMistakes(html) {
  let out = String(html || '');
  for (const [kanji, reading] of COMMON_RUBY_FIXES) {
    const re = new RegExp(`<ruby>${kanji}<rt>[^<]*</rt></ruby>`, 'g');
    out = out.replace(re, `<ruby>${kanji}<rt>${reading}</rt></ruby>`);
  }
  return out;
}

function parseJsonSafely(rawText) {
  const cleaned = String(rawText || '')
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  return JSON.parse(cleaned);
}

async function callGeminiJson(prompt, retries = 1) {
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent?key=${GEMINI_API_KEY}`;
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt++) {
    let resp;
    try {
      resp = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(30000),
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: {
            responseMimeType: 'application/json',
            temperature: 0.15
          }
        })
      });
    } catch (fetchErr) {
      lastErr = fetchErr;
      if (attempt < retries) {
        console.warn(`Gemini request timeout/network error, retrying in 3s... (${fetchErr.message})`);
        await new Promise(r => setTimeout(r, 3000));
        continue;
      }
      throw fetchErr;
    }
    if (resp.status === 429 && attempt < retries) {
      console.warn('Gemini 429 rate limit, retrying in 8s...');
      await new Promise(r => setTimeout(r, 8000));
      continue;
    }
    if (!resp.ok) {
      const errText = await resp.text();
      lastErr = new Error(`Gemini API error ${resp.status}: ${errText}`);
      if (resp.status >= 500 && attempt < retries) {
        await new Promise(r => setTimeout(r, 3000));
        continue;
      }
      throw lastErr;
    }
    const data = await resp.json();
    const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text;
    if (!rawText) throw new Error('Empty Gemini response');
    return parseJsonSafely(rawText);
  }
  throw lastErr || new Error('Gemini request failed');
}

function listUnannotatedKanji(html = '') {
  const withoutRuby = String(html || '').replace(/<ruby>[\s\S]*?<\/ruby>/gi, '');
  return [...new Set(withoutRuby.match(/[\u4E00-\u9FFF々]/g) || [])];
}

async function repairFuriganaForArticle(art) {
  let nextTitle = art.titleJp || '';
  let nextParagraphs = (art.paragraphs || []).map(p => ({ ...p }));

  const beforeTotal = countUnannotatedKanji(nextTitle) +
    nextParagraphs.reduce((sum, p) => sum + countUnannotatedKanji(p?.jp), 0);
  if (beforeTotal === 0) return art;

  // Up to 2 focused passes: only send fields that STILL have unannotated kanji
  for (let pass = 1; pass <= 2; pass++) {
    const needTitle = countUnannotatedKanji(nextTitle) > 0;
    const needParas = nextParagraphs
      .map((p, idx) => ({ idx, jp: p?.jp || '', missing: listUnannotatedKanji(p?.jp) }))
      .filter(item => item.missing.length > 0);
    if (!needTitle && needParas.length === 0) break;

    const payload = {
      ...(needTitle ? { titleJp: stripRubyToPlainJp(nextTitle), titleMissingKanji: listUnannotatedKanji(nextTitle).join('、') } : {}),
      items: needParas.map(item => ({
        idx: item.idx,
        text: stripRubyToPlainJp(item.jp),
        missingKanji: item.missing.join('、')
      }))
    };

    const prompt = `你是一位嚴格的日語振假名校正專家。請將輸入的每一段日文中的「每一個漢字（包括 missingKanji 列出的所有字）」都加上成對閉合的 HTML <ruby>漢字<rt>かんじ</rt></ruby>。

嚴格規定：
1. 絕對不可修改、刪除或省略任何原文文字、標點符號與假名。
2. 絕對不可漏標任何一個漢字，尤其是 missingKanji 列出的字。
3. 送り仮名放在 </ruby> 外面（例如 <ruby>迎<rt>むか</rt></ruby>える、<ruby>描<rt>えが</rt></ruby>く、<ruby>動<rt>うご</rt></ruby>き<ruby>出<rt>だ</rt></ruby>す、<ruby>見<rt>み</rt></ruby>せる、<ruby>見逃<rt>みのが</rt></ruby>せない）。
4. 多字熟語整組標註（例如 <ruby>連載<rt>れんさい</rt></ruby>、<ruby>周年<rt>しゅうねん</rt></ruby>、<ruby>完結<rt>かんけつ</rt></ruby>、<ruby>映画<rt>えいが</rt></ruby>、<ruby>本編<rt>ほんぺん</rt></ruby>、<ruby>重要<rt>じゅうよう</rt></ruby>、<ruby>一年<rt>いちねん</rt></ruby>）。
5. 每個 <ruby> 都必須完整閉合為 <ruby>漢字<rt>よみ</rt></ruby>，禁止在漢字與助詞之間插入半形空白。

輸入資料：
${JSON.stringify(payload, null, 2)}

請嚴格回傳 JSON：
{
  ${needTitle ? '"titleJp": "<ruby>...</ruby>",' : ''}
  "items": [
    { "idx": 0, "jp": "<ruby>...</ruby>" }
  ]
}`;

    const fixed = await callGeminiJson(prompt);
    if (needTitle && fixed?.titleJp) {
      const cleaned = cleanJapaneseRubySpacing(fixCommonRubyMistakes(fixed.titleJp));
      if (countUnannotatedKanji(cleaned) < countUnannotatedKanji(nextTitle)) {
        nextTitle = cleaned;
      }
    }
    if (Array.isArray(fixed?.items)) {
      for (const item of fixed.items) {
        const idx = Number(item?.idx);
        if (!Number.isInteger(idx) || idx < 0 || idx >= nextParagraphs.length || !item?.jp) continue;
        const cleaned = cleanJapaneseRubySpacing(fixCommonRubyMistakes(item.jp));
        if (countUnannotatedKanji(cleaned) < countUnannotatedKanji(nextParagraphs[idx]?.jp)) {
          nextParagraphs[idx] = { ...nextParagraphs[idx], jp: cleaned };
        }
      }
    }
  }

  const afterTotal = countUnannotatedKanji(nextTitle) +
    nextParagraphs.reduce((sum, p) => sum + countUnannotatedKanji(p?.jp), 0);
  console.log(`[Furigana] ${art.id || art.titleZh}: unannotated kanji ${beforeTotal} -> ${afterTotal}`);

  return {
    ...art,
    titleJp: nextTitle,
    paragraphs: nextParagraphs
  };
}

async function repairStudySectionsForArticle(art) {
  const plainBody = extractPlainSentences(art.paragraphs).join('\n');
  const prompt = `請針對以下「${art.levelLabel || art.level}」日文新聞本文，重新產生高品質的研習資料，並嚴格以 JSON 回傳：

【新聞本文（每一句皆為原文）】
${plainBody}

嚴格規定（違反視為錯誤）：
1. vocab（重點單字）：不要限制數量！請完整收錄本文中所有難度**不低於「${art.level || 'N3'}」**的單字（例如 N3 文章只收錄 N3、N2、N1，嚴禁收錄 N4／N5 基礎字），每個單字都必須填寫真實詞性 (pos)、台灣繁體中文釋義 (meaning) 與該單字本身所屬的 JLPT 等級 (level: "N1"|"N2"|"N3"|"N4"|"N5")。
2. grammar（重點文法）：不要限制數量！請完整找出本文中「實際出現過」且難度**不低於「${art.level || 'N3'}」**的文法句型，每個文法都必須標註 level ("N1"|"N2"|"N3"|"N4"|"N5")：
   - sourceSentence 欄位：**必須一字不差直接複製上方【新聞本文】裡包含該文法的完整日文原句**。
   - example 欄位：**請另寫一個與新聞原文完全不同的全新生活或職場實用例句**，且每個漢字都要加上完整成對的 <ruby>漢字<rt>よみ</rt></ruby> 標註！
   - exampleZh 欄位：該全新例句的台灣繁體中文翻譯。
3. quiz（JLPT 擬真閱讀理解測驗，共 3 題）：**question 與全部 4 個 options 必須 100% 使用自然日文撰寫（嚴禁中文題目或選項），且題目與選項中的「每一個漢字」都必須使用完整成對閉合的 <ruby>漢字<rt>かんじ</rt></ruby> 標註假名**，符合 ${art.level || 'N3'} 程度；只有 explanation 欄位使用台灣繁體中文解析。
   - 第 1 題考「換句話說（言い換え）」：正確選項用不同措辭重述原文重點，不可直接照抄整句。
   - 第 2 題考「細節陷阱」：干擾選項故意微調原文的數字、時間、主詞、因果或肯定／否定。
   - 第 3 題考「主旨或原因推論」：所有 4 個選項的長度、語氣與合理性必須相近，嚴禁出現一看就與文章無關的荒謬選項！

回傳格式：
{
  "vocab": [
    { "word": "大勢", "reading": "おおぜい", "pos": "名詞・副詞", "meaning": "許多、大批（人）", "level": "N3" }
  ],
  "grammar": [
    { "pattern": "〜ために", "level": "N3", "connection": "名詞＋のために／動詞辞書形＋ために", "meaning": "為了⋯⋯", "explanation": "表示採取行動的目的。", "sourceSentence": "（直接複製上方本文中含有該文法的完整原句）", "example": "<ruby>健康<rt>けんこう</rt></ruby>のために、<ruby>毎日<rt>まいにち</rt></ruby><ruby>歩<rt>ある</rt></ruby>いています。", "exampleZh": "為了健康，我每天都在走路。" }
  ],
  "quiz": [
    { "question": "この記事の内容に合っているものはどれですか。", "options": ["選択肢1（日文）", "選択肢2（日文）", "選択肢3（日文）", "選択肢4（日文）"], "correctIndex": 0, "explanation": "繁體中文解析" }
  ]
}`;

  const fixed = await callGeminiJson(prompt);
  const validGrammar = filterAndBindGrammarToArticle(fixed.grammar || art.grammar, art.paragraphs);
  const cleanQuizList = (list) => (Array.isArray(list) ? list : []).map(q => ({
    ...q,
    question: cleanJapaneseRubySpacing(fixCommonRubyMistakes(q?.question || '')),
    options: Array.isArray(q?.options) ? q.options.map(opt => cleanJapaneseRubySpacing(fixCommonRubyMistakes(opt || ''))) : []
  }));
  return {
    ...art,
    vocab: filterItemsByMinLevel(Array.isArray(fixed.vocab) && fixed.vocab.length > 0 ? fixed.vocab : art.vocab, art.level || 'N3'),
    grammar: filterItemsByMinLevel(validGrammar, art.level || 'N3'),
    quiz: Array.isArray(fixed.quiz) && fixed.quiz.length > 0 ? cleanQuizList(fixed.quiz) : art.quiz
  };
}

function parseRssItems(xml, defaultCategory, forcedDate = null) {
  const items = [];
  const itemRegex = /<item>([\s\S]*?)<\/item>/g;
  let match;
  while ((match = itemRegex.exec(xml)) !== null) {
    const block = match[1];
    const title = decodeXmlEntities((block.match(/<title>([\s\S]*?)<\/title>/) || [])[1] || '');
    const link = decodeXmlEntities((block.match(/<link>([\s\S]*?)<\/link>/) || [])[1] || '');
    const pubDate = decodeXmlEntities((block.match(/<pubDate>([\s\S]*?)<\/pubDate>/) || [])[1] || '');
    const description = decodeXmlEntities((block.match(/<description>([\s\S]*?)<\/description>/) || [])[1] || '');
    const rssImgMatch =
      block.match(/<media:(?:content|thumbnail)[^>]+url=["'](https:\/\/[^"']+)["']/i) ||
      block.match(/<enclosure[^>]+type=["']image\/[^"']*["'][^>]+url=["'](https:\/\/[^"']+)["']/i) ||
      description.match(/<img[^>]+src=["'](https:\/\/[^"']+)["']/i);
    const candidateImg = rssImgMatch ? decodeXmlEntities(rssImgMatch[1]) : '';
    const isGenericIcon = /lh3\.googleusercontent\.com|news\.google\.com|favicon|logo/i.test(candidateImg);
    const rssImageUrl = candidateImg && !isGenericIcon ? candidateImg : '';
    const cleanDesc = description.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    const pubMs = new Date(pubDate || 0).getTime();
    const isFresh = forcedDate ? true : (!isNaN(pubMs) && (Date.now() - pubMs) <= 7 * 24 * 60 * 60 * 1000);
    if (title && link && isFresh) {
      items.push({
        title,
        link,
        pubDate,
        forcedDate,
        description: cleanDesc,
        defaultCategory,
        imageUrl: rssImageUrl
      });
    }
  }
  return items;
}

async function fetchLatestRssItems() {
  const all = [];
  for (const feed of FEEDS) {
    try {
      const resp = await fetch(feed.url, { headers: { 'User-Agent': 'NihongoNewsLab/1.0' }, signal: AbortSignal.timeout(15000) });
      if (!resp.ok) continue;
      const xml = await resp.text();
      const parsed = parseRssItems(xml, feed.defaultCategory);
      all.push(...parsed.slice(0, 3));
    } catch (err) {
      console.warn(`Failed to fetch ${feed.url}:`, err.message);
    }
  }
  const seen = new Set();
  return all
    .filter(item => {
      if (seen.has(item.link)) return false;
      seen.add(item.link);
      return true;
    })
    .sort((a, b) => new Date(b.pubDate || 0) - new Date(a.pubDate || 0))
    .slice(0, 12);
}

async function fetchBackfillItemsForMissingDates(existingArticles) {
  const countByDate = new Map();
  for (const a of existingArticles) {
    if (a.date) countByDate.set(a.date, (countByDate.get(a.date) || 0) + 1);
  }
  const todayJst = toJstDateString(new Date());
  const backfill = [];

  for (let offset = 1; offset <= 5; offset++) {
    const targetDate = addDaysToIso(todayJst, -offset);
    if ((countByDate.get(targetDate) || 0) >= 2) continue;
    const afterDate = addDaysToIso(targetDate, -1);
    const beforeDate = addDaysToIso(targetDate, 1);
    const query = encodeURIComponent(`日本 ニュース after:${afterDate} before:${beforeDate}`);
    const url = `https://news.google.com/rss/search?q=${query}&hl=ja&gl=JP&ceid=JP:ja`;
    try {
      const resp = await fetch(url, { headers: { 'User-Agent': 'NihongoNewsLab/1.0' }, signal: AbortSignal.timeout(15000) });
      if (!resp.ok) continue;
      const xml = await resp.text();
      const items = parseRssItems(xml, '社會', targetDate).slice(0, 2);
      if (items.length > 0) {
        console.log(`Backfilling ${items.length} article(s) for missing date ${targetDate}`);
        backfill.push(...items);
      }
    } catch (err) {
      console.warn(`Backfill fetch failed for ${targetDate}:`, err.message);
    }
  }
  return backfill;
}

async function generateLessonFromNews(item, targetLevel = null) {
  const isoDate = item.forcedDate
    ? item.forcedDate
    : (item.pubDate && !isNaN(new Date(item.pubDate))
      ? toJstDateString(new Date(item.pubDate))
      : toJstDateString(new Date()));

  const assignedLevel = normalizeJlptLevel(targetLevel || 'N3', 'N3');
  const assignedLabel = LEVEL_LABELS[assignedLevel] || `JLPT ${assignedLevel}`;
  const levelGuide = {
    N5: '短句為主、多用 です／ます 基本句型與基礎詞彙，避免複雜書面修飾。',
    N4: '平易自然的短中句，使用基礎接續（〜て、〜ので、〜から、〜と思います）與生活常見詞彙。',
    N3: '標準新聞摘要語體，適度使用中級文法與常見新聞詞彙。',
    N2: '正式新聞書面語體，使用較長修飾句與 N2 核心文法（〜において、〜に対して、〜にもかかわらず等）。',
    N1: '精煉的報社評論／正式報導語體，自然運用高階語彙與 N1 文法結構（〜に至った、〜を余儀なくされる、〜にかかわらず等）。'
  }[assignedLevel];

  const prompt = `你是一位專業的日語教師，請根據以下最新日本新聞標題與摘要，改寫成適合日語學習者的分級新聞研習教材，並以嚴格的 JSON 格式輸出。

新聞標題：${item.title}
新聞摘要：${item.description || item.title}
發布日期：${isoDate}
建議分類：${item.defaultCategory}
指定目標難度：${assignedLevel}（${assignedLabel}）

請嚴格遵守以下全部要求：
1. **必須將新聞改寫成指定目標難度「${assignedLevel}」**（${levelGuide}），不要保守退回 N3。撰寫 3 段簡潔自然的日文新聞摘要。
2. 所有日文標題 (titleJp) 與內文 (paragraphs[].jp) 中的「每一個漢字」都必須完整使用成對閉合的 HTML <ruby>漢字<rt>かんじ</rt></ruby> 標註符合上下文的正確讀音（禁止漏標任何漢字、禁止拆開多字熟語只標一半，例如應寫 <ruby>最下位<rt>さいかい</rt></ruby>、<ruby>主将<rt>しゅしょう</rt></ruby>、<ruby>今季<rt>こんき</rt></ruby>、<ruby>多<rt>おお</rt></ruby>く）；務必寫出完整的 </rt></ruby>，並請勿在日文字詞與助詞之間插入半形空白。
3. 提供流暢的台灣繁體中文對照翻譯 (titleZh, summaryZh, paragraphs[].zh)。
4. vocab（重點單字）：**不要限制只能挑 6 個**！只要是本文中出現、且難度不低於「${assignedLevel}」的單字，請盡可能完整收錄（通常 8～18 個，依文章實際單字量決定），每個單字標註 level ("N1"|"N2"|"N3"|"N4"|"N5")。
5. grammar（重點文法）：**不要限制只能挑 3 個**！只要是本文中**實際使用到**、且難度不低於「${assignedLevel}」的文法句型，請完整收錄（通常 4～8 個）：
   - sourceSentence 欄位：**必須一字不差直接複製上方 paragraphs[].jp 中包含該文法的完整日文原句（去除 HTML 標籤即可）**。
   - example 欄位：**請另寫一個與新聞原文完全不同的全新生活或職場實用例句**，且每個漢字都要使用完整的 <ruby>漢字<rt>よみ</rt></ruby> 標註！
   - exampleZh 欄位：該全新例句的台灣繁體中文翻譯。
6. quiz（JLPT 擬真閱讀理解測驗，共 3 題）：**question 與全部 4 個 options 必須 100% 使用自然日文撰寫（嚴禁使用中文出題或中文選項！），且題目與選項中的「每一個漢字」都必須使用完整成對閉合的 <ruby>漢字<rt>かんじ</rt></ruby> 標註假名**，符合「${assignedLevel}」難度；僅 explanation 欄位使用台灣繁體中文解析。
   - 第 1 題考「換句話說（言い換え）」：正確選項用不同措辭重述原文重點，不可直接照抄整句。
   - 第 2 題考「細節陷阱」：干擾選項故意微調原文的數字、時間、主詞、因果或肯定／否定。
   - 第 3 題考「主旨或原因推論」：4 個選項的長度、語氣與合理性必須相近，嚴禁出現明顯無關的荒謬選項！
7. category 請從以下擇一："社會"、"科技"、"文化"、"經濟"、"生活"、"國際"、"體育"、"娛樂"。
8. level 請填 "${assignedLevel}"，levelLabel 請填 "${assignedLabel}"。

請回傳符合以下結構的單一 JSON 物件：
{
  "level": "${assignedLevel}",
  "levelLabel": "${assignedLabel}",
  "category": "社會",
  "date": "${isoDate}",
  "readTime": "約 3 分鐘",
  "titleJp": "<ruby>...</ruby>",
  "titleZh": "...",
  "summaryZh": "...",
  "paragraphs": [
    { "jp": "...", "zh": "..." }
  ],
  "vocab": [
    { "word": "...", "reading": "...", "pos": "名詞", "meaning": "...", "level": "${assignedLevel}" }
  ],
  "grammar": [
    { "pattern": "...", "level": "${assignedLevel}", "connection": "...", "meaning": "...", "explanation": "...", "sourceSentence": "直接複製自 paragraphs 的完整日文原句", "example": "<ruby>...</ruby>（全新生活或職場例句）", "exampleZh": "全新例句繁體中文翻譯" }
  ],
  "quiz": [
    { "question": "この記事によると、何が話題になっていますか。", "options": ["日文選項1", "日文選項2", "日文選項3", "日文選項4"], "correctIndex": 0, "explanation": "繁體中文解析" }
  ]
}`;

  const parsed = await callGeminiJson(prompt);
  if (parsed.titleJp) parsed.titleJp = cleanJapaneseRubySpacing(parsed.titleJp);
  if (Array.isArray(parsed.paragraphs)) {
    parsed.paragraphs = parsed.paragraphs.map(p => ({
      ...p,
      jp: cleanJapaneseRubySpacing(fixCommonRubyMistakes(p.jp) || '')
    }));
  }
  const artLv = assignedLevel || normalizeJlptLevel(parsed.level, 'N3');
  parsed.level = artLv;
  parsed.levelLabel = LEVEL_LABELS[artLv] || parsed.levelLabel || `JLPT ${artLv}`;
  parsed.vocab = filterItemsByMinLevel(parsed.vocab || [], artLv);
  parsed.grammar = filterItemsByMinLevel(filterAndBindGrammarToArticle(parsed.grammar || [], parsed.paragraphs || []), artLv);
  if (Array.isArray(parsed.quiz)) {
    parsed.quiz = parsed.quiz.map(q => ({
      ...q,
      question: cleanJapaneseRubySpacing(fixCommonRubyMistakes(q?.question || '')),
      options: Array.isArray(q?.options) ? q.options.map(opt => cleanJapaneseRubySpacing(fixCommonRubyMistakes(opt || ''))) : []
    }));
  }

  let imageUrl = item.imageUrl || '';
  if (!imageUrl && item.link) {
    try {
      const pageResp = await fetch(item.link, {
        redirect: 'follow',
        headers: { 'User-Agent': 'Mozilla/5.0 NihongoNewsLab/1.0' },
        signal: AbortSignal.timeout(5000)
      });
      if (pageResp.ok) {
        const pageHtml = (await pageResp.text()).slice(0, 60000);
        const ogMatch =
          pageHtml.match(/<meta[^>]+property=["']og:image["'][^>]+content=["'](https:\/\/[^"']+)["']/i) ||
          pageHtml.match(/<meta[^>]+content=["'](https:\/\/[^"']+)["'][^>]+property=["']og:image["']/i) ||
          pageHtml.match(/<meta[^>]+name=["']twitter:image["'][^>]+content=["'](https:\/\/[^"']+)["']/i);
        const ogUrl = ogMatch ? decodeXmlEntities(ogMatch[1]) : '';
        if (ogUrl && !/lh3\.googleusercontent\.com|news\.google\.com|favicon|logo/i.test(ogUrl)) {
          imageUrl = ogUrl;
        }
      }
    } catch { /* ignore image fetch failures */ }
  }
  const slug = Buffer.from(item.link).toString('base64url').slice(-10);
  let lesson = {
    id: `nhk-${isoDate.replace(/-/g, '')}-${slug}`,
    sourceUrl: item.link,
    ...(imageUrl ? { imageUrl } : {}),
    ...parsed,
    date: isoDate
  };

  if (articleNeedsFuriganaRepair(lesson)) {
    try {
      lesson = await repairFuriganaForArticle(lesson);
    } catch (err) {
      console.warn(`[Furigana] repair failed for new lesson ${lesson.id}:`, err.message);
    }
  }
  if (articleNeedsQualityUpgrade(lesson)) {
    try {
      lesson = await repairStudySectionsForArticle(lesson);
    } catch { /* keep initial lesson if repair fails */ }
  }
  return lesson;
}

async function main() {
  const newsJsonPath = path.resolve('news.json');
  let existingArticles = [];
  if (fs.existsSync(newsJsonPath)) {
    try {
      const existing = JSON.parse(fs.readFileSync(newsJsonPath, 'utf-8'));
      if (Array.isArray(existing.articles)) existingArticles = existing.articles;
    } catch { /* ignore */ }
  }

  const sleep = (ms) => new Promise(r => setTimeout(r, ms));

  const saveCheckpoint = (articles) => {
    const sorted = [...articles]
      .sort((a, b) => (b.date || '').localeCompare(a.date || ''))
      .slice(0, 80);
    fs.writeFileSync(newsJsonPath, JSON.stringify({ updatedAt: new Date().toISOString(), articles: sorted }, null, 2), 'utf-8');
  };
  const deadlineMs = Date.now() + 3.5 * 60 * 1000; // 3.5 min soft budget for repair passes

  // Pass 1: Dedicated furigana repair (up to 12 newest missing-<ruby> articles per run)
  let furiganaFixedCount = 0;
  for (let i = 0; i < existingArticles.length && furiganaFixedCount < 12 && Date.now() < deadlineMs; i++) {
    if (articleNeedsFuriganaRepair(existingArticles[i])) {
      try {
        console.log(`[Furigana Pass] Checking: ${existingArticles[i].titleZh || existingArticles[i].id}`);
        const repaired = await repairFuriganaForArticle(existingArticles[i]);
        existingArticles[i] = repaired;
        furiganaFixedCount++;
        await sleep(1800);
      } catch (err) {
        console.warn(`[Furigana Pass] skipped ${existingArticles[i].id}:`, err.message);
        if (String(err.message || '').includes('429')) break; // stop pass on hard rate limit
      }
    }
  }
  if (furiganaFixedCount > 0) saveCheckpoint(existingArticles);

  // Pass 2: Upgrade quiz/grammar/vocab (up to 6 articles per run, only if budget remains)
  let repairedCount = 0;
  for (let i = 0; i < existingArticles.length && repairedCount < 6 && Date.now() < deadlineMs; i++) {
    const a = existingArticles[i];
    if (articleNeedsStudyUpgrade(a)) {
      try {
        console.log(`[Study Pass] Upgrading quiz/grammar/vocab for: ${a.titleZh || a.id}`);
        existingArticles[i] = await repairStudySectionsForArticle(a);
        repairedCount++;
        await sleep(2200);
      } catch (err) {
        console.warn(`[Study Pass] skipped ${a.id}:`, err.message);
        if (String(err.message || '').includes('429')) break;
      }
    }
  }
  if (repairedCount > 0) saveCheckpoint(existingArticles);

  const existingIds = new Set(existingArticles.map(a => a.id));
  const existingUrls = new Set(existingArticles.map(a => a.sourceUrl).filter(Boolean));

  const latestItems = await fetchLatestRssItems();
  const backfillItems = await fetchBackfillItemsForMissingDates(existingArticles);
  const combinedQueue = [...latestItems, ...backfillItems];
  console.log(`Queued ${latestItems.length} latest + ${backfillItems.length} backfill RSS items.`);

  const newLessons = [];
  let levelCursor = existingArticles.length % TARGET_LEVEL_CYCLE.length;
  for (const item of combinedQueue) {
    if (existingUrls.has(item.link)) {
      console.log(`Skipping already processed: ${item.title}`);
      continue;
    }
    const targetLevel = TARGET_LEVEL_CYCLE[levelCursor % TARGET_LEVEL_CYCLE.length];
    levelCursor++;
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        console.log(`Generating ${targetLevel} lesson (attempt ${attempt}) for: ${item.title}`);
        const lesson = await generateLessonFromNews(item, targetLevel);
        if (!existingIds.has(lesson.id)) {
          newLessons.push(lesson);
          existingIds.add(lesson.id);
          existingUrls.add(item.link);
        }
        await sleep(4500);
        break;
      } catch (err) {
        console.error(`Error generating lesson for "${item.title}":`, err.message);
        if (attempt === 1 && String(err.message || '').includes('429')) {
          console.log('Rate limited, waiting 15s before retry...');
          await sleep(15000);
        } else {
          break;
        }
      }
    }
  }

  const merged = [...newLessons, ...existingArticles]
    .sort((a, b) => (b.date || '').localeCompare(a.date || ''))
    .slice(0, 80);

  const output = {
    updatedAt: new Date().toISOString(),
    articles: merged
  };

  fs.writeFileSync(newsJsonPath, JSON.stringify(output, null, 2), 'utf-8');
  console.log(`Saved ${merged.length} articles to news.json (${newLessons.length} newly added, ${furiganaFixedCount} furigana-repaired, ${repairedCount} study-upgraded).`);
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
