import { Context } from 'telegraf';
import { FreeLlmRouter } from '../services/freeLlmRouter';
import { createClient } from '@supabase/supabase-js';
import * as subjectStudyService from '../services/subjectStudyService';

const supabaseUrl = process.env.SUPABASE_URL;
const supabaseServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const allowedUserIdRaw = Number(process.env.ALLOWED_TELEGRAM_USER_ID);

if (!supabaseUrl || !supabaseServiceKey) {
  throw new Error('SUPABASE_URL yoki SUPABASE_SERVICE_ROLE_KEY sozlanmagan.');
}

const supabase = createClient(supabaseUrl, supabaseServiceKey);

function isAuthorized(ctx: Context): boolean {
  if (!Number.isInteger(allowedUserIdRaw) || allowedUserIdRaw <= 0) {
    return false;
  }
  return ctx.from?.id === allowedUserIdRaw;
}

function safeJsonParse<T>(raw: string, fallback: T): T {
  try {
    const cleaned = raw
      .replace(/^```json\s*/i, '')
      .replace(/^```\s*/i, '')
      .replace(/\s*```$/i, '')
      .trim();
    return JSON.parse(cleaned) as T;
  } catch {
    return fallback;
  }
}

interface ResourceItem {
  type?: 'video' | 'article' | 'diagram';
  title?: string;
  url?: string;
  description?: string;
  language?: 'uz' | 'en' | 'mixed';
}

interface NotUnderstoodPayload {
  resources?: ResourceItem[];
  visual_suggestion?: string;
}

interface VisualPromptPayload {
  prompt?: string;
  format?: string;
  description?: string;
}

export async function startExplainLoop(ctx: Context, materialId: string, topic: string) {
  if (!isAuthorized(ctx)) {
    await ctx.reply("Sizda kirish huquqi yo'q.");
    return;
  }

  const material = await subjectStudyService.getSubjectMaterial(materialId, topic);

  const keyPointsList = Array.isArray(material.keyPoints) && material.keyPoints.length > 0
    ? material.keyPoints.map((kp: string, i: number) => `${i + 1}. ${kp}`).join('\n')
    : 'Asosiy nuqtalar kiritilmagan.';

  const formulasList = Array.isArray(material.formulas) && material.formulas.length > 0
    ? material.formulas.join('\n')
    : 'Formulalar topilmadi.';

  const quizList = Array.isArray(material.microQuiz) && material.microQuiz.length > 0
    ? material.microQuiz
        .map((q: { question?: string; options?: string[] }, i: number) => {
          const opts = Array.isArray(q.options)
            ? q.options.map((opt: string, j: number) => `   ${String.fromCharCode(65 + j)}) ${opt}`).join('\n')
            : '';
          return `${i + 1}. ${q.question ?? ''}\n${opts}`;
        })
        .join('\n\n')
    : 'Micro-quiz tayyorlanmadi.';

  const explanationText = [
    `📚 ${material.title ?? topic}`,
    '',
    String(material.explanation ?? ''),
    '',
    'Asosiy tushuntirishlar:',
    keyPointsList,
    '',
    'Formulalar:',
    formulasList,
    '',
    '🧪 Micro-Quiz:',
    quizList,
    '',
    "AI tushuntirib berdi. Savollaringiz bo'lishi mumkin — mavzuni qanchalik tushundingiz?",
  ].join('\n');

  await ctx.reply(explanationText, {
    reply_markup: {
      inline_keyboard: [
        [
          { text: '✅ Tushundim', callback_data: `study_understood_${materialId}` },
          { text: '❓ Tushunmadim', callback_data: `study_not_understood_${materialId}` },
        ],
      ],
    },
  });
}

export async function handleNotUnderstood(ctx: Context, materialId: string, topic: string) {
  if (!isAuthorized(ctx)) {
    await ctx.reply("Sizda kirish huquqi yo'q.");
    return;
  }

  const response = await FreeLlmRouter.generate({
    systemPrompt: `Siz o'quv mavzularini tushuntirishga yordam beruvchi AI assistentsiz.
Foydalanuvchi "${topic}" mavzusida tushunmagan.
DIQQAT: Havola (url) yozganda faqat ishonchli va aniq biladigan manbalarni bering; agar aniq URL ishonchli bo'lmasa, url o'rniga qidiruv so'rovi yoki bo'sh satr ("") yozing — yolg'on URL o'ylab topmang.

Quyidagilarni tayyorlang:
1. 2-3 ta foydali video mavzu/manba (YouTube yoki muqobil)
2. 2-3 ta foydali maqola/qo'llanma (o'zbek yoki ingliz tilida)
3. Vizual tushuntirish taklifi (diagramma, blok-sxema yoki hammasi birga)

JAVOB FORMATI (faqat JSON):
{
  "resources": [
    {
      "type": "video|article|diagram",
      "title": "sarlavha",
      "url": "",
      "description": "qisqacha tavsif",
      "language": "uz|en|mixed"
    }
  ],
  "visual_suggestion": "vizual rasm|diagramma|blok-sxema|hammasi birga"
}`,
    userPrompt: `Mavzu: ${topic}. Men ushbu mavzuni tushunmadim. Tushunishni osonlashtiradigan manbalar va vizual ko'rinish taklif qiling.`,
    isJson: true,
  });

  const parsed = safeJsonParse<NotUnderstoodPayload>(response, { resources: [] });
  const resources = Array.isArray(parsed.resources) ? parsed.resources : [];

  const resourceLines =
    resources.length > 0
      ? resources
          .map((res, i) => {
            const langLabel =
              res.language === 'uz'
                ? "[🇺🇿 O'zbek]"
                : res.language === 'en'
                  ? '[🇬🇧 English]'
                  : '[🌐 Umumiy]';
            const linkPart = res.url ? `\n   🔗 ${res.url}` : '';
            const descPart = res.description ? `\n   📝 ${res.description}` : '';
            return `${i + 1}. ${langLabel} ${res.title ?? 'Manba'}${linkPart}${descPart}`;
          })
          .join('\n\n')
      : "Qo'shimcha manbalar ro'yxati shakllantirilmadi.";

  const searchText = [
    '🔍 Tushunmadim — qo‘shimcha manbalar va vizual yordam:',
    '',
    resourceLines,
    '',
    'Qaysi vizual formatda tushuntirib beray?',
    '🖼 Vizual rasm | 📊 Diagramma | 🔀 Blok-sxema | 🌟 Hammasi birga',
  ].join('\n');

  await ctx.reply(searchText, {
    reply_markup: {
      inline_keyboard: [
        [{ text: '✅ Tushundim', callback_data: `study_understood_${materialId}` }],
        [
          { text: '🖼 Vizual rasm', callback_data: `vis_image_${materialId}` },
          { text: '📊 Diagramma', callback_data: `vis_diagram_${materialId}` },
        ],
        [
          { text: '🔀 Blok-sxema', callback_data: `vis_flowchart_${materialId}` },
          { text: '🌟 Hammasi birga', callback_data: `vis_all_${materialId}` },
        ],
      ],
    },
  });
}

