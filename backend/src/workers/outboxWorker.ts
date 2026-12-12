import { createClient } from '@supabase/supabase-js';
import { Telegraf } from 'telegraf';
import cron from 'node-cron';
import { generateEveningSummary } from '../bot/navigatorHandler';

// =============================================================================
// Timezone Configuration: Asia/Tashkent (UTC+5) strict handling
// =============================================================================
process.env.TZ = 'Asia/Tashkent';
const TASHKENT_TZ = 'Asia/Tashkent';

const supabase = createClient(
  process.env.SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!
);

const telegramBot = new Telegraf(process.env.TELEGRAM_BOT_TOKEN!);

const ALLOWED_TELEGRAM_USER_ID = Number(process.env.ALLOWED_TELEGRAM_USER_ID);

export interface NotificationPayload {
  text: string;
  taskId?: string;
  type: 'routine_reminder' | 'critical' | 'grace_period' | 'evening_summary' | 'micro_quiz';
  inlineKeyboard?: any[];
}

// Uzbek motivational phrases for routine reminders
const MOTIVATIONAL_PHRASES = [
  "Har bir qadam sizni maqsadingizga yaqinlashtiradi! 💪",
  "Kichik harakatlar katta natijalarga olib keladi! 🌟",
  "Bugun o'zingizni sinab ko'ring, natija kelib turibdi! 🔥",
  "Kechiktirmang, har daqiqa qadrdon! ⏰",
  "Siz bunaqa kuchlisiz, ishlaringiz tugallanadi! 💪",
  "Har bir tugallangan vazifa - yutuq! ✅",
  "Bugun ham samarali o'tkazamiz! 🚀",
  "O'zingizga ishonch bildiring, siz erdasiz! 💫",
];

/**
 * Get a random motivational phrase
 */
function getRandomMotivation(): string {
  return MOTIVATIONAL_PHRASES[Math.floor(Math.random() * MOTIVATIONAL_PHRASES.length)];
}

/**
 * Generate standard inline keyboard for routine reminders
 */
function generateRoutineKeyboard(taskId: string, sendAt: Date): any[][] {
  const delayMinutes = 30;
  return [
    [
      { text: '✅ Bajarildi', callback_data: `nav_done_${taskId}` },
      { text: '⏳ Kechikdim (+30m)', callback_data: `nav_delay_${taskId}_${delayMinutes}` },
    ],
    [
      { text: '❌ O\'tkazib yubordim', callback_data: `nav_skip_${taskId}` },
      { text: '⏱ 5 daqiqalik start', callback_data: `nav_5min_${taskId}` },
    ],
    [
      { text: '⚡ Yuqori', callback_data: `nav_energy_${taskId}_high` },
      { text: '🔋 O\'rtacha', callback_data: `nav_energy_${taskId}_medium` },
      { text: '🪫 Charchadim', callback_data: `nav_energy_${taskId}_low` },
    ],
  ];
}

/**
 * Generate grace period keyboard (after 10 minutes)
 */
function generateGracePeriodKeyboard(taskId: string): any[][] {
  return [
    [
      { text: '✅ Hozir bajaraman', callback_data: `grace_done_${taskId}` },
      { text: '⏳ +15 min kechiktirish', callback_data: `grace_delay_${taskId}_15` },
    ],
    [
      { text: '❌ Bugun emas', callback_data: `grace_skip_${taskId}` },
    ],
  ];
}

/**
 * Calculate delay in minutes between two timestamps in Asia/Tashkent
 */
function calculateDelayMinutes(scheduledAt: Date, actualAt: Date): number {
  const diffMs = actualAt.getTime() - scheduledAt.getTime();
  return Math.max(0, Math.round(diffMs / (1000 * 60)));
}

/**
 * Check if notification is stale based on rules:
 * - 5-45 minutes late: send with delay note
 * - >2 hours late: mark as expired (unless critical)
 * - Critical: always deliver
 */
