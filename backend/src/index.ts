import "reflect-metadata";
require("dotenv").config();

import express from "express";
import cors from "cors";
import { createClient } from "@supabase/supabase-js";
import { Telegraf } from "telegraf";
import { IntentHandler } from "./bot/intentHandler";
import { startOutboxWorker, handleCronTick, initializeAllSchedules, scheduleRoutineReminders } from "./workers/outboxWorker";
import { handleNavigatorCallback } from "./bot/navigatorHandler";
import { startExplainLoop, handleNotUnderstood, handleVisualCallback } from "./bot/studyLoopHandler";
import { GoalsService } from "./services/goalsService";
import { FinanceService } from "./services/financeService";

// =============================================================================
// Timezone Configuration: Asia/Tashkent (UTC+5) strict handling
// =============================================================================
process.env.TZ = "Asia/Tashkent";
const TASHKENT_TZ = "Asia/Tashkent";

console.log(`[Timezone] Initialized: ${TASHKENT_TZ} (UTC+5)`);

// =============================================================================
// Express Application Setup
// =============================================================================
const app = express();
const PORT: number = parseInt(process.env.PORT || "3000", 10);

// Strict Telegram User ID Guard
const ALLOWED_TELEGRAM_USER_ID: number = Number(process.env.ALLOWED_TELEGRAM_USER_ID);
if (isNaN(ALLOWED_TELEGRAM_USER_ID)) {
  console.error("[FATAL] ALLOWED_TELEGRAM_USER_ID is not a valid number in .env");
  process.exit(1);
}
console.log(`[Access Control] Allowed Telegram User ID: ${ALLOWED_TELEGRAM_USER_ID}`);

// Middleware for timezone-aware request logging
app.use((req: express.Request, res: express.Response, next: express.NextFunction) => {
  // Ensure request timestamps are treated as Asia/Tashkent
  req.headers["x-request-tz"] = TASHKENT_TZ;
  next();
});

// CORS configuration
app.use(
  cors({
    origin: process.env.CORS_ORIGIN || "*",
    methods: ["GET", "POST", "PUT", "DELETE"],
    allowedHeaders: ["Content-Type", "Authorization", "x-request-tz"],
  })
);

// JSON body parser with strict size limit
app.use(express.json({ limit: "10mb" }));

// Health check endpoint
app.get("/health", (req: express.Request, res: express.Response) => {
  res.json({
    status: "ok",
    timezone: process.env.TZ,
    allowed_telegram_user_id: ALLOWED_TELEGRAM_USER_ID,
  });
});

// =============================================================================
// Telegram Bot Integration
// =============================================================================
const supabase = createClient(
  process.env.SUPABASE_URL!,
  process.env.SUPABASE_ANON_KEY!
);

const telegramBot = new Telegraf(process.env.TELEGRAM_BOT_TOKEN!);

// Apply strict Telegram access guard to the bot
telegramBot.use(async (ctx, next) => {
  const userId = ctx.from?.id ?? 0;
  if (userId !== ALLOWED_TELEGRAM_USER_ID) {
    // Block all non-allowed users with the required message
    await ctx.reply("Sizda kirish huquqi yo'q.");
    return; // Stop processing completely
  }
  await next();
});

telegramBot.command("start", (ctx) => {
  ctx.reply(
    `Xush kelibsiz! Sizga AI yordamchi xizmatimiz hammaga tayyor.\n\n` +
      `Qoidasi: faqat ruxsat etilgan Telegram ID ${ALLOWED_TELEGRAM_USER_ID} ga kirish mumkin.\n\n` +
      "Buyruqlar: /help, /schedule, /settings, /daily-log, /finance"
  );
});

telegramBot.command("help", (ctx) => {
  ctx.reply(
    "Avilable commands:\n" +
      "/schedule - Qo'shish/korish jadval\n" +
      "/settings - AI bilan o'z oyna ishlarini tahrirlash\n" +
      "/daily-log - Kunlik hisobot qo'shish\n" +
      "/finance - Qarz/chipta boshqarish\n" +
      "/help - Yordam"
  );
});

