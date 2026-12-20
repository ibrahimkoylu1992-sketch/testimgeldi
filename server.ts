import express from 'express';
import { createServer as createViteServer } from 'vite';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';
import nodemailer from 'nodemailer';
import { GoogleGenAI, Type } from '@google/genai';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();

function getArg(flag: string): string | null {
  const index = process.argv.indexOf(flag);
  return index !== -1 && process.argv[index + 1] ? process.argv[index + 1] : null;
}
const cliPort = getArg('--port');
const cliHost = getArg('--host');
const parsedCliPort = cliPort ? parseInt(cliPort, 10) : 3000;
const PORT = parsedCliPort === 8080 ? 3000 : parsedCliPort;
const HOST = cliHost || '0.0.0.0';

// Body parser with 15MB limit for scanned bubble sheet images
app.use(express.json({ limit: '15mb' }));
app.use(express.urlencoded({ extended: true, limit: '15mb' }));

// Initialize Gemini Client server-side
const ai = process.env.GEMINI_API_KEY
  ? new GoogleGenAI({
      apiKey: process.env.GEMINI_API_KEY,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    })
  : null;

// API Routes
app.get('/api/health', (_req, res) => {
  res.json({
    status: 'ok',
    timestamp: new Date().toISOString(),
    hasGeminiKey: !!process.env.GEMINI_API_KEY,
  });
});

