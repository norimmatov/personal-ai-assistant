import axios from 'axios';

export interface LlmRequest {
  systemPrompt: string;
  userPrompt: string;
  isJson?: boolean;
}

export interface LlmAudioRequest extends LlmRequest {
  audioBuffer: Buffer;
  audioMimeType: string;
}

export class FreeLlmRouter {
  private static readonly GOOGLE_API_KEY = process.env.GEMINI_API_KEY;
  private static readonly GROQ_API_KEY = process.env.GROQ_API_KEY;
  private static readonly OPENROUTER_API_KEY = process.env.OPENROUTER_API_KEY;

  /**
   * Primary: Gemini 1.5 Flash
   */
  private static async callGemini(request: LlmRequest | LlmAudioRequest): Promise<string> {
    if (!this.GOOGLE_API_KEY) throw new Error('GEMINI_API_KEY is not set');

    const model = 'gemini-1.5-flash';
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${this.GOOGLE_API_KEY}`;

    const contents: any[] = [];

    // Add audio if present
    if ('audioBuffer' in request) {
      contents.push({
        role: 'user',
        parts: [
          {
            inlineData: {
              mimeType: request.audioMimeType,
              data: request.audioBuffer.toString('base64'),
            },
          },
          { text: `${request.systemPrompt}\n\n${request.userPrompt}` },
        ],
      });
    } else {
      contents.push({
        role: 'user',
        parts: [{ text: `${request.systemPrompt}\n\n${request.userPrompt}` }],
      });
    }

    const response = await axios.post(url, {
      contents,
      generationConfig: {
        responseMimeType: request.isJson ? 'application/json' : 'text/plain',
      },
    });

    const text = response.data?.candidates?.[0]?.content?.parts?.[0]?.text;
    if (!text) throw new Error('Empty response from Gemini');
    return text;
  }

  /**
   * Fallback #1: Groq (Llama 3.3 70B)
   * Note: Groq doesn't support direct audio buffer in chat completion easily without Whisper.
   * For simplicity, this fallback will only handle text if it's a fallback from audio failure.
   */
  private static async callGroq(request: LlmRequest): Promise<string> {
    if (!this.GROQ_API_KEY) throw new Error('GROQ_API_KEY is not set');

    const url = 'https://api.groq.com/openai/v1/chat/completions';
    const model = 'llama-3.3-70b-versatile';

    const response = await axios.post(
      url,
      {
        model,
        messages: [
          { role: 'system', content: request.systemPrompt },
          { role: 'user', content: request.userPrompt },
        ],
        response_format: request.isJson ? { type: 'json_object' } : undefined,
      },
      {
        headers: {
          Authorization: `Bearer ${this.GROQ_API_KEY}`,
          'Content-Type': 'application/json',
        },
      }
    );

    const text = response.data?.choices?.[0]?.message?.content;
    if (!text) throw new Error('Empty response from Groq');
    return text;
  }

  /**
   * Fallback #2: OpenRouter (Gemini Flash 1.5 Free)
   */
  private static async callOpenRouter(request: LlmRequest): Promise<string> {
    if (!this.OPENROUTER_API_KEY) throw new Error('OPENROUTER_API_KEY is not set');

    const url = 'https://openrouter.ai/api/v1/chat/completions';
    const model = 'google/gemini-flash-1.5:free';

    const response = await axios.post(
      url,
      {
        model,
        messages: [
          { role: 'system', content: request.systemPrompt },
          { role: 'user', content: request.userPrompt },
        ],
        response_format: request.isJson ? { type: 'json_object' } : undefined,
      },
      {
        headers: {
          Authorization: `Bearer ${this.OPENROUTER_API_KEY}`,
          'Content-Type': 'application/json',
        },
      }
    );

    const text = response.data?.choices?.[0]?.message?.content;
    if (!text) throw new Error('Empty response from OpenRouter');
    return text;
  }

  public static async generate(request: LlmRequest | LlmAudioRequest): Promise<string> {
    try {
      console.log('LLM Router: Trying Gemini...');
      return await this.callGemini(request);
    } catch (error: any) {
      console.error('Gemini failed:', error.message);

      // If it was an audio request, we might need to transcribe it first or just fail
      // if subsequent providers don't support audio.
      // For this requirement, we'll assume text fallback is acceptable if audio fails
      // (or transcription was part of Gemini call).

      try {
        console.log('LLM Router: Falling back to Groq...');
        return await this.callGroq(request);
      } catch (groqError: any) {
        console.error('Groq failed:', groqError.message);

        try {
          console.log('LLM Router: Falling back to OpenRouter...');
          return await this.callOpenRouter(request);
        } catch (orError: any) {
          console.error('OpenRouter failed:', orError.message);
          throw new Error('All LLM providers failed.');
        }
      }
    }
  }
}