export async function handleVisualSelector(
  ctx: Context,
  materialId: string,
  format: 'image' | 'diagram' | 'flowchart' | 'all'
) {
  if (!isAuthorized(ctx)) {
    await ctx.reply("Sizda kirish huquqi yo'q.");
    return;
  }

  const { data: material } = await supabase
    .from('subject_materials')
    .select('title, ai_notes, subjects!inner(telegram_user_id)')
    .eq('id', materialId)
    .eq('subjects.telegram_user_id', allowedUserIdRaw)
    .maybeSingle();

  const subjectTitle = material?.title || 'O‘quv mavzusi';
  const notesContext = material?.ai_notes ? String(material.ai_notes).slice(0, 600) : '';

  const promptResponse = await FreeLlmRouter.generate({
    systemPrompt: `Siz o'quv mavzulari bo'yicha vizual sxema va tushuntirish tayyorlovchi AI assistentsiz.
Mavzu: "${subjectTitle}".
Format: ${format}.

JAVOB FORMATI (faqat JSON):
{
  "prompt": "vizual tavsif",
  "format": "${format}",
  "description": "qisqa izoh"
}`,
    userPrompt: `Mavzu: ${subjectTitle}\nQo'shimcha qaydlar: ${notesContext}`,
    isJson: true,
  });

  const parsedPrompt = safeJsonParse<VisualPromptPayload>(promptResponse, {});
  const visualPrompt = parsedPrompt.prompt || `${subjectTitle} mavzusi bo'yicha vizual tushuntirish`;

  let visualContent: string;
  let visualType: string;

  switch (format) {
    case 'image':
      visualContent = await buildImageConcept(subjectTitle, visualPrompt);
      visualType = 'rasm';
      break;
    case 'diagram':
      visualContent = await buildDiagramText(subjectTitle, visualPrompt);
      visualType = 'diagramma';
      break;
    case 'flowchart':
      visualContent = await buildFlowchartText(subjectTitle, visualPrompt);
      visualType = 'flowchart';
      break;
    case 'all':
    default:
      visualContent = [
        await buildImageConcept(subjectTitle, visualPrompt),
        '',
        await buildDiagramText(subjectTitle, visualPrompt),
        '',
        await buildFlowchartText(subjectTitle, visualPrompt),
      ].join('\n');
      visualType = 'barcha vizuallar';
      break;
  }

  const { error } = await supabase
    .from('cached_visuals')
    .upsert(
      {
        material_id: materialId,
        visual_type: visualType,
        visual_data: visualContent,
        created_at: new Date().toISOString(),
      },
      {
        onConflict: 'material_id,visual_type',
      }
    );

  if (error) {
    console.error('[studyLoopHandler] Failed to cache visual:', error);
  }

  const caption = [
    `🖼 Vizual material (${visualType}):`,
    '',
    visualContent,
    '',
    "Mavzu tushunarli bo'lsa, «✅ Tushundim» tugmasini bosing.",
  ].join('\n');

  await ctx.reply(caption, {
    reply_markup: {
      inline_keyboard: [
        [{ text: '✅ Tushundim', callback_data: `study_understood_${materialId}` }],
      ],
    },
  });
}

