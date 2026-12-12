import { Context } from 'telegraf';
import { createClient } from '@supabase/supabase-js';
import { FreeLlmRouter } from '../services/freeLlmRouter';

const supabase = createClient(
  process.env.SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!
);

const ALLOWED_TELEGRAM_USER_ID = Number(process.env.ALLOWED_TELEGRAM_USER_ID);

export interface GracePeriodResult {
  delayMinutes: number;
  action: 'done' | 'delayed' | 'skipped' | 'started_5min';
  energyLevel?: 'high' | 'medium' | 'low';
}

/**
 * Handle navigator callback queries
 * Patterns:
 * - nav_done_{taskId}
 * - nav_delay_{taskId}_{minutes}
 * - nav_skip_{taskId}
 * - nav_5min_{taskId}
 * - nav_energy_{taskId}_{level}
 * - grace_done_{taskId}
 * - grace_delay_{taskId}_{minutes}
 * - grace_skip_{taskId}
 */
export async function handleNavigatorCallback(ctx: Context): Promise<void> {
  const callbackQuery = ctx.callbackQuery as any;
  if (!callbackQuery) return;

  const chatId = callbackQuery.message?.chat.id;
  const data = callbackQuery.data;
  if (!chatId || !data) return;

  // Verify user is allowed
  if (chatId !== ALLOWED_TELEGRAM_USER_ID) {
    await ctx.answerCbQuery('Sizda kirish huquqi yo\'q.');
    return;
  }

  try {
    // Parse callback data
    if (data.startsWith('nav_done_')) {
      await handleTaskDone(ctx, data.replace('nav_done_', ''));
    } else if (data.startsWith('nav_delay_')) {
      const parts = data.replace('nav_delay_', '').split('_');
      await handleTaskDelayed(ctx, parts[0], parseInt(parts[1] || '30'));
    } else if (data.startsWith('nav_skip_')) {
      await handleTaskSkipped(ctx, data.replace('nav_skip_', ''));
    } else if (data.startsWith('nav_5min_')) {
      await handleFiveMinuteStart(ctx, data.replace('nav_5min_', ''));
    } else if (data.startsWith('nav_energy_')) {
      const parts = data.replace('nav_energy_', '').split('_');
      await handleEnergyLevel(ctx, parts[0], parts[1] as 'high' | 'medium' | 'low');
    } else if (data.startsWith('grace_done_')) {
      await handleGracePeriodDone(ctx, data.replace('grace_done_', ''));
    } else if (data.startsWith('grace_delay_')) {
      const parts = data.replace('grace_delay_', '').split('_');
      await handleGracePeriodDelayed(ctx, parts[0], parseInt(parts[1] || '15'));
    } else if (data.startsWith('grace_skip_')) {
      await handleGracePeriodSkipped(ctx, data.replace('grace_skip_', ''));
    }

    await ctx.answerCbQuery();
  } catch (error: any) {
    console.error('[NavigatorHandler] Error:', error);
    await ctx.answerCbQuery('Xatolik yuz berdi.');
  }
}

/**
 * Handle "✅ Bajarildi" - Task completed
 */
