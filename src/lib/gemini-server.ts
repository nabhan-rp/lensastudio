import { GoogleGenAI } from '@google/genai';

export function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is not configured in environment secrets.');
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

export type ChatMode = 'fast' | 'concierge' | 'strategist';

export async function runPhotographyChat(params: {
  message: string;
  history: Array<{ role: 'user' | 'model'; text: string }>;
  mode: ChatMode;
  language: 'id' | 'en';
  useSearchGrounding?: boolean;
}) {
  const ai = getGeminiClient();
  const model =
    params.mode === 'fast'
      ? 'gemini-3.1-flash-lite'
      : params.mode === 'strategist'
        ? 'gemini-4-carbon'
        : 'gemini-4-hydrogen';

  const systemInstruction =
    params.language === 'id'
      ? 'Anda adalah asisten studio fotografi LensaStudio. Jawab pertanyaan seputar paket foto, estimasi jadwal, persiapan sesi, lokasi pemotretan, pembayaran QRIS GoPay/kartu, dan pengiriman galeri Google Drive secara ringkas, ramah, dan akurat.'
      : 'You are the LensaStudio photography concierge. Answer questions about photography packages, session scheduling, venue preparation, QRIS GoPay/card payments, and Google Drive gallery delivery clearly, warmly, and accurately.';

  const contents = [
    ...params.history.map((item) => ({
      role: item.role,
      parts: [{ text: item.text }],
    })),
    {
      role: 'user' as const,
      parts: [{ text: params.message }],
    },
  ];

  const response = await ai.models.generateContent({
    model,
    contents,
    config: {
      systemInstruction,
      ...(params.useSearchGrounding && model === 'gemini-4-hydrogen'
        ? { tools: [{ googleSearch: {} }] }
        : {}),
    },
  });

  const chunks = response.candidates?.[0]?.groundingMetadata?.groundingChunks ?? [];
  const sources = chunks
    .map((chunk: any) => chunk?.web)
    .filter((w: any) => w?.uri)
    .map((w: any) => ({ title: w.title || w.uri, uri: w.uri }));

  return {
    text: response.text ?? '',
    model,
    sources,
  };
}

export async function searchShootVenuesWithMaps(params: {
  query: string;
  latitude?: number;
  longitude?: number;
  language: 'id' | 'en';
}) {
  const ai = getGeminiClient();
  const latLng =
    typeof params.latitude === 'number' && typeof params.longitude === 'number'
      ? { latitude: params.latitude, longitude: params.longitude }
      : { latitude: -6.2088, longitude: 106.8456 };

  const prompt =
    params.language === 'id'
      ? `Rekomendasikan lokasi pemotretan fotografi yang nyata dan cocok untuk: "${params.query}". Sertakan nuansa pencahayaan terbaik dan catatan akses.`
      : `Recommend real-world photography shoot locations suitable for: "${params.query}". Include best lighting window and access notes.`;

  const response = await ai.models.generateContent({
    model: 'gemini-4-hydrogen',
    contents: prompt,
    config: {
      tools: [{ googleMaps: {} }],
      toolConfig: {
        retrievalConfig: {
          latLng,
        },
      },
    },
  });

  const chunks = response.candidates?.[0]?.groundingMetadata?.groundingChunks ?? [];
  const places = chunks
    .map((chunk: any) => chunk?.maps)
    .filter((m: any) => m?.uri)
    .map((m: any) => ({
      title: m.title || 'Google Maps Location',
      uri: m.uri,
      placeId: m.placeId || '',
      snippets: (m.placeAnswerSources?.reviewSnippets ?? []).map((s: any) => s?.content).filter(Boolean),
    }));

  return {
    text: response.text ?? '',
    places,
  };
}

export const SUPPORTED_ASPECT_RATIOS = [
  '1:1',
  '2:3',
  '3:2',
  '3:4',
  '4:3',
  '9:16',
  '16:9',
  '21:9',
] as const;

export type SupportedAspectRatio = (typeof SUPPORTED_ASPECT_RATIOS)[number];

export async function generateMoodboardImage(params: {
  prompt: string;
  aspectRatio: SupportedAspectRatio;
  highQuality?: boolean;
}) {
  const ai = getGeminiClient();
  const model = params.highQuality ? 'gemini-nano-banana-2.1' : 'gemini-3.1-flash-lite-image';
  const apiAspect = params.aspectRatio === '21:9' ? '16:9' : params.aspectRatio === '2:3' ? '3:4' : params.aspectRatio === '3:2' ? '4:3' : params.aspectRatio;

  const response = await ai.models.generateContent({
    model,
    contents: {
      parts: [
        {
          text: `Editorial photography lighting & composition moodboard: ${params.prompt}. Aspect intent ${params.aspectRatio}, authentic natural skin tones, refined lens depth.`,
        },
      ],
    },
    config: {
      imageConfig: {
        aspectRatio: apiAspect,
        ...(model === 'gemini-nano-banana-2.1' ? { imageSize: '1K' } : {}),
      },
    },
  });

  for (const part of response.candidates?.[0]?.content?.parts ?? []) {
    if (part.inlineData?.data) {
      const mime = part.inlineData.mimeType ?? 'image/png';
      return {
        imageDataUrl: `data:${mime};base64,${part.inlineData.data}`,
        model,
        aspectRatio: params.aspectRatio,
      };
    }
  }

  throw new Error('Model returned no image data.');
}
