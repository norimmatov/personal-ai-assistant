-- ============================================================================
-- Personal Uzbek AI Daily Navigator - PostgreSQL Database Schema (Supabase)
-- Timezone context: Asia/Tashkent (UTC+5)
-- Note: NO manual admin panel exists or is allowed. All user settings are updated
-- dynamically via AI intent parsing and natural language commands.
-- ============================================================================

-- Enable required extensions
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

-- Helper function for setting updated_at timestamps
CREATE OR REPLACE FUNCTION update_updated_at_column()
RETURNS TRIGGER AS $$
BEGIN
   NEW.updated_at = NOW();
   RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- ----------------------------------------------------------------------------
-- 1. USER SETTINGS
-- Zero manual admin panel rule: Settings are modified strictly via AI intent handling.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS user_settings (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    telegram_user_id BIGINT UNIQUE NOT NULL,
    notification_interval_minutes INT NOT NULL DEFAULT 30 CHECK (notification_interval_minutes IN (30, 60)),
    theme_mode TEXT NOT NULL DEFAULT 'night' CHECK (theme_mode IN ('night', 'day', 'auto')),
    evening_summary_time TIME NOT NULL DEFAULT '21:00:00',
    grace_period_minutes INT NOT NULL DEFAULT 10,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

COMMENT ON TABLE user_settings IS 'User configuration managed exclusively via AI intents; no manual admin panel UI.';

-- ----------------------------------------------------------------------------
-- 2. SCHEDULES (Time blocks & Task Management)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS schedules (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    telegram_user_id BIGINT NOT NULL,
    task TEXT NOT NULL,
    start_time TIMESTAMPTZ NOT NULL,
    end_time TIMESTAMPTZ,
    location TEXT,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'done', 'delayed', 'skipped')),
    delay_minutes INT DEFAULT 0,
    energy_level TEXT CHECK (energy_level IN ('high', 'medium', 'low')),
    motivation_text TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_schedules_user_time ON schedules(telegram_user_id, start_time);
CREATE INDEX IF NOT EXISTS idx_schedules_status ON schedules(status);

