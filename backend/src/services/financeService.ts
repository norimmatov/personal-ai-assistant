import { createClient } from "@supabase/supabase-js";
import { FreeLlmRouter } from "./freeLlmRouter";

const supabase = createClient(
  process.env.SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!
);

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

/**
 * Finance & Debt Ledger Service
 * Handles transactions, debts, and generates AI-powered financial advice in Uzbek
 */
export class FinanceService {
  /**
   * Get finance summary (daily, weekly, monthly) with breakdowns
   */
  static async getFinanceSummary(
    telegramUserId: number
  ): Promise<FinanceSummary> {
    const now = new Date();
    const tashkentNow = new Date(now.toLocaleString("en-US", { timeZone: "Asia/Tashkent" }));

    // Daily: today
    const dailyStart = new Date(tashkentNow);
    dailyStart.setHours(0, 0, 0, 0);

    // Weekly: start of week (Monday)
    const weeklyStart = new Date(tashkentNow);
    const dayOfWeek = weeklyStart.getDay();
    const diff = dayOfWeek === 0 ? -6 : 1 - dayOfWeek; // Monday = 1
    weeklyStart.setDate(weeklyStart.getDate() + diff);
    weeklyStart.setHours(0, 0, 0, 0);

    // Monthly: start of month
    const monthlyStart = new Date(tashkentNow);
    monthlyStart.setDate(1);
    monthlyStart.setHours(0, 0, 0, 0);

    const [daily, weekly, monthly, incomeBySource, expenseByCategory] =
      await Promise.all([
        this.getPeriodSummary(telegramUserId, dailyStart, tashkentNow),
        this.getPeriodSummary(telegramUserId, weeklyStart, tashkentNow),
        this.getPeriodSummary(telegramUserId, monthlyStart, tashkentNow),
        this.getIncomeBySource(telegramUserId, monthlyStart, tashkentNow),
        this.getExpenseByCategory(telegramUserId, monthlyStart, tashkentNow),
      ]);

    return {
      daily,
      weekly,
      monthly,
      incomeBySource,
      expenseByCategory,
    };
  }

  private static async getPeriodSummary(
    telegramUserId: number,
    start: Date,
    end: Date
  ): Promise<PeriodSummary> {
    const { data, error } = await supabase
      .from("finance_transactions")
      .select("type, amount")
      .eq("telegram_user_id", telegramUserId)
      .gte("transaction_date", start.toISOString())
      .lte("transaction_date", end.toISOString());

    if (error) throw error;

    let income = 0;
    let expense = 0;

    for (const tx of data || []) {
      if (tx.type === "income") income += Number(tx.amount);
      else expense += Number(tx.amount);
    }

    return { income, expense, net: income - expense };
  }

  private static async getIncomeBySource(
    telegramUserId: number,
    start: Date,
    end: Date
  ): Promise<Record<string, number>> {
    const { data, error } = await supabase
      .from("finance_transactions")
      .select("source, amount")
      .eq("telegram_user_id", telegramUserId)
      .eq("type", "income")
      .gte("transaction_date", start.toISOString())
      .lte("transaction_date", end.toISOString());

    if (error) throw error;

    const result: Record<string, number> = {};
    for (const tx of data || []) {
      const source = tx.source || "Noma'lum";
      result[source] = (result[source] || 0) + Number(tx.amount);
    }
    return result;
  }

  private static async getExpenseByCategory(
    telegramUserId: number,
    start: Date,
    end: Date
  ): Promise<Record<string, number>> {
    const { data, error } = await supabase
      .from("finance_transactions")
      .select("category, amount")
      .eq("telegram_user_id", telegramUserId)
      .eq("type", "expense")
      .gte("transaction_date", start.toISOString())
      .lte("transaction_date", end.toISOString());

    if (error) throw error;

    const result: Record<string, number> = {};
    for (const tx of data || []) {
      result[tx.category] = (result[tx.category] || 0) + Number(tx.amount);
    }
    return result;
  }

  /**
   * Get all transactions (with optional filters)
   */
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

  /**
   * Create a new finance transaction
   */
  static async createTransaction(
    telegramUserId: number,
    input: CreateTransactionInput
  ): Promise<FinanceTransaction> {
    const { data, error } = await supabase
      .from("finance_transactions")
      .insert({
        telegram_user_id: telegramUserId,
        type: input.type,
        category: input.category,
        source: input.source || null,
        amount: input.amount,
        currency: "UZS",
        description: input.description || null,
      })
      .select()
      .single();

    if (error) throw error;
    return data!;
  }

