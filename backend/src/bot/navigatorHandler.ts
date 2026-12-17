import { Context } from 'telegraf';
import { createClient } from '@supabase/supabase-js';
import { FreeLlmRouter } from '../services/freeLlmRouter';

const supabase = createClient(
  process.env.SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!
);

const ALLOWED_TELEGRAM_USER_ID = Number(process.env.ALLOWED_TELEGRAM_USER_ID);
const TASHKENT_OFFSET_MS = 5 * 60 * 60 * 1000; // UTC+5

/**
 * Asia/Tashkent bo'yicha bugungi kunning 00:00 va 24:00 chegaralarini UTC ISO da qaytaradi
 */
function getTashkentDayBounds(baseDate: Date = new Date()): { start: Date; end: Date } {
  const shifted = new Date(baseDate.getTime() + TASHKENT_OFFSET_MS);
  const year = shifted.getUTCFullYear();
  const month = shifted.getUTCMonth();
  const day = shifted.getUTCDate();

  const startUtcMs = Date.UTC(year, month, day, 0, 0, 0, 0) - TASHKENT_OFFSET_MS;
  const endUtcMs = startUtcMs + 24 * 60 * 60 * 1000;

  return {
    start: new Date(startUtcMs),
    end: new Date(endUtcMs),
  };
}

/**
 * Asia/Tashkent bo'yicha berilgan soat:daqiqani UTC Date ga aylantiradi
 */
function getTashkentTime(hour: number, minute: number, addDays = 0): Date {
  const { start } = getTashkentDayBounds();
  return new Date(start.getTime() + addDays * 24 * 60 * 60 * 1000 + (hour * 60 + minute) * 60 * 1000);
}

/**
 * Callback auth tekshiruvi
 */
function isAuthorized(ctx: Context): boolean {
  if (!Number.isInteger(ALLOWED_TELEGRAM_USER_ID) || ALLOWED_TELEGRAM_USER_ID <= 0) {
    return false;
  }
  return ctx.from?.id === ALLOWED_TELEGRAM_USER_ID;
}

export async function handleNavigatorCallback(ctx: Context): Promise<void> {
  const callbackQuery = ctx.callbackQuery as { data?: string } | undefined;
  const data = callbackQuery?.data;
  if (!data) return;

  if (!isAuthorized(ctx)) {
    await ctx.answerCbQuery("Sizda kirish huquqi yo'q.", { show_alert: true });
    return;
  }

  try {
    if (data.startsWith('nav_done_') || data.startsWith('grace_done_')) {
      const taskId = data.replace(/^(nav|grace)_done_/, '');
      await handleTaskDone(ctx, taskId);
    } else if (data.startsWith('nav_delay_') || data.startsWith('grace_delay_')) {
      const raw = data.replace(/^(nav|grace)_delay_/, '');
      const parts = raw.split('_');
      const taskId = parts[0];
      const defaultMin = data.startsWith('grace_') ? 15 : 30;
      const parsedMin = Number.parseInt(parts[1] ?? '', 10);
      const delayMinutes = Number.isFinite(parsedMin) && parsedMin > 0 ? parsedMin : defaultMin;
      await handleTaskDelayed(ctx, taskId, delayMinutes);
    } else if (data.startsWith('nav_skip_') || data.startsWith('grace_skip_')) {
      const taskId = data.replace(/^(nav|grace)_skip_/, '');
      await handleTaskSkipped(ctx, taskId);
    } else if (data.startsWith('nav_5min_')) {
      await handleFiveMinuteStart(ctx, data.replace('nav_5min_', ''));
    } else if (data.startsWith('nav_energy_')) {
      const parts = data.replace('nav_energy_', '').split('_');
      const level = parts[1];
      if (level === 'high' || level === 'medium' || level === 'low') {
        await handleEnergyLevel(ctx, parts[0], level);
      }
    }

    await ctx.answerCbQuery();
  } catch (error) {
    console.error('[NavigatorHandler] Error:', error);
    await ctx.answerCbQuery('Xatolik yuz berdi.');
  }
}

