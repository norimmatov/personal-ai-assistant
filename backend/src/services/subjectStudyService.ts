import axios from 'axios';
import { FreeLlmRouter } from './freeLlmRouter';
import { createClient } from '@supabase/supabase-js';

const supabaseUrl = process.env.SUPABASE_URL;
const supabaseServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const allowedUserIdRaw = Number(process.env.ALLOWED_TELEGRAM_USER_ID);

if (!supabaseUrl || !supabaseServiceKey) {
  throw new Error('SUPABASE_URL yoki SUPABASE_SERVICE_ROLE_KEY sozlanmagan.');
}

const supabase = createClient(supabaseUrl, supabaseServiceKey);

export interface SubjectMaterialData {
  title: string;
  content: string;
  explanation: string;
  keyPoints: string[];
  formulas: string[];
  microQuiz: MicroQuizQuestion[];
}

export interface MicroQuizQuestion {
  question: string;
  options: string[];
  correctIndex: number;
}

interface RawQuizItem {
  question?: string;
  options?: string[];
  correct_index?: number;
  correctIndex?: number;
}

interface ParsedAnalysisResponse {
  explanation?: string;
  key_points?: string[];
  formulas?: string[];
  micro_quiz?: RawQuizItem[];
}

function isAuthorizedUser(): boolean {
  return Number.isInteger(allowedUserIdRaw) && allowedUserIdRaw > 0;
}

function safeJsonParse<T>(raw: string): T {
  const cleaned = raw
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  return JSON.parse(cleaned) as T;
}

async function fetchOptionalMaterialText(fileUrl?: string | null): Promise<string> {
  if (!fileUrl) return '';
  try {
    const response = await axios.get<string>(fileUrl, {
      responseType: 'text',
      timeout: 15000,
      maxContentLength: 512 * 1024, // 512 KB limit
    });
    if (typeof response.data !== 'string') return '';
    // HTML yoki binar kontent bo'lsa ortiqcha belgilarni tozalab, birinchi 4000 belgini olamiz
    const plain = response.data.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
    return plain.slice(0, 4000);
  } catch {
    return '';
  }
}

function normalizeQuiz(quizJson: unknown): MicroQuizQuestion[] {
  if (!Array.isArray(quizJson)) return [];

  return quizJson.map((q: RawQuizItem) => {
    const options =
      Array.isArray(q?.options) && q.options.length > 0
        ? q.options.map((opt) => String(opt))
        : ['A', 'B', 'C', 'D'];
    const rawIdx = typeof q?.correctIndex === 'number' ? q.correctIndex : q?.correct_index ?? 0;
    const correctIndex =
      Number.isInteger(rawIdx) && rawIdx >= 0 && rawIdx < options.length ? rawIdx : 0;

    return {
      question: String(q?.question || 'Savol topilmadi'),
      options,
      correctIndex,
    };
  });
}

function buildMaterialDataFromRow(row: any): SubjectMaterialData {
  const explanation = String(row.ai_notes || '');
  const keyPoints = Array.isArray(row.key_points)
    ? row.key_points.map((kp: unknown) => String(kp))
    : [];
  const formulas = Array.isArray(row.formulas)
    ? row.formulas.map((f: unknown) => String(f))
    : [];

  return {
    title: String(row.title || 'Mavzu'),
    content: explanation,
    explanation,
    keyPoints,
    formulas,
    microQuiz: normalizeQuiz(row.quiz_json),
  };
}

/**
 * Yangi o'quv materialini ro'yxatga oladi.
 * Dastlab lazy_status = 'unread' bo'ladi va 0 LLM token ishlatadi.
 */
export async function registerSubjectMaterial(
  subjectId: string,
  title: string,
  fileUrl: string
): Promise<void> {
  if (!isAuthorizedUser()) {
    throw new Error('ALLOWED_TELEGRAM_USER_ID noto‘g‘ri sozlangan.');
  }

  const { data: subject, error: subjectError } = await supabase
    .from('subjects')
    .select('id')
    .eq('id', subjectId)
    .eq('telegram_user_id', allowedUserIdRaw)
    .maybeSingle();

  if (subjectError || !subject) {
    throw new Error('Subject not found');
  }

  const { error } = await supabase.from('subject_materials').insert({
    subject_id: subjectId,
    title: title.trim(),
    file_url: fileUrl,
    lazy_status: 'unread',
  });

  if (error) throw error;
}

/**
 * Tanlangan mavzu bo'yicha materialni tahlil qiladi va natijani bazaga keshlaydi.
 */
