import { Context } from 'telegraf';
import { MultiIntentParser, IntentAction } from '../services/multiIntentParser';
import { createClient } from '@supabase/supabase-js';
import axios from 'axios';
import { scheduleRoutineReminders } from '../workers/outboxWorker';

const supabaseUrl = process.env.SUPABASE_URL;
const supabaseServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const allowedUserIdRaw = Number(process.env.ALLOWED_TELEGRAM_USER_ID);

if (!supabaseUrl || !supabaseServiceKey) {
  throw new Error('SUPABASE_URL yoki SUPABASE_SERVICE_ROLE_KEY sozlanmagan.');
}

const supabase = createClient(supabaseUrl, supabaseServiceKey);

const ALLOWED_TABLES = new Set([
  'schedules',
  'tasks',
  'study_materials',
  'goals',
  'finance_entries',
  'debts',
  'user_settings',
]);

interface PendingEntry {
  actions: IntentAction[];
  createdAt: number;
}

const CONFIRMATION_TTL_MS = 10 * 60 * 1000; // 10 daqiqa
const pendingConfirmations = new Map<number, PendingEntry>();

function isAuthorized(ctx: Context): boolean {
  if (!Number.isInteger(allowedUserIdRaw) || allowedUserIdRaw <= 0) {
    return false;
  }
  const userId = ctx.from?.id;
  return typeof userId === 'number' && userId === allowedUserIdRaw;
}

function formatActionsCard(title: string, actions: IntentAction[]): string {
  const lines = actions.map((action, index) => {
    const safeTable = String(action.table ?? 'unknown');
    const safeSummary = String(action.summary ?? '').replace(/[\r\n]+/g, ' ').trim();
    return `${index + 1}. [${safeTable}] ${safeSummary}`;
  });

  return `${title}\n\n${lines.join('\n')}\n\nUshbu amallarni bajarishni tasdiqlaysizmi?`;
}

function buildConfirmationKeyboard() {
  return {
    inline_keyboard: [
      [
        { text: '✅ Tasdiqlash', callback_data: 'intent_confirm' },
        { text: '❌ Bekor qilish', callback_data: 'intent_cancel' },
      ],
    ],
  };
}

export class IntentHandler {
  public static async handleTextMessage(ctx: Context, text: string) {
    if (!isAuthorized(ctx)) {
      await ctx.reply("Sizda kirish huquqi yo'q.");
      return;
    }

    const chatId = ctx.chat?.id;
    const cleanText = text.trim();
    if (!chatId || !cleanText) return;

    const statusMsg = await ctx.reply('🤖 Xabaringiz tahlil qilinmoqda...');

    try {
      const result = await MultiIntentParser.parseText(cleanText);
      if (!result?.actions || result.actions.length === 0) {
        await ctx.telegram.editMessageText(
          chatId,
          statusMsg.message_id,
          undefined,
          'Hech qanday amal topilmadi.'
        );
        return;
      }

      pendingConfirmations.set(chatId, {
        actions: result.actions,
        createdAt: Date.now(),
      });

      const cardText = formatActionsCard(
        '📋 Aniqlangan amallar tasdiqlash uchun:',
        result.actions
      );

      await ctx.telegram.editMessageText(
        chatId,
        statusMsg.message_id,
        undefined,
        cardText,
        { reply_markup: buildConfirmationKeyboard() }
      );
    } catch (err) {
      console.error('Intent parsing error:', err);
      await ctx.telegram.editMessageText(
        chatId,
        statusMsg.message_id,
        undefined,
        'Xabarni tahlil qilishda xatolik yuz berdi.'
      );
    }
  }