function getStalenessAction(notification: any, now: Date): 'send' | 'send_with_delay_note' | 'expire' | 'skip' {
  const sendAt = new Date(notification.send_at);
  const diffMinutes = (now.getTime() - sendAt.getTime()) / (1000 * 60);
  const isCritical = notification.is_critical;

  if (diffMinutes <= 0) {
    return 'send'; // On time or future
  }

  if (isCritical) {
    return 'send'; // Always deliver critical notifications
  }

  if (diffMinutes > 120) { // > 2 hours
    return 'expire';
  }

  if (diffMinutes >= 5 && diffMinutes <= 45) {
    return 'send_with_delay_note';
  }

  if (diffMinutes < 5) {
    return 'send'; // Within 5 minutes, send normally
  }

  return 'send';
}

/**
 * Process a single notification from the queue
 */
async function processNotification(notification: any): Promise<void> {
  const now = new Date();
  const stalenessAction = getStalenessAction(notification, now);

  if (stalenessAction === 'expire') {
    await supabase
      .from('notifications_queue')
      .update({ status: 'expired', updated_at: now.toISOString() })
      .eq('id', notification.id);
    console.log(`[OutboxWorker] Notification ${notification.id} expired (${Math.round((now.getTime() - new Date(notification.send_at).getTime()) / (1000 * 60))} min late)`);
    return;
  }

  if (stalenessAction === 'skip') {
    return;
  }

  // Mark as sending
  const { data: claimed, error: claimError } = await supabase
    .from('notifications_queue')
    .update({ status: 'sending', updated_at: now.toISOString() })
    .eq('id', notification.id)
    .eq('status', 'scheduled')
    .select('id')
    .maybeSingle();
  if (claimError) throw claimError;
  if (!claimed) return;

  try {
    const payload = notification.payload as NotificationPayload;
    let messageText = payload.type === 'evening_summary'
      ? await generateEveningSummary()
      : payload.text;

    // Add delay note if sending late
    if (stalenessAction === 'send_with_delay_note') {
      const delayMinutes = calculateDelayMinutes(new Date(notification.send_at), now);
      messageText = `⏰ *Kechikish: ${delayMinutes} min*\n\n${messageText}`;
    }

    // Generate inline keyboard based on notification type
    let keyboard: any[][] = [];
    if (payload.type === 'routine_reminder' && payload.taskId) {
      keyboard = generateRoutineKeyboard(payload.taskId, new Date(notification.send_at));
    } else if (payload.type === 'grace_period' && payload.taskId) {
      keyboard = generateGracePeriodKeyboard(payload.taskId);
    }

    // Send via Telegram
    const sentMessage = await telegramBot.telegram.sendMessage(
      ALLOWED_TELEGRAM_USER_ID,
      messageText,
      {
        parse_mode: 'Markdown',
        reply_markup: keyboard.length > 0 ? { inline_keyboard: keyboard } : undefined,
      }
    );

    // Mark as sent with message_id
    const { error: sentError } = await supabase
      .from('notifications_queue')
      .update({
        status: 'sent',
        message_id: sentMessage.message_id,
        updated_at: now.toISOString(),
      })
      .eq('id', notification.id);
    if (sentError) {
      console.error(`[OutboxWorker] Message ${sentMessage.message_id} was sent, but its queue status could not be updated:`, sentError);
      return;
    }

    console.log(`[OutboxWorker] Notification ${notification.id} sent successfully (message_id: ${sentMessage.message_id})`);
    if (payload.type === 'evening_summary') {
      try {
        await scheduleEveningSummary();
      } catch (scheduleError) {
        console.error('[OutboxWorker] Failed to schedule next evening summary:', scheduleError);
      }
    }
  } catch (error: any) {
    console.error(`[OutboxWorker] Failed to send notification ${notification.id}:`, error.message);

    // Update retry count and status
    const newRetryCount = notification.retry_count + 1;
    const isCritical = notification.is_critical;
    const maxRetries = isCritical ? 5 : 3;

    if (newRetryCount >= maxRetries) {
      const { error: updateError } = await supabase
        .from('notifications_queue')
        .update({
          status: 'failed',
          retry_count: newRetryCount,
          error_log: error.message,
          updated_at: now.toISOString(),
        })
        .eq('id', notification.id);
      if (updateError) throw updateError;
      console.log(`[OutboxWorker] Notification ${notification.id} failed after ${maxRetries} retries`);
    } else {
      const { error: updateError } = await supabase
        .from('notifications_queue')
        .update({
          status: 'scheduled', // Re-queue for retry
          retry_count: newRetryCount,
          error_log: error.message,
          updated_at: now.toISOString(),
        })
        .eq('id', notification.id);
      if (updateError) throw updateError;
      console.log(`[OutboxWorker] Notification ${notification.id} re-queued for retry (attempt ${newRetryCount}/${maxRetries})`);
    }
  }
}