telegramBot.launch();

// Handle text messages with multi-intent parsing
telegramBot.on("text", (ctx) => {
  // The ALLOWED_TELEGRAM_USER_ID middleware already guards this
  const text = (ctx.update as any)?.message?.text || '';
  if (text.trim()) {
    IntentHandler.handleTextMessage(ctx, text);
  }
});

// Handle voice messages with multi-intent parsing
telegramBot.on("voice", async (ctx) => {
  // The ALLOWED_TELEGRAM_USER_ID middleware already guards this
  const file = (ctx.update as any)?.message?.voice;
  if (file) {
    IntentHandler.handleVoiceMessage(ctx, file.file_id);
  }
});

// Handle confirmation button callbacks
telegramBot.action(/intent_(confirm|cancel)/, (ctx) => {
  IntentHandler.handleCallback(ctx);
});

// Handle navigator callbacks (routine reminders, grace period, energy levels)
telegramBot.action(/nav_(done|delay|skip|5min|energy)_/, (ctx) => {
  handleNavigatorCallback(ctx);
});

// Handle grace period callbacks
telegramBot.action(/grace_(done|delay|skip)_/, (ctx) => {
  handleNavigatorCallback(ctx);
});

// --- Study Loop Callbacks ---

// Study understood / not understood
telegramBot.action(/study_understood_(.+)/, (ctx) => {
  const materialId = ctx.match![1];
  ctx.reply(`✅ ${materialId} mavzusida tushunladingiz!`).then(() => {
    ctx.answerCbQuery('Tushundu');
  });
});

telegramBot.action(/study_not_understood_(.+)/, (ctx) => {
  const materialId = ctx.match![1];
  handleNotUnderstood(ctx, materialId, 'noma').then(() => {
    ctx.answerCbQuery();
  });
});

// Visual format selectors
telegramBot.action(/vis_image_(.+)/, (ctx) => {
  const materialId = ctx.match![1];
  handleVisualCallback(ctx, materialId, 'image').then(() => {
    ctx.answerCbQuery();
  });
});

telegramBot.action(/vis_diagram_(.+)/, (ctx) => {
  const materialId = ctx.match![1];
  handleVisualCallback(ctx, materialId, 'diagram').then(() => {
    ctx.answerCbQuery();
  });
});

telegramBot.action(/vis_flowchart_(.+)/, (ctx) => {
  const materialId = ctx.match![1];
  handleVisualCallback(ctx, materialId, 'flowchart').then(() => {
    ctx.answerCbQuery();
  });
});

telegramBot.action(/vis_all_(.+)/, (ctx) => {
  const materialId = ctx.match![1];
  handleVisualCallback(ctx, materialId, 'all').then(() => {
    ctx.answerCbQuery();
  });
});

// Error handling for bot
telegramBot.catch((err) => {
  console.error("[Telegram Bot Error]", err);
});

// =============================================================================
// Express Routes for Web API
// =============================================================================
// Auth middleware for Web API - strict Telegram ID check
const webAuth = (req: express.Request, res: express.Response, next: express.NextFunction) => {
  const telegramUserId = Number(req.headers["x-telegram-user-id"]);
  if (isNaN(telegramUserId) || telegramUserId !== ALLOWED_TELEGRAM_USER_ID) {
    console.warn(`[Web API Access Denied]: user ID ${telegramUserId}`);
    return res.status(403).json({ error: "Sizda kirish huquqi yo'q." });
  }
  next();
};

// Health endpoint for Web API
app.get("/api/health", webAuth, (req: express.Request, res: express.Response) => {
  res.json({
    status: "ok",
    timezone: process.env.TZ,
    user_id: ALLOWED_TELEGRAM_USER_ID,
  });
});

// --- User Settings (AI intent driven only) ---
app.get("/api/settings", webAuth, async (req: express.Request, res: express.Response) => {
  try {
    const { data, error } = await supabase
      .from("user_settings")
      .select("*")
      .eq("telegram_user_id", ALLOWED_TELEGRAM_USER_ID)
      .single();

    if (error) throw error;
    res.json(data);
  } catch (err) {
    console.error("[Settings Fetch Error]", err);
    res.status(500).json({ error: "Sozlamalar yuklanmadi." });
  }
});

