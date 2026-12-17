import { createClient } from '@supabase/supabase-js';
import { Telegraf } from 'telegraf';
import cron from 'node-cron';
import { generateEveningSummary } from '../bot/navigatorHandler';

process.env.TZ = 'Asia/Tashkent';
const TASHKENT_TZ = 'Asia/Tashkent';
const TASHKENT_OFFSET_MS = 5 * 60 * 60 * 1000; // UTC+5

const supabase = createClient(
  process.env.SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!
);

const telegramBot = new Telegraf(process.env.TELEGRAM_BOT_TOKEN!);
const ALLOWED_TELEGRAM_USER_ID = Number(process.env.ALLOWED_TELEGRAM_USER_ID);

let isProcessing = false;

export interface NotificationPayload {
  text: string;
  taskId?: string;
  debtId?: string;
  examId?: string;
  type: 'routine_reminder' | 'critical' | 'grace_period' | 'evening_summary' | 'micro_quiz';
  inlineKeyboard?: any[];
}

const MOTIVATIONAL_PHRASES = [
  'Har bir qadam sizni maqsadingizga yaqinlashtiradi! 💪',
  'Kichik harakatlar katta natijalarga olib keladi! 🌟',
  "Bugun o'zingizni sinab ko'ring, natija yaqin! 🔥",
  'Kechiktirmang, har daqiqa qadrli! ⏰',
  'Siz buni uddalaysiz, ishlaringiz albatta bitadi! 💪',
  'Har bir tugallangan vazifa — yutuq! ✅',
  "Bugun ham samarali o'tkazamiz! 🚀",
  "O'zingizga ishoning, to'g'ri yo'ldasiz! 💫",
];

function getRandomMotivation(): string {
  return MOTIVATIONAL_PHRASES[Math.floor(Math.random() * MOTIVATIONAL_PHRASES.length)];
}

/**
 * Asia/Tashkent (UTC+5) bo'yicha aniq soat:daqiqani UTC Date sifatida qaytaradi
 */
function getTashkentDateTime(baseDate: Date, hours: number, minutes: number, addDays = 0): Date {
  const shifted = new Date(baseDate.getTime() + TASHKENT_OFFSET_MS);
  const utcMs =
    Date.UTC(
      shifted.getUTCFullYear(),
      shifted.getUTCMonth(),
      shifted.getUTCDate() + addDays,
      hours,
      minutes,
      0,
      0
    ) - TASHKENT_OFFSET_MS;
  return new Date(utcMs);
}

function generateRoutineKeyboard(taskId: string): any[][] {
  const delayMinutes = 30;
  return [
    [
      { text: '✅ Bajarildi', callback_data: `nav_done_${taskId}` },
      { text: '⏳ Kechikdim (+30m)', callback_data: `nav_delay_${taskId}_${delayMinutes}` },
    ],
    [
      { text: "❌ O'tkazib yubordim", callback_data: `nav_skip_${taskId}` },
      { text: '⏱ 5 daqiqalik start', callback_data: `nav_5min_${taskId}` },
    ],
    [
      { text: '⚡ Yuqori', callback_data: `nav_energy_${taskId}_high` },
      { text: "🔋 O'rtacha", callback_data: `nav_energy_${taskId}_medium` },
      { text: '🪫 Charchadim', callback_data: `nav_energy_${taskId}_low` },
    ],
  ];
}

function generateGracePeriodKeyboard(taskId: string): any[][] {
  return [
    [
      { text: '✅ Hozir bajaraman', callback_data: `grace_done_${taskId}` },
      { text: '⏳ +15 min kechiktirish', callback_data: `grace_delay_${taskId}_15` },
    ],
    [{ text: '❌ Bugun emas', callback_data: `grace_skip_${taskId}` }],
  ];
}

function calculateDelayMinutes(scheduledAt: Date, actualAt: Date): number {
  const diffMs = actualAt.getTime() - scheduledAt.getTime();
  return Math.max(0, Math.round(diffMs / (1000 * 60)));
}

