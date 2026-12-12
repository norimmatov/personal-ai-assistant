# Shaxsiy AI Yordamchi — Uzbek AI Daily Navigator

Personal AI assistant & daily navigator monorepo optimized for task automation, study material parsing, financial management, and habit tracking.

---

## 1. Core Architecture

- **Backend**: Node.js + Express + TypeScript + Telegraf (Telegram Bot Framework).
- **Frontend**: React + Vite + Tailwind CSS (Responsive WebApp interface).
- **Database**: Supabase PostgreSQL with strict migration scripts (`supabase/schema.sql`).
- **Monorepo Structure**:
  ```text
  .
  ├── backend/           # Node.js Express server + Telegraf Bot
  │   ├── src/
  │   │   ├── index.ts   # Server initialization & route handlers
  │   ├── package.json
  │   └── tsconfig.json
  ├── frontend/          # React + Vite Web Application
  │   ├── src/
  │   │   ├── App.tsx    # Root component & theme provider
  │   │   ├── main.tsx   # Entry point
  │   │   └── index.css  # Night/Day color tokens & base styles
  │   ├── package.json
  │   └── tsconfig.json
  ├── supabase/
  │   └── schema.sql     # Supabase DB SQL migrations
  ├── .env.example       # Central environment variable template
  └── CLAUDE.md          # Architecture & developer reference guidelines
  ```

---

## 2. Asia/Tashkent Timezone Handling (UTC+5)

- Server environment strictly sets `process.env.TZ = 'Asia/Tashkent'` on boot.
- All timestamps stored in Supabase use `TIMESTAMPTZ` and format/parse relative to UTC+5.
- Notification dispatching, evening summary schedules, and 10-minute grace period checks strictly calculate time deltas against `Asia/Tashkent` local time.

---

## 3. Strict Telegram ID Guard (`ALLOWED_TELEGRAM_USER_ID`)

- System operates under strict **single-user access** guard.
- **Telegram Bot Middleware**: Checks `ctx.from?.id` against `ALLOWED_TELEGRAM_USER_ID`. If mismatch:
  ```text
  "Sizda kirish huquqi yo'q."
  ```
- **Web API Access Middleware**: Validates `x-telegram-user-id` header against `ALLOWED_TELEGRAM_USER_ID`. Non-matching callers receive HTTP `403 Forbidden`:
  ```json
  { "error": "Sizda kirish huquqi yo'q." }
  ```

---

## 4. Zero Manual Admin Panel Rule

- **No manual admin panel UI exists or will be built.**
- All preferences, task reschedules, settings (e.g. `notification_interval_minutes`, `theme_mode`, `evening_summary_time`) are parsed dynamically through natural language AI intents via the Telegram Bot or WebApp AI chat window.
- The `user_settings` table acts as the state store updated exclusively via AI intent handlers.

---

## 5. Free LLM Fallback + Lazy/Caching Rules

- **Fallback Cascade**: Primary AI parsing uses high-tier free LLM models (e.g., Gemini 1.5 Flash -> Groq Llama3 -> DeepSeek). If primary API limit or error occurs, request cascades to secondary provider automatically.
- **Lazy Material Status**: Academic subject materials (`subject_materials`) start in `lazy_status = 'unread'`. Deep AI extraction (notes generation, quiz JSON) is executed on-demand (lazy evaluation) and stored back in DB to prevent redundant API calls.
- **Caching**: AI responses for repeated routine queries are cached locally in memory or DB.

---

## 6. Outbox Notification Pattern

- Notifications are written to `notifications_queue` table (`status`: `'scheduled'`, `'sending'`, `'sent'`, `'failed'`, `'expired'`).
- A background worker reads `scheduled` outbox entries where `send_at <= NOW()`.
- Critical notifications (`is_critical = true`) receive priority retry logic (`retry_count`).
- Messages sent over Telegraf record `message_id` on successful delivery.

---

## 7. 10-Minute Grace Period Rule

- `grace_period_minutes` defaults to `10` minutes in `user_settings`.
- When a scheduled task time block arrives, the user receives a prompt. A 10-minute window allows the user to mark the task as done, delay it (`delay_minutes`), or skip it.
- If no response is recorded within the 10-minute grace window, the system automatically marks task state or triggers a follow-up intent check.

---

## 8. Multi-Agent Visual Loop

- Complex user requests (e.g., breaking a 30-day goal into daily micro-steps or parsing multi-page study guides) trigger an internal multi-agent loop:
  1. **Planner Agent**: Decomposes goal into 10–30 minute daily micro-steps.
  2. **Execution Agent**: Schedules steps into `schedules` and `goal_daily_steps`.
  3. **Visual Feedback Agent**: Generates real-time visual step updates for the WebApp UI.

---

## 9. Eye-Friendly Night/Day Color Tokens

- Color system defined in `frontend/src/index.css`:
  - **Night Mode (`[data-theme="night"]`)**:
    - `--bg`: `#111827` (Deep slate night)
    - `--fg`: `#fafafa` (Soft off-white)
    - `--primary`: `#60a5fa` (Non-glare sky blue)
    - `--card`: `#1e293b` (Muted dark container)
    - `--border`: `#374151`
  - **Day Mode (`[data-theme="day"]`)**:
    - `--bg`: `#fafafa` (Clean neutral light)
    - `--fg`: `#111827` (Dark slate text)
    - `--primary`: `#2563eb` (Vibrant blue)
    - `--card`: `#ffffff`
    - `--border`: `#e5e7eb`
- Respects `prefers-reduced-motion` and user theme preferences (`night`, `day`, `auto`).

---

## 10. Development & Build Instructions

```bash
# Install dependencies across all workspaces
npm install

# Run backend in dev mode
npm run dev:backend

# Run frontend in dev mode
npm run dev:frontend

# Verify TypeScript compilation across monorepo
npm run typecheck

# Build all packages
npm run build
```
