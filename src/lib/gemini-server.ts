import { GoogleGenAI } from '@google/genai';

export function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    const err = new Error('GEMINI_API_KEY is not configured in environment secrets.');
    (err as any).status = 503;
    throw err;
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

export async function runGemmaFaqChat(params: {
  question: string;
  history: Array<{ role: 'user' | 'model'; text: string }>;
  language: 'id' | 'en';
  studioContext?: string;
  detailed?: boolean;
}) {
  const ai = getGeminiClient();
  // Explicitly use Gemma 4 instruction-tuned models via Google GenAI API
  const model = params.detailed ? 'gemma-4-31b-it' : 'gemma-4-26b-a4b-it';

  const systemGuide =
    params.language === 'id'
      ? `Anda adalah asisten FAQ resmi LensaStudio berbasis model Gemma 4. Jawab pertanyaan pelanggan secara ringkas, sopan, terstruktur, dan akurat mengenai pemesanan studio foto, pembayaran QRIS GoPay/Midtrans/Xendit/Stripe, sinkronisasi Google Calendar, pengiriman galeri Google Drive CDN, domain kustom, dan tiket dukungan.\nKonteks platform terkini:\n${params.studioContext || 'LensaStudio SaaS & Studio Fotografi'}`
      : `You are the official LensaStudio FAQ Assistant powered by Gemma 4. Answer customer questions concisely, clearly, and accurately about studio photography bookings, QRIS GoPay/Midtrans/Xendit/Stripe payments, Google Calendar sync, Google Drive CDN delivery, custom domains, and support tickets.\nCurrent platform context:\n${params.studioContext || 'LensaStudio SaaS & Photography Studios'}`;

  const contents = [
    {
      role: 'user' as const,
      parts: [{ text: `[FAQ SYSTEM CONTEXT]\n${systemGuide}` }],
    },
    {
      role: 'model' as const,
      parts: [
        {
          text:
            params.language === 'id'
              ? 'Dipahami. Saya siap membantu menjawab pertanyaan FAQ pelanggan LensaStudio.'
              : 'Understood. Ready to answer LensaStudio customer FAQ questions accurately.',
        },
      ],
    },
    ...params.history.slice(-8).map((item) => ({
      role: item.role,
      parts: [{ text: item.text }],
    })),
    {
      role: 'user' as const,
      parts: [{ text: params.question }],
    },
  ];

  const response = await ai.models.generateContent({
    model,
    contents,
  });

  return {
    text: response.text ?? '',
    model,
    engine: 'Gemma 4',
  };
}