function getStalenessAction(
  notification: any,
  now: Date
): 'send' | 'send_with_delay_note' | 'expire' {
  const sendAt = new Date(notification.send_at);
  const diffMinutes = (now.getTime() - sendAt.getTime()) / (1000 * 60);

  if (notification.is_critical) return 'send';
  if (diffMinutes > 120) return 'expire';
  if (diffMinutes >= 5 && diffMinutes <= 45) return 'send_with_delay_note';
  return 'send';
}

/**
 * Bir xil send_at + type + taskId bo'yicha dublikat yozuv bor-yo'qligini tekshirib qo'shadi
 */
async function insertNotificationIfMissing(
  sendAt: Date,
  payload: NotificationPayload,
  isCritical: boolean
): Promise<void> {
  const sendAtIso = sendAt.toISOString();

  let query = supabase
    .from('notifications_queue')
    .select('id')
    .eq('telegram_user_id', ALLOWED_TELEGRAM_USER_ID)
    .eq('send_at', sendAtIso)
    .in('status', ['scheduled', 'sending'])
    .contains('payload', { type: payload.type });

  if (payload.taskId) {
    query = query.contains('payload', { taskId: payload.taskId });
  }
  if (payload.debtId) {
    query = query.contains('payload', { debtId: payload.debtId });
  }
  if (payload.examId) {
    query = query.contains('payload', { examId: payload.examId });
  }

  const { data: existing, error: selectError } = await query.maybeSingle();
  if (selectError) throw selectError;
  if (existing) return;

  const { error: insertError } = await supabase.from('notifications_queue').insert({
    telegram_user_id: ALLOWED_TELEGRAM_USER_ID,
    payload,
    send_at: sendAtIso,
    status: 'scheduled',
    is_critical: isCritical,
    retry_count: 0,
  });

  if (insertError) throw insertError;
}

async function processNotification(notification: any): Promise<void> {
  const now = new Date();
  const stalenessAction = getStalenessAction(notification, now);

  if (stalenessAction === 'expire') {
    await supabase
      .from('notifications_queue')
      .update({ status: 'expired', updated_at: now.toISOString() })
      .eq('id', notification.id);
    console.log(
      `[OutboxWorker] Notification ${notification.id} expired (${calculateDelayMinutes(new Date(notification.send_at), now)} min late)`
    );
    return;
  }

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
    let messageText =
      payload.type === 'evening_summary' ? await generateEveningSummary() : payload.text;

    if (stalenessAction === 'send_with_delay_note') {
      const delayMinutes = calculateDelayMinutes(new Date(notification.send_at), now);
      messageText = `⏰ Kechikish: ${delayMinutes} min\n\n${messageText}`;
    }

    let keyboard: any[][] = [];
    if (payload.type === 'routine_reminder' && payload.taskId) {
      keyboard = generateRoutineKeyboard(payload.taskId);
    } else if (payload.type === 'grace_period' && payload.taskId) {
      keyboard = generateGracePeriodKeyboard(payload.taskId);
    }

    const sentMessage = await telegramBot.telegram.sendMessage(
      ALLOWED_TELEGRAM_USER_ID,
      messageText,
      {
        reply_markup: keyboard.length > 0 ? { inline_keyboard: keyboard } : undefined,
      }
    );

    const { error: sentError } = await supabase
      .from('notifications_queue')
      .update({
        status: 'sent',
        message_id: sentMessage.message_id,
        updated_at: now.toISOString(),
      })
      .eq('id', notification.id);

    if (sentError) {
      console.error(
        `[OutboxWorker] Message ${sentMessage.message_id} sent, but DB update failed:`,
        sentError
      );
      return;
    }

    console.log(
      `[OutboxWorker] Notification ${notification.id} sent (message_id: ${sentMessage.message_id})`
    );

    if (payload.type === 'evening_summary') {
      try {
        await scheduleEveningSummary();
      } catch (scheduleError) {
        console.error('[OutboxWorker] Failed to schedule next evening summary:', scheduleError);
      }
    }
  } catch (error: any) {
    console.error(`[OutboxWorker] Failed to send notification ${notification.id}:`, error.message);

    const newRetryCount = (notification.retry_count ?? 0) + 1;
    const maxRetries = notification.is_critical ? 5 : 3;

    const { error: updateError } = await supabase
      .from('notifications_queue')
      .update({
        status: newRetryCount >= maxRetries ? 'failed' : 'scheduled',
        retry_count: newRetryCount,
        error_log: error.message,
        updated_at: now.toISOString(),
      })
      .eq('id', notification.id);

    if (updateError) throw updateError;
  }
}