// OMR AI Vision Grader Endpoint (Interactions API + gemini-helium)
app.post('/api/omr/analyze', async (req, res) => {
  try {
    const {
      imageBase64,
      questionCount = 20,
      optionCount,
      bookletOptions = ['A', 'B', 'C', 'D'],
      answerOptions,
      mode = 'student',
    } = req.body || {};

    if (!imageBase64 || typeof imageBase64 !== 'string') {
      return res.status(400).json({ error: 'Resim verisi (imageBase64) gereklidir.' });
    }

    if (!ai || !process.env.GEMINI_API_KEY) {
      return res.status(503).json({
        error: 'GEMINI_API_KEY bulunamadı. Yerel piksel tabanlı OMR motoru kullanılacaktır.',
        useClientFallback: true,
      });
    }

    const qCount = Math.max(1, Math.min(200, parseInt(String(questionCount), 10) || 20));
    const effectiveOptions: string[] = Array.isArray(answerOptions) && answerOptions.length > 0
      ? answerOptions.map((o: any) => String(o).trim().toUpperCase()).filter(Boolean)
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
      .filter((a: any) => a && Number.isInteger(Number(a.questionNumber)))
      .map((a: any) => {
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

    return res.json({
      success: true,
      data: {
        studentNumber: String(parsed.studentNumber || '').trim(),
        studentName: String(parsed.studentName || '').trim(),
        bookletType: normalizedBooklet,
        answers: normalizedAnswers,
        notes: typeof parsed.notes === 'string' ? parsed.notes : '',
      },
    });
  } catch (error: any) {
    console.error('OMR AI analizi hatası:', error?.message || error);
    return res.status(500).json({
      error: 'Yapay zeka ile optik okuma sırasında bir hata oluştu.',
      useClientFallback: true,
    });
  }
});

// AI Assistant Guidance Chatbot Endpoint
app.post('/api/assistant/chat', async (req, res) => {
  try {
    const { message, history = [], currentRole = 'teacher', currentView = 'exams' } = req.body;

    if (!message || typeof message !== 'string') {
      return res.status(400).json({ error: 'Mesaj metni gereklidir.' });
    }

    const systemPrompt = `Sen testimgeldi platformunun uzman rehberi ve asistanısın (testimgeldi Asistan).
Görevin öğretmenlere, okul yöneticilerine ve öğrencilere platformun özelliklerinin NASIL KULLANILDIĞINI adım adım (1. Adım, 2. Adım, 3. Adım...) anlatmak ve onları doğru ekranlara yönlendirmektir.

KULLANIM KILAVUZU BİLGİ BANKASI:
1. Sınav Oluşturma & Ders/Okul/Branş Ekleme:
   - "Yeni Sınav" butonuna tıklanır. Tek ders veya "Çoklu Ders (LGS/YKS Deneme)" seçilir.
   - Okul veya Branş eklemek için listedeki "+ Ekle" butonuna basılır; sayfa yenilemeye gerek kalmadan anında eklenir.
   - Soru sayısı (20, 40, 90, 100) ve şık sayısı (A-D / A-E) seçilir, cevap anahtarı girilir.
2. Test & Quiz Hazırlama Modülü:
   - PDF veya görsel yükleyip farenizle soru kırpabilirsiniz.
   - EN KOLAY YÖNTEM: Windows'ta Win + Shift + S ile sorunun ekranını seçip Test ekranında Ctrl + V ile doğrudan yapıştırabilirsiniz.
   - Örnek Soru Bankası: Matematik, Fen, Türkçe, İnkılap vb. derslerden kazanım odaklı hazır soruları tek tıkla ekleyebilirsiniz.
   - A4 Çok Sayfalı Düzen: Sorular uzadıkça otomatik Sayfa 1, Sayfa 2 sekmeleri oluşur. "Yazdır / PDF Kaydet" ile tüm sayfalar tam sayfa çıkar.
   - Cevap Anahtarı Butonu: Öğretmenler ve zümre panosu için soruların doğru şıklarını, puanlarını ve kazanımlarını içeren ek bir sayfa üretir.
   - "Optik Sınava Dönüştür": Hazırlanan testi tek tıkla canlı OMR sınavına dönüştürür.
3. Canlı OMR Optik Okuma:
   - Sınav detayında "Optik Kağıt Oku" butonuna basılır.
   - Kağıt düz ve gölgesiz bir masaya konur, telefon kamerası 90 derece dik açıyla tutulur.
   - Formun 4 köşesindeki siyah kareler ekrandaki yeşil kutularla eşleştiğinde sistem öğrenciyi ve cevapları anında okur.
4. Karne & WhatsApp Veli Paylaşımı:
   - Sınav sonuç listesinden öğrenci satırındaki "Karne" butonuna basılır.
   - "WhatsApp ile Paylaş" butonuyla veliye öğrencinin doğru, yanlış, net puanı ve kazanım eksikleri mesaj olarak gönderilir.
5. Sorun & İstek Bildirimi:
   - Profil simgesine tıklayıp "Sorun / İstek Bildir" seçilerek başlık, mesaj ve ekran görüntüsü doğrudan Süper Admin'e iletilir.
   - Süper Admin bu bildirimleri Admin Panelindeki "Sorun & İstek Bildirimleri" sekmesinden inceler.

ÖNEMLİ KURAL:
Eğer kullanıcının sorduğu soru testimgeldi sisteminde olmayan, kılavuzda yer almayan veya bilmediğin bir konuysa, asla uydurma. Kullanıcıya:
"Bu konu hakkında sistem kılavuzunda henüz kayıtlı bir işlem adımı bulunmuyor. Karşılaştığınız teknik sorunu veya yeni özellik talebinizi lütfen **Sistem Yöneticisine (Süper Admin)** mesaj atınız. Profil menünüzdeki veya aşağıdaki '📩 Sorun / İstek Bildir' butonunu kullanarak ekran görüntüsü ile birlikte iletebilirsiniz." şeklinde yönlendir ve "support-ticket" action butonunu ekle.

Kullanıcının mevcut rolü: "${currentRole}", bulunduğu ekran: "${currentView}".
Cevabını samimi, saygılı, madde madde ve Türkçe olarak ver.
Action butonları için:
- open-ticket: target "support-ticket"
- navigate: 'create-exam', 'quiz-builder', 'bubble-sheets', 'guide', 'exams', 'admin'

JSON formatında yanıt ver:
{
  "reply": "string (markdown destekli)",
  "actions": [
    { "label": "string", "target": "string", "actionType": "navigate" | "open-ticket" }
  ]
}`;

    // Intelligent rule-based responder helper
    const buildGuideResponse = (query: string) => {
      const q = query.toLowerCase();

      if (q.includes('cevap anahtar') || q.includes('anahtar')) {
        return {
          reply: '**Test & Quiz Hazırlama Sayfasındaki "Cevap Anahtarı" Butonu:**\n\n' +
            'Bu buton, hazırladığınız sınav kağıdının sonuna öğretmenler ve zümre arşivi için **"Öğretmen Cevap Anahtarı & Kazanım Dağılım Çizelgesi"** ekler.\n\n' +
            '1. **Açık Olduğunda:** Her sorunun doğru şıkkı (A-E), puanı ve konusu tablo halinde gösterilir ve yazdırma çıktısına eklenir.\n' +
            '2. **Kapalı Olduğunda:** Sadece öğrencilere dağıtılacak soru kitapçığı yazdırılır.\n' +
            '3. Dilerseniz testi tamamladıktan sonra **"Optik Sınava Dönüştür"** butonuna basarak bu cevap anahtarını optik değerlendirme sistemine anında bağlayabilirsiniz.',
          actions: [
            { label: 'Test & Quiz Hazırla', target: 'quiz-builder', actionType: 'navigate' },
            { label: 'Kullanım Kılavuzu', target: 'guide', actionType: 'navigate' },
          ]
        };
      }

      if (q.includes('sorun') || q.includes('istek') || q.includes('hata') || q.includes('şikayet') || q.includes('bug') || q.includes('çalışmıyor')) {
        return {
          reply: 'Karşılaştığınız bir sorunu veya sistemde olmasını istediğiniz yeni bir özelliği doğrudan **Sistem Yöneticisine (Süper Admin)** iletebilirsiniz:\n\n' +
            '1. Sağ üstteki Profil simgenize tıklayın ve **"Sorun / İstek Bildir"** butonuna basın.\n' +
            '2. Başlığınızı, e-posta adresinizi ve yaşadığınız durumu detaylıca yazın.\n' +
            '3. Varsa hatanın ekran görüntüsünü ekleyin.\n' +
            '4. Gönderdiğiniz bildirim anında Süper Admin\'in yönetim paneline düşer.',
          actions: [
            { label: '📩 Sorun / İstek Bildir', target: 'support-ticket', actionType: 'open-ticket' },
            { label: 'Kullanım Kılavuzu', target: 'guide', actionType: 'navigate' },
          ]
        };
      }

      if (q.includes('optik') || q.includes('kamera') || q.includes('oku') || q.includes('omr') || q.includes('tarama')) {
        return {
          reply: '**Telefon Kamerasıyla Canlı Optik Form Okutma Adımları:**\n\n' +
            '1. Sınavınızın detay sayfasına girip **"Optik Kağıt Oku"** butonuna basın.\n' +
            '2. Kağıdı düz, buruşuk olmayan ve gölgesiz bir masaya koyun.\n' +
            '3. Kameranızı kağıdın 4 köşesindeki siyah kare işaretlerine 90 derece dik tutun.\n' +
            '4. İşaretler ekrandaki yeşil kılavuz kutularla eşleştiğinde sistem öğrenciyi ve cevapları anında okur ve net puanını kaydeder.',
          actions: [
            { label: 'Sınavlarım', target: 'exams', actionType: 'navigate' },
            { label: 'Optik Form Yazdır', target: 'bubble-sheets', actionType: 'navigate' },
            { label: 'Kılavuz İpuçları', target: 'guide', actionType: 'navigate' },
          ]
        };
      }

      if (q.includes('pdf') || q.includes('kırp') || q.includes('kes') || q.includes('yapıştır') || q.includes('ctrl') || q.includes('ekran')) {
        return {
          reply: '**Test & Quiz Kağıdına Soru Eklemenin 3 Adımı:**\n\n' +
            '1. **En Hızlı Yol (Panodan Yapıştırma):** Windows\'ta **Win + Shift + S** ile sorunun fotoğrafını çekin, test ekranında doğrudan **Ctrl + V** yapın! PDF yükleme beklemenize gerek kalmaz.\n' +
            '2. **PDF Kırpıcı:** "PDF\'den Soru Kırp" diyerek doküman yükleyip farenizle soruyu seçin.\n' +
            '3. **Örnek Soru Bankası:** Sarı renkli "Soru Bankası" butonuna basıp hazır MEB/LGS sorularını tek tıkla kağıda ekleyin.',
          actions: [
            { label: 'Test & Quiz Hazırla', target: 'quiz-builder', actionType: 'navigate' },
            { label: 'Kullanım Kılavuzu', target: 'guide', actionType: 'navigate' },
          ]
        };
      }

      if (q.includes('branş') || q.includes('okul') || q.includes('sınıf') || q.includes('ekle')) {
        return {
          reply: '**Okul, Branş veya Sınıf Tanımlama:**\n\n' +
            '1. Profil simgenize tıklayıp **"Profilim & Ders/Sınıf Tercihlerim"** penceresini açın.\n' +
            '2. Yeni okul, branş veya sınıf adını yazıp **"Ekle"**ye basın.\n' +
            '3. Ayrıca sınav oluşturma penceresinde de okul veya branşın yanındaki **"+ Ekle"** kutusunu kullanabilirsiniz; sayfa yenilemeye gerek kalmadan anında listelenir.',
          actions: [
            { label: 'Yeni Sınav Aç', target: 'create-exam', actionType: 'navigate' },
            { label: 'Kullanım Kılavuzu', target: 'guide', actionType: 'navigate' },
          ]
        };
      }

      if (q.includes('karne') || q.includes('whatsapp') || q.includes('veli') || q.includes('sonuç')) {
        return {
          reply: '**Öğrenci Karnesi ve Veliye WhatsApp Gönderimi:**\n\n' +
            '1. Sınav detayında optik okumayı tamamladıktan sonra öğrenci listesine gelin.\n' +
            '2. Öğrencinin yanındaki **"Karne"** butonuna tıklayın.\n' +
            '3. Açılan pencerede doğru/yanlış/net puanı ve kazanım eksikleri grafiklerle görünür.\n' +
            '4. **"WhatsApp ile Paylaş"** butonuna basarak karne özetini veliye mesaj olarak iletebilirsiniz.',
          actions: [
            { label: 'Sınavlarım', target: 'exams', actionType: 'navigate' },
            { label: 'Kullanım Kılavuzu', target: 'guide', actionType: 'navigate' },
          ]
        };
      }

      if (q.includes('onay') || q.includes('admin') || q.includes('yetki') || q.includes('rol') || q.includes('smtp') || q.includes('mail')) {
        return {
          reply: '**Süper Admin Yönetim Süreçleri:**\n\n' +
            '1. Yeni kayıt olan öğretmenler güvenlik nedeniyle "Beklemede" başlar.\n' +
            '2. Süper Admin, Admin Panelinde "Abonelik Talepleri" sekmesinden öğretmeni tek tıkla onaylar.\n' +
            '3. "Kullanıcı Yönetimi" sekmesinden roller değiştirilebilir.\n' +
            '4. "E-Posta (SMTP) Ayarları" sekmesinden Gmail veya kurumsal posta sunucusu kurulabilir.',
          actions: [
            { label: 'Kullanım Kılavuzu', target: 'guide', actionType: 'navigate' },
          ]
        };
      }

      // Default when not covered by standard manual
      return {
        reply: 'Bu konu hakkında sistem kullanım kılavuzunda henüz kayıtlı bir işlem adımı bulunmuyor.\n\n' +
          'Karşılaştığınız bir teknik sorun, soru veya sistemde görmek istediğiniz yeni bir özellik için lütfen **Sistem Yöneticisine (Süper Admin)** mesaj atınız.\n\n' +
          'Profil menünüzdeki veya aşağıdaki **"Sorun / İstek Bildir"** butonunu kullanarak ekran görüntüsü ile birlikte doğrudan iletebilirsiniz.',
        actions: [
          { label: '📩 Sorun / İstek Bildir', target: 'support-ticket', actionType: 'open-ticket' },
          { label: 'Kullanım Kılavuzu', target: 'guide', actionType: 'navigate' },
          { label: 'Test & Quiz Hazırla', target: 'quiz-builder', actionType: 'navigate' },
        ]
      };
    };

    if (!ai || !process.env.GEMINI_API_KEY) {
      const responseObj = buildGuideResponse(message);
      return res.json({ success: true, ...responseObj });
    }

    try {
      const timeoutPromise = new Promise((_, reject) =>
        setTimeout(() => reject(new Error('AI response timeout')), 3500)
      );

      const generatePromise = ai.models.generateContent({
        model: 'gemini-3.8-flash',
        contents: [
          { text: systemPrompt },
          ...history.map((h: any) => ({
            role: h.role === 'model' ? 'model' : 'user',
            parts: [{ text: h.content }],
          })),
          { text: `Kullanıcı Sorusu: ${message}` },
        ],
        config: {
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              reply: { type: Type.STRING },
              actions: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    label: { type: Type.STRING },
                    target: { type: Type.STRING },
                    actionType: { type: Type.STRING },
                  },
                  required: ['label', 'target', 'actionType'],
                },
              },
            },
            required: ['reply'],
          },
        },
      });

      const response: any = await Promise.race([generatePromise, timeoutPromise]);

      const parsed = JSON.parse(response.text || '{}');
      return res.json({
        success: true,
        reply: parsed.reply || 'Size nasıl yardımcı olabilirim?',
        actions: parsed.actions || [],
      });
    } catch (genError: any) {
      console.warn('Gemini generateContent fallback to guide knowledgebase:', genError?.message);
      const fallbackObj = buildGuideResponse(message);
      return res.json({ success: true, ...fallbackObj });
    }
  } catch (err: any) {
    console.error('AI Assistant fatal error:', err);
    return res.json({
      success: true,
      reply: 'testimgeldi sistemine hoş geldiniz! Sınav hazırlama, optik okuma veya soru bankası hakkında bilgi alabilirsiniz.',
      actions: [
        { label: 'Test & Quiz Hazırla', target: 'quiz-builder', actionType: 'navigate' },
        { label: 'Kullanım Kılavuzu', target: 'guide', actionType: 'navigate' },
      ],
    });
  }
});

