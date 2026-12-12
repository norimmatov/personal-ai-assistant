import { createClient } from "@supabase/supabase-js";
import { FreeLlmRouter } from "./freeLlmRouter";

const supabase = createClient(
  process.env.SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!
);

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

export interface CreateDailyStepInput {
  step_title: string;
  duration_minutes?: number;
  date?: string;
}

export interface DailyStepWithProgress extends GoalDailyStep {
  progress_percentage: number;
}

/**
 * Goals Service - Handles long-term goals and daily micro-steps (10-30 min)
 * Separate from academic subjects; focuses on personal development, skills, languages, etc.
 */
export class GoalsService {
  /**
   * Get all goals for the user
   */
  static async getGoals(telegramUserId: number): Promise<Goal[]> {
    const { data, error } = await supabase
      .from("goals")
      .select("*")
      .eq("telegram_user_id", telegramUserId)
      .order("created_at", { ascending: false });

    if (error) throw error;
    return data || [];
  }

  /**
   * Create a new goal and generate initial daily micro-steps via AI
   */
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

    // Generate daily micro-steps for the next 30 days using AI
    if (data) {
      await this.generateDailyStepsForGoal(data.id, input);
    }

    return data!;
  }

  /**
   * Generate daily micro-steps (10-30 min) for a goal using freeLlmRouter
   * Called when goal is created or updated
   */
  static async generateDailyStepsForGoal(
    goalId: string,
    goalInput: CreateGoalInput
  ): Promise<GoalDailyStep[]> {
    const today = new Date();
    const tashkentDate = today.toLocaleDateString("en-CA", { timeZone: "Asia/Tashkent" });

    const systemPrompt = `You are an expert goal-setting coach. Break down the user's long-term goal into 30 daily micro-steps, each taking 10-30 minutes.
Return ONLY a valid JSON array of objects with: step_title (string), duration_minutes (number 10-30), date (YYYY-MM-DD).
Language: Uzbek. Focus on practical, actionable steps that build momentum.`;

    const userPrompt = `Goal: ${goalInput.title}
Description: ${goalInput.description || "Yo'q"}
Target date: ${goalInput.target_date || "Belgilanmagan"}
Start date: ${tashkentDate}

Generate 30 daily micro-steps (10-30 min each) in Uzbek.`;

    let steps: { step_title: string; duration_minutes: number; date: string }[] = [];

    try {
      const response = await FreeLlmRouter.generate({
        systemPrompt,
        userPrompt,
        isJson: true,
      });

      steps = JSON.parse(response);

      // Validate and clamp duration
      steps = steps.map((s) => ({
        ...s,
        duration_minutes: Math.max(10, Math.min(30, s.duration_minutes || 15)),
      }));
    } catch (error) {
      console.error("[GoalsService] AI generation failed, using fallback:", error);
      // Fallback: simple generic steps
      steps = Array.from({ length: 30 }, (_, i) => {
        const date = new Date(today);
        date.setDate(date.getDate() + i);
        const dateStr = date.toLocaleDateString("en-CA", { timeZone: "Asia/Tashkent" });
        return {
          step_title: `${goalInput.title} uchun ${i + 1}-kun mashqi`,
          duration_minutes: 15,
          date: dateStr,
        };
      });
    }

    // Insert steps into database
    const stepsToInsert = steps.map((s) => ({
      goal_id: goalId,
      step_title: s.step_title,
      duration_minutes: s.duration_minutes,
      date: s.date,
      is_completed: false,
    }));

    const { data, error } = await supabase
      .from("goal_daily_steps")
      .insert(stepsToInsert)
      .select();

    if (error) throw error;
    return data || [];
  }

  /**
   * Get daily steps for a specific goal
   */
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

  /**
   * Get today's daily steps across all goals
   */
  static async getTodaysSteps(telegramUserId: number): Promise<DailyStepWithProgress[]> {
    const tashkentToday = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Tashkent" });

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

  /**
   * Complete a daily step - updates progress, streak, and completed_at
   */
  static async completeDailyStep(
    stepId: string,
    telegramUserId: number
  ): Promise<GoalDailyStep> {
    // Verify step belongs to user's goal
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

    const completedAt = new Date().toISOString();

    const { data, error } = await supabase
      .from("goal_daily_steps")
      .update({
        is_completed: true,
        completed_at: completedAt,
      })
      .eq("id", stepId)
      .select()
      .single();

    if (error) throw error;

    // Update goal streak
    await this.updateGoalStreak(step.goal_id);

    return data!;
  }

  /**
   * Update goal streak count based on consecutive completed days
   */
  static async updateGoalStreak(goalId: string): Promise<void> {
    const { data: steps, error } = await supabase
      .from("goal_daily_steps")
      .select("date, is_completed")
      .eq("goal_id", goalId)
      .order("date", { ascending: false });

    if (error || !steps?.length) return;

    const today = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Tashkent" });
    let checkDate = today;
    const completedDates = new Set(steps.filter((step) => step.is_completed).map((step) => step.date));
    const previousDate = (date: string) => {
      const previous = new Date(`${date}T00:00:00.000Z`);
      previous.setUTCDate(previous.getUTCDate() - 1);
      return previous.toISOString().slice(0, 10);
    };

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

  /**
   * Get goal progress summary (for dashboard)
   */
  static async getGoalProgress(goalId: string, telegramUserId: number): Promise<{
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

  /**
   * Regenerate/adapt daily steps for a goal (when goal is updated)
   */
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
    if (goalError || !goal) throw new Error("Maqsad topilmadi yoki sizga tegishli emas.");

    // Delete future uncompleted steps
    const today = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Tashkent" });
    const { error: deleteError } = await supabase
      .from("goal_daily_steps")
      .delete()
      .eq("goal_id", goalId)
      .gte("date", today)
      .eq("is_completed", false);
    if (deleteError) throw deleteError;

    // Generate new steps
    return this.generateDailyStepsForGoal(goalId, newInput);
  }
}