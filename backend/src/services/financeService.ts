import { createClient } from "@supabase/supabase-js";
import { FreeLlmRouter } from "./freeLlmRouter";

const supabase = createClient(
  process.env.SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!
);

const TASHKENT_OFFSET_MS = 5 * 60 * 60 * 1000; // UTC+5

/**
 * Asia/Tashkent (UTC+5) bo'yicha aniq kun, hafta (dushanba) va oy boshini UTC Date sifatida qaytaradi
 */
function getTashkentPeriods(baseDate: Date = new Date()) {
  const shifted = new Date(baseDate.getTime() + TASHKENT_OFFSET_MS);
  const year = shifted.getUTCFullYear();
  const month = shifted.getUTCMonth();
  const date = shifted.getUTCDate();
  const dayOfWeek = shifted.getUTCDay(); // 0 = Yakshanba, 1 = Dushanba

  const dailyStart = new Date(Date.UTC(year, month, date, 0, 0, 0, 0) - TASHKENT_OFFSET_MS);

  const mondayDiff = dayOfWeek === 0 ? -6 : 1 - dayOfWeek;
  const weeklyStart = new Date(
    Date.UTC(year, month, date + mondayDiff, 0, 0, 0, 0) - TASHKENT_OFFSET_MS
  );

  const monthlyStart = new Date(Date.UTC(year, month, 1, 0, 0, 0, 0) - TASHKENT_OFFSET_MS);

  const tomorrowStart = new Date(dailyStart.getTime() + 24 * 60 * 60 * 1000);
  const tomorrowEnd = new Date(tomorrowStart.getTime() + 24 * 60 * 60 * 1000 - 1);

  return { now: baseDate, dailyStart, weeklyStart, monthlyStart, tomorrowStart, tomorrowEnd };
}

function getTashkentMorning(dateStr: string, hour = 9, minute = 0): Date {
  const d = new Date(dateStr);
  const shifted = new Date(d.getTime() + TASHKENT_OFFSET_MS);
  return new Date(
    Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth(), shifted.getUTCDate(), hour, minute, 0, 0) -
      TASHKENT_OFFSET_MS
  );
}