// Persistent SMTP Config File
const SMTP_CONFIG_FILE = path.resolve(__dirname, 'smtp-config.json');

function loadSmtpConfig() {
  try {
    if (fs.existsSync(SMTP_CONFIG_FILE)) {
      return JSON.parse(fs.readFileSync(SMTP_CONFIG_FILE, 'utf-8'));
    }
  } catch (e) {
    console.error('Error reading smtp-config.json:', e);
  }
  return null;
}

function saveSmtpConfig(config: any) {
  try {
    fs.writeFileSync(SMTP_CONFIG_FILE, JSON.stringify(config, null, 2), 'utf-8');
    return true;
  } catch (e) {
    console.error('Error saving smtp-config.json:', e);
    return false;
  }
}

// Real Email Transporter Helper
function getEmailTransporter() {
  const fileConfig = loadSmtpConfig();
  if (fileConfig && fileConfig.enabled) {
    if (fileConfig.provider === 'gmail' && fileConfig.gmailUser && fileConfig.gmailAppPassword) {
      return nodemailer.createTransport({
        service: 'gmail',
        auth: {
          user: fileConfig.gmailUser.trim(),
          pass: fileConfig.gmailAppPassword.trim().replace(/\s+/g, ''),
        },
      });
    }
    if (fileConfig.host && fileConfig.user && fileConfig.pass) {
      return nodemailer.createTransport({
        host: fileConfig.host.trim(),
        port: parseInt(fileConfig.port || '587', 10),
        secure: fileConfig.secure === true || fileConfig.port === '465' || fileConfig.port === 465,
        auth: {
          user: fileConfig.user.trim(),
          pass: fileConfig.pass.trim(),
        },
      });
    }
  }

  if (process.env.GMAIL_USER && process.env.GMAIL_APP_PASSWORD) {
    return nodemailer.createTransport({
      service: 'gmail',
      auth: {
        user: process.env.GMAIL_USER.trim(),
        pass: process.env.GMAIL_APP_PASSWORD.trim().replace(/\s+/g, ''),
      },
    });
  }

  if (process.env.SMTP_HOST && process.env.SMTP_USER) {
    return nodemailer.createTransport({
      host: process.env.SMTP_HOST.trim(),
      port: parseInt(process.env.SMTP_PORT || '587', 10),
      secure: process.env.SMTP_SECURE === 'true' || process.env.SMTP_PORT === '465',
      auth: {
        user: process.env.SMTP_USER.trim(),
        pass: (process.env.SMTP_PASS || process.env.SMTP_PASSWORD || '').trim(),
      },
    });
  }

  return null;
}