export async function analyzeSubjectMaterial(
  materialId: string,
  topic: string
): Promise<SubjectMaterialData> {
  if (!isAuthorizedUser()) {
    throw new Error('ALLOWED_TELEGRAM_USER_ID noto‘g‘ri sozlangan.');
  }

  const { data: existing, error: existingError } = await supabase
    .from('subject_materials')
    .select('*, subjects!inner(telegram_user_id)')
    .eq('id', materialId)
    .eq('subjects.telegram_user_id', allowedUserIdRaw)
    .maybeSingle();

  if (existingError || !existing) {
    throw new Error('Subject material not found');
  }

  if (existing.lazy_status === 'analyzed' && existing.ai_notes) {
    return buildMaterialDataFromRow(existing);
  }

  const activeTopic = (topic || existing.title || 'O‘quv mavzusi').trim();
  const extractedFileText = await fetchOptionalMaterialText(existing.file_url);

  const response = await FreeLlmRouter.generate({
    systemPrompt: `Siz o'zbek tilida tushunarli va aniq dars beruvchi o'quv assistentsiz.
Foydalanuvchi "${activeTopic}" mavzusini o'rganmoqda.
Quyidagilarni tayyorlang:
1. Mavzu bo'yicha tushunarli va strukturalangan tushuntirish (explanation)
2. Asosiy tayanch fikrlar (key_points) — aniq va qisqa ro'yxat
3. Muhim formulalar yoki asosiy qoidalar (formulas) — agar mavzuda formula bo'lmasa, bo'sh massiv [] qaytaring
4. Mavzuni mustahkamlash uchun 3 ta test savoli (micro_quiz), har biri 4 variantli va to'g'ri javob indeksi (0..3) bilan

JAVOB FORMATI (faqat JSON):
{
  "explanation": "tushuntirish matni",
  "key_points": ["1-asosiy fikr", "2-asosiy fikr", "3-asosiy fikr"],
  "formulas": ["formula yoki qoida 1"],
  "micro_quiz": [
    {
      "question": "savol matni",
      "options": ["A variant", "B variant", "C variant", "D variant"],
      "correct_index": 0
    }
  ]
}`,
    userPrompt: extractedFileText
      ? `Mavzu: ${activeTopic}\nMaterial nomi: ${existing.title}\nMaterial matnidan parcha:\n${extractedFileText}`
      : `Mavzu: ${activeTopic}\nMaterial nomi: ${existing.title}`,
    isJson: true,
  });

  const parsed = safeJsonParse<ParsedAnalysisResponse>(response);
  const explanation = String(parsed.explanation || '').trim();
  const keyPoints = Array.isArray(parsed.key_points)
    ? parsed.key_points.map((kp) => String(kp).trim()).filter(Boolean)
    : [];
  const formulas = Array.isArray(parsed.formulas)
    ? parsed.formulas.map((f) => String(f).trim()).filter(Boolean)
    : [];
  const microQuiz = normalizeQuiz(parsed.micro_quiz);

  const { error: updateError } = await supabase
    .from('subject_materials')
    .update({
      lazy_status: 'analyzed',
      ai_notes: explanation,
      key_points: keyPoints,
      formulas,
      quiz_json: microQuiz.map((q) => ({
        question: q.question,
        options: q.options,
        correct_index: q.correctIndex,
      })),
    })
    .eq('id', materialId);

  if (updateError) throw updateError;

  return {
    title: String(existing.title || activeTopic),
    content: explanation,
    explanation,
    keyPoints,
    formulas,
    microQuiz,
  };
}

/**
 * Tahlil qilingan materialni keshdan oladi yoki birinchi marta tahlil qiladi.
 */
export async function getSubjectMaterial(
  materialId: string,
  topic: string
): Promise<SubjectMaterialData> {
  if (!isAuthorizedUser()) {
    throw new Error('ALLOWED_TELEGRAM_USER_ID noto‘g‘ri sozlangan.');
  }

  const { data: material, error } = await supabase
    .from('subject_materials')
    .select('*, subjects!inner(telegram_user_id)')
    .eq('id', materialId)
    .eq('subjects.telegram_user_id', allowedUserIdRaw)
    .maybeSingle();

  if (error || !material) {
    throw new Error('Subject material not found');
  }

  if (material.lazy_status === 'analyzed' && material.ai_notes) {
    return buildMaterialDataFromRow(material);
  }

  return await analyzeSubjectMaterial(materialId, topic);
}
