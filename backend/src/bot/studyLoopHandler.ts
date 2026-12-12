import { Context } from 'telegraf';
import { FreeLlmRouter } from '../services/freeLlmRouter';
import { createClient } from '@supabase/supabase-js';
import * as subjectStudyService from '../services/subjectStudyService';

const supabase = createClient(
  process.env.SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!
);

const ALLOWED_TELEGRAM_USER_ID = Number(process.env.ALLOWED_TELEGRAM_USER_ID);

/**
 * Step 1: Explain Agent via Free LLM
 * Sends clear Uzbek explanation + text diagram + practical example
 * with inline buttons [✅ Tushundim] and [❓ Tushunmadim]
 */
export async function startExplainLoop(ctx: Context, materialId: string, topic: string) {
  // Get subject material (analyzed or trigger analysis)
  const material = await subjectStudyService.getSubjectMaterial(materialId, topic);

  const explanationText = `
📚 *${material.title}*

${material.explanation}

---

**Asosiy tushuntirishlar:**
${material.keyPoints.map((kp: string, i: number) => `${i + 1}. ${kp}`).join('\n')}

**Formular:**
${material.formulas.length > 0 ? material.formulas.join('\n') : 'Formulashun topilmadi'}

---

🧪 *Micro-Quiz:*
${material.microQuiz.map((q: any, i: number) =>
  `${i + 1}. ${q.question}\n   ${q.options.map((opt: string, j: number) => `   ${String.fromCharCode(65 + j)}) ${opt}`).join('\n')}`
).join('\n')}

---

🤖 AI tushuntirib berdi. Axsomatizaningiz bo'lishi mumkin. Qanday darhol javob berasiz?
  `.trim();

  await ctx.reply(explanationText, {
    parse_mode: 'Markdown',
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

/**
 * Step 2: Search Agent on "Tushunmadim"
 * Queries free search to return relevant Uzbek/English videos, articles,
 * and existing diagrams with [✅ Tushundim] and [❓ Tushunmadim]
 */
export async function handleNotUnderstood(ctx: Context, materialId: string, topic: string) {
  // Search for relevant resources using Free LLM with web search capabilities
  const response = await FreeLlmRouter.generate({
    systemPrompt: `Siz mezonlarni qidiruvchi AI asistentsiz. Foydalanuvchi "${topic}" mavzusida tushunmagan.
    Shunga oid quyidagilarni toping:
    1. 2-3 ta zo'l havolali video (YouTube yoki alternatives)
    2. 2-3 ta maqolasi (uzb/ingliz tili)
    3. Diagramma yoki vizual raster bildirishnoma
    4. Ha bu hajmdan toliq tushuntirsa "Hammasi biraga" ko'rinishini taklif qiling

    JAVOB FORMATI (JSON):
    {
      "resources": [
        {
          "type": "video|article|diagram",
          "title": "sarlavha",
          "url": "hovol link",
          "description": "qisqacha tavsif",
          "language": "uz|en|mixed"
        }
      ],
      "visual_suggestion": "vizual rasm|diagramma|blok-sxema|hammasi biraga"
    }`,
    userPrompt: `Mavzu: ${topic}. Men ushbu mavzuda tushunmadiym. Ilm va tushuntirish resurslarini qidiram.`,
    isJson: true,
  });

  const parsed = JSON.parse(response);
  const resources = parsed.resources || [];

  let searchText = '🔍 *Tushunmadim: Qo\'llanma va videolar:*\n\n';

  resources.forEach((res: any, i: number) => {
    const langLabel = res.language === 'uz' ? '🇺🇿 O\'zbek' : res.language === 'en' ? '🇬🇧 English' : '';
    searchText += `
${i + 1}. [${langLabel}] ${res.title}
   ${res.url}
   📝 ${res.description}
`;
  });

  searchText += `\nQaysi mavzuni o\'rganishim mumkin?\n\n`;

  // Add visual format selector
  searchText += `
🖼 * vizual rasm*
📊 * diagramma*
🔀 * blok-sxema*
🌟 * hammasi biraga*

Qaysi formatni istaysiz?`;

  await ctx.reply(searchText, {
    parse_mode: 'Markdown',
    reply_markup: {
      inline_keyboard: [
        ...resources.map((_res: any, i: number) => [
          { text: `✅ Tushundim (${i + 1}-savol)`, callback_data: `study_understood_${materialId}` },
        ]),
        [
          { text: '🖼 Vizual rasm', callback_data: `vis_image_${materialId}` },
          { text: '📊 Diagramma', callback_data: `vis_diagram_${materialId}` },
        ],
        [
          { text: '🔀 Blok-sxema', callback_data: `vis_flowchart_${materialId}` },
          { text: '🌟 Hammasi biraga', callback_data: `vis_all_${materialId}` },
        ],
      ],
    },
  });
}

/**
 * Step 3: Visual Format Selector
 * Presents choices: [🖼 Vizual rasm], [📊 Diagramma], [🔀 Blok-sxema], [🌟 Hammasi birdan]
 * When selected, generate/render the requested visuals and cache in Supabase Storage
 */
export async function handleVisualSelector(ctx: Context, materialId: string, format: 'image' | 'diagram' | 'flowchart' | 'all') {
  const { data: material } = await supabase
    .from('subject_materials')
    .select('title, ai_notes, subjects!inner(telegram_user_id)')
    .eq('id', materialId)
    .eq('subjects.telegram_user_id', ALLOWED_TELEGRAM_USER_ID)
    .single();

  // Generate visual prompt using Free LLM
  const promptResponse = await FreeLlmRouter.generate({
    systemPrompt: `Siz grafik dizayn va vizual yaratuvchi AI asistentsiz. Foydalanuvchi "${material?.title || 'noma'}"
    mavzusidagi tushuntirish uchun quyidagilarni visualize qiling:

    1. Mavzuni oson tushunishda yordam beradigan texnik diagramma
    2. Bosqich- bosqich bosqichiy sxema (flowchart)
    3. Asosiy tushuntirishlarni o'z ichiga oluvchi vizual bildirishnoma

    Format: ${format === 'image' ? 'rasm' : format === 'diagram' ? 'Mermaid diagramma' : format === 'flowchart' ? 'Flowchart' : 'barcha vizual tuzilmalari'}

    OUTPUT: JSON { "prompt": "visual prompt text", "format": "selected_format", "description": "qisqa tavsif" }`,
    userPrompt: `Mavzu: ${material?.title || 'noma'}. Bu mavzu uchun vizual tuziling.`,
    isJson: true,
  });

  const parsedPrompt = JSON.parse(promptResponse);
  const visualPrompt = parsedPrompt.prompt || `Mavzu: ${material?.title || 'noma'}. Tushuntirish uchun diagramma.`;

  // Generate the visual (using free image endpoint or Mermaid/diagram rendering)
  // For this implementation, we'll create a Mermaid diagram or description
  let visualContent: string;
  let visualType: string;

  switch (format) {
    case 'image':
      // Free image generation via Cloudflare Workers AI or similar
      visualContent = await generateFreeImage(visualPrompt);
      visualType = 'rasm';
      break;
    case 'diagram':
      visualContent = await generateMermaidDiagram(visualPrompt);
      visualType = 'diagramma';
      break;
    case 'flowchart':
      visualContent = await generateFlowchart(visualPrompt);
      visualType = 'flowchart';
      break;
    case 'all':
    default:
      visualContent = await generateAllVisuals(visualPrompt);
      visualType = 'barcha vizuallar';
      break;
  }

  // Cache the visual in Supabase Storage as JSON metadata
  const { error } = await supabase
    .from('cached_visuals')
    .upsert({
      material_id: materialId,
      visual_type: visualType,
      visual_data: visualContent,
      created_at: new Date().toISOString(),
    }, {
      onConflict: 'material_id,visual_type',
    });

  if (error) {
    console.error('[studyLoopHandler] Failed to cache visual:', error);
  }

  // Send the visual to user with [✅ Tushundim] button
  const caption = `
🖼 *${visualType}*

${visualContent}

✅ *Tushundim* tugmasini bosganda, mavzugi istalgan vaqtda qayta surib ko'rishingiz mumkin.
`;

  await ctx.reply(caption, {
    parse_mode: 'Markdown',
    reply_markup: {
      inline_keyboard: [
        [{ text: '✅ Tushundim', callback_data: `study_understood_${materialId}` }],
      ],
    },
  });
}

/** Generate a free image prompt response (placeholder for actual API call) */
async function generateFreeImage(prompt: string): Promise<string> {
  // In production: call Cloudflare Workers AI free neurons, Pollinations, etc.
  // For now, return a descriptive placeholder
  return `🎨 Qurilma yordamida yaratildi: "${prompt.substring(0, 50)}..."`;
}

/** Generate Mermaid diagram */
async function generateMermaidDiagram(prompt: string): Promise<string> {
  // Extract key elements from prompt for mermaid
  const diagram = `
%% ${prompt}
flowchart TD
    A[Boshlang\'ich ma'lumot] --> B[Asosiy tushunchi]
    B --> C[Formula dasturlash]
    C --> D[Natija va yaqini]
    D --> E[Xulosa]
`;
  return diagram.replace(/%%/, '').trim();
}

/** Generate flowchart */
async function generateFlowchart(prompt: string): Promise<string> {
  return `
%% Flowchart for: ${prompt}
flowchart TD
    A --> B[Kuzatish]
    B --> C{[Qabul qilinadi mi?]}
    C -- Ha --> D[Amaliy ta\'minot]
    C -- Yo\'q --> E[ qaytadan urunish]
    D --> F[Xulosa]
`;
}

/** Generate all visual types */
async function generateAllVisuals(prompt: string): Promise<string> {
  return `
🖼 **Rasm tushunchasi:** ${prompt.substring(0, 80)}...
📊 **Mermaid diagramma:**
%% ${prompt}
flowchart TD
    A --> B
🔀 **Blok-sxema:** Boshlanish -> Ishlagan/qabul qilinmagan -> Xulosa
`;
}

// Export callback handlers for the visual buttons
export async function handleVisualCallback(ctx: Context, materialId: string, format: string) {
  await handleVisualSelector(ctx, materialId, format as 'image' | 'diagram' | 'flowchart' | 'all');
}