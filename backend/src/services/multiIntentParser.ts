import { FreeLlmRouter } from './freeLlmRouter';

export interface IntentAction {
  table: 'schedules' | 'finance_transactions' | 'debts' | 'brain_dumps' | 'user_settings' | 'notifications_queue';
  data: any;
  summary: string;
}

export interface ParseResult {
  actions: IntentAction[];
  rawText?: string;
}

export class MultiIntentParser {
  private static readonly SYSTEM_PROMPT = `
Siz "Shaxsiy AI Yordamchi" tizimi uchun intent parserisiz.
Foydalanuvchi xabarlarini (matn yoki ovozli) tahlil qiling va quyidagi jadvallar uchun amallarni ajratib oling:
1. schedules: Vazifalar, uchrashuvlar.
2. finance_transactions: Daromad yoki xarajatlar.
3. debts: Qarz berilgan yoki olingan.
4. brain_dumps: Shunchaki qaydlar, g'oyalar.
5. user_settings: Sozlamalar (mavzu, bildirishnoma vaqti va h.k.).
6. notifications_queue: Kelajakda yuborilishi kerak bo'lgan eslatmalar.

Vaqt zonasi: Asia/Tashkent (UTC+5).
Bugungi sana: \${new Date().toLocaleDateString('uz-UZ', { timeZone: 'Asia/Tashkent' })}.
Hozirgi vaqt: \${new Date().toLocaleTimeString('uz-UZ', { timeZone: 'Asia/Tashkent', hour12: false })}.

Qoidalar:
- "bugun", "ertaga", "kecha" so'zlarini UTC+5 bo'yicha hisoblang.
- Narxlar/pullarni raqam ko'rinishida chiqaring.
- Har bir amal uchun "summary" (o'zbek tilida qisqa tavsif) bering.
- Javob faqat JSON formatida bo'lsin: { "actions": [ { "table": "...", "data": {...}, "summary": "..." } ] }

Data formatlari:
- schedules: { task: string, start_time: ISO_TIMESTAMPTZ, end_time?: ISO_TIMESTAMPTZ, status: 'pending' }
- finance_transactions: { type: 'income'|'expense', category: string, amount: number, currency: 'UZS'|'USD', transaction_date: ISO_TIMESTAMPTZ, description?: string }
- debts: { type: 'lent'|'borrowed', person_name: string, total_amount: number, remaining_amount: number, due_date?: ISO_DATE, status: 'pending' }
- brain_dumps: { raw_text: string }
- user_settings: { notification_interval_minutes?: 30|60, theme_mode?: 'night'|'day'|'auto', evening_summary_time?: string, grace_period_minutes?: number }
- notifications_queue: { payload: { text: string }, send_at: ISO_TIMESTAMPTZ, is_critical: boolean }
`;

  public static async parseText(text: string): Promise<ParseResult> {
    const response = await FreeLlmRouter.generate({
      systemPrompt: this.SYSTEM_PROMPT.replace(/\${new Date\(\)\.toLocaleDateString\('uz-UZ', { timeZone: 'Asia\/Tashkent' }\)}/g, new Date().toLocaleDateString('uz-UZ', { timeZone: 'Asia/Tashkent' }))
                                     .replace(/\${new Date\(\)\.toLocaleTimeString\('uz-UZ', { timeZone: 'Asia\/Tashkent', hour12: false }\)}/g, new Date().toLocaleTimeString('uz-UZ', { timeZone: 'Asia/Tashkent', hour12: false })),
      userPrompt: text,
      isJson: true,
    });

    try {
      const parsed = JSON.parse(response);
      return { actions: parsed.actions || [], rawText: text };
    } catch (e) {
      console.error('Failed to parse LLM response as JSON:', response);
      return { actions: [] };
    }
  }

  public static async parseVoice(audioBuffer: Buffer): Promise<ParseResult> {
    const response = await FreeLlmRouter.generate({
      systemPrompt: this.SYSTEM_PROMPT.replace(/\${new Date\(\)\.toLocaleDateString\('uz-UZ', { timeZone: 'Asia\/Tashkent' }\)}/g, new Date().toLocaleDateString('uz-UZ', { timeZone: 'Asia/Tashkent' }))
                                     .replace(/\${new Date\(\)\.toLocaleTimeString\('uz-UZ', { timeZone: 'Asia\/Tashkent', hour12: false }\)}/g, new Date().toLocaleTimeString('uz-UZ', { timeZone: 'Asia/Tashkent', hour12: false })),
      userPrompt: "Ovozli xabarni tahlil qiling va intentlarni ajrating.",
      audioBuffer,
      audioMimeType: 'audio/ogg',
      isJson: true,
    });

    try {
      const parsed = JSON.parse(response);
      return { actions: parsed.actions || [] };
    } catch (e) {
      console.error('Failed to parse LLM response as JSON:', response);
      return { actions: [] };
    }
  }
}
