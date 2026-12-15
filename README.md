# 日語新聞研習社 (GitHub Pages + GitHub Actions 全自動每日更新版)

這個壓縮包內含：
- `index.html`：日語新聞學習網頁（會自動讀取同目錄的 `news.json`，支援深色模式、JLPT 篩選、假名標註、中文對照開關、單字本與文法本）
- `scripts/update_news.mjs`：自動抓取 NHK 最新新聞 RSS 並呼叫 Gemini API 生成 N1–N5 研習教材的腳本
- `.github/workflows/daily-news.yml`：每天台灣時間早上 07:00 自動執行並更新 `news.json` 的 GitHub Actions 排程

## 設定步驟（約 3 分鐘）

1. **上傳檔案到你的 GitHub Public 儲存庫**
   - 解壓縮此檔案後，將裡面所有檔案（包含隱藏資料夾 `.github`）上傳到你的 GitHub 儲存庫根目錄。
2. **設定免費的 Gemini API Key**
   - 前往 Google AI Studio (https://aistudio.google.com/apikey) 取得一組免費 API Key。
   - 回到你的 GitHub 儲存庫 → **Settings** → **Secrets and variables** → **Actions** → 點擊 **New repository secret**。
   - Name 填入 `GEMINI_API_KEY`，Secret 貼上你的金鑰後儲存。
3. **開啟 GitHub Pages 與測試執行**
   - 到 **Settings → Pages**，將 Branch 設為 `main`（`/ (root)`）並按 Save，即可取得公開網址。
   - 到儲存庫上方的 **Actions** 分頁 → 點選左側 **Daily NHK News Update** → 點擊右側 **Run workflow** 立即測試第一次自動抓取！之後每天早上 7 點就會自動更新。