/**
 * Main worker function - processes due notifications
 */
export async function processOutboxQueue(): Promise<void> {
  const now = new Date();
  const nowISO = now.toISOString();

  try {
    // Fetch scheduled notifications where send_at <= now
    const { data: notifications, error } = await supabase
      .from('notifications_queue')
      .select('*')
      .eq('telegram_user_id', ALLOWED_TELEGRAM_USER_ID)
      .eq('status', 'scheduled')
      .lte('send_at', nowISO)
      .order('send_at', { ascending: true });

    if (error) {
      console.error('[OutboxWorker] Error fetching notifications:', error);
      return;
    }

    if (!notifications || notifications.length === 0) {
      return;
    }

    console.log(`[OutboxWorker] Processing ${notifications.length} due notifications at ${now.toLocaleTimeString('uz-UZ', { timeZone: TASHKENT_TZ })}`);

    // Process each notification sequentially to respect rate limits
    for (const notification of notifications) {
      await processNotification(notification);
      // Small delay between sends to avoid Telegram rate limits
      await new Promise(resolve => setTimeout(resolve, 100));
    }
  } catch (error) {
    console.error('[OutboxWorker] Unexpected error:', error);
  }
}

/**
 * Initialize and start the outbox worker
 * - Runs on server startup
 * - Runs via node-cron every minute
 * - Exposes GET /api/cron/tick for external cron pings (UptimeRobot)
 */
export function startOutboxWorker(): void {
  console.log('[OutboxWorker] Starting outbox notification worker...');

  // 1. Run on startup (process any missed notifications)
  processOutboxQueue();

  // 2. Schedule via node-cron (every minute)
  cron.schedule('* * * * *', async () => {
    await processOutboxQueue();
  }, {
    timezone: TASHKENT_TZ,
  });

  console.log('[OutboxWorker] Cron job scheduled (every minute, Asia/Tashkent)');
}

/**
 * Handler for GET /api/cron/tick - external cron ping endpoint
 */
export async function handleCronTick(req: any, res: any): Promise<void> {
  try {
    await processOutboxQueue();
    res.json({ status: 'ok', processed: true, timestamp: new Date().toISOString() });
  } catch (error: any) {
    console.error('[OutboxWorker] Cron tick error:', error);
    res.status(500).json({ error: error.message });
  }
}

/**
 * Schedule routine reminders for a schedule item
 * Called when a new schedule is created or updated
 * Pre-generates reminder texts (zero LLM tokens for routine)
 */