-- ----------------------------------------------------------------------------
-- 3. NOTIFICATIONS QUEUE (Outbox Pattern)
-- Robust notification queue with retry counts, critical flag, and delivery state tracking.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS notifications_queue (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    telegram_user_id BIGINT NOT NULL,
    payload JSONB NOT NULL,
    send_at TIMESTAMPTZ NOT NULL,
    status TEXT NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled', 'sending', 'sent', 'failed', 'expired')),
    message_id BIGINT,
    retry_count INT NOT NULL DEFAULT 0,
    is_critical BOOLEAN NOT NULL DEFAULT FALSE,
    error_log TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_notifications_queue_status_send_at ON notifications_queue(status, send_at);
CREATE UNIQUE INDEX IF NOT EXISTS idx_notifications_queue_user_send_payload
    ON notifications_queue(telegram_user_id, send_at, payload);

-- ----------------------------------------------------------------------------
-- 4. ACADEMIC: SUBJECTS, SUBJECT MATERIALS & EXAMS/ASSIGNMENTS
-- Subject materials use lazy status ('unread' | 'analyzed') for lazy AI processing.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS subjects (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    telegram_user_id BIGINT NOT NULL,
    name TEXT NOT NULL,
    code TEXT,
    description TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS subject_materials (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    subject_id UUID NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    lazy_status TEXT NOT NULL DEFAULT 'unread' CHECK (lazy_status IN ('unread', 'analyzed')),
    file_url TEXT,
    ai_notes TEXT,
    quiz_json JSONB,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_materials_lazy_status ON subject_materials(lazy_status);

CREATE TABLE IF NOT EXISTS exams_assignments (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    subject_id UUID NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    type TEXT NOT NULL CHECK (type IN ('exam', 'assignment', 'quiz', 'project')),
    due_date TIMESTAMPTZ NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'submitted', 'graded', 'passed', 'failed')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_exams_assignments_due_date ON exams_assignments(due_date);

-- ----------------------------------------------------------------------------
-- 5. GOALS & DAILY MICRO-STEPS
-- Daily steps are strictly 10-30 min micro-tasks building habits and streaks.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS goals (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    telegram_user_id BIGINT NOT NULL,
    title TEXT NOT NULL,
    description TEXT,
    target_date DATE,
    streak_count INT NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS goal_daily_steps (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    goal_id UUID NOT NULL REFERENCES goals(id) ON DELETE CASCADE,
    step_title TEXT NOT NULL,
    duration_minutes INT NOT NULL DEFAULT 15 CHECK (duration_minutes >= 10 AND duration_minutes <= 30),
    date DATE NOT NULL,
    is_completed BOOLEAN NOT NULL DEFAULT FALSE,
    completed_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_goal_daily_steps_date ON goal_daily_steps(date);

-- ----------------------------------------------------------------------------
-- 6. FINANCE & DEBTS
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS finance_transactions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    telegram_user_id BIGINT NOT NULL,
    type TEXT NOT NULL CHECK (type IN ('income', 'expense')),
    category TEXT NOT NULL,
    source TEXT,
    amount NUMERIC(15, 2) NOT NULL,
    currency VARCHAR(3) NOT NULL DEFAULT 'UZS',
    transaction_date TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    description TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_finance_user_date ON finance_transactions(telegram_user_id, transaction_date);

CREATE TABLE IF NOT EXISTS debts (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    telegram_user_id BIGINT NOT NULL,
    type TEXT NOT NULL CHECK (type IN ('lent', 'borrowed')),
    person_name TEXT NOT NULL,
    total_amount NUMERIC(15, 2) NOT NULL,
    remaining_amount NUMERIC(15, 2) NOT NULL,
    due_date DATE,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'partial', 'settled')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ----------------------------------------------------------------------------
-- 7. BRAIN DUMPS & DAILY LOGS
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS brain_dumps (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    telegram_user_id BIGINT NOT NULL,
    raw_text TEXT NOT NULL,
    processed BOOLEAN NOT NULL DEFAULT FALSE,
    extracted_intent JSONB,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS daily_logs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    telegram_user_id BIGINT NOT NULL,
    log_date DATE NOT NULL,
    summary TEXT,
    mood TEXT,
    productivity_score INT CHECK (productivity_score BETWEEN 1 AND 10),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_daily_logs_user_date ON daily_logs(telegram_user_id, log_date);

-- ----------------------------------------------------------------------------
-- 8. CACHED VISUALS (for study loop visual generation)
-- Stores generated visuals (Mermaid diagrams, flowcharts, image prompts)
-- to avoid redundant API calls
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS cached_visuals (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    material_id UUID NOT NULL REFERENCES subject_materials(id) ON DELETE CASCADE,
    visual_type TEXT NOT NULL, -- 'rasm', 'diagramma', 'flowchart', 'barcha vizuallar'
    visual_data TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_cached_visuals_material ON cached_visuals(material_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_cached_visuals_material_type
    ON cached_visuals(material_id, visual_type);

-- Backend access uses the service-role key; browser/anon access is denied.
ALTER TABLE user_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE schedules ENABLE ROW LEVEL SECURITY;
ALTER TABLE notifications_queue ENABLE ROW LEVEL SECURITY;
ALTER TABLE subjects ENABLE ROW LEVEL SECURITY;
ALTER TABLE subject_materials ENABLE ROW LEVEL SECURITY;
ALTER TABLE exams_assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE goals ENABLE ROW LEVEL SECURITY;
ALTER TABLE goal_daily_steps ENABLE ROW LEVEL SECURITY;
ALTER TABLE finance_transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE debts ENABLE ROW LEVEL SECURITY;
ALTER TABLE brain_dumps ENABLE ROW LEVEL SECURITY;
ALTER TABLE daily_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE cached_visuals ENABLE ROW LEVEL SECURITY;

-- ----------------------------------------------------------------------------
-- AUTOMATIC UPDATED_AT TRIGGERS
-- ----------------------------------------------------------------------------
CREATE OR REPLACE TRIGGER trigger_user_settings_updated_at
    BEFORE UPDATE ON user_settings FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

CREATE OR REPLACE TRIGGER trigger_schedules_updated_at
    BEFORE UPDATE ON schedules FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

CREATE OR REPLACE TRIGGER trigger_notifications_queue_updated_at
    BEFORE UPDATE ON notifications_queue FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

CREATE OR REPLACE TRIGGER trigger_subject_materials_updated_at
    BEFORE UPDATE ON subject_materials FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

CREATE OR REPLACE TRIGGER trigger_debts_updated_at
    BEFORE UPDATE ON debts FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