  /**
   * Get all debts
   */
  static async getDebts(telegramUserId: number): Promise<Debt[]> {
    const { data, error } = await supabase
      .from("debts")
      .select("*")
      .eq("telegram_user_id", telegramUserId)
      .order("created_at", { ascending: false });

    if (error) throw error;
    return data || [];
  }

  /**
   * Create a new debt
   */
  static async createDebt(
    telegramUserId: number,
    input: CreateDebtInput
  ): Promise<Debt> {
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

    // If debt has due_date, schedule a critical reminder notification
    if (data.due_date) {
      await this.scheduleDebtReminder(data);
    }

    return data!;
  }

  /**
   * Repay a debt (partial or full)
   */
  static async repayDebt(
    debtId: string,
    telegramUserId: number,
    input: RepayDebtInput
  ): Promise<Debt> {
    // Get current debt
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
    if (repayAmount <= 0) {
      throw new Error("Qaytarish miqdori 0 dan katta bo'lishi kerak.");
    }
    if (repayAmount > Number(debt.remaining_amount)) {
      throw new Error("Qaytarish miqdori qoldiqdan katta bo'lmasligi kerak.");
    }

    const newRemaining = Number(debt.remaining_amount) - repayAmount;
    let newStatus: "pending" | "partial" | "settled" = debt.status;

    if (newRemaining <= 0) {
      newStatus = "settled";
    } else if (newStatus === "pending") {
      newStatus = "partial";
    }

    const { data, error } = await supabase
      .from("debts")
      .update({
        remaining_amount: Math.max(0, newRemaining),
        status: newStatus,
      })
      .eq("id", debtId)
      .select()
      .single();

    if (error) throw error;

    // Record as a transaction if it's a repayment of borrowed money
    if (debt.type === "borrowed") {
      await this.createTransaction(telegramUserId, {
        type: "expense",
        category: "Qarz qaytarish",
        source: debt.person_name,
        amount: repayAmount,
        description: `Qarz qaytarish: ${debt.person_name} ${input.description ? `- ${input.description}` : ""}`,
      });
    } else if (debt.type === "lent") {
      await this.createTransaction(telegramUserId, {
        type: "income",
        category: "Qarz qaytarildi",
        source: debt.person_name,
        amount: repayAmount,
        description: `Qarz qaytarildi: ${debt.person_name} ${input.description ? `- ${input.description}` : ""}`,
      });
    }

    return data!;
  }

