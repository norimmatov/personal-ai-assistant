import { FreeLlmRouter } from './freeLlmRouter';
import { createClient } from '@supabase/supabase-js';

const supabase = createClient(
  process.env.SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!
);

const ALLOWED_TELEGRAM_USER_ID = Number(process.env.ALLOWED_TELEGRAM_USER_ID);

interface SubjectMaterialData {
  title: string;
  content: string;
  explanation: string;
  keyPoints: string[];
  formulas: string[];
  microQuiz: MicroQuizQuestion[];
}

interface MicroQuizQuestion {
  question: string;
  options: string[];
  correctIndex: number;
}

/**
 * Register a new subject material file.
 * Keeps lazy_status = 'unread' and uses 0 LLM tokens on upload.
 * Analysis happens on-demand when user selects the topic.
 */
export async function registerSubjectMaterial(
  subjectId: string,
  title: string,
  fileUrl: string
): Promise<void> {
  const { data: subject, error: subjectError } = await supabase
    .from('subjects')
    .select('id')
    .eq('id', subjectId)
    .eq('telegram_user_id', ALLOWED_TELEGRAM_USER_ID)
    .single();
  if (subjectError || !subject) throw new Error('Subject not found');

  const { error } = await supabase
    .from('subject_materials')
    .insert({
      subject_id: subjectId,
      title,
      file_url: fileUrl,
      lazy_status: 'unread',
    });

  if (error) throw error;
}

/**
 * Analyze a subject material on-demand when user selects a topic.
 * This extracts content for the single topic, analyzes via freeLlmRouter,
 * and stores structured data with lazy_status = 'analyzed'.
 * Results are cached and reused on future reviews without re-reading the file.
 */
export async function analyzeSubjectMaterial(
  materialId: string,
  topic: string
): Promise<SubjectMaterialData> {
  // First check if already analyzed (cached)
  const { data: existing, error: existingError } = await supabase
    .from('subject_materials')
    .select('*, subjects!inner(telegram_user_id)')
    .eq('id', materialId)
    .eq('subjects.telegram_user_id', ALLOWED_TELEGRAM_USER_ID)
    .single();
  if (existingError || !existing) throw new Error('Subject material not found');

  if (existing && existing.lazy_status === 'analyzed' && existing.ai_notes) {
    // Return cached data
    return {
      title: existing.title,
      content: existing.ai_notes || '',
      explanation: existing.ai_notes || '',
      keyPoints: extractKeyPoints(existing.ai_notes || ''),
      formulas: extractFormulas(existing.ai_notes || ''),
      microQuiz: parseMicroQuiz(existing.quiz_json),
    };
  }

  // Fetch the file content and analyze with Free LLM
  // In a real implementation, we'd fetch the file from the URL
  // For now, we'll generate analysis based on the title and topic
  const response = await FreeLlmRouter.generate({
    systemPrompt: `Siz o'zbek tilida ilm buroriy assistentsiz. Foydalanuvchi "${topic}" mavzusida o'qib chiqayotgan.
    Endi esa quyidagilarni qayta keltiring:
    1. Mavzu haqida qisqaliqda butunmaslon (maxsus tushuntirish)
    2. Asosiy tushuntirishlar (key points) - maxsus formula va texnik qaydalar o'shilishi
    3. An'anaviy formulalar
    4. 3 ta multiple choice savol (A, B, C, D variantlari with correct index)

    JAVOB FORMATI (faqat JSON):
    {
      "explanation": "maxsus tushuntirish matni",
      "key_points": ["point1", "point2", "point3"],
      "formulas": ["formula1", "formula2"],
      "micro_quiz": [
        {
          "question": "savol matni",
          "options": ["A variant", "B variant", "C variant", "D variant"],
          "correct_index": 0
        }
      ]
    }`,
    userPrompt: `Mavzu: ${topic}`,
    isJson: true,
  });

  const parsed = JSON.parse(response);

  // Store the analyzed data back to DB
  const { error } = await supabase
    .from('subject_materials')
    .update({
      lazy_status: 'analyzed',
      ai_notes: parsed.explanation || '',
      quiz_json: parsed.micro_quiz || [],
    })
    .eq('id', materialId);

  if (error) throw error;

  return {
    title: existing?.title || topic,
    content: parsed.explanation || '',
    explanation: parsed.explanation || '',
    keyPoints: parsed.key_points || [],
    formulas: parsed.formulas || [],
    microQuiz: parsed.micro_quiz || [],
  };
}

/** Extract key points from AI notes text */
function extractKeyPoints(text: string): string[] {
  // Simple heuristic: split by common delimiters
  const lines = text.split(/[.\n]/).filter(l => l.trim().length > 10);
  return lines.slice(0, 5).map(l => l.trim().replace(/[.]$/, ''));
}

/** Extract formulas from AI notes text */
function extractFormulas(text: string): string[] {
  const regex = /[A-Za-z]\w*\s*=\s*\w+|\\d[A-Za-z]\w*|[Ff]ormula\s+[\d\w]+/g;
  const matches = text.match(regex) || [];
  return matches.slice(0, 3).map(m => m.trim());
}

/** Parse micro-quiz from quiz_json */
function parseMicroQuiz(quizJson: any): MicroQuizQuestion[] {
  if (!quizJson || !Array.isArray(quizJson)) return [];

  return quizJson.map((q: any) => ({
    question: q.question || 'Savol topilmadi',
    options: q.options || ['A', 'B', 'C', 'D'],
    correctIndex: q.correct_index ?? 0,
  }));
}

/**
 * Get analyzed subject material (returns cached data or triggers analysis)
 * Used when user says "Bugun shu mavzuni o'tamiz"
 */
export async function getSubjectMaterial(
  materialId: string,
  topic: string
): Promise<SubjectMaterialData> {
  const { data: material, error } = await supabase
    .from('subject_materials')
    .select('*, subjects!inner(telegram_user_id)')
    .eq('id', materialId)
    .eq('subjects.telegram_user_id', ALLOWED_TELEGRAM_USER_ID)
    .single();

  if (error || !material) {
    throw new Error('Subject material not found');
  }

  // If already analyzed, return cached data immediately (0 LLM tokens)
  if (material.lazy_status === 'analyzed' && material.ai_notes) {
    return {
      title: material.title,
      content: material.ai_notes,
      explanation: material.ai_notes,
      keyPoints: extractKeyPoints(material.ai_notes),
      formulas: extractFormulas(material.ai_notes),
      microQuiz: parseMicroQuiz(material.quiz_json),
    };
  }

  // Otherwise, analyze on-demand
  return await analyzeSubjectMaterial(materialId, topic);
}