export async function processOutboxQueue(): Promise<void> {
  if (isProcessing) return;
  isProcessing = true;

  try {
    const now = new Date();
    const { data: notifications, error } = await supabase
      .from('notifications_queue')
      .select('*')
      .eq('telegram_user_id', ALLOWED_TELEGRAM_USER_ID)
      .eq('status', 'scheduled')
      .lte('send_at', now.toISOString())
      .order('send_at', { ascending: true });

    if (error) {
      console.error('[OutboxWorker] Error fetching notifications:', error);
      return;
    }

    if (!notifications || notifications.length === 0) return;

    console.log(
      `[OutboxWorker] Processing ${notifications.length} due notifications at ${now.toLocaleTimeString('uz-UZ', { timeZone: TASHKENT_TZ })}`
    );

    for (const notification of notifications) {
      await processNotification(notification);
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  } catch (error) {
    console.error('[OutboxWorker] Unexpected error:', error);
  } finally {
    isProcessing = false;
  }
}

export function startOutboxWorker(): void {
  console.log('[OutboxWorker] Starting outbox notification worker...');

  processOutboxQueue();

  cron.schedule(
    '* * * * *',
    async () => {
      await processOutboxQueue();
    },
    { timezone: TASHKENT_TZ }
  );

  console.log('[OutboxWorker] Cron job scheduled (every minute, Asia/Tashkent)');
}

export async function handleCronTick(_req: any, res: any): Promise<void> {
  try {
    await processOutboxQueue();
    res.json({ status: 'ok', processed: true, timestamp: new Date().toISOString() });
  } catch (error: any) {
    console.error('[OutboxWorker] Cron tick error:', error);
    res.status(500).json({ error: error.message });
  }
}

export async function scheduleRoutineReminders(schedule: any): Promise<void> {
  const { id, task, start_time, end_time, location, motivation_text } = schedule;
  const startTime = new Date(start_time);

  const { data: settings } = await supabase
    .from('user_settings')
    .select('notification_interval_minutes, grace_period_minutes')
    .eq('telegram_user_id', ALLOWED_TELEGRAM_USER_ID)
    .maybeSingle();

  const intervalMinutes = settings?.notification_interval_minutes || 30;
  const graceMinutes = settings?.grace_period_minutes || 10;

  const motivation = motivation_text || getRandomMotivation();
  const locationText = location ? ` 📍 ${location}` : '';
  let timeRangeText = '';

  if (end_time) {
    const endTime = new Date(end_time);
    timeRangeText = ` (${startTime.toLocaleTimeString('uz-UZ', { timeZone: TASHKENT_TZ, hour12: false })} - ${endTime.toLocaleTimeString('uz-UZ', { timeZone: TASHKENT_TZ, hour12: false })})`;
  }

  await insertNotificationIfMissing(
    startTime,
    {
      text: `📋 ${task}${timeRangeText}${locationText}\n\n${motivation}`,
      taskId: id,
      type: 'routine_reminder',
    },
    false
  );

  if (end_time) {
    const endTime = new Date(end_time);
    let nextReminder = new Date(startTime.getTime() + intervalMinutes * 60 * 1000);
    while (nextReminder < endTime) {
      await insertNotificationIfMissing(
        new Date(nextReminder),
        {
          text: `⏰ Davom etamiz: ${task}${locationText}\n\n${getRandomMotivation()}`,
          taskId: id,
          type: 'routine_reminder',
        },
        false
      );
      nextReminder = new Date(nextReminder.getTime() + intervalMinutes * 60 * 1000);
    }
  }

  const gracePeriodTime = new Date(startTime.getTime() + graceMinutes * 60 * 1000);
  await insertNotificationIfMissing(
    gracePeriodTime,
    {
      text: `⏳ Grace Period: ${task}\n\n${graceMinutes} daqiqa o'tdi. Hali ham bajarmadingizmi?`,
      taskId: id,
      type: 'grace_period',
    },
    false
  );

  console.log(`[OutboxWorker] Routine reminders + grace period ensured for task ${id}`);
}

export async function scheduleEveningSummary(date?: Date): Promise<void> {
  const targetDate = date || new Date();
  const { data: settings } = await supabase
    .from('user_settings')
    .select('evening_summary_time')
    .eq('telegram_user_id', ALLOWED_TELEGRAM_USER_ID)
    .maybeSingle();

  const summaryTime = settings?.evening_summary_time || '21:00:00';
  const [hours, minutes] = summaryTime.split(':').map((v: string) => Number.parseInt(v, 10) || 0);

  let sendAt = getTashkentDateTime(targetDate, hours, minutes, 0);
  if (sendAt <= new Date()) {
    sendAt = getTashkentDateTime(targetDate, hours, minutes, 1);
  }

  await insertNotificationIfMissing(
    sendAt,
    {
      text: '🌙 Kechki xulosa: Bugun nimalarni bajardingiz?',
      type: 'evening_summary',
    },
    true
  );

  console.log(
    `[OutboxWorker] Evening summary scheduled for ${sendAt.toLocaleString('uz-UZ', { timeZone: TASHKENT_TZ })}`
  );
}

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
    const remindDays = [3, 1, 0];

    for (const daysBefore of remindDays) {
      const remindDate = getTashkentDateTime(dueDate, 10, 0, -daysBefore);
      if (remindDate > now) {
        const typeLabel = debt.type === 'lent' ? 'Qarz bergan' : 'Qarz olgan';
        await insertNotificationIfMissing(
          remindDate,
          {
            text: `💰 ${typeLabel} eslatmasi\n\n👤 ${debt.person_name}\n💵 ${Number(debt.remaining_amount).toLocaleString()} UZS\n📅 Muddat: ${dueDate.toLocaleDateString('uz-UZ', { timeZone: TASHKENT_TZ })}${daysBefore > 0 ? ` (${daysBefore} kun qoldi)` : ' (BUGUN)'}`,
            debtId: debt.id,
            type: 'critical',
          },
          true
        );
      }
    }
  }
}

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
    const remindDays = [7, 3, 1, 0];

    for (const daysBefore of remindDays) {
      const remindDate = getTashkentDateTime(dueDate, 10, 0, -daysBefore);
      if (remindDate > now) {
        await insertNotificationIfMissing(
          remindDate,
          {
            text: `📚 ${String(exam.type || 'imtihon').toUpperCase()} eslatmasi: ${exam.title}\n\n📅 Muddat: ${dueDate.toLocaleDateString('uz-UZ', { timeZone: TASHKENT_TZ })}${daysBefore > 0 ? ` (${daysBefore} kun qoldi)` : ' (BUGUN)'}`,
            examId: exam.id,
            type: 'critical',
          },
          true
        );
      }
    }
  }
}

export async function initializeAllSchedules(): Promise<void> {
  console.log('[OutboxWorker] Initializing all scheduled reminders...');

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

  await scheduleEveningSummary();
  await scheduleDebtReminders();
  await scheduleExamReminders();

  console.log('[OutboxWorker] All schedules initialized');
}