async function handleTaskDone(ctx: Context, taskId: string): Promise<void> {
  const now = new Date();

  const { data: schedule, error: fetchError } = await supabase
    .from('schedules')
    .select('id, task, start_time, delay_minutes')
    .eq('id', taskId)
    .eq('telegram_user_id', ALLOWED_TELEGRAM_USER_ID)
    .maybeSingle();

  if (fetchError) throw fetchError;
  if (!schedule) {
    await ctx.editMessageText('⚠️ Vazifa topilmadi.');
    return;
  }

  const scheduledStart = new Date(schedule.start_time);
  const delayMinutes = Math.max(
    0,
    Math.round((now.getTime() - scheduledStart.getTime()) / (1000 * 60))
  );

  const { error: updateError } = await supabase
    .from('schedules')
    .update({
      status: 'done',
      delay_minutes: delayMinutes > 0 ? delayMinutes : schedule.delay_minutes ?? 0,
      updated_at: now.toISOString(),
    })
    .eq('id', taskId)
    .eq('telegram_user_id', ALLOWED_TELEGRAM_USER_ID);

  if (updateError) throw updateError;
  await cancelTaskNotifications(taskId);

  const { data: settings } = await supabase
    .from('user_settings')
    .select('grace_period_minutes')
    .eq('telegram_user_id', ALLOWED_TELEGRAM_USER_ID)
    .maybeSingle();

  const graceMinutes = settings?.grace_period_minutes ?? 10;
  const isOnTime = delayMinutes <= graceMinutes;

  if (schedule.task && isStudyTask(schedule.task)) {
    await scheduleMicroQuiz(taskId, schedule.task);
  }

  let responseText = '✅ Vazifa bajarildi!';
  if (delayMinutes > 0) {
    responseText += `\n\n⏱ Kechikish: ${delayMinutes} daqiqa`;
    if (!isOnTime) {
      responseText += ` (Grace perioddan keyin: ${graceMinutes} min)`;
    }
  } else {
    responseText += '\n\n🎉 Vaqtida bajarildi!';
  }

  await ctx.editMessageText(responseText);
}

async function handleTaskDelayed(ctx: Context, taskId: string, delayMinutes: number): Promise<void> {
  const now = new Date();

  const { data: currentTask, error: fetchError } = await supabase
    .from('schedules')
    .select('id, start_time, end_time, delay_minutes')
    .eq('id', taskId)
    .eq('telegram_user_id', ALLOWED_TELEGRAM_USER_ID)
    .maybeSingle();

  if (fetchError) throw fetchError;
  if (!currentTask) {
    await ctx.editMessageText('⚠️ Vazifa topilmadi.');
    return;
  }

  const newStart = new Date(new Date(currentTask.start_time).getTime() + delayMinutes * 60 * 1000);
  const newEnd = currentTask.end_time
    ? new Date(new Date(currentTask.end_time).getTime() + delayMinutes * 60 * 1000)
    : null;

  // Vazifaning o'zini ham yangilaymiz va pending da qoldiramizki, yangi vaqtida yana eslatsin
  const { error: updateError } = await supabase
    .from('schedules')
    .update({
      status: 'pending',
      start_time: newStart.toISOString(),
      end_time: newEnd?.toISOString() ?? null,
      delay_minutes: (currentTask.delay_minutes ?? 0) + delayMinutes,
      updated_at: now.toISOString(),
    })
    .eq('id', taskId)
    .eq('telegram_user_id', ALLOWED_TELEGRAM_USER_ID);

  if (updateError) throw updateError;

  await rescheduleTaskNotifications(taskId, delayMinutes);
  await rescheduleRemainingTasks(currentTask.start_time, taskId, delayMinutes);

  await ctx.editMessageText(
    `⏳ Vazifa ${delayMinutes} daqiqa kechiktirildi.\n\nQolgan kunlik reja avtomatik yangilandi.`
  );
}

async function handleTaskSkipped(ctx: Context, taskId: string): Promise<void> {
  const { error } = await supabase
    .from('schedules')
    .update({
      status: 'skipped',
      updated_at: new Date().toISOString(),
    })
    .eq('id', taskId)
    .eq('telegram_user_id', ALLOWED_TELEGRAM_USER_ID);

  if (error) throw error;
  await cancelTaskNotifications(taskId);

  await ctx.editMessageText("❌ Vazifa o'tkazib yuborildi.\n\nKeyingi vazifaga o'tamiz. Davom eting! 💪");
}

async function handleFiveMinuteStart(ctx: Context, taskId: string): Promise<void> {
  const now = new Date();
  const { data: schedule } = await supabase
    .from('schedules')
    .select('task')
    .eq('id', taskId)
    .eq('telegram_user_id', ALLOWED_TELEGRAM_USER_ID)
    .maybeSingle();

  if (!schedule) {
    await ctx.editMessageText('⚠️ Vazifa topilmadi.');
    return;
  }

  const checkTime = new Date(now.getTime() + 5 * 60 * 1000);

  const { error } = await supabase.from('notifications_queue').insert({
    telegram_user_id: ALLOWED_TELEGRAM_USER_ID,
    payload: {
      text: `⏱ 5 daqiqa o'tdi: ${schedule.task}\n\nYana davom ettirasizmi?`,
      taskId,
      type: 'routine_reminder',
    },
    send_at: checkTime.toISOString(),
    status: 'scheduled',
    is_critical: false,
    retry_count: 0,
  });

  if (error) throw error;

  await ctx.editMessageText(
    `⏱ 5 daqiqalik start boshlandi!\n\n🎯 ${schedule.task}\n\n5 daqiqa davom eting. Keyin davom ettirishni tanlaysiz.`
  );
}