app.patch("/api/settings", webAuth, async (req: express.Request, res: express.Response) => {
  try {
    const { notification_interval_minutes, theme_mode, evening_summary_time, grace_period_minutes } = req.body;

    // Validate allowed values
    if (notification_interval_minutes && !([30, 60] as number[]).includes(notification_interval_minutes)) {
      return res.status(400).json({ error: "notification_interval_minutes 30 yoki 60 bo'lishi kerak." });
    }
    if (theme_mode && !["night", "day", "auto"].includes(theme_mode)) {
      return res.status(400).json({ error: "theme_mode 'night' | 'day' | 'auto' bo'lishi kerak." });
    }
    if (grace_period_minutes && grace_period_minutes < 1) {
      return res.status(400).json({ error: "grace_period_minutes 1 dan kichik bo'lmasligi kerak." });
    }

    const { data, error } = await supabase
      .from("user_settings")
      .upsert(
        {
          telegram_user_id: ALLOWED_TELEGRAM_USER_ID,
          ...(notification_interval_minutes && { notification_interval_minutes }),
          ...(theme_mode && { theme_mode }),
          ...(evening_summary_time && { evening_summary_time }),
          ...(grace_period_minutes && { grace_period_minutes }),
        },
        { onConflict: "telegram_user_id" }
      )
      .select()
      .single();

    if (error) throw error;
    res.json(data);
  } catch (err) {
    console.error("[Settings Update Error]", err);
    res.status(500).json({ error: "Sozlamalar saqlanmadi." });
  }
});

// --- Schedules ---
app.get("/api/schedules", webAuth, async (req: express.Request, res: express.Response) => {
  try {
    const { data, error } = await supabase
      .from("schedules")
      .select("*")
      .eq("telegram_user_id", ALLOWED_TELEGRAM_USER_ID)
      .order("start_time", { ascending: true });

    if (error) throw error;
    res.json(data);
  } catch (err) {
    console.error("[Schedules Fetch Error]", err);
    res.status(500).json({ error: "Jadval yuklanmadi." });
  }
});

app.post("/api/schedules", webAuth, async (req: express.Request, res: express.Response) => {
  try {
    const { task, start_time, end_time, location, status, delay_minutes, energy_level, motivation_text } = req.body;

    if (!task) {
      return res.status(400).json({ error: "Task majburiy maydon." });
    }

    const { data, error } = await supabase
      .from("schedules")
      .insert({
        telegram_user_id: ALLOWED_TELEGRAM_USER_ID,
        task,
        start_time: start_time || new Date(),
        end_time,
        location,
        status: status || "pending",
        delay_minutes: delay_minutes ?? 0,
        energy_level,
        motivation_text,
      })
      .select()
      .single();

    if (error) throw error;

    // Schedule routine reminders for this new schedule
    if (data && (data.status === 'pending' || !data.status)) {
      await scheduleRoutineReminders(data);
    }

    res.json(data);
  } catch (err) {
    console.error("[Schedules Create Error]", err);
    res.status(500).json({ error: "Jadval qo'shilmadi." });
  }
});

// --- Notifications Queue (Outbox Pattern) ---
app.get("/api/notifications", webAuth, async (req: express.Request, res: express.Response) => {
  try {
    const { data, error } = await supabase
      .from("notifications_queue")
      .select("*")
      .eq("telegram_user_id", ALLOWED_TELEGRAM_USER_ID)
      .order("send_at", { ascending: true });

    if (error) throw error;
    res.json(data);
  } catch (err) {
    console.error("[Notifications Fetch Error]", err);
    res.status(500).json({ error: "Habarlar yuklanmadi." });
  }
});