  /**
   * Schedule a critical reminder for debt due date
   */
  private static async scheduleDebtReminder(debt: Debt): Promise<void> {
    const dueDate = new Date(debt.due_date!);
    dueDate.setHours(9, 0, 0, 0); // 9 AM reminder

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

  /**
   * Generate AI-powered financial advice in Uzbek
   * Analyzes recent spending/income and tomorrow's schedule
   */
  static async generateFinancialAdvice(
    telegramUserId: number
  ): Promise<FinancialAdvice> {
    // Get recent data for context
    const now = new Date();
    const tashkentNow = new Date(now.toLocaleString("en-US", { timeZone: "Asia/Tashkent" }));

    const monthStart = new Date(tashkentNow);
    monthStart.setDate(1);
    monthStart.setHours(0, 0, 0, 0);

    const tomorrow = new Date(tashkentNow);
    tomorrow.setDate(tomorrow.getDate() + 1);
    tomorrow.setHours(0, 0, 0, 0);
    const tomorrowEnd = new Date(tomorrow);
    tomorrowEnd.setHours(23, 59, 59, 999);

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
Javob JSON formatida bo'lsin:
{
  "summary": "Umumiy xulosa (2-3 gap)",
  "tips": ["Maslahat 1", "Maslahat 2", "Maslahat 3"],
  "warning": "Ogohlantirish (agar bo'lsa)",
  "recommendedSaving": 123456
}

Til: O'zbek. Maslahatlar qisqa, aniq va o'zlashtirishga oson bo'lsin.`;

    const userPrompt = `Oylik moliyaviy xulosa (${monthStart.toLocaleDateString("uz-UZ", { timeZone: "Asia/Tashkent" })} - bugun):
- Daromad: ${summary.monthly.income.toLocaleString()} so'm
- Harajat: ${summary.monthly.expense.toLocaleString()} so'm
- Toza: ${summary.monthly.net.toLocaleString()} so'm

Daromad manbalari: ${JSON.stringify(summary.incomeBySource)}
Xarajat kategoriyalari: ${JSON.stringify(summary.expenseByCategory)}

Qarzlar:
- Qarzdorlik (qaytarish kerak): ${totalDebtOwed.toLocaleString()} so'm (${pendingDebts.filter((d) => d.type === "borrowed").length} ta)
- Qarz bergan (olib kelish kerak): ${totalDebtLent.toLocaleString()} so'm (${pendingDebts.filter((d) => d.type === "lent").length} ta)

Ertangi reja: ${tomorrowSchedule.length > 0 ? tomorrowSchedule.map((s) => s.task).join(", ") : "Reja yo'q"}

Amaliy tejash/moliyaviy maslahat bering.`;

    try {
      const response = await FreeLlmRouter.generate({
        systemPrompt,
        userPrompt,
        isJson: true,
      });

      const advice = JSON.parse(response);
      return {
        summary: advice.summary || "Moliyaviy holatingiz analiz qilindi.",
        tips: Array.isArray(advice.tips) ? advice.tips.slice(0, 5) : [],
        warning: advice.warning,
        recommendedSaving: Number(advice.recommendedSaving) || 0,
      };
    } catch (error) {
      console.error("[FinanceService] AI advice generation failed:", error);

      // Safe fallback advice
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

    // Basic heuristic advice
    if (summary.monthly.net < 0) {
      tips.push("Harajatlar daromaddan ko'p. Majburiy xarajatlarni qisqartiring.");
      warning = "Oylik balans manfiy!";
    } else if (summary.monthly.net > 0) {
      recommendedSaving = Math.floor(summary.monthly.net * 0.2);
      tips.push(`Oylik foizidan kamida 20% (${recommendedSaving.toLocaleString()} so'm) tejashga ajrating.`);
    }

    if (totalDebtOwed > 0) {
      tips.push(`Qarzingiz ${totalDebtOwed.toLocaleString()} so'm. Har oy kamida ${Math.ceil(totalDebtOwed / 6).toLocaleString()} so'm qaytarib borish rejalashtiring.`);
    }

    if (totalDebtLent > 0) {
      tips.push(`Siz bergan qarz ${totalDebtLent.toLocaleString()} so'm. Muddatlari yaqin kelgan qarzlarni eslatib boring.`);
    }

    // Top expense category advice
    const topExpense = Object.entries(summary.expenseByCategory).sort(
      (a, b) => b[1] - a[1]
    )[0];
    if (topExpense) {
      tips.push(`Eng katta xarajat: "${topExpense[0]}" - ${topExpense[1].toLocaleString()} so'm. Bu kategoriya qisqartirilishi mumkinmi?`);
    }

    return {
      summary: `Oylik daromad: ${summary.monthly.income.toLocaleString()} so'm, xarajat: ${summary.monthly.expense.toLocaleString()} so'm, toza: ${summary.monthly.net.toLocaleString()} so'm.`,
      tips: tips.slice(0, 4),
      warning,
      recommendedSaving,
    };
  }

  /**
   * Get tomorrow's schedule for financial advice context
   */
  private static async getTomorrowSchedule(telegramUserId: number): Promise<
    Array<{ task: string; start_time: string }>
  > {
    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);
    const tomorrowStart = new Date(tomorrow);
    tomorrowStart.setHours(0, 0, 0, 0);
    const tomorrowEnd = new Date(tomorrow);
    tomorrowEnd.setHours(23, 59, 59, 999);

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

  /**
   * Get debt summary for dashboard
   */
  static async getDebtSummary(telegramUserId: number): Promise<{
    totalOwed: number;
    totalLent: number;
    pendingCount: number;
    overdueCount: number;
  }> {
    const debts = await this.getDebts(telegramUserId);
    const now = new Date();

    let totalOwed = 0;
    let totalLent = 0;
    let pendingCount = 0;
    let overdueCount = 0;

    for (const debt of debts) {
      if (debt.status !== "settled") {
        pendingCount++;
        const remaining = Number(debt.remaining_amount);
        if (debt.type === "borrowed") {
          totalOwed += remaining;
        } else {
          totalLent += remaining;
        }
        if (debt.due_date && new Date(debt.due_date) < now) {
          overdueCount++;
        }
      }
    }

    return { totalOwed, totalLent, pendingCount, overdueCount };
  }
}