async function handleEnergyLevel(
  ctx: Context,
  taskId: string,
  level: 'high' | 'medium' | 'low'
): Promise<void> {
  const energyLabels = {
    high: '⚡ Yuqori',
    medium: "🔋 O'rtacha",
    low: '🪫 Past',
  };

  const { error } = await supabase
    .from('schedules')
    .update({
      energy_level: level,
      updated_at: new Date().toISOString(),
    })
    .eq('id', taskId)
    .eq('telegram_user_id', ALLOWED_TELEGRAM_USER_ID);

  if (error) throw error;

  const suggestion =
    level === 'low'
      ? "\n\n💡 Maslahat: Dam olish vaqti kerak bo'ladi. 10-15 min dam oling yoki qisqa vazifaga o'ting."
      : '';

  await ctx.editMessageText(`✅ Energiya darajasi saqlandi: ${energyLabels[level]}${suggestion}`);
}

function isStudyTask(taskText: string): boolean {
  const studyKeywords = [
    "o'qish", 'dars', 'imlo', 'test', 'sinov', 'exam', 'assignment',
    'homework', 'uy ishi', 'lab', 'amaliy', 'lecture', 'leksiya',
    'seminar', 'kurs', 'mavzu', 'bob', 'glava', 'paragraph',
    'repeat', 'takrorlash', 'eslatma', 'summary', 'xulosa',
  ];
  const lower = taskText.toLowerCase();
  return studyKeywords.some((keyword) => lower.includes(keyword));
}