app.post("/api/notifications", webAuth, async (req: express.Request, res: express.Response) => {
  try {
    const { payload, send_at, is_critical } = req.body;

    if (!payload || !send_at) {
      return res.status(400).json({ error: "payload va send_at majburiy." });
    }

    const { data, error } = await supabase
      .from("notifications_queue")
      .upsert(
        {
          telegram_user_id: ALLOWED_TELEGRAM_USER_ID,
          payload,
          send_at: new Date(send_at),
          status: "scheduled",
          is_critical: is_critical ?? false,
          retry_count: 0,
        },
        { onConflict: "telegram_user_id,send_at,payload" }
      )
      .select()
      .single();

    if (error) throw error;
    res.json(data);
  } catch (err) {
    console.error("[Notifications Create Error]", err);
    res.status(500).json({ error: "Habar yaratilmadi." });
  }
});

// --- Cron Tick Endpoint (for UptimeRobot/external cron) ---
// No auth required - can be called by external monitoring services
app.get("/api/cron/tick", async (req: express.Request, res: express.Response) => {
  try {
    await handleCronTick(req, res);
  } catch (err) {
    console.error("[Cron Tick Error]", err);
    res.status(500).json({ error: "Cron tick failed" });
  }
});

// --- Subjects & Materials ---
app.get("/api/subjects", webAuth, async (req: express.Request, res: express.Response) => {
  try {
    const { data, error } = await supabase
      .from("subjects")
      .select("*")
      .eq("telegram_user_id", ALLOWED_TELEGRAM_USER_ID);

    if (error) throw error;
    res.json(data);
  } catch (err) {
    console.error("[Subjects Fetch Error]", err);
    res.status(500).json({ error: "Fanlar yuklanmadi." });
  }
});

app.get("/api/subject-materials", webAuth, async (req: express.Request, res: express.Response) => {
  try {
    const { data, error } = await supabase
      .from("subject_materials")
      .select("*")
      .eq("telegram_user_id", ALLOWED_TELEGRAM_USER_ID)
      .order("lazy_status", { ascending: true });

    if (error) throw error;
    res.json(data);
  } catch (err) {
    console.error("[Subject Materials Fetch Error]", err);
    res.status(500).json({ error: "Fanmaterialar yuklanmadi." });
  }
});

app.patch("/api/subject-materials/:id", webAuth, async (req: express.Request, res: express.Response) => {
  try {
    const { id } = req.params;
    const { lazy_status, ai_notes, quiz_json } = req.body;

    const updates: any = { telegram_user_id: ALLOWED_TELEGRAM_USER_ID };
    if (lazy_status) updates.lazy_status = lazy_status;
    if (ai_notes) updates.ai_notes = ai_notes;
    if (quiz_json) updates.quiz_json = quiz_json;

    const { data, error } = await supabase
      .from("subject_materials")
      .update(updates)
      .eq("id", id)
      .select()
      .single();

    if (error) throw error;
    res.json(data);
  } catch (err) {
    console.error("[Subject Materials Update Error]", err);
    res.status(500).json({ error: "Fanmaterial yangilanmadi." });
  }
});

// --- Exams & Assignments ---
app.get("/api/exams-assignments", webAuth, async (req: express.Request, res: express.Response) => {
  try {
    const { data, error } = await supabase
      .from("exams_assignments")
      .select("*")
      .eq("telegram_user_id", ALLOWED_TELEGRAM_USER_ID)
      .order("due_date", { ascending: true });

    if (error) throw error;
    res.json(data);
  } catch (err) {
    console.error("[Exams/Assignments Fetch Error]", err);
    res.status(500).json({ error: "Sualar/tanlovlar yuklanmadi." });
  }
});

app.post("/api/exams-assignments", webAuth, async (req: express.Request, res: express.Response) => {
  try {
    const { title, type, due_date } = req.body;

    if (!title || !type || !due_date) {
      return res.status(400).json({ error: "Title, type va due_date majburiy." });
    }

    const { data, error } = await supabase
      .from("exams_assignments")
      .insert({
        telegram_user_id: ALLOWED_TELEGRAM_USER_ID,
        title,
        type,
        due_date: new Date(due_date),
        status: "pending",
      })
      .select()
      .single();

    if (error) throw error;
    res.json(data);
  } catch (err) {
    console.error("[Exams/Assignments Create Error]", err);
    res.status(500).json({ error: "Sual/tanlov qo'shilmadi." });
  }
});

