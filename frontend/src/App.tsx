import { useState, useEffect, useCallback } from "react";
import {
  LayoutDashboard,
  BookOpen,
  Wallet,
  Sun,
  Moon,
  Laptop,
  CheckCircle2,
  Clock,
  Zap,
  Battery,
  AlertTriangle,
  Plus,
  RefreshCw,
  Sparkles,
  BookMarked,
} from "lucide-react";

type ThemeMode = "night" | "day" | "auto";
type ActiveTab = "kabinet" | "fanlar" | "moliya";

const getTelegramWebApp = (): any => {
  try {
    return (window as any).Telegram?.WebApp ?? null;
  } catch {
    return null;
  }
};

const getTelegramUserId = (): number => {
  const tg = getTelegramWebApp();
  if (tg?.initDataUnsafe?.user?.id) {
    return Number(tg.initDataUnsafe.user.id);
  }
  const saved = localStorage.getItem("x_telegram_user_id");
  if (saved && Number.isFinite(Number(saved)) && Number(saved) > 0) {
    return Number(saved);
  }
  return Number(import.meta.env.VITE_ALLOWED_TELEGRAM_USER_ID || 123456789);
};

const getApiHeaders = (userId: number, includeJsonContentType = false): Record<string, string> => {
  const headers: Record<string, string> = {
    "x-telegram-user-id": String(userId),
  };
  const initData = getTelegramWebApp()?.initData;
  if (initData) headers["x-telegram-init-data"] = initData;
  if (includeJsonContentType) headers["Content-Type"] = "application/json";
  return headers;
};

function getTashkentDateKey(dateInput: string | Date = new Date()): string {
  return new Date(dateInput).toLocaleDateString("en-CA", { timeZone: "Asia/Tashkent" });
}

function getDaysLeftInTashkent(dueDateStr: string): number {
  const todayKey = getTashkentDateKey(new Date());
  const dueKey = getTashkentDateKey(dueDateStr);
  const todayMs = new Date(`${todayKey}T00:00:00.000Z`).getTime();
  const dueMs = new Date(`${dueKey}T00:00:00.000Z`).getTime();
  return Math.round((dueMs - todayMs) / (1000 * 60 * 60 * 24));
}