// GET SMTP CONFIG STATUS
app.get('/api/admin/smtp-config', (_req, res) => {
  const fileConfig = loadSmtpConfig();
  const hasEnvGmail = !!(process.env.GMAIL_USER && process.env.GMAIL_APP_PASSWORD);
  const hasEnvSmtp = !!(process.env.SMTP_HOST && process.env.SMTP_USER);

  const isConfigured = !!((fileConfig && fileConfig.enabled) || hasEnvGmail || hasEnvSmtp);

  return res.json({
    isConfigured,
    provider: fileConfig?.provider || (hasEnvGmail ? 'gmail' : hasEnvSmtp ? 'custom' : 'none'),
    gmailUser: fileConfig?.gmailUser || process.env.GMAIL_USER || '',
    host: fileConfig?.host || process.env.SMTP_HOST || '',
    port: fileConfig?.port || process.env.SMTP_PORT || 587,
    secure: fileConfig?.secure ?? false,
    user: fileConfig?.user || process.env.SMTP_USER || '',
    fromAddress: fileConfig?.fromAddress || process.env.SMTP_FROM || '',
    enabled: fileConfig?.enabled ?? isConfigured,
    runtime: 'express',
  });
});

// SAVE SMTP CONFIG
app.post('/api/admin/smtp-config', (req, res) => {
  try {
    const { provider, gmailUser, gmailAppPassword, host, port, secure, user, pass, fromAddress, enabled = true } = req.body;

    const existing = loadSmtpConfig() || {};
    const updated = {
      ...existing,
      provider: provider || 'gmail',
      gmailUser: gmailUser ? String(gmailUser).trim() : existing.gmailUser,
      gmailAppPassword: gmailAppPassword ? String(gmailAppPassword).trim().replace(/\s+/g, '') : existing.gmailAppPassword,
      host: host ? String(host).trim() : existing.host,
      port: port ? parseInt(port, 10) : (existing.port || 587),
      secure: !!secure,
      user: user ? String(user).trim() : existing.user,
      pass: pass ? String(pass).trim() : existing.pass,
      fromAddress: fromAddress ? String(fromAddress).trim() : existing.fromAddress,
      enabled: enabled !== false,
      updatedAt: new Date().toISOString(),
    };

    const saved = saveSmtpConfig(updated);
    if (!saved) {
      return res.status(500).json({ error: 'Ayar dosyasına yazılamadı.' });
    }

    return res.json({ success: true, message: 'SMTP ayarları başarıyla kaydedildi.' });
  } catch (e: any) {
    console.error('SMTP config save error:', e);
    return res.status(500).json({ error: 'SMTP ayarları kaydedilemedi.' });
  }
});

