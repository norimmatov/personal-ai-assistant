# Shaxsiy AI Yordamchi — Uzbek AI Daily Navigator

Personal AI assistant & daily navigator monorepo optimized for task automation, study material parsing, financial management, and habit tracking. Built with **Node.js, Express, TypeScript, Telegraf, React, Vite, Tailwind CSS, Supabase PostgreSQL**, and free-tier LLMs (Gemini 1.5 Flash -> Groq Llama 3.3 -> OpenRouter).

---

## 🌟 Key Features

1. **Asia/Tashkent (UTC+5) Timezone Logic**: Strict handling of server environment and database timestamps.
2. **Strict Telegram ID Access Guard (`ALLOWED_TELEGRAM_USER_ID`)**: Single-user security. Non-matching callers receive HTTP 403 `Sizda kirish huquqi yo'q.`.
3. **Zero Manual Admin Panel Rule**: All preferences & schedule changes parsed dynamically via Telegram Bot or WebApp AI chat window.
4. **Outbox Pattern Notifications**: Asynchronous background outbox worker sending critical reminders via Telegraf.
5. **10-Minute Grace Period**: Task delay/completion prompt handling with auto-followup.
6. **Academic Subject Materials (Lazy Status)**: Materials start in `unread`; deep AI analysis & quizzes run on-demand (`analyzed`).
7. **Long-Term Goals & Daily 10–30 min Micro-Steps**: Automatic AI generation of daily 10-30 min habit steps and streak counters.
8. **Finance & Debt Ledger**: Period summaries (daily/weekly/monthly in UZS), income/expense breakdown, debt repayments, and AI-powered evening saving advice.
9. **Eye-Friendly Night/Day React WebApp**: Slate/graphite night mode (`#111622`), warm light day mode (`#F7F8FA`), and Telegram Mini App compatibility.

---

## 🚀 Free-Tier Deployment Setup ($0 Cost Target)

### 1. Database Setup (Supabase)
1. Create a free project at [supabase.com](https://supabase.com).
2. Go to **SQL Editor** and execute the contents of `supabase/schema.sql`.
3. Copy your project's `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` into the backend environment. Keep the service-role key private and never expose it to the frontend.

### 2. Backend Deployment (Render)
1. Fork or push this repo to GitHub.
2. Go to [render.com](https://render.com) -> New -> **Blueprint**.
3. Connect your repository — Render will automatically read `render.yaml`.
4. Set the environment variables in Render Dashboard:
   - `TZ`: `Asia/Tashkent`
   - `ALLOWED_TELEGRAM_USER_ID`: `your_telegram_id_here`
   - `SUPABASE_URL`: `https://xxx.supabase.co`
   - `SUPABASE_SERVICE_ROLE_KEY`: `your_supabase_service_role_key`
   - `TELEGRAM_BOT_TOKEN`: `your_bot_father_token`
   - `GEMINI_API_KEY`: `your_gemini_api_key`
   - `GROQ_API_KEY`: `your_groq_api_key` (optional fallback)
   - `OPENROUTER_API_KEY`: `your_openrouter_api_key` (optional fallback)

### 3. Frontend Deployment (Vercel)
1. Go to [vercel.com](https://vercel.com) -> Add New Project -> Import your GitHub repo.
2. Set Root Directory to `frontend`.
3. Add Environment Variable:
   - `VITE_ALLOWED_TELEGRAM_USER_ID`: `your_telegram_id_here`
4. Deploy! Vercel handles SPA routes and proxies `/api/*` to Render using `frontend/vercel.json`.

### 4. Background Worker Keep-Alive (UptimeRobot)
To prevent Render free tier from sleeping and trigger scheduled outbox ticks:
1. Register free account at [uptimerobot.com](https://uptimerobot.com).
2. Add new **HTTP(s) Monitor**:
   - **URL**: `https://your-backend-name.onrender.com/api/cron/tick`
   - **Monitoring Interval**: 5 minutes.

---

## 🛠 Local Development

```bash
# 1. Install dependencies across monorepo
npm install

# 2. Set environment variables in .env
cp .env.example .env

# 3. Run backend in dev mode
npm run dev:backend

# 4. Run frontend in dev mode
npm run dev:frontend

# 5. Typecheck across workspaces
npm run typecheck

# 6. Build production bundles
npm run build
```

---

## 📄 License
MIT License. Built for Personal Productivity & AI Automation.