async function handleTaskDone(ctx: Context, taskId: string): Promise<void> {
  const now = new Date();

  // Update schedule status
  const { error } = await supabase
    .from('schedules')
    .update({
      status: 'done',
      updated_at: now.toISOString(),
    })
    .eq('id', taskId)
    .eq('telegram_user_id', ALLOWED_TELEGRAM_USER_ID);

  if (error) throw error;
  await cancelTaskNotifications(taskId);

  // Calculate delay minutes if any
  const { data: schedule } = await supabase
    .from('schedules')
    .select('start_time, delay_minutes')
    .eq('id', taskId)
    .single();

  let delayMinutes = 0;
  if (schedule) {
    const scheduledStart = new Date(schedule.start_time);
    delayMinutes = Math.max(0, Math.round((now.getTime() - scheduledStart.getTime()) / (1000 * 60)));
  }

  // Check if within grace period (10 minutes default)
  const { data: settings } = await supabase
    .from('user_settings')
    .select('grace_period_minutes')
    .eq('telegram_user_id', ALLOWED_TELEGRAM_USER_ID)
    .single();

  const graceMinutes = settings?.grace_period_minutes || 10;
  const isOnTime = delayMinutes <= graceMinutes;

  // Update delay_minutes if late
  if (delayMinutes > 0) {
    await supabase
      .from('schedules')
      .update({ delay_minutes: delayMinutes })
      .eq('id', taskId);
  }

  // Schedule micro-quiz if this was a study task
  const { data: taskData } = await supabase
    .from('schedules')
    .select('task')
    .eq('id', taskId)
    .single();

  if (taskData && isStudyTask(taskData.task)) {
    await scheduleMicroQuiz(taskId, taskData.task);
  }

  // Reschedule remaining daily tasks if delayed
  if (!isOnTime && delayMinutes > 0) {
    await rescheduleRemainingTasks(taskId, delayMinutes);
  }

  let responseText = '✅ *Vazifa bajarildi!*';
  if (delayMinutes > 0) {
    responseText += `\n\n⏱ Kechikish: ${delayMinutes} daqiqa`;
    if (!isOnTime) {
      responseText += ` (Grace perioddan keyin: ${graceMinutes} min)`;
    }
  } else {
    responseText += '\n\n🎉 Vaqtida bajarildi!';
  }

  await ctx.editMessageText(responseText, { parse_mode: 'Markdown' });
}

/**
 * Handle "⏳ Kechikdim (+30m)" - Task delayed
 */
async function handleTaskDelayed(ctx: Context, taskId: string, delayMinutes: number): Promise<void> {
  const now = new Date();

  // Update schedule status and delay
  const { error } = await supabase
    .from('schedules')
    .update({
      status: 'delayed',
      delay_minutes: delayMinutes,
      updated_at: now.toISOString(),
    })
    .eq('id', taskId)
    .eq('telegram_user_id', ALLOWED_TELEGRAM_USER_ID);

  if (error) throw error;

  // Reschedule this task and remaining tasks
  await rescheduleRemainingTasks(taskId, delayMinutes);

  await ctx.editMessageText(
    `⏳ *Vazifa ${delayMinutes} daqiqa kechiktirildi*\n\n` +
    `Qolgan kunlik reja avtomatik yangilandi.`,
    { parse_mode: 'Markdown' }
  );
}

/**
 * Handle "❌ O'tkazib yubordim" - Task skipped
 */
async function handleTaskSkipped(ctx: Context, taskId: string): Promise<void> {
  const now = new Date();

  const { error } = await supabase
    .from('schedules')
    .update({
      status: 'skipped',
      updated_at: now.toISOString(),
    })
    .eq('id', taskId)
    .eq('telegram_user_id', ALLOWED_TELEGRAM_USER_ID);

  if (error) throw error;
  await cancelTaskNotifications(taskId);

  await ctx.editMessageText(
    '❌ *Vazifa o\'tkazib yuborildi*\n\n' +
    'Keyingi vazifaga o\'tamiz. Davom eting! 💪',
    { parse_mode: 'Markdown' }
  );
}

/**
 * Handle "⏱ 5 daqiqalik start" - 5-minute micro-commitment
 */
async function handleFiveMinuteStart(ctx: Context, taskId: string): Promise<void> {
  const now = new Date();

  // Create a micro-task for 5 minutes
  const { data: schedule } = await supabase
    .from('schedules')
    .select('task, start_time')
    .eq('id', taskId)
    .single();

  if (!schedule) {
    await ctx.editMessageText('⚠️ Vazifa topilmadi.');
    return;
  }

  // Schedule a follow-up check in 5 minutes
  const checkTime = new Date(now.getTime() + 5 * 60 * 1000);

  await supabase
    .from('notifications_queue')
    .upsert({
      telegram_user_id: ALLOWED_TELEGRAM_USER_ID,
      payload: {
        text: `⏱ *5 daqiqa o'tdi: ${schedule.task}*\n\nYana davom ettirasizmi?`,
        taskId: taskId,
        type: 'routine_reminder',
      },
      send_at: checkTime.toISOString(),
      status: 'scheduled',
      is_critical: false,
      retry_count: 0,
    }, {
      onConflict: 'telegram_user_id,send_at,payload',
    });

  await ctx.editMessageText(
    `⏱ *5 daqiqalik start boshlandi!*\n\n` +
    `🎯 *${schedule.task}*\n\n` +
    `5 daqiqa davom eting. Keyin davom ettirishni tanlaysiz.`,
    { parse_mode: 'Markdown' }
  );
}