export async function scheduleRoutineReminders(schedule: any): Promise<void> {
  const { id, task, start_time, end_time, location, motivation_text } = schedule;
  const startTime = new Date(start_time);

  // Get user settings for notification interval
  const { data: settings } = await supabase
    .from('user_settings')
    .select('notification_interval_minutes, grace_period_minutes')
    .eq('telegram_user_id', ALLOWED_TELEGRAM_USER_ID)
    .single();

  const intervalMinutes = settings?.notification_interval_minutes || 30;
  const graceMinutes = settings?.grace_period_minutes || 10;

  // Calculate reminder times: at start_time, then every interval
  // We'll schedule reminders at start_time, and then at each interval until end_time
  const reminders: Array<{ send_at: Date; payload: NotificationPayload }> = [];

  // Initial reminder at start time
  const motivation = motivation_text || getRandomMotivation();
  let locationText = location ? ` 📍 ${location}` : '';
  let timeRangeText = '';
  if (end_time) {
    const endTime = new Date(end_time);
    timeRangeText = ` (${startTime.toLocaleTimeString('uz-UZ', { timeZone: TASHKENT_TZ, hour12: false })} - ${endTime.toLocaleTimeString('uz-UZ', { timeZone: TASHKENT_TZ, hour12: false })})`;
  }

  reminders.push({
    send_at: startTime,
    payload: {
      text: `📋 *${task}*${timeRangeText}${locationText}\n\n${motivation}`,
      taskId: id,
      type: 'routine_reminder',
    },
  });

  // Schedule follow-up reminders at intervals (30 or 60 min)
  if (end_time) {
    const endTime = new Date(end_time);
    let nextReminder = new Date(startTime.getTime() + intervalMinutes * 60 * 1000);

    while (nextReminder < endTime) {
      reminders.push({
        send_at: new Date(nextReminder),
        payload: {
          text: `⏰ *Davom etamiz: ${task}*${locationText}\n\n${getRandomMotivation()}`,
          taskId: id,
          type: 'routine_reminder',
        },
      });
      nextReminder = new Date(nextReminder.getTime() + intervalMinutes * 60 * 1000);
    }
  }

  // Insert all reminders into queue
  for (const reminder of reminders) {
    const { error } = await supabase
      .from('notifications_queue')
      .upsert({
        telegram_user_id: ALLOWED_TELEGRAM_USER_ID,
        payload: reminder.payload,
        send_at: reminder.send_at.toISOString(),
        status: 'scheduled',
        is_critical: false,
        retry_count: 0,
      }, {
        onConflict: 'telegram_user_id,send_at,payload',
      });
    if (error) throw error;
  }

  // Schedule grace period check (10 minutes after start_time)
  const gracePeriodTime = new Date(startTime.getTime() + graceMinutes * 60 * 1000);
  const { error } = await supabase
    .from('notifications_queue')
    .upsert({
      telegram_user_id: ALLOWED_TELEGRAM_USER_ID,
      payload: {
        text: `⏳ *Grace Period: ${task}*\n\n${graceMinutes} daqiqa o'tdi. Hali ham bajarmadingizmi?`,
        taskId: id,
        type: 'grace_period',
      },
      send_at: gracePeriodTime.toISOString(),
      status: 'scheduled',
      is_critical: false,
      retry_count: 0,
    }, {
      onConflict: 'telegram_user_id,send_at,payload',
    });
  if (error) throw error;

  console.log(`[OutboxWorker] Scheduled ${reminders.length} routine reminders + 1 grace period for task ${id}`);
}

/**
 * Schedule evening reflection summary (22:00 Asia/Tashkent)
 * Uses Free LLM Router for AI-generated summary
 */
export async function scheduleEveningSummary(date?: Date): Promise<void> {
  const targetDate = date || new Date();
  const { data: settings } = await supabase
    .from('user_settings')
    .select('evening_summary_time')
    .eq('telegram_user_id', ALLOWED_TELEGRAM_USER_ID)
    .single();

  const summaryTime = settings?.evening_summary_time || '21:00:00';
  const [hours, minutes] = summaryTime.split(':').map(Number);

  const sendAt = new Date(targetDate);
  sendAt.setHours(hours, minutes, 0, 0);

  // If time already passed today, schedule for tomorrow
  if (sendAt <= new Date()) {
    sendAt.setDate(sendAt.getDate() + 1);
  }

  const { error } = await supabase
    .from('notifications_queue')
    .upsert({
      telegram_user_id: ALLOWED_TELEGRAM_USER_ID,
      payload: {
        text: '🌙 *Kecharasiga tayanch: Bugun nima bajarganingiz?*',
        type: 'evening_summary',
      },
      send_at: sendAt.toISOString(),
      status: 'scheduled',
      is_critical: true, // Critical - always deliver
      retry_count: 0,
    }, {
      onConflict: 'telegram_user_id,send_at,payload',
    });
  if (error) throw error;

  console.log(`[OutboxWorker] Evening summary scheduled for ${sendAt.toLocaleString('uz-UZ', { timeZone: TASHKENT_TZ })}`);
}

/**
 * Schedule debt due reminders (critical)
 */
