import { Context } from 'telegraf';
import { MultiIntentParser, IntentAction } from '../services/multiIntentParser';
import { createClient } from '@supabase/supabase-js';
import axios from 'axios';
import { scheduleRoutineReminders } from '../workers/outboxWorker';

const supabase = createClient(
  process.env.SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!
);

const ALLOWED_TELEGRAM_USER_ID = Number(process.env.ALLOWED_TELEGRAM_USER_ID);

// In-memory store for pending confirmation sessions: chatId -> IntentAction[]
const pendingConfirmations = new Map<number, IntentAction[]>();

export class IntentHandler {
  public static async handleTextMessage(ctx: Context, text: string) {
    const chatId = ctx.chat?.id;
    if (!chatId) return;

    await ctx.reply("🤖 Xabaringiz tahlil qilinmoqda...");

    try {
      const result = await MultiIntentParser.parseText(text);
      if (!result.actions || result.actions.length === 0) {
        await ctx.reply("Hech qanday amal topilmadi.");
        return;
      }

      pendingConfirmations.set(chatId, result.actions);

      let cardText = "📋 **Aniqlangan amallar tasdiqlash uchun:**\n\n";
      result.actions.forEach((action, index) => {
        cardText += `${index + 1}. [${action.table}] ${action.summary}\n`;
      });
      cardText += "\nUshbu amallarni bajarishni tasdiqlaysizmi?";

      await ctx.reply(cardText, {
        parse_mode: 'Markdown',
        reply_markup: {
          inline_keyboard: [
            [
              { text: "✅ Tasdiqlash", callback_data: "intent_confirm" },
              { text: "❌ Bekor qilish", callback_data: "intent_cancel" },
            ],
          ],
        },
      });
    } catch (err) {
      console.error("Intent parsing error:", err);
      await ctx.reply("Xabarni tahlil qilishda xatolik yuz berdi.");
    }
  }

  public static async handleVoiceMessage(ctx: Context, fileId: string) {
    const chatId = ctx.chat?.id;
    if (!chatId) return;

    await ctx.reply("🎙 Ovozli xabar qabul qilindi, tahlil qilinmoqda...");

    try {
      // Get file URL from Telegram
      const fileLink = await ctx.telegram.getFileLink(fileId);
      const response = await axios.get(fileLink.href, {
        responseType: 'arraybuffer',
        timeout: 30000,
        maxContentLength: 20 * 1024 * 1024,
      });
      const audioBuffer = Buffer.from(response.data);

      const result = await MultiIntentParser.parseVoice(audioBuffer);
      if (!result.actions || result.actions.length === 0) {
        await ctx.reply("Ovozli xabardan hech qanday amal topilmadi.");
        return;
      }

      pendingConfirmations.set(chatId, result.actions);

      let cardText = "📋 **Ovozli xabardan aniqlangan amallar:**\n\n";
      result.actions.forEach((action, index) => {
        cardText += `${index + 1}. [${action.table}] ${action.summary}\n`;
      });
      cardText += "\nUshbu amallarni bajarishni tasdiqlaysizmi?";

      await ctx.reply(cardText, {
        parse_mode: 'Markdown',
        reply_markup: {
          inline_keyboard: [
            [
              { text: "✅ Tasdiqlash", callback_data: "intent_confirm" },
              { text: "❌ Bekor qilish", callback_data: "intent_cancel" },
            ],
          ],
        },
      });
    } catch (err) {
      console.error("Voice parsing error:", err);
      await ctx.reply("Ovozli xabarni qayta ishlashda xatolik yuz berdi.");
    }
  }

  public static async handleCallback(ctx: Context) {
    const callbackQuery = ctx.callbackQuery as any;
    if (!callbackQuery) return;

    const chatId = callbackQuery.message?.chat.id;
    const data = callbackQuery.data;
    if (!chatId) return;

    if (data === "intent_cancel") {
      pendingConfirmations.delete(chatId);
      await ctx.editMessageText("❌ Amallar bekor qilindi.");
      await ctx.answerCbQuery();
      return;
    }

    if (data === "intent_confirm") {
      const actions = pendingConfirmations.get(chatId);
      if (!actions || actions.length === 0) {
        await ctx.editMessageText("⚠️ Tasdiqlash uchun amallar topilmadi yoki muddati o'tgan.");
        await ctx.answerCbQuery();
        return;
      }

      try {
        for (const action of actions) {
          const insertData = {
            ...action.data,
            telegram_user_id: ALLOWED_TELEGRAM_USER_ID,
          };
          let result;
          if (action.table === 'user_settings') {
            const { data: existingSettings, error: settingsError } = await supabase
              .from('user_settings')
              .select('id')
              .eq('telegram_user_id', ALLOWED_TELEGRAM_USER_ID)
              .maybeSingle();
            if (settingsError) throw settingsError;

            result = existingSettings
              ? await supabase
                  .from('user_settings')
                  .update(action.data)
                  .eq('telegram_user_id', ALLOWED_TELEGRAM_USER_ID)
                  .select()
                  .single()
              : await supabase
                  .from('user_settings')
                  .insert(insertData)
                  .select()
                  .single();
          } else {
            result = await supabase
              .from(action.table)
              .insert(insertData)
              .select()
              .single();
          }

          if (result.error) throw result.error;
          if (action.table === 'schedules' && result.data?.status === 'pending') {
            await scheduleRoutineReminders(result.data);
          }
        }

        pendingConfirmations.delete(chatId);
        await ctx.editMessageText("✅ Barcha amallar muvaffaqiyatli bajarildi va bazaga saqlandi!");
      } catch (dbErr) {
        console.error("Database insert error during confirmation:", dbErr);
        await ctx.editMessageText("❌ Bazaga saqlashda xatolik yuz berdi.");
      }

      await ctx.answerCbQuery();
      return;
    }
  }
}