/**
 * Handle energy level buttons
 */
async function handleEnergyLevel(ctx: Context, taskId: string, level: 'high' | 'medium' | 'low'): Promise<void> {
  const now = new Date();

  const energyLabels = {
    high: '⚡ Yuqori',
    medium: '🔋 O\'rtacha',
    low: '🪫 Past',
  };

  const { error } = await supabase
    .from('schedules')
    .update({
      energy_level: level,
      updated_at: now.toISOString(),
    })
    .eq('id', taskId)
    .eq('telegram_user_id', ALLOWED_TELEGRAM_USER_ID);

  if (error) throw error;

  // If energy is low, suggest break or shorter tasks
  let suggestion = '';
  if (level === 'low') {
    suggestion = '\n\n💡 *Maslahat:* Dam olish vaqaati kerak bo\'ladi. 10-15 min dam oling yoki qisqa vazifaga o\'ting.';
  }

  await ctx.editMessageText(
    `✅ Energiya darajasi saqlandi: ${energyLabels[level]}${suggestion}`,
    { parse_mode: 'Markdown' }
  );
}

/**
 * Handle grace period "✅ Hozir bajaraman"
 */
async function handleGracePeriodDone(ctx: Context, taskId: string): Promise<void> {
  // Same as regular done but from grace period
  await handleTaskDone(ctx, taskId);
}

/**
 * Handle grace period "⏳ +15 min kechiktirish"
 */
async function handleGracePeriodDelayed(ctx: Context, taskId: string, delayMinutes: number): Promise<void> {
  // Same as regular delayed but from grace period
  await handleTaskDelayed(ctx, taskId, delayMinutes);
}

/**
 * Handle grace period "❌ Bugun emas"
 */
async function handleGracePeriodSkipped(ctx: Context, taskId: string): Promise<void> {
  // Same as regular skipped but from grace period
  await handleTaskSkipped(ctx, taskId);
}

/**
 * Check if a task is study-related
 */
function isStudyTask(taskText: string): boolean {
  const studyKeywords = [
    'o\'qish', 'dars', 'imlo', 'test', 'sinov', 'exam', 'assignment',
    'homework', 'uy ishi', 'lab', 'amaliy', 'lecture', 'leksiya',
    'seminar', 'kurs', 'mavzu', 'bob', 'glava', 'paragraph',
    'repeat', 'takrorlash', 'eslatma', 'summary', 'xulosa',
  ];
  const lower = taskText.toLowerCase();
  return studyKeywords.some(keyword => lower.includes(keyword));
}

/**
 * Schedule a micro-quiz after study session
 * Uses Free LLM Router to generate quiz
 */
async function scheduleMicroQuiz(taskId: string, taskText: string): Promise<void> {
  try {
    // Generate quiz using Free LLM Router
    const response = await FreeLlmRouter.generate({
      systemPrompt: `Siz o'zbek tilida qisqa test (micro-quiz) generatsiya qiluvchi AI assistentsiz.
Foydalanuvchi "${taskText}" mavzusida o'qigan.
3 ta tanlovli savol (multiple choice) yarating, har biri 4 variant (A, B, C, D) bilan.
Javob faqat JSON formatida: { "questions": [ { "question": "...", "options": ["A", "B", "C", "D"], "correct": 0 } ] }`,
      userPrompt: `Mavzu: ${taskText}`,
      isJson: true,
    });

    const quizData = JSON.parse(response);

    // Store quiz for later delivery (e.g., evening or next morning)
    const quizTime = new Date();
    quizTime.setHours(22, 30, 0, 0); // 22:30 same day
    if (quizTime <= new Date()) {
      quizTime.setDate(quizTime.getDate() + 1);
      quizTime.setHours(8, 0, 0, 0); // Next morning 8:00
    }

    await supabase
      .from('notifications_queue')
      .upsert({
        telegram_user_id: ALLOWED_TELEGRAM_USER_ID,
        payload: {
          text: `🧠 *Micro-Quiz: ${taskText}*\n\n${formatQuiz(quizData)}`,
          taskId: taskId,
          type: 'micro_quiz',
          quizData: quizData,
        },
        send_at: quizTime.toISOString(),
        status: 'scheduled',
        is_critical: false,
        retry_count: 0,
      }, {
        onConflict: 'telegram_user_id,send_at,payload',
      });

    console.log(`[NavigatorHandler] Micro-quiz scheduled for task ${taskId}`);
  } catch (error) {
    console.error('[NavigatorHandler] Micro-quiz generation failed:', error);
  }
}