function safeJsonParse<T>(raw: string): T {
  const cleaned = raw
    .replace(/^```json\s*/i, "")
    .replace(/^```\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
  return JSON.parse(cleaned) as T;
}

export interface FinanceTransaction {
  id: string;
  telegram_user_id: number;
  type: "income" | "expense";
  category: string;
  source: string | null;
  amount: number;
  currency: string;
  transaction_date: string;
  description: string | null;
  created_at: string;
}

export interface Debt {
  id: string;
  telegram_user_id: number;
  type: "lent" | "borrowed";
  person_name: string;
  total_amount: number;
  remaining_amount: number;
  due_date: string | null;
  status: "pending" | "partial" | "settled";
  created_at: string;
  updated_at: string;
}

export interface CreateTransactionInput {
  type: "income" | "expense";
  category: string;
  source?: string;
  amount: number;
  description?: string;
}

export interface CreateDebtInput {
  type: "lent" | "borrowed";
  person_name: string;
  total_amount: number;
  remaining_amount?: number;
  due_date?: string;
}

export interface RepayDebtInput {
  amount: number;
  description?: string;
}

export interface FinanceSummary {
  daily: PeriodSummary;
  weekly: PeriodSummary;
  monthly: PeriodSummary;
  incomeBySource: Record<string, number>;
  expenseByCategory: Record<string, number>;
}

export interface PeriodSummary {
  income: number;
  expense: number;
  net: number;
}

export interface FinancialAdvice {
  summary: string;
  tips: string[];
  warning?: string;
  recommendedSaving: number;
}

export class FinanceService {
  /**
   * 5 ta so'rov o'rniga 1 ta so'rov bilan kunlik/haftalik/oylik xulosani hisoblaydi
   */
  static async getFinanceSummary(telegramUserId: number): Promise<FinanceSummary> {
    const { now, dailyStart, weeklyStart, monthlyStart } = getTashkentPeriods();
    const earliestStart = weeklyStart < monthlyStart ? weeklyStart : monthlyStart;

    const { data, error } = await supabase
      .from("finance_transactions")
      .select("type, category, source, amount, transaction_date")
      .eq("telegram_user_id", telegramUserId)
      .gte("transaction_date", earliestStart.toISOString())
      .lte("transaction_date", now.toISOString());

    if (error) throw error;

    const daily: PeriodSummary = { income: 0, expense: 0, net: 0 };
    const weekly: PeriodSummary = { income: 0, expense: 0, net: 0 };
    const monthly: PeriodSummary = { income: 0, expense: 0, net: 0 };
    const incomeBySource: Record<string, number> = {};
    const expenseByCategory: Record<string, number> = {};

    const dailyMs = dailyStart.getTime();
    const weeklyMs = weeklyStart.getTime();
    const monthlyMs = monthlyStart.getTime();

    for (const tx of data || []) {
      const amount = Number(tx.amount) || 0;
      const txMs = new Date(tx.transaction_date).getTime();
      const isIncome = tx.type === "income";

      if (txMs >= dailyMs) {
        if (isIncome) daily.income += amount;
        else daily.expense += amount;
      }

      if (txMs >= weeklyMs) {
        if (isIncome) weekly.income += amount;
        else weekly.expense += amount;
      }

      if (txMs >= monthlyMs) {
        if (isIncome) {
          monthly.income += amount;
          const source = tx.source || "Noma'lum";
          incomeBySource[source] = (incomeBySource[source] || 0) + amount;
        } else {
          monthly.expense += amount;
          const category = tx.category || "Boshqa";
          expenseByCategory[category] = (expenseByCategory[category] || 0) + amount;
        }
      }
    }

    daily.net = daily.income - daily.expense;
    weekly.net = weekly.income - weekly.expense;
    monthly.net = monthly.income - monthly.expense;

    return {
      daily,
      weekly,
      monthly,
      incomeBySource,
      expenseByCategory,
    };
  }

  static async getTransactions(
    telegramUserId: number,
    options?: {
      type?: "income" | "expense";
      startDate?: string;
      endDate?: string;
      limit?: number;
    }
  ): Promise<FinanceTransaction[]> {
    let query = supabase
      .from("finance_transactions")
      .select("*")
      .eq("telegram_user_id", telegramUserId)
      .order("transaction_date", { ascending: false });

    if (options?.type) query = query.eq("type", options.type);
    if (options?.startDate) query = query.gte("transaction_date", options.startDate);
    if (options?.endDate) query = query.lte("transaction_date", options.endDate);
    if (options?.limit) query = query.limit(options.limit);

    const { data, error } = await query;
    if (error) throw error;
    return data || [];
  }

  static async createTransaction(
    telegramUserId: number,
    input: CreateTransactionInput
  ): Promise<FinanceTransaction> {
    if (!Number.isFinite(input.amount) || input.amount <= 0) {
      throw new Error("Summa 0 dan katta bo'lishi kerak.");
    }

    const { data, error } = await supabase
      .from("finance_transactions")
      .insert({
        telegram_user_id: telegramUserId,
        type: input.type,
        category: input.category,
        source: input.source || null,
        amount: input.amount,
        currency: "UZS",
        transaction_date: new Date().toISOString(),
        description: input.description || null,
      })
      .select()
      .single();

    if (error) throw error;
    return data!;
  }

  static async getDebts(telegramUserId: number): Promise<Debt[]> {
    const { data, error } = await supabase
      .from("debts")
      .select("*")
      .eq("telegram_user_id", telegramUserId)
      .order("created_at", { ascending: false });

    if (error) throw error;
    return data || [];
  }

  static async createDebt(
    telegramUserId: number,
    input: CreateDebtInput
  ): Promise<Debt> {
    if (!Number.isFinite(input.total_amount) || input.total_amount <= 0) {
      throw new Error("Qarz summasi 0 dan katta bo'lishi kerak.");
    }

    const { data, error } = await supabase
      .from("debts")
      .insert({
        telegram_user_id: telegramUserId,
        type: input.type,
        person_name: input.person_name,
        total_amount: input.total_amount,
        remaining_amount: input.remaining_amount ?? input.total_amount,
        due_date: input.due_date || null,
        status: "pending",
      })
      .select()
      .single();

    if (error) throw error;

    if (data.due_date) {
      await this.scheduleDebtReminder(data);
    }

    return data!;
  }

  static async repayDebt(
    debtId: string,
    telegramUserId: number,
    input: RepayDebtInput
  ): Promise<Debt> {
    const { data: debt, error: debtError } = await supabase
      .from("debts")
      .select("*")
      .eq("id", debtId)
      .eq("telegram_user_id", telegramUserId)
      .single();

    if (debtError || !debt) {
      throw new Error("Qarz topilmadi yoki sizga tegishli emas.");
    }

    const repayAmount = input.amount;
    if (!Number.isFinite(repayAmount) || repayAmount <= 0) {
      throw new Error("Qaytarish miqdori 0 dan katta bo'lishi kerak.");
    }
    if (repayAmount > Number(debt.remaining_amount)) {
      throw new Error("Qaytarish miqdori qoldiqdan katta bo'lmasligi kerak.");
    }

    const newRemaining = Math.max(0, Number(debt.remaining_amount) - repayAmount);
    const newStatus: "pending" | "partial" | "settled" =
      newRemaining <= 0 ? "settled" : "partial";

    const { data, error } = await supabase
      .from("debts")
      .update({
        remaining_amount: newRemaining,
        status: newStatus,
        updated_at: new Date().toISOString(),
      })
      .eq("id", debtId)
      .eq("telegram_user_id", telegramUserId)
      .select()
      .single();

    if (error) throw error;

    // Qarz to'liq yopilganda rejalashtirilgan eslatmani bekor qilamiz
    if (newStatus === "settled") {
      await supabase
        .from("notifications_queue")
        .update({ status: "expired", updated_at: new Date().toISOString() })
        .eq("telegram_user_id", telegramUserId)
        .eq("status", "scheduled")
        .contains("payload", { debtId });
    }

    await this.createTransaction(telegramUserId, {
      type: debt.type === "borrowed" ? "expense" : "income",
      category: debt.type === "borrowed" ? "Qarz qaytarish" : "Qarz qaytarildi",
      source: debt.person_name,
      amount: repayAmount,
      description: `${debt.type === "borrowed" ? "Qarz qaytarish" : "Qarz qaytarildi"}: ${debt.person_name}${input.description ? ` - ${input.description}` : ""}`,
    });

    return data!;
  }

  private static async scheduleDebtReminder(debt: Debt): Promise<void> {
    const dueDate = getTashkentMorning(debt.due_date!, 9, 0);

    const payload = {
      type: "critical",
      text: `💰 Qarz eslatmasi\n\n${debt.type === "borrowed" ? "Siz qarz oldingiz" : "Siz qarz bergansiz"}: ${debt.person_name} - ${Number(debt.remaining_amount).toLocaleString()} so'm ${debt.type === "borrowed" ? "qaytaring" : "olib keling"}.`,
      debtId: debt.id,
    };

    const { error } = await supabase.from("notifications_queue").insert({
      telegram_user_id: debt.telegram_user_id,
      payload,
      send_at: dueDate.toISOString(),
      status: "scheduled",
      is_critical: true,
      retry_count: 0,
    });
    if (error) throw error;
  }

  static async generateFinancialAdvice(telegramUserId: number): Promise<FinancialAdvice> {
    const { monthlyStart } = getTashkentPeriods();

    const [summary, tomorrowSchedule, debts] = await Promise.all([
      this.getFinanceSummary(telegramUserId),
      this.getTomorrowSchedule(telegramUserId),
      this.getDebts(telegramUserId),
    ]);

    const pendingDebts = debts.filter((d) => d.status !== "settled");
    const totalDebtOwed = pendingDebts
      .filter((d) => d.type === "borrowed")
      .reduce((sum, d) => sum + Number(d.remaining_amount), 0);
    const totalDebtLent = pendingDebts
      .filter((d) => d.type === "lent")
      .reduce((sum, d) => sum + Number(d.remaining_amount), 0);

    const systemPrompt = `Siz moliyaviy maslahatchisiz. Foydalanuvchining harajatlari, daromadlari, qarzlari va ertangi rejasiga asoslanib, qisqa, amaliy va xavfsiz moliyaviy maslahat bering.
Javob faqat JSON formatida bo'lsin:
{
  "summary": "Umumiy xulosa (2-3 gap)",
  "tips": ["Maslahat 1", "Maslahat 2", "Maslahat 3"],
  "warning": "Ogohlantirish (agar bo'lsa)",
  "recommendedSaving": 123456
}

Til: O'zbek. Maslahatlar qisqa, aniq va amaliy bo'lsin.`;

    const userPrompt = `Oylik moliyaviy xulosa (${monthlyStart.toLocaleDateString("uz-UZ", { timeZone: "Asia/Tashkent" })} - bugun):
- Daromad: ${summary.monthly.income.toLocaleString()} so'm
- Xarajat: ${summary.monthly.expense.toLocaleString()} so'm
- Toza: ${summary.monthly.net.toLocaleString()} so'm

Daromad manbalari: ${JSON.stringify(summary.incomeBySource)}
Xarajat kategoriyalari: ${JSON.stringify(summary.expenseByCategory)}

Qarzlar:
- Qarzdorlik (qaytarish kerak): ${totalDebtOwed.toLocaleString()} so'm (${pendingDebts.filter((d) => d.type === "borrowed").length} ta)
- Qarz bergan (olib kelish kerak): ${totalDebtLent.toLocaleString()} so'm (${pendingDebts.filter((d) => d.type === "lent").length} ta)

Ertangi reja: ${tomorrowSchedule.length > 0 ? tomorrowSchedule.map((s) => s.task).join(", ") : "Reja yo'q"}

Amaliy tejash va moliyaviy maslahat bering.`;

    try {
      const response = await FreeLlmRouter.generate({
        systemPrompt,
        userPrompt,
        isJson: true,
      });

      const advice = safeJsonParse<Partial<FinancialAdvice>>(response);
      return {
        summary: advice.summary || "Moliyaviy holatingiz tahlil qilindi.",
        tips: Array.isArray(advice.tips) ? advice.tips.slice(0, 5) : [],
        warning: advice.warning,
        recommendedSaving: Number(advice.recommendedSaving) || 0,
      };
    } catch (error) {
      console.error("[FinanceService] AI advice generation failed:", error);
      return this.getFallbackAdvice(summary, totalDebtOwed, totalDebtLent);
    }
  }

  private static getFallbackAdvice(
    summary: FinanceSummary,
    totalDebtOwed: number,
    totalDebtLent: number
  ): FinancialAdvice {
    const tips: string[] = [];
    let warning: string | undefined;
    let recommendedSaving = 0;

    if (summary.monthly.net < 0) {
      tips.push("Xarajatlar daromaddan ko'p. Majburiy bo'lmagan xarajatlarni qisqartiring.");
      warning = "Oylik balans manfiy!";
    } else if (summary.monthly.net > 0) {
      recommendedSaving = Math.floor(summary.monthly.net * 0.2);
      tips.push(`Oylik sof foydadan kamida 20% (${recommendedSaving.toLocaleString()} so'm) tejashga ajrating.`);
    }

    if (totalDebtOwed > 0) {
      tips.push(`Qarzingiz ${totalDebtOwed.toLocaleString()} so'm. Har oy kamida ${Math.ceil(totalDebtOwed / 6).toLocaleString()} so'm qaytarib borishni rejalashtiring.`);
    }

    if (totalDebtLent > 0) {
      tips.push(`Siz bergan qarz ${totalDebtLent.toLocaleString()} so'm. Muddati yaqinlashgan qarzlarni eslatib boring.`);
    }

    const topExpense = Object.entries(summary.expenseByCategory).sort((a, b) => b[1] - a[1])[0];
    if (topExpense) {
      tips.push(`Eng katta xarajat: "${topExpense[0]}" - ${topExpense[1].toLocaleString()} so'm. Bu kategoriyani optimallashtirish mumkinmi?`);
    }

    return {
      summary: `Oylik daromad: ${summary.monthly.income.toLocaleString()} so'm, xarajat: ${summary.monthly.expense.toLocaleString()} so'm, toza: ${summary.monthly.net.toLocaleString()} so'm.`,
      tips: tips.slice(0, 4),
      warning,
      recommendedSaving,
    };
  }

  private static async getTomorrowSchedule(
    telegramUserId: number
  ): Promise<Array<{ task: string; start_time: string }>> {
    const { tomorrowStart, tomorrowEnd } = getTashkentPeriods();

    const { data, error } = await supabase
      .from("schedules")
      .select("task, start_time")
      .eq("telegram_user_id", telegramUserId)
      .gte("start_time", tomorrowStart.toISOString())
      .lte("start_time", tomorrowEnd.toISOString())
      .order("start_time", { ascending: true });

    if (error) return [];
    return data || [];
  }
static async getDebtSummary(telegramUserId: number): Promise<{
    totalOwed: number;
    totalLent: number;
    pendingCount: number;
    overdueCount: number;
  }> {
    const debts = await this.getDebts(telegramUserId);
    const activeDebts = debts.filter((d) => d.status !== "settled");
    const todayTashkent = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Tashkent" });

    const totalOwed = activeDebts
      .filter((d) => d.type === "borrowed")
      .reduce((sum, d) => sum + Number(d.remaining_amount || 0), 0);

    const totalLent = activeDebts
      .filter((d) => d.type === "lent")
      .reduce((sum, d) => sum + Number(d.remaining_amount || 0), 0);

    const overdueCount = activeDebts.filter(
      (d) => d.due_date && String(d.due_date).slice(0, 10) < todayTashkent
    ).length;

    return {
      totalOwed,
      totalLent,
      pendingCount: activeDebts.length,
      overdueCount,
    };
  }
}
