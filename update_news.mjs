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

function parseRssItems(xml, defaultCategory) {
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
    const isFresh = !isNaN(pubMs) && (Date.now() - pubMs) <= 7 * 24 * 60 * 60 * 1000;
    if (title && link && isFresh) {
      items.push({ title, link, pubDate, description: cleanDesc, defaultCategory, imageUrl: rssImageUrl });
    }
  }
  return items;
}

async function fetchLatestRssItems() {
  const all = [];
  for (const feed of FEEDS) {
    try {
      const resp = await fetch(feed.url, { headers: { 'User-Agent': 'NihongoNewsLab/1.0' } });
      if (!resp.ok) continue;
      const xml = await resp.text();
      const parsed = parseRssItems(xml, feed.defaultCategory);
      all.push(...parsed.slice(0, 3));
    } catch (err) {
      console.warn(`Failed to fetch ${feed.url}:`, err.message);
    }
  }
  // Deduplicate by link and sort newest-first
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

async function generateLessonFromNews(item) {
  const isoDate = item.pubDate && !isNaN(new Date(item.pubDate))
    ? new Date(item.pubDate).toISOString().slice(0, 10)
    : new Date().toISOString().slice(0, 10);

  const prompt = `你是一位專業的日語教師，請根據以下最新的 NHK 日本新聞標題與摘要，改寫成適合日語學習者的分級新聞研習教材，並以嚴格的 JSON 格式輸出。

新聞標題：${item.title}
新聞摘要：${item.description || item.title}
發布日期：${isoDate}
建議分類：${item.defaultCategory}

請遵守以下要求：
1. 判斷這則新聞最適合的 JLPT 難度（"N5" | "N4" | "N3" | "N2" | "N1"），並依該難度撰寫 3 段簡潔自然的日文新聞摘要。
2. 所有日文標題 (titleJp) 與內文 (paragraphs[].jp) 中的漢字，務必使用 HTML <ruby>漢字<rt>かんじ</rt></ruby> 標註假名。
3. 提供流暢的台灣繁體中文對照翻譯 (titleZh, summaryZh, paragraphs[].zh)。
4. 挑選 5-6 個重點單字 (vocab: word, reading, pos, meaning) 與 3 個重點文法 (grammar: pattern, connection, meaning, explanation, example)。
5. 設計 3 題 JLPT 風格的日文閱讀理解單選題 (quiz: question, options[4個], correctIndex[0-3], explanation[繁體中文解析])。
6. category 請從以下擇一："社會"、"科技"、"文化"、"經濟"、"生活"、"國際"、"體育"、"娛樂"。
7. levelLabel 格式範例："JLPT N3・中級"。

請回傳符合以下結構的單一 JSON 物件：
{
  "level": "N3",
  "levelLabel": "JLPT N3・中級",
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
    { "word": "...", "reading": "...", "pos": "名詞", "meaning": "..." }
  ],
  "grammar": [
    { "pattern": "...", "connection": "...", "meaning": "...", "explanation": "...", "example": "..." }
  ],
  "quiz": [
    { "question": "...", "options": ["...", "...", "...", "..."], "correctIndex": 0, "explanation": "..." }
  ]
}`;

  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent?key=${GEMINI_API_KEY}`;
  const resp = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [{ parts: [{ text: prompt }] }],
      generationConfig: {
        responseMimeType: 'application/json',
        temperature: 0.3
      }
    })
  });

  if (!resp.ok) {
    const errText = await resp.text();
    throw new Error(`Gemini API error ${resp.status}: ${errText}`);
  }

  const data = await resp.json();
  const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text;
  if (!rawText) throw new Error('Empty Gemini response');

  const parsed = JSON.parse(rawText);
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
  return {
    id: `nhk-${isoDate.replace(/-/g, '')}-${slug}`,
    sourceUrl: item.link,
    ...(imageUrl ? { imageUrl } : {}),
    ...parsed
  };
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

  const existingIds = new Set(existingArticles.map(a => a.id));
  const existingUrls = new Set(existingArticles.map(a => a.sourceUrl).filter(Boolean));

  const rssItems = await fetchLatestRssItems();
  console.log(`Fetched ${rssItems.length} latest NHK RSS items.`);

  const sleep = (ms) => new Promise(r => setTimeout(r, ms));
  const newLessons = [];
  for (const item of rssItems) {
    if (existingUrls.has(item.link)) {
      console.log(`Skipping already processed: ${item.title}`);
      continue;
    }
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        console.log(`Generating lesson (attempt ${attempt}) for: ${item.title}`);
        const lesson = await generateLessonFromNews(item);
        if (!existingIds.has(lesson.id)) {
          newLessons.push(lesson);
        }
        await sleep(4500);
        break;
      } catch (err) {
        console.error(`Error generating lesson for "${item.title}":`, err.message);
        if (attempt === 1 && err.message.includes('429')) {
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
    .slice(0, 40);

  const output = {
    updatedAt: new Date().toISOString(),
    articles: merged
  };

  fs.writeFileSync(newsJsonPath, JSON.stringify(output, null, 2), 'utf-8');
  console.log(`Saved ${merged.length} articles to news.json (${newLessons.length} newly added).`);
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