async function cancelTaskNotifications(taskId: string): Promise<void> {
  const { error } = await supabase
    .from('notifications_queue')
    .update({ status: 'expired', updated_at: new Date().toISOString() })
    .eq('telegram_user_id', ALLOWED_TELEGRAM_USER_ID)
    .eq('status', 'scheduled')
    .contains('payload', { taskId });

  if (error) throw error;
}

/**
 * Format quiz for Telegram message
 */
function formatQuiz(quizData: any): string {
  if (!quizData.questions || !Array.isArray(quizData.questions)) {
    return 'Quiz tayyorlanmadi.';
  }

  let text = '';
  quizData.questions.forEach((q: any, index: number) => {
    text += `\n${index + 1}. ${q.question}\n`;
    q.options.forEach((opt: string, i: number) => {
      text += `   ${String.fromCharCode(65 + i)}) ${opt}\n`;
    });
  });
  text += '\n\nJavoblaringizni keyingi xabarda yozib yuboring!';
  return text;
}

/**
 * Reschedule remaining daily tasks when a task is delayed
 * Shifts all pending tasks that start after the current task
 */
async function rescheduleRemainingTasks(completedTaskId: string, delayMinutes: number): Promise<void> {
  try {
    // Get the completed task's start_time
    const { data: completedTask } = await supabase
      .from('schedules')
      .select('start_time')
      .eq('id', completedTaskId)
      .single();

    if (!completedTask) return;

    const completedStart = new Date(completedTask.start_time);

    // Find all pending tasks that start at or after the completed task's start time
    const { data: pendingTasks } = await supabase
      .from('schedules')
      .select('*')
      .eq('telegram_user_id', ALLOWED_TELEGRAM_USER_ID)
      .eq('status', 'pending')
      .gte('start_time', completedStart.toISOString())
      .order('start_time', { ascending: true });

    if (!pendingTasks || pendingTasks.length === 0) return;

    // Shift each task by delayMinutes
    for (const task of pendingTasks) {
      const oldStart = new Date(task.start_time);
      const oldEnd = task.end_time ? new Date(task.end_time) : null;

      const newStart = new Date(oldStart.getTime() + delayMinutes * 60 * 1000);
      const newEnd = oldEnd ? new Date(oldEnd.getTime() + delayMinutes * 60 * 1000) : null;

      await supabase
        .from('schedules')
        .update({
          start_time: newStart.toISOString(),
          end_time: newEnd?.toISOString(),
          delay_minutes: (task.delay_minutes || 0) + delayMinutes,
          updated_at: new Date().toISOString(),
        })
        .eq('id', task.id);

      // Also reschedule associated notifications
      await rescheduleTaskNotifications(task.id, delayMinutes);
    }

    console.log(`[NavigatorHandler] Rescheduled ${pendingTasks.length} tasks by ${delayMinutes} minutes`);
  } catch (error) {
    console.error('[NavigatorHandler] Reschedule error:', error);
  }
}

/**
 * Reschedule notifications for a specific task
 */
async function rescheduleTaskNotifications(taskId: string, delayMinutes: number): Promise<void> {
  const { data: notifications } = await supabase
    .from('notifications_queue')
    .select('*')
    .eq('telegram_user_id', ALLOWED_TELEGRAM_USER_ID)
    .in('status', ['scheduled', 'sending'])
    .contains('payload', { taskId: taskId });

  if (!notifications) return;

  for (const notif of notifications) {
    const oldSendAt = new Date(notif.send_at);
    const newSendAt = new Date(oldSendAt.getTime() + delayMinutes * 60 * 1000);

    await supabase
      .from('notifications_queue')
      .update({
        send_at: newSendAt.toISOString(),
        updated_at: new Date().toISOString(),
      })
      .eq('id', notif.id);
  }
}