async function buildImageConcept(title: string, promptText: string): Promise<string> {
  return `🎨 Rasm g'oyasi (${title}): ${promptText}`;
}

async function buildDiagramText(title: string, promptText: string): Promise<string> {
  return [
    `📊 Diagramma — ${title}:`,
    `[Asosiy tushuncha: ${title}]`,
    '   ├── Kirish / Shartlar',
    '   ├── Asosiy jarayon / Formula',
    `   └── Yakuniy natija (${promptText.slice(0, 80)})`,
  ].join('\n');
}

async function buildFlowchartText(title: string, promptText: string): Promise<string> {
  return [
    `🔀 Blok-sxema — ${title}:`,
    '1. Boshlash -> Mavzu shartini aniqlash',
    '2. Qaror -> Qoida yoki formula qo‘llanadimi?',
    '   ├── Ha -> Hisoblash / Tahlil qilish',
    `   └── Yo'q -> Qo'shimcha shartni tekshirish (${promptText.slice(0, 60)})`,
    '3. Natijani tekshirish -> Yakun',
  ].join('\n');
}

export async function handleVisualCallback(ctx: Context, materialId: string, format: string) {
  const normalizedFormat =
    format === 'image' || format === 'diagram' || format === 'flowchart' || format === 'all'
      ? format
      : 'all';
  await handleVisualSelector(ctx, materialId, normalizedFormat);
}