async function scheduleMicroQuiz(taskId: string, taskText: string): Promise<void> {
  try {
    const response = await FreeLlmRouter.generate({
      systemPrompt: `Siz o'zbek tilida qisqa test (micro-quiz) generatsiya qiluvchi AI assistentsiz.
Foydalanuvchi "${taskText}" mavzusida o'qigan.
3 ta tanlovli savol (multiple choice) yarating, har biri 4 variant (A, B, C, D) bilan.
Javob faqat JSON formatida: { "questions": [ { "question": "...", "options": ["A", "B", "C", "D"], "correct": 0 } ] }`,
      userPrompt: `Mavzu: ${taskText}`,
      isJson: true,
    });

    const quizData = JSON.parse(response);
    let quizTime = getTashkentTime(22, 30, 0);
    if (quizTime <= new Date()) {
      quizTime = getTashkentTime(8, 0, 1);
    }

    await supabase.from('notifications_queue').insert({
      telegram_user_id: ALLOWED_TELEGRAM_USER_ID,
      payload: {
        text: `🧠 Micro-Quiz: ${taskText}\n\n${formatQuiz(quizData)}`,
        taskId,
        type: 'micro_quiz',
        quizData,
      },
      send_at: quizTime.toISOString(),
      status: 'scheduled',
      is_critical: false,
      retry_count: 0,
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

function formatQuiz(quizData: any): string {
  if (!quizData?.questions || !Array.isArray(quizData.questions)) {
    return 'Quiz tayyorlanmadi.';
  }

  let text = '';
  quizData.questions.forEach((q: any, index: number) => {
    text += `\n${index + 1}. ${q.question}\n`;
    if (Array.isArray(q.options)) {
      q.options.forEach((opt: string, i: number) => {
        text += `   ${String.fromCharCode(65 + i)}) ${opt}\n`;
      });
    }
  });
  text += '\n\nJavoblaringizni keyingi xabarda yozib yuboring!';
  return text;
}

async function rescheduleRemainingTasks(
  referenceStartIso: string,
  excludeTaskId: string,
  delayMinutes: number
): Promise<void> {
  try {
    const { data: pendingTasks } = await supabase
      .from('schedules')
      .select('id, start_time, end_time, delay_minutes')
      .eq('telegram_user_id', ALLOWED_TELEGRAM_USER_ID)
      .eq('status', 'pending')
      .neq('id', excludeTaskId)
      .gte('start_time', referenceStartIso)
      .order('start_time', { ascending: true });

    if (!pendingTasks || pendingTasks.length === 0) return;

    for (const task of pendingTasks) {
      const oldStart = new Date(task.start_time);
      const oldEnd = task.end_time ? new Date(task.end_time) : null;

      const newStart = new Date(oldStart.getTime() + delayMinutes * 60 * 1000);
      const newEnd = oldEnd ? new Date(oldEnd.getTime() + delayMinutes * 60 * 1000) : null;

      await supabase
        .from('schedules')
        .update({
          start_time: newStart.toISOString(),
          end_time: newEnd?.toISOString() ?? null,
          delay_minutes: (task.delay_minutes ?? 0) + delayMinutes,
          updated_at: new Date().toISOString(),
        })
        .eq('id', task.id);

      await rescheduleTaskNotifications(task.id, delayMinutes);
    }

    console.log(`[NavigatorHandler] Rescheduled ${pendingTasks.length} tasks by ${delayMinutes} minutes`);
  } catch (error) {
    console.error('[NavigatorHandler] Reschedule error:', error);
  }
}

async function rescheduleTaskNotifications(taskId: string, delayMinutes: number): Promise<void> {
  const { data: notifications } = await supabase
    .from('notifications_queue')
    .select('id, send_at')
    .eq('telegram_user_id', ALLOWED_TELEGRAM_USER_ID)
    .eq('status', 'scheduled')
    .contains('payload', { taskId });

  if (!notifications) return;

  for (const notif of notifications) {
    const newSendAt = new Date(new Date(notif.send_at).getTime() + delayMinutes * 60 * 1000);

    await supabase
      .from('notifications_queue')
      .update({
        send_at: newSendAt.toISOString(),
        updated_at: new Date().toISOString(),
      })
      .eq('id', notif.id);
  }
}

export async function generateEveningSummary(): Promise<string> {
  try {
    const { start: today, end: tomorrow } = getTashkentDayBounds();

    const [{ data: completedTasks }, { data: otherTasks }, { data: transactions }, { data: energyData }] =
      await Promise.all([
        supabase
          .from('schedules')
          .select('*')
          .eq('telegram_user_id', ALLOWED_TELEGRAM_USER_ID)
          .eq('status', 'done')
          .gte('updated_at', today.toISOString())
          .lt('updated_at', tomorrow.toISOString())
          .order('updated_at', { ascending: true }),
        supabase
          .from('schedules')
          .select('*')
          .eq('telegram_user_id', ALLOWED_TELEGRAM_USER_ID)
          .in('status', ['skipped', 'delayed'])
          .gte('updated_at', today.toISOString())
          .lt('updated_at', tomorrow.toISOString()),
        supabase
          .from('finance_transactions')
          .select('*')
          .eq('telegram_user_id', ALLOWED_TELEGRAM_USER_ID)
          .gte('transaction_date', today.toISOString())
          .lt('transaction_date', tomorrow.toISOString()),
        supabase
          .from('schedules')
          .select('energy_level, start_time, task')
          .eq('telegram_user_id', ALLOWED_TELEGRAM_USER_ID)
          .gte('start_time', today.toISOString())
          .lt('start_time', tomorrow.toISOString())
          .not('energy_level', 'is', null),
      ]);

    const prompt = `
Bugungi kun haqida ma'lumotlar:

Bajarilgan vazifalar (${completedTasks?.length || 0} ta):
${completedTasks?.map((t) => `- ${t.task} (${new Date(t.updated_at).toLocaleTimeString('uz-UZ', { timeZone: 'Asia/Tashkent', hour12: false })})`).join('\n') || "Yo'q"}

O'tkazib yuborilgan/kechiktirilgan (${otherTasks?.length || 0} ta):
${otherTasks?.map((t) => `- ${t.task} (${t.status})`).join('\n') || "Yo'q"}

Moliyaviy harakatlar (${transactions?.length || 0} ta):
${transactions?.map((t) => `- ${t.type === 'income' ? '+' : '-'}${t.amount} UZS (${t.category})`).join('\n') || "Yo'q"}

Energiya darajalari:
${energyData?.map((e) => `- ${e.task}: ${e.energy_level}`).join('\n') || 'Kiritilmagan'}

O'zbek tilida motivatsion, qisqa (3-4 paragraph) kecha xulosasini yozing.
Quyidagi strukturada:
1. Bugun nima bajarilgan (facts)
2. Qanday muammolar yuzaga keldi
3. Ertangi kun uchun 1-2 ta focus maslahati
4. Motivatsion yakunlash
`;

    return await FreeLlmRouter.generate({
      systemPrompt:
        "Siz foydalanuvchining kunlik tajribasini tahlil qiluvchi va motivatsion xulosa tayyorlovchi AI assistentsiz. O'zbek tilida, do'stona va ilhomlantiruvchi uslubda yozing.",
      userPrompt: prompt,
      isJson: false,
    });
  } catch (error) {
    console.error('[NavigatorHandler] Evening summary generation failed:', error);
    return "🌙 Bugun ham kuchli o'tdingiz! Ertaga yangi imkoniyatlar sizni kutmoqda. 💪";
  }
}

export async function handleQuizAnswer(ctx: Context, _answerText: string): Promise<void> {
  await ctx.reply("✅ Javobingiz qabul qilindi! Natijalar kechasi xulosasida ko'rinadi.");
}