// --- Goals & Daily Micro-Steps (using GoalsService) ---
app.get("/api/goals", webAuth, async (req: express.Request, res: express.Response) => {
  try {
    const goals = await GoalsService.getGoals(ALLOWED_TELEGRAM_USER_ID);
    res.json(goals);
  } catch (err) {
    console.error("[Goals Fetch Error]", err);
    res.status(500).json({ error: "Maqsadlar yuklanmadi." });
  }
});

app.post("/api/goals", webAuth, async (req: express.Request, res: express.Response) => {
  try {
    const { title, description, target_date } = req.body;

    if (!title) {
      return res.status(400).json({ error: "Title majburiy." });
    }

    const goal = await GoalsService.createGoal(ALLOWED_TELEGRAM_USER_ID, {
      title,
      description,
      target_date,
    });
    res.json(goal);
  } catch (err) {
    console.error("[Goals Create Error]", err);
    res.status(500).json({ error: "Maqsad qo'shilmadi." });
  }
});

app.get("/api/goals/:goal_id/daily-steps", webAuth, async (req: express.Request, res: express.Response) => {
  try {
    const { goal_id } = req.params;
    const steps = await GoalsService.getDailySteps(goal_id);
    res.json(steps);
  } catch (err) {
    console.error("[Daily Steps Fetch Error]", err);
    res.status(500).json({ error: "Kunlik qadamlar yuklanmadi." });
  }
});

app.post("/api/goals/:goal_id/daily-steps", webAuth, async (req: express.Request, res: express.Response) => {
  try {
    const { goal_id } = req.params;
    const { step_title, duration_minutes, date } = req.body;

    if (!step_title) {
      return res.status(400).json({ error: "Step title majburiy." });
    }

    const duration = Math.max(10, Math.min(30, duration_minutes ?? 15));

    const { data, error } = await supabase
      .from("goal_daily_steps")
      .insert({
        goal_id,
        step_title,
        duration_minutes: duration,
        date: date || new Date().toISOString().split("T")[0],
        is_completed: false,
      })
      .select()
      .single();

    if (error) throw error;
    res.json(data);
  } catch (err) {
    console.error("[Daily Steps Create Error]", err);
    res.status(500).json({ error: "Kunlik qadam qo'shilmadi." });
  }
});

// Complete a daily step
app.patch("/api/goals/steps/:step_id/complete", webAuth, async (req: express.Request, res: express.Response) => {
  try {
    const { step_id } = req.params;
    const step = await GoalsService.completeDailyStep(step_id, ALLOWED_TELEGRAM_USER_ID);
    res.json(step);
  } catch (err: any) {
    console.error("[Daily Step Complete Error]", err);
    if (err.message.includes("huquqi yo'q") || err.message.includes("topilmadi")) {
      return res.status(403).json({ error: err.message });
    }
    res.status(500).json({ error: "Qadam tugatilmadi." });
  }
});

// Get today's steps across all goals
app.get("/api/goals/today/steps", webAuth, async (req: express.Request, res: express.Response) => {
  try {
    const steps = await GoalsService.getTodaysSteps(ALLOWED_TELEGRAM_USER_ID);
    res.json(steps);
  } catch (err) {
    console.error("[Today Steps Fetch Error]", err);
    res.status(500).json({ error: "Bugungi qadamlar yuklanmadi." });
  }
});

// Get goal progress summary
app.get("/api/goals/:goal_id/progress", webAuth, async (req: express.Request, res: express.Response) => {
  try {
    const { goal_id } = req.params;
    const progress = await GoalsService.getGoalProgress(goal_id);
    res.json(progress);
  } catch (err) {
    console.error("[Goal Progress Error]", err);
    res.status(500).json({ error: "Maqsad progressi yuklanmadi." });
  }
});