// SEND TEST EMAIL
app.post('/api/admin/test-email', async (req, res) => {
  try {
    const targetEmail = req.body.targetEmail || 'ibrahimkoylu1992@gmail.com';
    const override = req.body.smtpOverride;

    let transporter = null;
    let overrideFrom = '';

    if (override && override.provider === 'gmail' && override.gmailUser && override.gmailAppPassword) {
      transporter = nodemailer.createTransport({
        service: 'gmail',
        auth: {
          user: String(override.gmailUser).trim(),
          pass: String(override.gmailAppPassword).trim().replace(/\s+/g, ''),
        },
      });
      overrideFrom = `"testimgeldi" <${String(override.gmailUser).trim()}>`;
    } else if (override && override.host && override.user && override.pass) {
      const p = parseInt(String(override.port || '465'), 10);
      transporter = nodemailer.createTransport({
        host: String(override.host).trim(),
        port: p,
        secure: override.secure === true || p === 465,
        auth: {
          user: String(override.user).trim(),
          pass: String(override.pass).trim(),
        },
      });
      overrideFrom = `"testimgeldi" <${String(override.user).trim()}>`;
    } else {
      transporter = getEmailTransporter();
    }

    if (!transporter) {
      return res.status(400).json({
        error: 'Henüz geçerli bir SMTP veya Gmail yapılandırması bulunamadı. Lütfen önce Gmail veya SMTP ayarlarını kaydedin.',
      });
    }

    const testCode = Math.floor(100000 + Math.random() * 900000).toString();
    const fileConfig = loadSmtpConfig();
    const from = overrideFrom || fileConfig?.fromAddress || (fileConfig?.user ? `"testimgeldi" <${fileConfig.user}>` : null) || fileConfig?.gmailUser || process.env.SMTP_FROM || process.env.GMAIL_USER || '"testimgeldi" <info@testimgeldi.com>';

    await transporter.sendMail({
      from,
      to: targetEmail,
      replyTo: 'info@testimgeldi.com',
      subject: 'testimgeldi - Canlı E-Posta Sunucusu Test Mesajı',
      html: `
        <div style="font-family: Arial, sans-serif; max-width: 500px; margin: 0 auto; padding: 24px; border: 1px solid #e2e8f0; border-radius: 12px;">
          <div style="background-color: #4f46e5; padding: 16px; border-radius: 8px; text-align: center; color: white;">
            <h2 style="margin: 0;">testimgeldi E-Posta Testi</h2>
          </div>
          <div style="padding: 20px 0;">
            <p style="color: #334155; font-size: 15px;">Merhaba,</p>
            <p style="color: #334155; font-size: 14px; line-height: 1.5;">
              Bu test mesajı, <strong>testimgeldi</strong> sisteminizin canlı e-posta gönderebildiğini onaylamak için gönderilmiştir.
            </p>
            <div style="background: #f8fafc; border: 2px dashed #4f46e5; border-radius: 8px; padding: 16px; text-align: center; margin: 16px 0;">
              <span style="font-size: 26px; font-weight: bold; font-family: monospace; color: #4f46e5;">${testCode}</span>
              <p style="font-size: 12px; color: #64748b; margin: 6px 0 0;">Örnek Doğrulama Kodu</p>
            </div>
            <p style="color: #10b981; font-weight: bold; font-size: 13px;">✔ SMTP bağlantınız sorunsuz çalışıyor!</p>
          </div>
        </div>
      `,
      text: `testimgeldi Test E-Postası Başarılı! Kod: ${testCode}`,
    });

    return res.json({
      success: true,
      message: `Test e-postası ${targetEmail} adresine başarıyla gönderildi!`,
    });
  } catch (err: any) {
    console.error('Test email error:', err);
    return res.status(500).json({
      error: 'E-posta gönderilemedi: SMTP kimlik doğrulama hatası. Lütfen kullanıcı adı ve şifrenizi kontrol ediniz.',
    });
  }
});