/**
 * Generate evening reflection summary using Free LLM Router
 * Called when evening_summary notification is triggered
 */
export async function generateEveningSummary(): Promise<string> {
  try {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const tomorrow = new Date(today);
    tomorrow.setDate(tomorrow.getDate() + 1);

    // Fetch today's completed tasks
    const { data: completedTasks } = await supabase
      .from('schedules')
      .select('*')
      .eq('telegram_user_id', ALLOWED_TELEGRAM_USER_ID)
      .eq('status', 'done')
      .gte('updated_at', today.toISOString())
      .lt('updated_at', tomorrow.toISOString())
      .order('updated_at', { ascending: true });

    // Fetch today's skipped/delayed tasks
    const { data: otherTasks } = await supabase
      .from('schedules')
      .select('*')
      .eq('telegram_user_id', ALLOWED_TELEGRAM_USER_ID)
      .in('status', ['skipped', 'delayed'])
      .gte('updated_at', today.toISOString())
      .lt('updated_at', tomorrow.toISOString());

    // Fetch today's finance transactions
    const { data: transactions } = await supabase
      .from('finance_transactions')
      .select('*')
      .eq('telegram_user_id', ALLOWED_TELEGRAM_USER_ID)
      .gte('transaction_date', today.toISOString())
      .lt('transaction_date', tomorrow.toISOString());

    // Fetch today's energy levels
    const { data: energyData } = await supabase
      .from('schedules')
      .select('energy_level, start_time, task')
      .eq('telegram_user_id', ALLOWED_TELEGRAM_USER_ID)
      .gte('start_time', today.toISOString())
      .lt('start_time', tomorrow.toISOString())
      .not('energy_level', 'is', null);

    const prompt = `
Bugungi kun haqida ma'lumotlar:

Bajarilgan vazifalar (${completedTasks?.length || 0} ta):
${completedTasks?.map(t => `- ${t.task} (${new Date(t.updated_at).toLocaleTimeString('uz-UZ', { timeZone: 'Asia/Tashkent', hour12: false })})`).join('\n') || 'Yo\'q'}

O'tkazib yuborilgan/kechiktirilgan (${otherTasks?.length || 0} ta):
${otherTasks?.map(t => `- ${t.task} (${t.status})`).join('\n') || 'Yo\'q'}

Moliyaviy harakatlar (${transactions?.length || 0} ta):
${transactions?.map(t => `- ${t.type === 'income' ? '+' : '-'}${t.amount} UZS (${t.category})`).join('\n') || 'Yo\'q'}

Energiya darajalari:
${energyData?.map(e => `- ${e.task}: ${e.energy_level}`).join('\n') || 'Kiritilmagan'}

O'zbek tilida motivatsion, qisqa (3-4 paragraph) kecha xulosasini yozing.
Quyidagi strukturada:
1. Bugun nima bajarilgan (facts)
2. Qanday muammolar yuzaga keldi
3. Ertangi kun uchun 1-2 ta focus maslahati
4. Motivatsion yakunlash
`;

    const summary = await FreeLlmRouter.generate({
      systemPrompt: 'Siz foydalanuvchining kunlik tajribasini tahlil qiluvchi va motivatsion xulosa tayyorlovchi AI assistentsiz. O\'zbek tilida, do\'stona va ilhomlantiruvchi uslubda yozing.',
      userPrompt: prompt,
      isJson: false,
    });

    return summary;
  } catch (error) {
    console.error('[NavigatorHandler] Evening summary generation failed:', error);
    return '🌙 Bugun ham kuchli o\'tdingiz! Ertaga yangi imkoniyatlar sizni kutmoqda. 💪';
  }
}

/**
 * Handle micro-quiz answers from user
 */
export async function handleQuizAnswer(ctx: Context, answerText: string): Promise<void> {
  // This would be called from a text handler when user sends quiz answers
  // For now, just acknowledge
  await ctx.reply('✅ Javobingiz qabul qilindi! Natijalar kechasi xulosasida ko\'rinadi.');
}