// Regenerate daily steps for a goal
app.post("/api/goals/:goal_id/regenerate-steps", webAuth, async (req: express.Request, res: express.Response) => {
  try {
    const { goal_id } = req.params;
    const { title, description, target_date } = req.body;
    const steps = await GoalsService.regenerateDailySteps(goal_id, { title, description, target_date });
    res.json(steps);
  } catch (err) {
    console.error("[Regenerate Steps Error]", err);
    res.status(500).json({ error: "Qadamlar yangilanmadi." });
  }
});

// --- Finance Transactions (using FinanceService) ---
app.get("/api/finance-transactions", webAuth, async (req: express.Request, res: express.Response) => {
  try {
    const { type, startDate, endDate, limit } = req.query;
    const transactions = await FinanceService.getTransactions(ALLOWED_TELEGRAM_USER_ID, {
      type: type as "income" | "expense" | undefined,
      startDate: startDate as string | undefined,
      endDate: endDate as string | undefined,
      limit: limit ? parseInt(limit as string, 10) : undefined,
    });
    res.json(transactions);
  } catch (err) {
    console.error("[Finance Transactions Fetch Error]", err);
    res.status(500).json({ error: "Moliyaviy operations yuklanmadi." });
  }
});

app.post("/api/finance-transactions", webAuth, async (req: express.Request, res: express.Response) => {
  try {
    const { type, category, source, amount, description } = req.body;

    if (!type || !category || amount === undefined) {
      return res.status(400).json({ error: "type, category va amount majburiy." });
    }

    if (!["income", "expense"].includes(type)) {
      return res.status(400).json({ error: "type 'income' yoki 'expense' bo'lishi kerak." });
    }

    const transaction = await FinanceService.createTransaction(ALLOWED_TELEGRAM_USER_ID, {
      type,
      category,
      source,
      amount: Number(amount),
      description,
    });
    res.json(transaction);
  } catch (err) {
    console.error("[Finance Transactions Create Error]", err);
    res.status(500).json({ error: "Moliyaviy operatsiya qo'shilmadi." });
  }
});

// Finance Summary (daily, weekly, monthly with breakdowns)
app.get("/api/finance/summary", webAuth, async (req: express.Request, res: express.Response) => {
  try {
    const summary = await FinanceService.getFinanceSummary(ALLOWED_TELEGRAM_USER_ID);
    res.json(summary);
  } catch (err) {
    console.error("[Finance Summary Error]", err);
    res.status(500).json({ error: "Moliyaviy xulosa yuklanmadi." });
  }
});

// Financial Advice (AI-generated evening reflection)
app.get("/api/finance/advice", webAuth, async (req: express.Request, res: express.Response) => {
  try {
    const advice = await FinanceService.generateFinancialAdvice(ALLOWED_TELEGRAM_USER_ID);
    res.json(advice);
  } catch (err) {
    console.error("[Finance Advice Error]", err);
    res.status(500).json({ error: "Moliyaviy maslahat yaratilmadi." });
  }
});

// --- Debts (using FinanceService) ---
app.get("/api/debts", webAuth, async (req: express.Request, res: express.Response) => {
  try {
    const debts = await FinanceService.getDebts(ALLOWED_TELEGRAM_USER_ID);
    res.json(debts);
  } catch (err) {
    console.error("[Debts Fetch Error]", err);
    res.status(500).json({ error: "Qarzlar yuklanmadi." });
  }
});

app.post("/api/debts", webAuth, async (req: express.Request, res: express.Response) => {
  try {
    const { type, person_name, total_amount, remaining_amount, due_date } = req.body;

    if (!type || !person_name || total_amount === undefined) {
      return res.status(400).json({ error: "type, person_name va total_amount majburiy." });
    }

    if (!["lent", "borrowed"].includes(type)) {
      return res.status(400).json({ error: "type 'lent' yoki 'borrowed' bo'lishi kerak." });
    }

    const debt = await FinanceService.createDebt(ALLOWED_TELEGRAM_USER_ID, {
      type,
      person_name,
      total_amount: Number(total_amount),
      remaining_amount: remaining_amount !== undefined ? Number(remaining_amount) : undefined,
      due_date,
    });
    res.json(debt);
  } catch (err) {
    console.error("[Debts Create Error]", err);
    res.status(500).json({ error: "Qarz qo'shilmadi." });
  }
});

