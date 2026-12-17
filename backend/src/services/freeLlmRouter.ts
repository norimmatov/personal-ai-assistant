import axios from 'axios';

export interface LlmRequest {
  systemPrompt: string;
  userPrompt: string;
  isJson?: boolean;
  temperature?: number;
}

export interface LlmAudioRequest extends LlmRequest {
  audioBuffer: Buffer;
  audioMimeType: string;
}

export class FreeLlmRouter {
  /**
   * Xatolik logini tozalash (API kalitlari chiqib ketmasligi uchun)
   */
  private static formatError(error: any): string {
    const status = error?.response?.status;
    const data = error?.response?.data;
    if (status) {
      return `HTTP ${status} - ${typeof data === 'string' ? data : JSON.stringify(data?.error ?? data)}`;
    }
    return error?.message || 'Unknown error';
  }

  /**
   * Primary: Gemini Flash
   */
  private static async callGemini(request: LlmRequest | LlmAudioRequest): Promise<string> {
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) throw new Error('GEMINI_API_KEY is not set');

    const model = process.env.GEMINI_MODEL || 'gemini-1.5-flash';
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;

    const parts: any[] = [];
    if ('audioBuffer' in request) {
      parts.push({
        inlineData: {
          mimeType: request.audioMimeType,
          data: request.audioBuffer.toString('base64'),
        },
      });
    }
    parts.push({ text: request.userPrompt });

    const response = await axios.post(
      url,
      {
        systemInstruction: {
          parts: [{ text: request.systemPrompt }],
        },
        contents: [
          {
            role: 'user',
            parts,
          },
        ],
        generationConfig: {
          responseMimeType: request.isJson ? 'application/json' : 'text/plain',
          temperature: request.temperature ?? (request.isJson ? 0.1 : 0.7),
        },
      },
      {
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey,
        },
        timeout: 30000,
      }
    );

    const text = response.data?.candidates?.[0]?.content?.parts?.[0]?.text;
    if (!text) throw new Error('Empty response from Gemini');
    return text.trim();
  }

  /**
   * Fallback #1: Groq (Llama 3.3 70B)
   */
  private static async callGroq(request: LlmRequest): Promise<string> {
    const apiKey = process.env.GROQ_API_KEY;
    if (!apiKey) throw new Error('GROQ_API_KEY is not set');

    const url = 'https://api.groq.com/openai/v1/chat/completions';
    const model = process.env.GROQ_MODEL || 'llama-3.3-70b-versatile';

    const payload: Record<string, any> = {
      model,
      messages: [
        { role: 'system', content: request.systemPrompt },
        { role: 'user', content: request.userPrompt },
      ],
      temperature: request.temperature ?? (request.isJson ? 0.1 : 0.7),
    };

    if (request.isJson) {
      payload.response_format = { type: 'json_object' };
    }

    const response = await axios.post(url, payload, {
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      timeout: 30000,
    });

    const text = response.data?.choices?.[0]?.message?.content;
    if (!text) throw new Error('Empty response from Groq');
    return text.trim();
  }

  /**
   * Fallback #2: OpenRouter
   */
  private static async callOpenRouter(request: LlmRequest): Promise<string> {
    const apiKey = process.env.OPENROUTER_API_KEY;
    if (!apiKey) throw new Error('OPENROUTER_API_KEY is not set');

    const url = 'https://openrouter.ai/api/v1/chat/completions';
    const model = process.env.OPENROUTER_MODEL || 'google/gemini-flash-1.5:free';

    const payload: Record<string, any> = {
      model,
      messages: [
        { role: 'system', content: request.systemPrompt },
        { role: 'user', content: request.userPrompt },
      ],
      temperature: request.temperature ?? (request.isJson ? 0.1 : 0.7),
    };

    const response = await axios.post(url, payload, {
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
        'HTTP-Referer': process.env.FRONTEND_URL || 'https://uzbek-ai-navigator.local',
        'X-Title': 'Uzbek AI Daily Navigator',
      },
      timeout: 30000,
    });

    const text = response.data?.choices?.[0]?.message?.content;
    if (!text) throw new Error('Empty response from OpenRouter');
    return text.trim();
  }

  public static async generate(request: LlmRequest | LlmAudioRequest): Promise<string> {
    const errors: string[] = [];

    try {
      console.log('[LLM Router] Trying Gemini...');
      return await this.callGemini(request);
    } catch (error) {
      const msg = this.formatError(error);
      errors.push(`Gemini: ${msg}`);
      console.error('[LLM Router] Gemini failed:', msg);

      if ('audioBuffer' in request) {
        throw new Error(`Audio analysis failed (${msg}); text-only fallbacks cannot process raw audio.`);
      }
    }

    try {
      console.log('[LLM Router] Falling back to Groq...');
      return await this.callGroq(request);
    } catch (error) {
      const msg = this.formatError(error);
      errors.push(`Groq: ${msg}`);
      console.error('[LLM Router] Groq failed:', msg);
    }

    try {
      console.log('[LLM Router] Falling back to OpenRouter...');
      return await this.callOpenRouter(request);
    } catch (error) {
      const msg = this.formatError(error);
      errors.push(`OpenRouter: ${msg}`);
      console.error('[LLM Router] OpenRouter failed:', msg);
    }

    throw new Error(`All LLM providers failed. Details: ${errors.join(' | ')}`);
  }
}