  public static async handleVoiceMessage(ctx: Context, fileId: string) {
    if (!isAuthorized(ctx)) {
      await ctx.reply("Sizda kirish huquqi yo'q.");
      return;
    }

    const chatId = ctx.chat?.id;
    if (!chatId || !fileId) return;

    const statusMsg = await ctx.reply('🎙 Ovozli xabar qabul qilindi, tahlil qilinmoqda...');

    try {
      const fileLink = await ctx.telegram.getFileLink(fileId);
      const response = await axios.get<ArrayBuffer>(fileLink.href, {
        responseType: 'arraybuffer',
        timeout: 30000,
        maxContentLength: 10 * 1024 * 1024, // 10 MB limit
      });

      const audioBuffer = Buffer.from(response.data);
      const result = await MultiIntentParser.parseVoice(audioBuffer);

      if (!result?.actions || result.actions.length === 0) {
        await ctx.telegram.editMessageText(
          chatId,
          statusMsg.message_id,
          undefined,
          'Ovozli xabardan hech qanday amal topilmadi.'
        );
        return;
      }

      pendingConfirmations.set(chatId, {
        actions: result.actions,
        createdAt: Date.now(),
      });

      const cardText = formatActionsCard(
        '📋 Ovozli xabardan aniqlangan amallar:',
        result.actions
      );

      await ctx.telegram.editMessageText(
        chatId,
        statusMsg.message_id,
        undefined,
        cardText,
        { reply_markup: buildConfirmationKeyboard() }
      );
    } catch (err) {
      console.error('Voice parsing error:', err);
      await ctx.telegram.editMessageText(
        chatId,
        statusMsg.message_id,
        undefined,
        'Ovozli xabarni qayta ishlashda xatolik yuz berdi.'
      );
    }
  }

  public static async handleCallback(ctx: Context) {
    if (!isAuthorized(ctx)) {
      await ctx.answerCbQuery("Sizda kirish huquqi yo'q.", { show_alert: true });
      return;
    }

    const callbackQuery = ctx.callbackQuery as {
      data?: string;
      message?: { chat?: { id?: number } };
    } | undefined;

    const chatId = callbackQuery?.message?.chat?.id;
    const data = callbackQuery?.data;
    if (!chatId || !data) {
      await ctx.answerCbQuery();
      return;
    }

    if (data === 'intent_cancel') {
      pendingConfirmations.delete(chatId);
      await ctx.editMessageText('❌ Amallar bekor qilindi.');
      await ctx.answerCbQuery('Bekor qilindi');
      return;
    }

    if (data === 'intent_confirm') {
      const entry = pendingConfirmations.get(chatId);
      // Darhol o'chiramizki, tugma ikki marta bosilsa dublikat yozilmasin
      pendingConfirmations.delete(chatId);

      if (!entry || Date.now() - entry.createdAt > CONFIRMATION_TTL_MS) {
        await ctx.editMessageText(
          "⚠️ Tasdiqlash uchun amallar topilmadi yoki 10 daqiqalik muddati o'tgan."
        );
        await ctx.answerCbQuery();
        return;
      }

      try {
        for (const action of entry.actions) {
          if (!ALLOWED_TABLES.has(action.table)) {
            throw new Error(`Ruxsat etilmagan jadval: ${action.table}`);
          }

          // Foydalanuvchi ID sini majburiy o'rnatamiz (LLM boshqa qiymat yuborsa ham ustidan yozadi)
          const sanitizedData = {
            ...(action.data ?? {}),
            telegram_user_id: allowedUserIdRaw,
          };

          if (action.table === 'user_settings') {
            const { data: existingSettings, error: settingsError } = await supabase
              .from('user_settings')
              .select('id')
              .eq('telegram_user_id', allowedUserIdRaw)
              .maybeSingle();

            if (settingsError) throw settingsError;

            const { error: upsertError } = existingSettings
              ? await supabase
                  .from('user_settings')
                  .update(sanitizedData)
                  .eq('telegram_user_id', allowedUserIdRaw)
              : await supabase.from('user_settings').insert(sanitizedData);

            if (upsertError) throw upsertError;
          } else {
            const { data: insertedRow, error: insertError } = await supabase
              .from(action.table)
              .insert(sanitizedData)
              .select()
              .single();

            if (insertError) throw insertError;

            if (action.table === 'schedules' && insertedRow?.status === 'pending') {
              await scheduleRoutineReminders(insertedRow);
            }
          }
        }

        await ctx.editMessageText(
          '✅ Barcha amallar muvaffaqiyatli bajarildi va bazaga saqlandi!'
        );
        await ctx.answerCbQuery('Saqlandi');
      } catch (dbErr) {
        console.error('Database insert error during confirmation:', dbErr);
        await ctx.editMessageText(
          '❌ Bazaga saqlashda xatolik yuz berdi. Amallar qisman bajarilgan bo‘lishi mumkin.'
        );
        await ctx.answerCbQuery('Xatolik');
      }
    }
  }
}