// Repay debt (partial or full)
app.post("/api/debts/:debt_id/repay", webAuth, async (req: express.Request, res: express.Response) => {
  try {
    const { debt_id } = req.params;
    const { amount, description } = req.body;

    if (!amount || amount <= 0) {
      return res.status(400).json({ error: "amount majburiy va 0 dan katta bo'lishi kerak." });
    }

    const debt = await FinanceService.repayDebt(debt_id, ALLOWED_TELEGRAM_USER_ID, {
      amount: Number(amount),
      description,
    });
    res.json(debt);
  } catch (err: any) {
    console.error("[Debt Repay Error]", err);
    if (err.message.includes("huquqi yo'q") || err.message.includes("topilmadi") || err.message.includes("katta")) {
      return res.status(400).json({ error: err.message });
    }
    res.status(500).json({ error: "Qarz qaytarilmadi." });
  }
});

// Debt summary for dashboard
app.get("/api/debts/summary", webAuth, async (req: express.Request, res: express.Response) => {
  try {
    const summary = await FinanceService.getDebtSummary(ALLOWED_TELEGRAM_USER_ID);
    res.json(summary);
  } catch (err) {
    console.error("[Debt Summary Error]", err);
    res.status(500).json({ error: "Qarz xulosasi yuklanmadi." });
  }
});

// --- Brain Dumps ---
app.post("/api/brain-dumps", webAuth, async (req: express.Request, res: express.Response) => {
  try {
    const { raw_text } = req.body;

    if (!raw_text) {
      return res.status(400).json({ error: "raw_text majburiy." });
    }

    const { data, error } = await supabase
      .from("brain_dumps")
      .insert({
        telegram_user_id: ALLOWED_TELEGRAM_USER_ID,
        raw_text,
        processed: false,
      })
      .select()
      .single();

    if (error) throw error;
    res.json(data);
  } catch (err) {
    console.error("[Brain Dumps Create Error]", err);
    res.status(500).json({ error: "Brain dump yaratilmadi." });
  }
});

// --- Daily Logs ---
app.post("/api/daily-logs", webAuth, async (req: express.Request, res: express.Response) => {
  try {
    const { log_date, summary, mood, productivity_score } = req.body;

    if (!log_date) {
      return res.status(400).json({ error: "log_date majburiy." });
    }

    const score = productivity_score ?? 5;
    if (score < 1 || score > 10) {
      return res.status(400).json({ error: "productivity_score 1-10 orasida bo'lishi kerak." });
    }

    const { data, error } = await supabase
      .from("daily_logs")
      .upsert(
        {
          telegram_user_id: ALLOWED_TELEGRAM_USER_ID,
          log_date: log_date,
          summary,
          mood,
          productivity_score: score,
        },
        { onConflict: "telegram_user_id,log_date" }
      )
      .select()
      .single();

    if (error) throw error;
    res.json(data);
  } catch (err) {
    console.error("[Daily Logs Create Error]", err);
    res.status(500).json({ error: "Kunlik hisobot saqlanmadi." });
  }
});

// =============================================================================
// Global Error Handler
// =============================================================================
app.use((err: Error, req: express.Request, res: express.Response, _next: express.NextFunction) => {
  console.error("[Express Error]", err.stack || err);
  res.status(500).json({ error: "Internal server error." });
});

// =============================================================================
// Server Start
// =============================================================================
const server = app.listen(PORT, async () => {
  console.log(`[Server] Running on port ${PORT}`);
  console.log(`[Timezone] Active: ${process.env.TZ}`);

  // Initialize outbox worker (starts cron, processes missed notifications)
  startOutboxWorker();

  // Initialize all scheduled reminders for existing schedules
  await initializeAllSchedules();
});

export { server, app };