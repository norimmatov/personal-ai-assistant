import { createClient } from "@supabase/supabase-js";
import { FreeLlmRouter } from "./freeLlmRouter";

const supabase = createClient(
  process.env.SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!
);

function getTashkentDateString(offsetDays = 0): string {
  const base = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Tashkent" });
  if (offsetDays === 0) return base;
  const d = new Date(`${base}T00:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + offsetDays);
  return d.toISOString().slice(0, 10);
}

function safeParseSteps(raw: string): Array<{ step_title?: string; duration_minutes?: number }> {
  const cleaned = raw
    .replace(/^```json\s*/i, "")
    .replace(/^```\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
  const parsed = JSON.parse(cleaned);
  if (Array.isArray(parsed)) return parsed;
  if (parsed && Array.isArray(parsed.steps)) return parsed.steps;
  throw new Error("Invalid steps JSON structure");
}

export interface Goal {
  id: string;
  telegram_user_id: number;
  title: string;
  description: string | null;
  target_date: string | null;
  streak_count: number;
  created_at: string;
}

export interface GoalDailyStep {
  id: string;
  goal_id: string;
  step_title: string;
  duration_minutes: number;
  date: string;
  is_completed: boolean;
  completed_at: string | null;
  created_at: string;
}

export interface CreateGoalInput {
  title: string;
  description?: string;
  target_date?: string;
}

export interface DailyStepWithProgress extends GoalDailyStep {
  progress_percentage: number;
}

export class GoalsService {
  static async getGoals(telegramUserId: number): Promise<Goal[]> {
    const { data, error } = await supabase
      .from("goals")
      .select("*")
      .eq("telegram_user_id", telegramUserId)
      .order("created_at", { ascending: false });

    if (error) throw error;
    return data || [];
  }

  static async createGoal(
    telegramUserId: number,
    input: CreateGoalInput
  ): Promise<Goal> {
    const { data, error } = await supabase
      .from("goals")
      .insert({
        telegram_user_id: telegramUserId,
        title: input.title,
        description: input.description || null,
        target_date: input.target_date || null,
        streak_count: 0,
      })
      .select()
      .single();

    if (error) throw error;

    if (data) {
      await this.generateDailyStepsForGoal(data.id, input);
    }

    return data!;
  }

  static async generateDailyStepsForGoal(
    goalId: string,
    goalInput: CreateGoalInput,
    startOffsetDays = 0
  ): Promise<GoalDailyStep[]> {
    const startDate = getTashkentDateString(startOffsetDays);

    const systemPrompt = `You are an expert goal-setting coach. Break down the user's long-term goal into 30 daily micro-steps, each taking 10-30 minutes.
Return ONLY a valid JSON object:
{
  "steps": [
    { "step_title": "string", "duration_minutes": 15 }
  ]
}
Language: Uzbek. Focus on practical, actionable steps that build momentum.`;

    const userPrompt = `Goal: ${goalInput.title}
Description: ${goalInput.description || "Yo'q"}
Target date: ${goalInput.target_date || "Belgilanmagan"}
Start date: ${startDate}

Generate 30 daily micro-steps (10-30 min each) in Uzbek.`;

    let rawSteps: Array<{ step_title?: string; duration_minutes?: number }> = [];

    try {
      const response = await FreeLlmRouter.generate({
        systemPrompt,
        userPrompt,
        isJson: true,
      });

      rawSteps = safeParseSteps(response).slice(0, 30);
    } catch (error) {
      console.error("[GoalsService] AI generation failed, using fallback:", error);
      rawSteps = [];
    }

    const stepsToInsert = Array.from({ length: 30 }, (_, i) => {
      const s = rawSteps[i];
      const duration = Number(s?.duration_minutes);
      const clampedDuration = Number.isFinite(duration)
        ? Math.max(10, Math.min(30, Math.round(duration)))
        : 15;

      return {
        goal_id: goalId,
        step_title: s?.step_title?.trim() || `${goalInput.title} uchun ${i + 1}-kun mashqi`,
        duration_minutes: clampedDuration,
        date: getTashkentDateString(startOffsetDays + i),
        is_completed: false,
      };
    });

    const { data, error } = await supabase
      .from("goal_daily_steps")
      .insert(stepsToInsert)
      .select();

    if (error) throw error;
    return data || [];
  }

  static async getDailySteps(goalId: string, telegramUserId: number): Promise<GoalDailyStep[]> {
    const { data: goal, error: goalError } = await supabase
      .from("goals")
      .select("id")
      .eq("id", goalId)
      .eq("telegram_user_id", telegramUserId)
      .single();

    if (goalError || !goal) throw new Error("Maqsad topilmadi yoki sizga tegishli emas.");

    const { data, error } = await supabase
      .from("goal_daily_steps")
      .select("*")
      .eq("goal_id", goalId)
      .order("date", { ascending: true });

    if (error) throw error;
    return data || [];
  }

  static async getTodaysSteps(telegramUserId: number): Promise<DailyStepWithProgress[]> {
    const tashkentToday = getTashkentDateString(0);

    const { data: goals, error: goalsError } = await supabase
      .from("goals")
      .select("id")
      .eq("telegram_user_id", telegramUserId);

    if (goalsError) throw goalsError;
    if (!goals?.length) return [];

    const goalIds = goals.map((g) => g.id);

    const { data, error } = await supabase
      .from("goal_daily_steps")
      .select("*")
      .in("goal_id", goalIds)
      .eq("date", tashkentToday)
      .order("created_at", { ascending: true });

    if (error) throw error;

    return (data || []).map((step) => ({
      ...step,
      progress_percentage: step.is_completed ? 100 : 0,
    }));
  }

  static async completeDailyStep(
    stepId: string,
    telegramUserId: number
  ): Promise<GoalDailyStep> {
    const { data: step, error: stepError } = await supabase
      .from("goal_daily_steps")
      .select("*, goals!inner(telegram_user_id)")
      .eq("id", stepId)
      .single();

    if (stepError || !step) {
      throw new Error("Qadam topilmadi yoki sizga tegishli emas.");
    }

    if (step.goals.telegram_user_id !== telegramUserId) {
      throw new Error("Sizda kirish huquqi yo'q.");
    }

    if (step.is_completed) {
      const { goals: _goals, ...cleanStep } = step;
      return cleanStep as GoalDailyStep;
    }

    const { data, error } = await supabase
      .from("goal_daily_steps")
      .update({
        is_completed: true,
        completed_at: new Date().toISOString(),
      })
      .eq("id", stepId)
      .select()
      .single();

    if (error) throw error;

    await this.updateGoalStreak(step.goal_id);
    return data!;
  }

  static async updateGoalStreak(goalId: string): Promise<void> {
    const { data: steps, error } = await supabase
      .from("goal_daily_steps")
      .select("date, is_completed")
      .eq("goal_id", goalId)
      .eq("is_completed", true)
      .order("date", { ascending: false });

    if (error || !steps?.length) return;

    const today = getTashkentDateString(0);
    const completedDates = new Set(steps.map((step) => step.date));

    const previousDate = (date: string) => {
      const previous = new Date(`${date}T00:00:00.000Z`);
      previous.setUTCDate(previous.getUTCDate() - 1);
      return previous.toISOString().slice(0, 10);
    };

    let checkDate = today;
    if (!completedDates.has(checkDate)) checkDate = previousDate(checkDate);

    let streak = 0;
    while (completedDates.has(checkDate)) {
      streak++;
      checkDate = previousDate(checkDate);
    }

    await supabase
      .from("goals")
      .update({ streak_count: streak })
      .eq("id", goalId);
  }

  static async getGoalProgress(
    goalId: string,
    telegramUserId: number
  ): Promise<{
    totalSteps: number;
    completedSteps: number;
    streak: number;
    progressPercentage: number;
  }> {
    const { data: goal, error: goalError } = await supabase
      .from("goals")
      .select("streak_count")
      .eq("id", goalId)
      .eq("telegram_user_id", telegramUserId)
      .single();

    if (goalError) throw goalError;

    const { data: steps, error: stepsError } = await supabase
      .from("goal_daily_steps")
      .select("is_completed")
      .eq("goal_id", goalId);

    if (stepsError) throw stepsError;

    const totalSteps = steps?.length || 0;
    const completedSteps = steps?.filter((s) => s.is_completed).length || 0;

    return {
      totalSteps,
      completedSteps,
      streak: goal?.streak_count || 0,
      progressPercentage: totalSteps > 0 ? Math.round((completedSteps / totalSteps) * 100) : 0,
    };
  }

  static async regenerateDailySteps(
    goalId: string,
    newInput: CreateGoalInput,
    telegramUserId: number
  ): Promise<GoalDailyStep[]> {
    const { data: goal, error: goalError } = await supabase
      .from("goals")
      .select("id")
      .eq("id", goalId)
      .eq("telegram_user_id", telegramUserId)
      .single();

    if (goalError || !goal) {
      throw new Error("Maqsad topilmadi yoki sizga tegishli emas.");
    }

    const today = getTashkentDateString(0);

    const { data: todayCompleted } = await supabase
      .from("goal_daily_steps")
      .select("id")
      .eq("goal_id", goalId)
      .eq("date", today)
      .eq("is_completed", true)
      .maybeSingle();

    const startOffsetDays = todayCompleted ? 1 : 0;
    const deleteFromDate = getTashkentDateString(startOffsetDays);

    const { error: deleteError } = await supabase
      .from("goal_daily_steps")
      .delete()
      .eq("goal_id", goalId)
      .gte("date", deleteFromDate)
      .eq("is_completed", false);

    if (deleteError) throw deleteError;

    return this.generateDailyStepsForGoal(goalId, newInput, startOffsetDays);
  }
}
