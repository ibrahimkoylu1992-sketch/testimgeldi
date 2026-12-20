import { GoogleGenAI } from '@google/genai';
import { jsonResponse } from '../lib/mailer.mjs';

export const handler = async (event) => {
  if (event.httpMethod !== 'POST') {
    return jsonResponse(405, { error: 'Yalnızca POST isteği desteklenmektedir.' });
  }

  try {
    const body = event.body ? JSON.parse(event.body) : {};
    const {
      imageBase64,
      questionCount = 20,
      optionCount,
      bookletOptions = ['A', 'B', 'C', 'D'],
      answerOptions,
      mode = 'student',
    } = body;

    if (!imageBase64 || typeof imageBase64 !== 'string') {
      return jsonResponse(400, { error: 'Resim verisi (imageBase64) gereklidir.' });
    }

    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
      return jsonResponse(503, {
        error: 'GEMINI_API_KEY tanımlı değil. Yerel optik okuma motoru kullanılacaktır.',
        useClientFallback: true,
      });
    }

    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });

    const qCount = Math.max(1, Math.min(200, parseInt(String(questionCount), 10) || 20));
    const effectiveOptions = Array.isArray(answerOptions) && answerOptions.length > 0
      ? answerOptions.map((o) => String(o).trim().toUpperCase()).filter(Boolean)
      : optionCount === 5
      ? ['A', 'B', 'C', 'D', 'E']
      : ['A', 'B', 'C', 'D'];
    const validOptionSet = new Set(effectiveOptions);

    const mimeMatch = imageBase64.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,/);
    const mimeType = mimeMatch ? mimeMatch[1] : 'image/jpeg';
    const base64Data = imageBase64.replace(/^data:image\/[a-zA-Z0-9.+-]+;base64,/, '');

    const prompt = mode === 'answer-key'
      ? `Bu görsel bir sınavın CEVAP ANAHTARI tablosu veya işaretlenmiş cevap formudur.
Toplam 1'den ${qCount}'e kadar olan soruların doğru şıklarını (${effectiveOptions.join(', ')}) satır satır dikkatle oku.
Kurallar:
- Her soru numarası için doğru işaretlenen tek şıkkı "selected" alanına yaz (${effectiveOptions.join('/')}) ve "isBlank": false, "isMultiple": false yap.
- Bir soru görünmüyorsa veya işaretli değilse "isBlank": true, "selected": "" yap.
- Tahmin yürütme; sadece görselde açıkça görünen cevapları döndür.`
      : `Bu görsel bir öğrenci optik cevap formudur (yayın/kitap optik bloğu, telefon çekimi veya A4 OMR formu olabilir).
Fotoğraf eğik veya açılı olabilir; satır hizalarını ve soru numaralarını tek tek takip ederek sadece gerçekten karalanmış/doldurulmuş/işaretlenmiş şıkları oku.

Gereken Bilgiler:
1. studentNumber: Formda kodlanmış veya yazılı Öğrenci No / Optik No varsa oku (yoksa "").
2. studentName: Formda yazılı Öğrenci Adı Soyadı varsa oku (yoksa "").
3. bookletType: Kitapçık türü (${bookletOptions.join('/')}) işaretlenmişse belirt, belli değilse "A".
4. answers: 1'den ${qCount}'e kadar her soru için:
   - Tek bir şık (${effectiveOptions.join(', ')}) kalemle doldurulmuşsa/karalanmışsa: "selected" = o harf, "isBlank" = false, "isMultiple" = false.
   - Hiçbir şık işaretlenmemişse (boş bırakılmışsa): "selected" = "", "isBlank" = true, "isMultiple" = false.
   - Aynı satırda birden fazla şık işaretlenmişse: "selected" = "", "isBlank" = false, "isMultiple" = true.
   - Çemberlerin içinde basılı duran şık harflerini işaretleme sanma; yalnızca içi doldurulmuş/karalanmış baloncuğu seç.
   - Her soru için "confidence" (0.0 - 1.0) ver.`;

    const schema = {
      type: 'object',
      properties: {
        studentNumber: { type: 'string' },
        studentName: { type: 'string' },
        bookletType: { type: 'string' },
        answers: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              questionNumber: { type: 'integer' },
              selected: { type: 'string' },
              isBlank: { type: 'boolean' },
              isMultiple: { type: 'boolean' },
              confidence: { type: 'number' },
            },
            required: ['questionNumber', 'selected', 'isBlank', 'isMultiple'],
          },
        },
        notes: { type: 'string' },
      },
      required: ['answers', 'bookletType'],
    };

    const interaction = await ai.interactions.create({
      model: 'gemini-helium',
      input: [
        {
          type: 'image',
          mime_type: mimeType,
          data: base64Data,
        },
        {
          type: 'text',
          text: prompt,
        },
      ],
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema,
      },
      generation_config: {
        thinking_level: 'medium',
      },
      store: false,
    });

    const rawText = interaction.output_text || '{}';
    const parsed = JSON.parse(rawText);

    const normalizedBooklet = bookletOptions.includes(String(parsed.bookletType || '').trim().toUpperCase())
      ? String(parsed.bookletType).trim().toUpperCase()
      : 'A';

    const rawAnswers = Array.isArray(parsed.answers) ? parsed.answers : [];
    const normalizedAnswers = rawAnswers
      .filter((a) => a && Number.isInteger(Number(a.questionNumber)))
      .map((a) => {
        const qNum = Number(a.questionNumber);
        const selRaw = String(a.selected || '').trim().toUpperCase();
        const isMulti = Boolean(a.isMultiple);
        const isBlank = Boolean(a.isBlank) || isMulti || !validOptionSet.has(selRaw);
        return {
          questionNumber: qNum,
          selected: isBlank ? null : selRaw,
          isBlank,
          isMultiple: isMulti,
          confidence: typeof a.confidence === 'number' ? a.confidence : isBlank ? 0.85 : 0.92,
        };
      });

    return jsonResponse(200, {
      success: true,
      data: {
        studentNumber: String(parsed.studentNumber || '').trim(),
        studentName: String(parsed.studentName || '').trim(),
        bookletType: normalizedBooklet,
        answers: normalizedAnswers,
        notes: typeof parsed.notes === 'string' ? parsed.notes : '',
      },
    });
  } catch (err) {
    console.error('[NETLIFY OMR ERROR]', err?.message || err);
    return jsonResponse(500, {
      error: 'Yapay zeka ile optik okuma sırasında bir hata oluştu.',
      useClientFallback: true,
    });
  }
};