export async function scheduleDebtReminders(): Promise<void> {
  const { data: debts } = await supabase
    .from('debts')
    .select('*')
    .eq('telegram_user_id', ALLOWED_TELEGRAM_USER_ID)
    .eq('status', 'pending')
    .not('due_date', 'is', null);

  if (!debts) return;

  const now = new Date();
  for (const debt of debts) {
    const dueDate = new Date(debt.due_date);
    const diffDays = Math.ceil((dueDate.getTime() - now.getTime()) / (1000 * 60 * 60 * 24));

    // Remind 3 days before, 1 day before, and on due date
    const remindDays = [3, 1, 0];

    for (const daysBefore of remindDays) {
      const remindDate = new Date(dueDate);
      remindDate.setDate(remindDate.getDate() - daysBefore);
      remindDate.setHours(10, 0, 0, 0); // 10:00 AM reminder

      if (remindDate > now) {
        const typeLabel = debt.type === 'lent' ? 'Qarz bergan' : 'Qarz olgan';
        const { error } = await supabase
          .from('notifications_queue')
          .upsert({
            telegram_user_id: ALLOWED_TELEGRAM_USER_ID,
            payload: {
              text: `💰 *${typeLabel} eslatmasi*\n\n👤 ${debt.person_name}\n💵 ${debt.remaining_amount.toLocaleString()} UZS\n📅 Muddat: ${dueDate.toLocaleDateString('uz-UZ', { timeZone: TASHKENT_TZ })}${daysBefore > 0 ? ` (${daysBefore} kun qoldi)` : ' (BUGUN)'}`,
              type: 'critical',
            },
            send_at: remindDate.toISOString(),
            status: 'scheduled',
            is_critical: true,
            retry_count: 0,
          }, {
            onConflict: 'telegram_user_id,send_at,payload',
          });
        if (error) throw error;
      }
    }
  }
}

/**
 * Schedule exam/assignment reminders (critical)
 */
export async function scheduleExamReminders(): Promise<void> {
  const { data: exams } = await supabase
    .from('exams_assignments')
    .select('*, subjects!inner(telegram_user_id)')
    .eq('subjects.telegram_user_id', ALLOWED_TELEGRAM_USER_ID)
    .eq('status', 'pending')
    .not('due_date', 'is', null);

  if (!exams) return;

  const now = new Date();
  for (const exam of exams) {
    const dueDate = new Date(exam.due_date);
    const diffDays = Math.ceil((dueDate.getTime() - now.getTime()) / (1000 * 60 * 60 * 24));

    // Remind 7 days before, 3 days before, 1 day before, and on due date
    const remindDays = [7, 3, 1, 0];

    for (const daysBefore of remindDays) {
      const remindDate = new Date(dueDate);
      remindDate.setDate(remindDate.getDate() - daysBefore);
      remindDate.setHours(10, 0, 0, 0); // 10:00 AM reminder

      if (remindDate > now) {
        const { error } = await supabase
          .from('notifications_queue')
          .upsert({
            telegram_user_id: ALLOWED_TELEGRAM_USER_ID,
            payload: {
              text: `📚 *${exam.type.toUpperCase()} eslatmasi: ${exam.title}*\n\n📅 Muddat: ${dueDate.toLocaleDateString('uz-UZ', { timeZone: TASHKENT_TZ })}${daysBefore > 0 ? ` (${daysBefore} kun qoldi)` : ' (BUGUN)'}`,
              type: 'critical',
            },
            send_at: remindDate.toISOString(),
            status: 'scheduled',
            is_critical: true,
            retry_count: 0,
          }, {
            onConflict: 'telegram_user_id,send_at,payload',
          });
        if (error) throw error;
      }
    }
  }
}

/**
 * Initialize all scheduled reminders (call on startup)
 */
export async function initializeAllSchedules(): Promise<void> {
  console.log('[OutboxWorker] Initializing all scheduled reminders...');

  // Schedule routine reminders for pending schedules
  const { data: schedules } = await supabase
    .from('schedules')
    .select('*')
    .eq('telegram_user_id', ALLOWED_TELEGRAM_USER_ID)
    .eq('status', 'pending')
    .gte('start_time', new Date().toISOString())
    .order('start_time', { ascending: true });

  if (schedules) {
    for (const schedule of schedules) {
      await scheduleRoutineReminders(schedule);
    }
  }

  // Schedule evening summary
  await scheduleEveningSummary();

  // Schedule debt reminders
  await scheduleDebtReminders();

  // Schedule exam reminders
  await scheduleExamReminders();

  console.log('[OutboxWorker] All schedules initialized');
}