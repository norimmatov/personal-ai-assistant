import { FreeLlmRouter } from './freeLlmRouter';

export type AllowedTable =
  | 'schedules'
  | 'finance_transactions'
  | 'debts'
  | 'brain_dumps'
  | 'user_settings'
  | 'notifications_queue';

export interface IntentAction {
  table: AllowedTable;
  data: Record<string, any>;
  summary: string;
}

export interface ParseResult {
  actions: IntentAction[];
  rawText?: string;
}

const ALLOWED_TABLES = new Set<string>([
  'schedules',
  'finance_transactions',
  'debts',
  'brain_dumps',
  'user_settings',
  'notifications_queue',
]);

function safeParseActions(raw: string): IntentAction[] {
  try {
    const cleaned = raw
      .replace(/^```json\s*/i, '')
      .replace(/^```\s*/i, '')
      .replace(/\s*```$/i, '')
      .trim();

    const parsed = JSON.parse(cleaned);
    if (!parsed || !Array.isArray(parsed.actions)) return [];

    return parsed.actions.filter(
      (item: any): item is IntentAction =>
        item &&
        typeof item === 'object' &&
        ALLOWED_TABLES.has(item.table) &&
        item.data &&
        typeof item.data === 'object' &&
        typeof item.summary === 'string' &&
        item.summary.trim().length > 0
    );
  } catch (e) {
    console.error('[MultiIntentParser] Failed to parse LLM response as JSON:', raw);
    return [];
  }
}

export class MultiIntentParser {
  private static buildSystemPrompt(): string {
    const now = new Date();
    const tashkentDate = now.toLocaleDateString('en-CA', { timeZone: 'Asia/Tashkent' }); // YYYY-MM-DD
    const tashkentTime = now.toLocaleTimeString('en-GB', {
      timeZone: 'Asia/Tashkent',
      hour12: false,
      hour: '2-digit',
      minute: '2-digit',
    });

    return `
Siz "Shaxsiy AI Yordamchi" tizimi uchun intent parserisiz.
Foydalanuvchi xabarlarini (matn yoki ovozli) tahlil qiling va quyidagi jadvallar uchun amallarni ajratib oling:
1. schedules: Vazifalar, uchrashuvlar.
2. finance_transactions: Daromad yoki xarajatlar.
3. debts: Qarz berilgan yoki olingan.
4. brain_dumps: Shunchaki qaydlar, g'oyalar.
5. user_settings: Sozlamalar (mavzu, bildirishnoma vaqti va h.k.).
6. notifications_queue: Kelajakda yuborilishi kerak bo'lgan eslatmalar.

Vaqt zonasi: Asia/Tashkent (UTC+5).
Bugungi sana (YYYY-MM-DD): ${tashkentDate}
Hozirgi vaqt (HH:mm): ${tashkentTime}

Qoidalar:
- "bugun", "ertaga", "kecha" so'zlarini Asia/Tashkent (UTC+5) bo'yicha hisoblang.
- Barcha ISO_TIMESTAMPTZ qiymatlari oxirida majburiy "+05:00" yozing (masalan: "${tashkentDate}T18:30:00+05:00").
- Narxlar/pullarni faqat raqam (number) ko'rinishida chiqaring (masalan: 50000, 120000).
- Har bir amal uchun "summary" (o'zbek tilida qisqa tavsif) bering.
- Javob faqat JSON formatida bo'lsin:
{
  "actions": [
    { "table": "...", "data": {...}, "summary": "..." }
  ]
}

Data formatlari:
- schedules: { task: string, start_time: ISO_TIMESTAMPTZ, end_time?: ISO_TIMESTAMPTZ, status: 'pending' }
- finance_transactions: { type: 'income'|'expense', category: string, amount: number, currency: 'UZS'|'USD', transaction_date: ISO_TIMESTAMPTZ, description?: string }
- debts: { type: 'lent'|'borrowed', person_name: string, total_amount: number, remaining_amount: number, due_date?: 'YYYY-MM-DD', status: 'pending' }
- brain_dumps: { raw_text: string }
- user_settings: { notification_interval_minutes?: 30|60, theme_mode?: 'night'|'day'|'auto', evening_summary_time?: string, grace_period_minutes?: number }
- notifications_queue: { payload: { text: string }, send_at: ISO_TIMESTAMPTZ, is_critical: boolean }
`.trim();
  }

  public static async parseText(text: string): Promise<ParseResult> {
    const cleanText = text.trim();
    if (!cleanText) return { actions: [], rawText: text };

    const response = await FreeLlmRouter.generate({
      systemPrompt: this.buildSystemPrompt(),
      userPrompt: cleanText,
      isJson: true,
    });

    return {
      actions: safeParseActions(response),
      rawText: cleanText,
    };
  }

  public static async parseVoice(audioBuffer: Buffer): Promise<ParseResult> {
    const response = await FreeLlmRouter.generate({
      systemPrompt: this.buildSystemPrompt(),
      userPrompt: 'Ovozli xabarni tahlil qiling va intentlarni ajrating.',
      audioBuffer,
      audioMimeType: 'audio/ogg',
      isJson: true,
    });

    return {
      actions: safeParseActions(response),
    };
  }
}