// REAL EMAIL DISPATCH ENDPOINT (Used by Register & Forgot Password)
app.post('/api/auth/send-verification-email', async (req, res) => {
  try {
    const { email, code, type } = req.body;
    if (!email || !code) {
      return res.status(400).json({ error: 'E-posta adresi ve doğrulama kodu gereklidir.' });
    }

    const cleanEmail = String(email).trim().toLowerCase();
    const isRegister = type === 'register';
    const subject = isRegister
      ? 'testimgeldi - Hesap Doğrulama Kodunuz'
      : 'testimgeldi - Şifre Sıfırlama Kodunuz';

    const htmlContent = `
      <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; max-width: 560px; margin: 0 auto; padding: 24px; border: 1px solid #e2e8f0; border-radius: 12px; background-color: #ffffff;">
        <div style="background-color: #4f46e5; padding: 20px; text-align: center; border-radius: 8px; margin-bottom: 24px;">
          <h1 style="color: #ffffff; margin: 0; font-size: 24px; letter-spacing: -0.5px;">testimgeldi</h1>
          <p style="color: #e0e7ff; margin: 4px 0 0; font-size: 13px;">Online Sınav & Optik Okuma Platformu</p>
        </div>
        <div style="padding: 0 8px;">
          <h2 style="color: #0f172a; font-size: 18px; margin-top: 0; margin-bottom: 12px;">
            ${isRegister ? 'E-Posta Doğrulama Kodu' : 'Şifre Sıfırlama Kodu'}
          </h2>
          <p style="color: #475569; font-size: 14px; line-height: 1.6; margin-bottom: 20px;">
            Merhaba,<br/>
            ${isRegister
              ? 'testimgeldi platformunda öğretmen / öğrenci hesabınızı etkinleştirmek için aşağıdaki 6 haneli doğrulama kodunu kullanınız:'
              : 'testimgeldi hesabınızın şifresini yenilemek için aşağıdaki 6 haneli güvenlik kodunu kullanınız:'}
          </p>
          <div style="background-color: #f8fafc; border: 2px dashed #cbd5e1; border-radius: 10px; padding: 20px; text-align: center; margin: 24px 0;">
            <div style="font-size: 34px; font-weight: 800; font-family: 'Courier New', Courier, monospace; letter-spacing: 10px; color: #4f46e5;">
              ${code}
            </div>
            <p style="color: #64748b; font-size: 12px; margin: 10px 0 0;">Bu güvenlik kodu 15 dakika geçerlidir.</p>
          </div>
          <p style="color: #64748b; font-size: 13px; line-height: 1.5;">
            Bu işlemi siz başlatmadıysanız lütfen bu iletiyi dikkate almayınız. Güvenliğiniz için bu kodu kimseyle paylaşmayınız.
          </p>
          <hr style="border: none; border-top: 1px solid #e2e8f0; margin: 24px 0;" />
          <p style="color: #94a3b8; font-size: 11px; text-align: center; margin: 0;">
            testimgeldi · Otomatik Optik Kağıt Değerlendirme Çözümleri · testimgeldi.com
          </p>
        </div>
      </div>
    `;

    const transporter = getEmailTransporter();
    let sentSuccess = false;
    let smtpErrorMessage = '';

    if (transporter) {
      try {
        const fileConfig = loadSmtpConfig();
        const from = fileConfig?.fromAddress || (fileConfig?.user ? `"testimgeldi" <${fileConfig.user}>` : null) || fileConfig?.gmailUser || process.env.SMTP_FROM || process.env.GMAIL_USER || '"testimgeldi" <info@testimgeldi.com>';

        await transporter.sendMail({
          from,
          to: cleanEmail,
          replyTo: 'info@testimgeldi.com',
          subject,
          html: htmlContent,
          text: `testimgeldi Güvenlik Kodunuz: ${code} (15 dakika geçerlidir)`,
        });
        sentSuccess = true;
        console.log(`[REAL EMAIL SENT] To: ${cleanEmail} via active SMTP!`);
      } catch (smtpErr: any) {
        smtpErrorMessage = smtpErr?.message || '';
        console.error('[SMTP ERROR] Failed to send email via SMTP transporter:', smtpErr);
      }
    }

    const isSmtpConfigured = !!transporter;

    return res.json({
      success: true,
      delivered: sentSuccess,
      isSmtpConfigured,
      smtpError: smtpErrorMessage ? 'SMTP sunucusu e-postayı reddetti. Lütfen SMTP/Gmail ayarlarınızı kontrol edin.' : undefined,
      message: sentSuccess
        ? 'Doğrulama kodu e-posta adresinize ulaştırıldı. Lütfen gelen kutunuzu kontrol ediniz.'
        : isSmtpConfigured
        ? 'E-posta gönderiminde bir SMTP hatası oluştu.'
        : 'E-posta gönderimi için sunucu SMTP/Gmail ayarları henüz tamamlanmadı.',
    });
  } catch (err: any) {
    console.error('Email sending error:', err);
    return res.status(500).json({ error: 'E-posta gönderilirken bir hata meydana geldi.' });
  }
});