export function App() {
  const [telegramUserId, setTelegramUserId] = useState<number>(() => getTelegramUserId());
  const [activeTab, setActiveTab] = useState<ActiveTab>("kabinet");
  const [themeMode, setThemeMode] = useState<ThemeMode>("night");
  const [accessDenied, setAccessDenied] = useState<boolean>(false);
  const [loading, setLoading] = useState<boolean>(false);
  const [uiError, setUiError] = useState<string | null>(null);

  // Data states
  const [settings, setSettings] = useState<any>(null);
  const [schedules, setSchedules] = useState<any[]>([]);
  const [subjects, setSubjects] = useState<any[]>([]);
  const [materials, setMaterials] = useState<any[]>([]);
  const [exams, setExams] = useState<any[]>([]);
  const [goals, setGoals] = useState<any[]>([]);
  const [todaySteps, setTodaySteps] = useState<any[]>([]);
  const [financeSummary, setFinanceSummary] = useState<any>(null);
  const [transactions, setTransactions] = useState<any[]>([]);
  const [debts, setDebts] = useState<any[]>([]);
  const [financialAdvice, setFinancialAdvice] = useState<any>(null);

  // Forms
  const [newGoalTitle, setNewGoalTitle] = useState("");
  const [newGoalDesc, setNewGoalDesc] = useState("");
  const [newTxAmount, setNewTxAmount] = useState("");
  const [newTxCategory, setNewTxCategory] = useState("");
  const [newTxType, setNewTxType] = useState<"income" | "expense">("expense");
  const [newTxSource, setNewTxSource] = useState("");
  const [newTxDesc, setNewTxDesc] = useState("");

  useEffect(() => {
    const tg = getTelegramWebApp();
    if (tg) {
      tg.ready?.();
      tg.expand?.();
    }
  }, []);

  useEffect(() => {
    const resolvedTheme =
      themeMode === "auto"
        ? window.matchMedia?.("(prefers-color-scheme: light)").matches
          ? "day"
          : "night"
        : themeMode;
    document.documentElement.setAttribute("data-theme", resolvedTheme);
    document.documentElement.setAttribute("data-theme-mode", themeMode);
  }, [themeMode]);

  const fetchAllData = useCallback(async () => {
    setLoading(true);
    setUiError(null);
    try {
      const headers = getApiHeaders(telegramUserId);

      const [
        settingsRes,
        schedRes,
        subjRes,
        matRes,
        examRes,
        goalsRes,
        todayStepsRes,
        finSumRes,
        txRes,
        debtRes,
        adviceRes,
      ] = await Promise.all([
        fetch("/api/settings", { headers }),
        fetch("/api/schedules", { headers }),
        fetch("/api/subjects", { headers }),
        fetch("/api/subject-materials", { headers }),
        fetch("/api/exams-assignments", { headers }),
        fetch("/api/goals", { headers }),
        fetch("/api/goals/today/steps", { headers }),
        fetch("/api/finance/summary", { headers }),
        fetch("/api/finance-transactions?limit=20", { headers }),
        fetch("/api/debts", { headers }),
        fetch("/api/finance/advice", { headers }),
      ]);

      if ([settingsRes, schedRes, subjRes].some((r) => r.status === 403)) {
        setAccessDenied(true);
        return;
      }

      setAccessDenied(false);

      if (settingsRes.ok) {
        const data = await settingsRes.json();
        setSettings(data);
        if (data?.theme_mode === "night" || data?.theme_mode === "day" || data?.theme_mode === "auto") {
          setThemeMode(data.theme_mode);
        }
      }
      if (schedRes.ok) setSchedules(await schedRes.json());
      if (subjRes.ok) setSubjects(await subjRes.json());
      if (matRes.ok) setMaterials(await matRes.json());
      if (examRes.ok) setExams(await examRes.json());
      if (goalsRes.ok) setGoals(await goalsRes.json());
      if (todayStepsRes.ok) setTodaySteps(await todayStepsRes.json());
      if (finSumRes.ok) setFinanceSummary(await finSumRes.json());
      if (txRes.ok) setTransactions(await txRes.json());
      if (debtRes.ok) setDebts(await debtRes.json());
      if (adviceRes.ok) setFinancialAdvice(await adviceRes.json());
    } catch (err) {
      console.error("Data fetch error:", err);
      setUiError("Ma'lumotlarni yuklashda xatolik yuz berdi. Ulanishni tekshiring.");
    } finally {
      setLoading(false);
    }
  }, [telegramUserId]);

  useEffect(() => {
    fetchAllData();
  }, [fetchAllData]);

  const handleThemeToggle = async () => {
    const nextMode: ThemeMode =
      themeMode === "night" ? "day" : themeMode === "day" ? "auto" : "night";
    const prevMode = themeMode;
    setThemeMode(nextMode);
    setUiError(null);

    try {
      const res = await fetch("/api/settings", {
        method: "PATCH",
        headers: getApiHeaders(telegramUserId, true),
        body: JSON.stringify({ theme_mode: nextMode }),
      });
      if (!res.ok) {
        setThemeMode(prevMode);
        setUiError("Mavzu sozlamasini saqlab bo'lmadi.");
      }
    } catch (e) {
      console.error("Theme update error:", e);
      setThemeMode(prevMode);
      setUiError("Mavzu sozlamasini saqlashda tarmoq xatosi.");
    }
  };

  const completeGoalStep = async (stepId: string) => {
    setUiError(null);
    try {
      const res = await fetch(`/api/goals/steps/${stepId}/complete`, {
        method: "PATCH",
        headers: getApiHeaders(telegramUserId),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        setUiError(err.error || "Qadamni bajarilgan deb belgilashda xatolik.");
        return;
      }
      const [goalsRes, todayStepsRes] = await Promise.all([
        fetch("/api/goals", { headers: getApiHeaders(telegramUserId) }),
        fetch("/api/goals/today/steps", { headers: getApiHeaders(telegramUserId) }),
      ]);
      if (goalsRes.ok) setGoals(await goalsRes.json());
      if (todayStepsRes.ok) setTodaySteps(await todayStepsRes.json());
    } catch (e) {
      console.error("Complete step error:", e);
      setUiError("Qadamni yangilashda xatolik yuz berdi.");
    }
  };

  const createGoal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newGoalTitle.trim()) return;
    setUiError(null);

    try {
      const res = await fetch("/api/goals", {
        method: "POST",
        headers: getApiHeaders(telegramUserId, true),
        body: JSON.stringify({
          title: newGoalTitle.trim(),
          description: newGoalDesc.trim() || undefined,
        }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        setUiError(err.error || "Maqsad qo'shishda xatolik yuz berdi.");
        return;
      }
      setNewGoalTitle("");
      setNewGoalDesc("");
      const [goalsRes, todayStepsRes] = await Promise.all([
        fetch("/api/goals", { headers: getApiHeaders(telegramUserId) }),
        fetch("/api/goals/today/steps", { headers: getApiHeaders(telegramUserId) }),
      ]);
      if (goalsRes.ok) setGoals(await goalsRes.json());
      if (todayStepsRes.ok) setTodaySteps(await todayStepsRes.json());
    } catch (e) {
      console.error("Create goal error:", e);
      setUiError("Maqsad qo'shishda tarmoq xatosi.");
    }
  };

  const createTransaction = async (e: React.FormEvent) => {
    e.preventDefault();
    const numericAmount = Number(newTxAmount);
    if (!Number.isFinite(numericAmount) || numericAmount <= 0 || !newTxCategory.trim()) {
      setUiError("Kategoriya va 0 dan katta miqdorni kiriting.");
      return;
    }
    setUiError(null);

    try {
      const res = await fetch("/api/finance-transactions", {
        method: "POST",
        headers: getApiHeaders(telegramUserId, true),
        body: JSON.stringify({
          type: newTxType,
          category: newTxCategory.trim(),
          source: newTxSource.trim() || undefined,
          amount: numericAmount,
          description: newTxDesc.trim() || undefined,
        }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        setUiError(err.error || "Operatsiyani saqlashda xatolik yuz berdi.");
        return;
      }
      setNewTxAmount("");
      setNewTxCategory("");
      setNewTxSource("");
      setNewTxDesc("");

      const [finSumRes, txRes] = await Promise.all([
        fetch("/api/finance/summary", { headers: getApiHeaders(telegramUserId) }),
        fetch("/api/finance-transactions?limit=20", { headers: getApiHeaders(telegramUserId) }),
      ]);
      if (finSumRes.ok) setFinanceSummary(await finSumRes.json());
      if (txRes.ok) setTransactions(await txRes.json());
    } catch (e) {
      console.error("Create transaction error:", e);
      setUiError("Operatsiyani saqlashda tarmoq xatosi.");
    }
  };

  const repayDebt = async (debtId: string, remaining: number) => {
    const amountStr = prompt(
      `Qancha qaytarishni xohlaysiz? (Qoldiq: ${remaining.toLocaleString()} so'm)`,
      String(remaining)
    );
    if (!amountStr) return;
    const amount = Number(amountStr);
    if (!Number.isFinite(amount) || amount <= 0 || amount > remaining) {
      setUiError("Noto'g'ri summa kiritildi.");
      return;
    }
    setUiError(null);

    try {
      const res = await fetch(`/api/debts/${debtId}/repay`, {
        method: "POST",
        headers: getApiHeaders(telegramUserId, true),
        body: JSON.stringify({ amount }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        setUiError(err.error || "Qarzni qaytarishda xatolik yuz berdi.");
        return;
      }

      const [finSumRes, txRes, debtRes] = await Promise.all([
        fetch("/api/finance/summary", { headers: getApiHeaders(telegramUserId) }),
        fetch("/api/finance-transactions?limit=20", { headers: getApiHeaders(telegramUserId) }),
        fetch("/api/debts", { headers: getApiHeaders(telegramUserId) }),
      ]);
      if (finSumRes.ok) setFinanceSummary(await finSumRes.json());
      if (txRes.ok) setTransactions(await txRes.json());
      if (debtRes.ok) setDebts(await debtRes.json());
    } catch (e) {
      console.error("Repay debt error:", e);
      setUiError("Qarzni qaytarishda tarmoq xatosi.");
    }
  };

  if (accessDenied) {
    return (
      <div className="min-h-screen bg-[var(--bg)] text-[var(--fg)] flex items-center justify-center p-6">
        <div className="max-w-md w-full bg-[var(--card)] border border-[var(--border)] rounded-2xl p-8 shadow-xl text-center">
          <div className="w-16 h-16 bg-red-500/10 text-red-500 rounded-full flex items-center justify-center mx-auto mb-4 text-2xl">
            🔒
          </div>
          <h1 className="text-xl font-bold mb-2">Kirish Rad etildi</h1>
          <p className="text-sm text-[var(--secondary)] mb-6">
            Sizning Telegram ID ({telegramUserId}) tizimga ulanish huquqiga ega emas.
          </p>
          <div className="p-3 bg-red-500/10 border border-red-500/20 rounded-xl text-red-400 font-mono text-sm mb-6">
            "Sizda kirish huquqi yo'q."
          </div>
          <button
            onClick={() => {
              const id = prompt("Ruxsat etilgan Telegram User ID ni kiriting:", String(telegramUserId));
              if (id && Number.isFinite(Number(id)) && Number(id) > 0) {
                localStorage.setItem("x_telegram_user_id", id.trim());
                setTelegramUserId(Number(id.trim()));
              }
            }}
            className="w-full py-3 bg-[var(--primary)] text-white rounded-xl font-medium text-sm hover:opacity-90 transition-opacity"
          >
            Boshqa ID bilan urinib ko'rish
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[var(--bg)] text-[var(--fg)] transition-colors duration-300 font-sans pb-12">
      <header className="sticky top-0 z-30 bg-[var(--card)]/90 backdrop-blur-md border-b border-[var(--border)] px-4 py-3">
        <div className="max-w-5xl mx-auto flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-[var(--primary)]/10 text-[var(--primary)] flex items-center justify-center font-bold text-lg">
              AI
            </div>
            <div>
              <h1 className="text-lg font-bold tracking-tight">Shaxsiy AI Yordamchi</h1>
              <p className="text-xs text-[var(--secondary)]">
                Asia/Tashkent (UTC+5) • ID: {telegramUserId}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              onClick={handleThemeToggle}
              title={`Rejim: ${themeMode}`}
              className="p-2 rounded-xl border border-[var(--border)] bg-[var(--card)] text-[var(--secondary)] hover:text-[var(--fg)] transition-colors"
            >
              {themeMode === "night" && <Moon className="w-4 h-4 text-blue-400" />}
              {themeMode === "day" && <Sun className="w-4 h-4 text-amber-500" />}
              {themeMode === "auto" && <Laptop className="w-4 h-4 text-emerald-500" />}
            </button>
            <button
              onClick={fetchAllData}
              title="Yangilash"
              className="p-2 rounded-xl border border-[var(--border)] bg-[var(--card)] text-[var(--secondary)] hover:text-[var(--fg)] transition-colors"
            >
              <RefreshCw className={`w-4 h-4 ${loading ? "animate-spin" : ""}`} />
            </button>
          </div>
        </div>

        <div className="max-w-5xl mx-auto flex items-center gap-2 mt-3 overflow-x-auto pb-1">
          <button
            onClick={() => setActiveTab("kabinet")}
            className={`flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-medium transition-all whitespace-nowrap ${
              activeTab === "kabinet"
                ? "bg-[var(--primary)] text-white shadow-sm"
                : "bg-[var(--bg)] text-[var(--secondary)] hover:text-[var(--fg)] border border-[var(--border)]"
            }`}
          >
            <LayoutDashboard className="w-4 h-4" />
            Kabinetim / Statistika
          </button>
          <button
            onClick={() => setActiveTab("fanlar")}
            className={`flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-medium transition-all whitespace-nowrap ${
              activeTab === "fanlar"
                ? "bg-[var(--primary)] text-white shadow-sm"
                : "bg-[var(--bg)] text-[var(--secondary)] hover:text-[var(--fg)] border border-[var(--border)]"
            }`}
          >
            <BookOpen className="w-4 h-4" />
            Fanlar & Maqsadlar
          </button>
          <button
            onClick={() => setActiveTab("moliya")}
            className={`flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-medium transition-all whitespace-nowrap ${
              activeTab === "moliya"
                ? "bg-[var(--primary)] text-white shadow-sm"
                : "bg-[var(--bg)] text-[var(--secondary)] hover:text-[var(--fg)] border border-[var(--border)]"
            }`}
          >
            <Wallet className="w-4 h-4" />
            Moliya & Qarzlar
          </button>
        </div>
      </header>

      <main className="max-w-5xl mx-auto px-4 mt-6 space-y-6">
        {uiError && (
          <div className="p-3.5 rounded-xl bg-red-500/10 border border-red-500/20 text-red-400 text-xs flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>{uiError}</span>
            </div>
            <button onClick={() => setUiError(null)} className="underline text-[11px]">
              Yopish
            </button>
          </div>
        )}

        {activeTab === "kabinet" && (
          <div className="space-y-6">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div className="p-5 rounded-2xl border border-[var(--border)] bg-[var(--card)] shadow-sm">
                <div className="flex items-center justify-between text-[var(--secondary)] mb-2 text-xs font-semibold uppercase tracking-wider">
                  <span>Bugungi Rejalar</span>
                  <Clock className="w-4 h-4 text-[var(--primary)]" />
                </div>
                <div className="text-2xl font-bold">
                  {schedules.filter((s) => s.status === "done").length} / {schedules.length}
                </div>
                <p className="text-xs text-[var(--secondary)] mt-1">Bajarilgan / Jami</p>
              </div>

              <div className="p-5 rounded-2xl border border-[var(--border)] bg-[var(--card)] shadow-sm">
                <div className="flex items-center justify-between text-[var(--secondary)] mb-2 text-xs font-semibold uppercase tracking-wider">
                  <span>Maqsad Streyklari</span>
                  <Sparkles className="w-4 h-4 text-amber-500" />
                </div>
                <div className="text-2xl font-bold text-amber-500">
                  {goals.reduce((acc, g) => Math.max(acc, g.streak_count || 0), 0)} kun
                </div>
                <p className="text-xs text-[var(--secondary)] mt-1">Eng uzun faollik streyki</p>
              </div>

              <div className="p-5 rounded-2xl border border-[var(--border)] bg-[var(--card)] shadow-sm">
                <div className="flex items-center justify-between text-[var(--secondary)] mb-2 text-xs font-semibold uppercase tracking-wider">
                  <span>Oylik Sof Balans</span>
                  <Wallet className="w-4 h-4 text-emerald-500" />
                </div>
                <div className="text-2xl font-bold text-emerald-500">
                  {(financeSummary?.monthly?.net || 0).toLocaleString()} so'm
                </div>
                <p className="text-xs text-[var(--secondary)] mt-1">Daromad - Xarajat</p>
              </div>
            </div>

            <div className="p-6 rounded-2xl border border-[var(--border)] bg-[var(--card)] shadow-sm">
              <div className="flex items-center justify-between mb-4">
                <h2 className="text-lg font-bold flex items-center gap-2">
                  <Clock className="w-5 h-5 text-[var(--primary)]" />
                  Xronologik Kunlik Jadval (Asia/Tashkent)
                </h2>
                <span className="text-xs px-3 py-1 bg-[var(--bg)] border border-[var(--border)] rounded-full text-[var(--secondary)] font-mono">
                  Grace: {settings?.grace_period_minutes || 10}m
                </span>
              </div>

              {schedules.length === 0 ? (
                <div className="text-center py-12 text-[var(--secondary)] text-sm">
                  Bugungi rejalar topilmadi. Telegram bot orqali reja qo'shishingiz mumkin.
                </div>
              ) : (
                <div className="space-y-3">
                  {schedules.map((sch) => {
                    const startTime = new Date(sch.start_time).toLocaleTimeString("uz-UZ", {
                      timeZone: "Asia/Tashkent",
                      hour: "2-digit",
                      minute: "2-digit",
                    });
                    return (
                      <div
                        key={sch.id}
                        className="flex items-center justify-between p-4 rounded-xl border border-[var(--border)] bg-[var(--bg)] hover:border-[var(--primary)]/50 transition-colors"
                      >
                        <div className="flex items-center gap-4">
                          <div className="font-mono text-sm font-semibold text-[var(--primary)]">
                            {startTime}
                          </div>
                          <div>
                            <div className="font-medium text-sm">{sch.task}</div>
                            {sch.location && (
                              <div className="text-xs text-[var(--secondary)] mt-0.5">📍 {sch.location}</div>
                            )}
                          </div>
                        </div>

                        <div className="flex items-center gap-3">
                          {sch.energy_level && (
                            <span className="text-xs px-2 py-1 rounded bg-[var(--card)] border border-[var(--border)] flex items-center gap-1">
                              {sch.energy_level === "high" && <Zap className="w-3 h-3 text-amber-500" />}
                              {sch.energy_level === "medium" && <Battery className="w-3 h-3 text-blue-500" />}
                              {sch.energy_level === "low" && <Battery className="w-3 h-3 text-red-500" />}
                              {sch.energy_level}
                            </span>
                          )}

                          <span
                            className={`text-xs px-2.5 py-1 rounded-full font-medium ${
                              sch.status === "done"
                                ? "bg-emerald-500/10 text-emerald-500 border border-emerald-500/20"
                                : sch.status === "delayed"
                                ? "bg-amber-500/10 text-amber-500 border border-amber-500/20"
                                : sch.status === "skipped"
                                ? "bg-red-500/10 text-red-500 border border-red-500/20"
                                : "bg-blue-500/10 text-blue-500 border border-blue-500/20"
                            }`}
                          >
                            {sch.status === "done" && "✅ Bajarildi"}
                            {sch.status === "delayed" && `⏱ +${sch.delay_minutes || 0}m`}
                            {sch.status === "skipped" && "❌ O'tkazib yuborildi"}
                            {sch.status === "pending" && "⏳ Kutilmoqda"}
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {financialAdvice && (
              <div className="p-6 rounded-2xl border border-[var(--border)] bg-[var(--card)] shadow-sm">
                <h2 className="text-lg font-bold flex items-center gap-2 mb-3 text-amber-500">
                  <Sparkles className="w-5 h-5" />
                  Kechki Refleksiya & AI Moliyaviy Maslahat
                </h2>
                <p className="text-sm text-[var(--fg)] leading-relaxed mb-4">
                  {financialAdvice.summary}
                </p>
                {financialAdvice.warning && (
                  <div className="p-3 rounded-xl bg-red-500/10 border border-red-500/20 text-red-400 text-xs mb-3 flex items-center gap-2">
                    <AlertTriangle className="w-4 h-4 shrink-0" />
                    {financialAdvice.warning}
                  </div>
                )}
                <div className="space-y-2">
                  {financialAdvice.tips?.map((tip: string, idx: number) => (
                    <div key={idx} className="flex items-start gap-2 text-xs text-[var(--secondary)]">
                      <span className="text-[var(--primary)] font-bold">•</span>
                      <span>{tip}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {activeTab === "fanlar" && (
          <div className="space-y-6">
            <div className="p-6 rounded-2xl border border-[var(--border)] bg-[var(--card)] shadow-sm">
              <div className="flex items-center justify-between mb-4">
                <h2 className="text-lg font-bold flex items-center gap-2">
                  <Sparkles className="w-5 h-5 text-amber-500" />
                  Maqsadlarim & 10–30 Daqiqalik Kunlik Qadamlar
                </h2>
                <span className="text-xs text-[var(--secondary)]">Bugungi qadamlar</span>
              </div>

              <form
                onSubmit={createGoal}
                className="grid grid-cols-1 md:grid-cols-3 gap-3 mb-6 p-4 rounded-xl border border-[var(--border)] bg-[var(--bg)]"
              >
                <input
                  type="text"
                  placeholder="Yangi maqsad nomi (masalan: Ingliz tili C1)"
                  value={newGoalTitle}
                  onChange={(e) => setNewGoalTitle(e.target.value)}
                  className="px-3 py-2 rounded-lg border border-[var(--border)] bg-[var(--card)] text-sm focus:outline-none focus:border-[var(--primary)]"
                />
                <input
                  type="text"
                  placeholder="Qisqacha tavsif (ixtiyoriy)"
                  value={newGoalDesc}
                  onChange={(e) => setNewGoalDesc(e.target.value)}
                  className="px-3 py-2 rounded-lg border border-[var(--border)] bg-[var(--card)] text-sm focus:outline-none focus:border-[var(--primary)]"
                />
                <button
                  type="submit"
                  className="py-2 px-4 rounded-lg bg-[var(--primary)] text-white font-medium text-sm hover:opacity-90 transition-opacity flex items-center justify-center gap-2"
                >
                  <Plus className="w-4 h-4" />
                  Maqsad qo'shish & AI qadamlar
                </button>
              </form>

              <div className="space-y-4">
                {goals.map((goal) => {
                  const goalSteps = todaySteps.filter((s: any) => s.goal_id === goal.id);
                  return (
                    <div key={goal.id} className="p-4 rounded-xl border border-[var(--border)] bg-[var(--bg)]">
                      <div className="flex items-center justify-between mb-2">
                        <div>
                          <h3 className="font-semibold text-sm">{goal.title}</h3>
                          {goal.description && (
                            <p className="text-xs text-[var(--secondary)]">{goal.description}</p>
                          )}
                        </div>
                        <span className="text-xs px-2.5 py-1 rounded-full bg-amber-500/10 text-amber-500 border border-amber-500/20 font-medium">
                          🔥 {goal.streak_count || 0} kun streyk
                        </span>
                      </div>

                      <div className="mt-3 space-y-2">
                        {goalSteps.length === 0 ? (
                          <div className="text-xs text-[var(--secondary)] italic">
                            Bugunga rejalashtirilgan mikro-qadam yo'q.
                          </div>
                        ) : (
                          goalSteps.map((step: any) => (
                            <div
                              key={step.id}
                              className="flex items-center justify-between p-2.5 rounded-lg border border-[var(--border)] bg-[var(--card)]"
                            >
                              <div className="flex items-center gap-3">
                                <button
                                  onClick={() => completeGoalStep(step.id)}
                                  disabled={step.is_completed}
                                  className={`w-5 h-5 rounded-full border flex items-center justify-center transition-colors ${
                                    step.is_completed
                                      ? "bg-emerald-500 border-emerald-500 text-white"
                                      : "border-[var(--secondary)] hover:border-[var(--primary)]"
                                  }`}
                                >
                                  {step.is_completed && <CheckCircle2 className="w-3.5 h-3.5" />}
                                </button>
                                <div>
                                  <div
                                    className={`text-sm ${
                                      step.is_completed ? "line-through text-[var(--secondary)]" : "font-medium"
                                    }`}
                                  >
                                    {step.step_title}
                                  </div>
                                  <div className="text-xs text-[var(--secondary)]">
                                    ⏱ {step.duration_minutes} daqiqa
                                  </div>
                                </div>
                              </div>

                              <span
                                className={`text-xs px-2 py-0.5 rounded font-medium ${
                                  step.is_completed
                                    ? "bg-emerald-500/10 text-emerald-500"
                                    : "bg-blue-500/10 text-blue-500"
                                }`}
                              >
                                {step.is_completed ? "Bajarildi" : "Faol"}
                              </span>
                            </div>
                          ))
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="p-6 rounded-2xl border border-[var(--border)] bg-[var(--card)] shadow-sm">
              <h2 className="text-lg font-bold flex items-center gap-2 mb-4">
                <BookMarked className="w-5 h-5 text-[var(--primary)]" />
                Universitet Fanlari & Lazy Materiallar
              </h2>

              {subjects.length === 0 ? (
                <div className="text-center py-8 text-[var(--secondary)] text-sm">Fanlar topilmadi.</div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {subjects.map((subj) => {
                    const subjMats = materials.filter((m: any) => m.subject_id === subj.id);
                    return (
                      <div key={subj.id} className="p-4 rounded-xl border border-[var(--border)] bg-[var(--bg)]">
                        <h3 className="font-semibold text-sm mb-1">{subj.name}</h3>
                        {subj.code && (
                          <span className="text-xs font-mono text-[var(--secondary)]">Kod: {subj.code}</span>
                        )}

                        <div className="mt-3 space-y-2">
                          <div className="text-xs font-semibold text-[var(--secondary)]">Materiallar:</div>
                          {subjMats.length === 0 ? (
                            <div className="text-xs text-[var(--secondary)] italic">Material yuklanmagan.</div>
                          ) : (
                            subjMats.map((mat: any) => (
                              <div
                                key={mat.id}
                                className="flex items-center justify-between p-2 rounded-lg border border-[var(--border)] bg-[var(--card)]"
                              >
                                <span className="text-xs font-medium truncate max-w-[200px]">{mat.title}</span>
                                <span
                                  className={`text-[10px] px-2 py-0.5 rounded-full font-medium ${
                                    mat.lazy_status === "analyzed"
                                      ? "bg-emerald-500/10 text-emerald-500"
                                      : "bg-amber-500/10 text-amber-500"
                                  }`}
                                >
                                  {mat.lazy_status === "analyzed" ? "✨ Tahlil qilingan" : "📥 Unread (Lazy)"}
                                </span>
                              </div>
                            ))
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="p-6 rounded-2xl border border-[var(--border)] bg-[var(--card)] shadow-sm">
              <h2 className="text-lg font-bold flex items-center gap-2 mb-4">
                <Clock className="w-5 h-5 text-red-500" />
                Imtihonlar & Topshiriqlar Deadlinelari
              </h2>

              {exams.length === 0 ? (
                <div className="text-center py-8 text-[var(--secondary)] text-sm">
                  Imtihon yoki topshiriqlar belgilanmagan.
                </div>
              ) : (
                <div className="space-y-3">
                  {exams.map((exam) => {
                    const daysLeft = getDaysLeftInTashkent(exam.due_date);
                    return (
                      <div
                        key={exam.id}
                        className="flex items-center justify-between p-3.5 rounded-xl border border-[var(--border)] bg-[var(--bg)]"
                      >
                        <div>
                          <div className="font-medium text-sm">{exam.title}</div>
                          <div className="text-xs text-[var(--secondary)] mt-0.5">
                            Muddat:{" "}
                            {new Date(exam.due_date).toLocaleDateString("uz-UZ", {
                              timeZone: "Asia/Tashkent",
                            })}
                          </div>
                        </div>

                        <span
                          className={`text-xs px-2.5 py-1 rounded-full font-medium ${
                            daysLeft <= 3
                              ? "bg-red-500/10 text-red-500 border border-red-500/20"
                              : "bg-blue-500/10 text-blue-500 border border-blue-500/20"
                          }`}
                        >
                          {daysLeft > 0
                            ? `${daysLeft} kun qoldi`
                            : daysLeft === 0
                            ? "Bugun"
                            : "Muddat tugadi"}
                        </span>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        )}

        {activeTab === "moliya" && (
          <div className="space-y-6">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div className="p-5 rounded-2xl border border-[var(--border)] bg-[var(--card)] shadow-sm">
                <div className="text-xs text-[var(--secondary)] uppercase font-semibold mb-1">
                  Kunlik Balans
                </div>
                <div
                  className={`text-xl font-bold ${
                    (financeSummary?.daily?.net || 0) >= 0 ? "text-emerald-500" : "text-red-500"
                  }`}
                >
                  {(financeSummary?.daily?.net || 0).toLocaleString()} so'm
                </div>
                <div className="flex justify-between text-xs text-[var(--secondary)] mt-2 pt-2 border-t border-[var(--border)]">
                  <span>Kirish: +{(financeSummary?.daily?.income || 0).toLocaleString()}</span>
                  <span>Chiqish: -{(financeSummary?.daily?.expense || 0).toLocaleString()}</span>
                </div>
              </div>

              <div className="p-5 rounded-2xl border border-[var(--border)] bg-[var(--card)] shadow-sm">
                <div className="text-xs text-[var(--secondary)] uppercase font-semibold mb-1">
                  Haftalik Balans
                </div>
                <div
                  className={`text-xl font-bold ${
                    (financeSummary?.weekly?.net || 0) >= 0 ? "text-emerald-500" : "text-red-500"
                  }`}
                >
                  {(financeSummary?.weekly?.net || 0).toLocaleString()} so'm
                </div>
                <div className="flex justify-between text-xs text-[var(--secondary)] mt-2 pt-2 border-t border-[var(--border)]">
                  <span>Kirish: +{(financeSummary?.weekly?.income || 0).toLocaleString()}</span>
                  <span>Chiqish: -{(financeSummary?.weekly?.expense || 0).toLocaleString()}</span>
                </div>
              </div>

              <div className="p-5 rounded-2xl border border-[var(--border)] bg-[var(--card)] shadow-sm">
                <div className="text-xs text-[var(--secondary)] uppercase font-semibold mb-1">
                  Oylik Balans
                </div>
                <div
                  className={`text-xl font-bold ${
                    (financeSummary?.monthly?.net || 0) >= 0 ? "text-emerald-500" : "text-red-500"
                  }`}
                >
                  {(financeSummary?.monthly?.net || 0).toLocaleString()} so'm
                </div>
                <div className="flex justify-between text-xs text-[var(--secondary)] mt-2 pt-2 border-t border-[var(--border)]">
                  <span>Kirish: +{(financeSummary?.monthly?.income || 0).toLocaleString()}</span>
                  <span>Chiqish: -{(financeSummary?.monthly?.expense || 0).toLocaleString()}</span>
                </div>
              </div>
            </div>

            <div className="p-6 rounded-2xl border border-[var(--border)] bg-[var(--card)] shadow-sm">
              <h2 className="text-lg font-bold mb-4 flex items-center gap-2">
                <Wallet className="w-5 h-5 text-[var(--primary)]" />
                Moliya Operatsiyasi Qo'shish
              </h2>

              <form onSubmit={createTransaction} className="grid grid-cols-1 md:grid-cols-6 gap-3">
                <select
                  value={newTxType}
                  onChange={(e) => setNewTxType(e.target.value as "income" | "expense")}
                  className="px-3 py-2 rounded-lg border border-[var(--border)] bg-[var(--bg)] text-sm font-medium"
                >
                  <option value="expense">📉 Xarajat</option>
                  <option value="income">📈 Daromad</option>
                </select>

                <input
                  type="text"
                  placeholder="Kategoriya (masalan: Oziq-ovqat)"
                  value={newTxCategory}
                  onChange={(e) => setNewTxCategory(e.target.value)}
                  className="px-3 py-2 rounded-lg border border-[var(--border)] bg-[var(--bg)] text-sm"
                  required
                />

                <input
                  type="number"
                  min="1"
                  step="any"
                  placeholder="Miqdor (UZS)"
                  value={newTxAmount}
                  onChange={(e) => setNewTxAmount(e.target.value)}
                  className="px-3 py-2 rounded-lg border border-[var(--border)] bg-[var(--bg)] text-sm font-mono"
                  required
                />

                <input
                  type="text"
                  placeholder="Manba (ixtiyoriy)"
                  value={newTxSource}
                  onChange={(e) => setNewTxSource(e.target.value)}
                  className="px-3 py-2 rounded-lg border border-[var(--border)] bg-[var(--bg)] text-sm"
                />

                <input
                  type="text"
                  placeholder="Izoh (ixtiyoriy)"
                  value={newTxDesc}
                  onChange={(e) => setNewTxDesc(e.target.value)}
                  className="px-3 py-2 rounded-lg border border-[var(--border)] bg-[var(--bg)] text-sm"
                />

                <button
                  type="submit"
                  className="py-2 px-4 rounded-lg bg-[var(--primary)] text-white font-medium text-sm hover:opacity-90 transition-opacity flex items-center justify-center gap-2"
                >
                  <Plus className="w-4 h-4" />
                  Qo'shish
                </button>
              </form>
            </div>

            <div className="p-6 rounded-2xl border border-[var(--border)] bg-[var(--card)] shadow-sm">
              <h2 className="text-lg font-bold mb-4">So'nggi operatsiyalar</h2>
              {transactions.length === 0 ? (
                <p className="text-sm text-[var(--secondary)]">Hozircha operatsiyalar yo'q.</p>
              ) : (
                <div className="space-y-2">
                  {transactions.map((transaction: any) => (
                    <div
                      key={transaction.id}
                      className="flex items-center justify-between gap-4 p-3 rounded-lg border border-[var(--border)] bg-[var(--bg)]"
                    >
                      <div className="min-w-0">
                        <div className="text-sm font-medium truncate">{transaction.category}</div>
                        <div className="text-xs text-[var(--secondary)]">
                          {transaction.description ||
                            transaction.source ||
                            new Date(transaction.transaction_date).toLocaleDateString("uz-UZ", {
                              timeZone: "Asia/Tashkent",
                            })}
                        </div>
                      </div>
                      <div
                        className={`shrink-0 text-sm font-mono font-semibold ${
                          transaction.type === "income" ? "text-emerald-500" : "text-red-500"
                        }`}
                      >
                        {transaction.type === "income" ? "+" : "-"}
                        {Number(transaction.amount).toLocaleString()} {transaction.currency}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              <div className="p-6 rounded-2xl border border-[var(--border)] bg-[var(--card)] shadow-sm space-y-6">
                <div>
                  <h3 className="text-sm font-bold uppercase tracking-wider text-[var(--secondary)] mb-3">
                    Oylik Xarajat Kategoriyalari
                  </h3>
                  <div className="space-y-2">
                    {Object.entries(financeSummary?.expenseByCategory || {}).length === 0 ? (
                      <div className="text-xs text-[var(--secondary)] italic">
                        Hozircha xarajatlar yo'q.
                      </div>
                    ) : (
                      Object.entries(financeSummary?.expenseByCategory || {}).map(
                        ([cat, amt]: [string, any]) => (
                          <div
                            key={cat}
                            className="flex items-center justify-between p-2.5 rounded-lg border border-[var(--border)] bg-[var(--bg)] text-xs"
                          >
                            <span className="font-medium">{cat}</span>
                            <span className="font-mono text-red-500 font-semibold">
                              {Number(amt).toLocaleString()} so'm
                            </span>
                          </div>
                        )
                      )
                    )}
                  </div>
                </div>

                <div>
                  <h3 className="text-sm font-bold uppercase tracking-wider text-[var(--secondary)] mb-3">
                    Oylik Daromad Manbalari
                  </h3>
                  <div className="space-y-2">
                    {Object.entries(financeSummary?.incomeBySource || {}).length === 0 ? (
                      <div className="text-xs text-[var(--secondary)] italic">
                        Hozircha daromadlar yo'q.
                      </div>
                    ) : (
                      Object.entries(financeSummary?.incomeBySource || {}).map(
                        ([src, amt]: [string, any]) => (
                          <div
                            key={src}
                            className="flex items-center justify-between p-2.5 rounded-lg border border-[var(--border)] bg-[var(--bg)] text-xs"
                          >
                            <span className="font-medium">{src}</span>
                            <span className="font-mono text-emerald-500 font-semibold">
                              +{Number(amt).toLocaleString()} so'm
                            </span>
                          </div>
                        )
                      )
                    )}
                  </div>
                </div>
              </div>

              <div className="p-6 rounded-2xl border border-[var(--border)] bg-[var(--card)] shadow-sm">
                <h3 className="text-lg font-bold mb-4 flex items-center justify-between">
                  <span>Qarz Daftari (Lent & Borrowed)</span>
                  <span className="text-xs px-2.5 py-1 rounded-full bg-amber-500/10 text-amber-500 border border-amber-500/20 font-medium">
                    {debts.filter((d) => d.status !== "settled").length} ta faol qarz
                  </span>
                </h3>

                <div className="space-y-3">
                  {debts.length === 0 ? (
                    <div className="text-center py-8 text-[var(--secondary)] text-sm">
                      Qarzlar mavjud emas.
                    </div>
                  ) : (
                    debts.map((debt) => (
                      <div
                        key={debt.id}
                        className="p-3.5 rounded-xl border border-[var(--border)] bg-[var(--bg)]"
                      >
                        <div className="flex items-center justify-between mb-2">
                          <div className="flex items-center gap-2">
                            <span
                              className={`text-xs px-2 py-0.5 rounded font-medium ${
                                debt.type === "borrowed"
                                  ? "bg-red-500/10 text-red-500"
                                  : "bg-emerald-500/10 text-emerald-500"
                              }`}
                            >
                              {debt.type === "borrowed" ? "Qarz oldim" : "Qarz berdim"}
                            </span>
                            <span className="font-semibold text-sm">{debt.person_name}</span>
                          </div>
                          <span
                            className={`text-xs px-2 py-0.5 rounded font-medium ${
                              debt.status === "settled"
                                ? "bg-emerald-500/10 text-emerald-500"
                                : "bg-amber-500/10 text-amber-500"
                            }`}
                          >
                            {debt.status === "settled"
                              ? "Yopilgan"
                              : debt.status === "partial"
                              ? "Qisman"
                              : "Faol"}
                          </span>
                        </div>

                        <div className="flex items-center justify-between text-xs text-[var(--secondary)] mb-2">
                          <span>Jami: {Number(debt.total_amount).toLocaleString()} so'm</span>
                          <span className="font-bold text-[var(--fg)]">
                            Qoldiq: {Number(debt.remaining_amount).toLocaleString()} so'm
                          </span>
                        </div>

                        {debt.status !== "settled" && (
                          <button
                            onClick={() => repayDebt(debt.id, Number(debt.remaining_amount))}
                            className="w-full py-1.5 px-3 bg-[var(--primary)] text-white rounded-lg text-xs font-medium hover:opacity-90 transition-opacity flex items-center justify-center gap-1"
                          >
                            Qaytarish / To'lash
                          </button>
                        )}
                      </div>
                    ))
                  )}
                </div>
              </div>
            </div>
          </div>
        )}
      </main>
    </div>
  );
}

export default App;