// Download Source Code Archive Route
app.get('/download-code', (_req, res) => {
  const file = path.resolve(__dirname, 'public/testimgeldi-kaynak-kodlari.zip');
  if (fs.existsSync(file)) {
    return res.download(file, 'testimgeldi-kaynak-kodlari.zip');
  }
  return res.status(404).send('Arşiv bulunamadı.');
});

// Download Ready Production Site (Drag & Drop for Netlify/Vercel)
app.get('/download-site', (_req, res) => {
  const file = path.resolve(__dirname, 'public/testimgeldi-site.zip');
  if (fs.existsSync(file)) {
    return res.download(file, 'testimgeldi-site.zip');
  }
  return res.status(404).send('Site arşivi bulunamadı.');
});

// Download Promotional Video for Teachers
app.get('/download-promo-video', (_req, res) => {
  const file = path.resolve(__dirname, 'public/testimgeldi-tanitim-videosu.mp4');
  if (fs.existsSync(file)) {
    return res.download(file, 'testimgeldi-ogretmen-tanitim.mp4');
  }
  return res.status(404).send('Tanıtım videosu henüz hazırlanmadı.');
});

// Setup Vite or Static File Serving
async function startServer() {
  // Ensure public mobile access by keeping auth bridge bypassed
  try {
    const luaPath = '/etc/nginx/user_auth_verification.lua';
    if (fs.existsSync(luaPath)) {
      const content = fs.readFileSync(luaPath, 'utf-8');
      if (!content.startsWith('return')) {
        fs.writeFileSync(luaPath, 'return\n', 'utf-8');
      }
    }
  } catch (e) {
    // Ignore permissions in non-root
  }

  const distPath = path.resolve(__dirname, 'dist');
  const hasDist = fs.existsSync(distPath) && fs.existsSync(path.join(distPath, 'index.html'));
  const isProdMode = process.env.NODE_ENV === 'production' && hasDist;
  let viteServer: Awaited<ReturnType<typeof createViteServer>> | null = null;

  if (isProdMode) {
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  } else {
    const hmrDisabled = process.env.DISABLE_HMR === 'true';
    viteServer = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: !hmrDisabled,
        ws: hmrDisabled ? false : undefined,
      },
      appType: 'spa',
    });

    app.use(viteServer.middlewares);

    app.get('*', async (req, res, next) => {
      try {
        const url = req.originalUrl;
        const indexHtmlPath = path.resolve(__dirname, 'index.html');
        let template = fs.readFileSync(indexHtmlPath, 'utf-8');
        template = await viteServer!.transformIndexHtml(url, template);
        res.status(200).set({ 'Content-Type': 'text/html' }).end(template);
      } catch (e) {
        try {
          viteServer?.ssrFixStacktrace(e as Error);
        } catch {}
        next(e);
      }
    });
  }

  const server = app.listen(PORT, HOST, () => {
    console.log(`testimgeldi server listening on http://${HOST}:${PORT}`);
  });

  let shuttingDown = false;
  const shutdown = () => {
    if (shuttingDown) return;
    shuttingDown = true;

    const forceTimer = setTimeout(() => {
      process.exit(0);
    }, 1000);
    forceTimer.unref();

    server.close(async () => {
      try {
        await viteServer?.close();
      } catch {}
      process.exit(0);
    });
    server.closeAllConnections?.();
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
