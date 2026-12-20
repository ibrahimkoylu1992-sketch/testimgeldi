import { Exam, StudentResult, StudentAnswer, ItemAnalysisData, BookletType, ExamSubjectSection } from '../types';

export interface OMRAnalysisOutput {
  studentNumber: string;
  studentName: string;
  booklet: BookletType;
  answers: Record<number, string | null>;
  confidence: number;
  analysisSource: 'ai' | 'local-omr';
  needsManualReview: boolean;
  warning?: string;
}

/**
 * Compresses an uploaded image File into a JPEG data URL so it fits reliably
 * within /api/omr/analyze limits and persists cleanly across devices in Firestore.
 */
export async function compressImageFileToDataUrl(
  file: File,
  maxDimension = 1400,
  quality = 0.84
): Promise<string> {
  const rawDataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Dosya okunamadı.'));
    reader.readAsDataURL(file);
  });

  return new Promise<string>((resolve) => {
    const img = new Image();
    img.onload = () => {
      try {
        let targetW = img.naturalWidth || img.width || 800;
        let targetH = img.naturalHeight || img.height || 1000;
        const maxSide = Math.max(targetW, targetH);
        if (maxSide > maxDimension) {
          const ratio = maxDimension / maxSide;
          targetW = Math.max(1, Math.round(targetW * ratio));
          targetH = Math.max(1, Math.round(targetH * ratio));
        }
        const canvas = document.createElement('canvas');
        canvas.width = targetW;
        canvas.height = targetH;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(rawDataUrl);
          return;
        }
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, targetW, targetH);
        ctx.drawImage(img, 0, 0, targetW, targetH);
        resolve(canvas.toDataURL('image/jpeg', quality));
      } catch {
        resolve(rawDataUrl);
      }
    };
    img.onerror = () => resolve(rawDataUrl);
    img.src = rawDataUrl;
  });
}

function getLumaFromCtx(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  radius: number
): number {
  const x0 = Math.max(0, Math.round(cx - radius));
  const y0 = Math.max(0, Math.round(cy - radius));
  const size = Math.max(2, radius * 2);
  const maxW = ctx.canvas.width - x0;
  const maxH = ctx.canvas.height - y0;
  if (maxW <= 0 || maxH <= 0) return 255;
  const w = Math.min(size, maxW);
  const h = Math.min(size, maxH);
  const data = ctx.getImageData(x0, y0, w, h).data;
  let sum = 0;
  const count = data.length / 4;
  for (let i = 0; i < data.length; i += 4) {
    sum += 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
  }
  return count > 0 ? sum / count : 255;
}

function detectTestimgeldiFiducialBounds(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number
): { found: boolean; scaleX: number; scaleY: number; offsetX: number; offsetY: number } {
  // Check whether the 4 corner black squares of our 600x800 template (or scaled) exist
  const findCornerCentroid = (rx0: number, ry0: number, rx1: number, ry1: number) => {
    const xStart = Math.max(0, Math.floor(width * rx0));
    const yStart = Math.max(0, Math.floor(height * ry0));
    const xEnd = Math.min(width, Math.ceil(width * rx1));
    const yEnd = Math.min(height, Math.ceil(height * ry1));
    const w = xEnd - xStart;
    const h = yEnd - yStart;
    if (w <= 4 || h <= 4) return null;

    const imgData = ctx.getImageData(xStart, yStart, w, h).data;
    let sumX = 0;
    let sumY = 0;
    let darkCount = 0;
    const step = 2;
    for (let y = 0; y < h; y += step) {
      for (let x = 0; x < w; x += step) {
        const idx = (y * w + x) * 4;
        const luma = 0.299 * imgData[idx] + 0.587 * imgData[idx + 1] + 0.114 * imgData[idx + 2];
        if (luma < 65) {
          sumX += xStart + x;
          sumY += yStart + y;
          darkCount++;
        }
      }
    }
    const sampledArea = (w / step) * (h / step);
    const ratio = darkCount / Math.max(1, sampledArea);
    if (darkCount < 15 || ratio < 0.015 || ratio > 0.45) return null;
    return { x: sumX / darkCount, y: sumY / darkCount };
  };

  const tl = findCornerCentroid(0.01, 0.01, 0.12, 0.12);
  const tr = findCornerCentroid(0.88, 0.01, 0.99, 0.12);
  const bl = findCornerCentroid(0.01, 0.88, 0.12, 0.99);
  const br = findCornerCentroid(0.88, 0.88, 0.99, 0.99);

  if (tl && tr && bl && br) {
    // In 600x800 template: centers of 24x24 markers at (32, 32) and (568, 768) => span 536 x 736
    const measuredSpanX = ((tr.x - tl.x) + (br.x - bl.x)) / 2;
    const measuredSpanY = ((bl.y - tl.y) + (br.y - tr.y)) / 2;
    if (measuredSpanX > width * 0.65 && measuredSpanY > height * 0.65) {
      const scaleX = measuredSpanX / 536;
      const scaleY = measuredSpanY / 736;
      const offsetX = (tl.x + bl.x) / 2 - 32 * scaleX;
      const offsetY = (tl.y + tr.y) / 2 - 32 * scaleY;
      return { found: true, scaleX, scaleY, offsetX, offsetY };
    }
  }

  return {
    found: false,
    scaleX: width / 600,
    scaleY: height / 800,
    offsetX: 0,
    offsetY: 0,
  };
}

/**
 * Honest Client-Side Pixel OMR Scanner (No random/fake answer fabrication).
 * Reads aligned testimgeldi A4/generated sheets using fiducial corner detection and
 * adaptive bubble contrast. Marks unreadable sheets for manual verification.
 */
export async function analyzeOpticalSheetImageFast(
  imageBase64: string,
  exam: Exam
): Promise<OMRAnalysisOutput> {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';

    img.onload = () => {
      try {
        const canvas = document.createElement('canvas');
        canvas.width = img.naturalWidth || img.width || 600;
        canvas.height = img.naturalHeight || img.height || 800;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });

        if (!ctx) {
          resolve({
            studentNumber: '',
            studentName: '',
            booklet: 'A',
            answers: {},
            confidence: 0,
            analysisSource: 'local-omr',
            needsManualReview: true,
            warning: 'Görüntü işleme bağlamı oluşturulamadı; lütfen şıkları elle kontrol ediniz.',
          });
          return;
        }

        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        const bounds = detectTestimgeldiFiducialBounds(ctx, canvas.width, canvas.height);

        const options = exam.optionCount === 5 ? ['A', 'B', 'C', 'D', 'E'] : ['A', 'B', 'C', 'D'];
        const answers: Record<number, string | null> = {};

        // Booklet bubble detection (600x800 template coordinates: x = 120 + idx*30, y = 138)
        let detectedBooklet: BookletType = 'A';
        if (bounds.found) {
          const booklets: BookletType[] = ['A', 'B', 'C', 'D'];
          const bookletLumas = booklets.map((b, idx) => ({
            b,
            luma: getLumaFromCtx(
              ctx,
              bounds.offsetX + (120 + idx * 30) * bounds.scaleX,
              bounds.offsetY + 138 * bounds.scaleY,
              Math.max(2, Math.round(4 * Math.min(bounds.scaleX, bounds.scaleY)))
            ),
          }));
          const sortedB = [...bookletLumas].sort((a, b) => a.luma - b.luma);
          if (sortedB[0].luma < 150 && sortedB[1].luma - sortedB[0].luma > 35) {
            detectedBooklet = sortedB[0].b;
          }
        }

        let detectedCount = 0;
        const sampleR = Math.max(2, Math.round(4 * Math.min(bounds.scaleX, bounds.scaleY)));

        const sampleRowOptions = (getCenter: (oIdx: number) => { x: number; y: number }): string | null => {
          const readings = options.map((opt, oIdx) => {
            const { x, y } = getCenter(oIdx);
            return { opt, luma: getLumaFromCtx(ctx, x, y, sampleR) };
          });
          const sorted = [...readings].sort((a, b) => a.luma - b.luma);
          const darkest = sorted[0];
          const secondDarkest = sorted[1] || sorted[0];
          const medianLuma = sorted[Math.floor(sorted.length / 2)].luma;

          // Marked bubble must be genuinely dark AND significantly darker than the unmarked bubbles in the same row
          if (darkest.luma < 165 && (medianLuma - darkest.luma > 42 || secondDarkest.luma - darkest.luma > 38)) {
            return darkest.opt;
          }
          return null;
        };

        if (bounds.found && exam.sections && exam.sections.length > 0) {
          const numCols = Math.min(exam.sections.length, 3);
          const colWidth = (600 - 120) / numCols;
          exam.sections.forEach((sec, sIdx) => {
            const colX = 60 + sIdx * colWidth;
            const startY = 175 + 30;
            const start = sec.startIndex ?? (sec.questionStart - 1);
            for (let r = 0; r < sec.questionCount; r++) {
              const globalQ = start + r + 1;
              const qY = startY + r * 22;
              const chosen = sampleRowOptions((oIdx) => ({
                x: bounds.offsetX + (colX + 32 + oIdx * 20) * bounds.scaleX,
                y: bounds.offsetY + qY * bounds.scaleY,
              }));
              answers[globalQ] = chosen;
              if (chosen) detectedCount++;
            }
          });
        } else if (bounds.found) {
          const cols = 2;
          const questionsPerCol = Math.ceil(exam.questionCount / cols);
          const colWidth = (600 - 120) / cols;
          for (let q = 1; q <= exam.questionCount; q++) {
            const colIdx = Math.floor((q - 1) / questionsPerCol);
            const rowIdx = (q - 1) % questionsPerCol;
            const startX = 60 + colIdx * colWidth;
            const startY = 180 + rowIdx * 25;
            const chosen = sampleRowOptions((oIdx) => ({
              x: bounds.offsetX + (startX + 42 + oIdx * 24) * bounds.scaleX,
              y: bounds.offsetY + startY * bounds.scaleY,
            }));
            answers[q] = chosen;
            if (chosen) detectedCount++;
          }
        } else {
          for (let q = 1; q <= exam.questionCount; q++) {
            answers[q] = null;
          }
        }

        const coverage = exam.questionCount > 0 ? detectedCount / exam.questionCount : 0;
        const needsManualReview = !bounds.found || coverage < 0.25;

        resolve({
          studentNumber: '',
          studentName: '',
          booklet: detectedBooklet,
          answers,
          confidence: bounds.found ? parseFloat(Math.max(0.5, Math.min(0.98, coverage + 0.2)).toFixed(2)) : 0,
          analysisSource: 'local-omr',
          needsManualReview,
          warning: !bounds.found
            ? 'Form köşe hizalama kareleri bulunamadı ve yapay zeka servisine ulaşılamadı. Yanlış okuma yapmamak için şıklar boş bırakıldı; lütfen kağıdı inceleyerek elle işaretleyiniz.'
            : detectedCount === 0
            ? 'Formda koyu işaretlenmiş baloncuk tespit edilemedi. Lütfen şıkları kontrol ediniz.'
            : undefined,
        });
      } catch {
        resolve({
          studentNumber: '',
          studentName: '',
          booklet: 'A',
          answers: {},
          confidence: 0,
          analysisSource: 'local-omr',
          needsManualReview: true,
          warning: 'Yerel optik okuma sırasında hata oluştu; lütfen kağıdı inceleyip cevapları kontrol ediniz.',
        });
      }
    };

    img.onerror = () => {
      resolve({
        studentNumber: '',
        studentName: '',
        booklet: 'A',
        answers: {},
        confidence: 0,
        analysisSource: 'local-omr',
        needsManualReview: true,
        warning: 'Optik form görseli yüklenemedi.',
      });
    };

    img.src = imageBase64;
  });
}

/**
 * Primary Smart OMR Analyzer: uses server-side Gemini Vision (/api/omr/analyze) for
 * real-world camera photos, skewed forms, and third-party publisher optical blocks,
 * with honest local pixel OMR fallback only when requested or when AI is unavailable.
 */
export async function analyzeOpticalSheetSmart(
  imageBase64: string,
  exam: Exam,
  opts?: { preferAi?: boolean }
): Promise<OMRAnalysisOutput> {
  const preferAi = opts?.preferAi !== false;
  const answerOptions = exam.optionCount === 5 ? ['A', 'B', 'C', 'D', 'E'] : ['A', 'B', 'C', 'D'];
  const bookletOptions = exam.booklets.map((b) => b.booklet);

  if (preferAi) {
    try {
      const resp = await fetch('/api/omr/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          imageBase64,
          questionCount: exam.questionCount,
          optionCount: exam.optionCount,
          bookletOptions: bookletOptions.length > 0 ? bookletOptions : ['A', 'B', 'C', 'D'],
          answerOptions,
          mode: 'student',
        }),
      });

      const payload = await resp.json().catch(() => null);

      if (resp.ok && payload?.success && payload?.data) {
        const aiData = payload.data;
        const answers: Record<number, string | null> = {};
        for (let q = 1; q <= exam.questionCount; q++) {
          answers[q] = null;
        }

        const validSet = new Set(answerOptions);
        let confidenceSum = 0;
        let confidenceCount = 0;
        let multipleCount = 0;

        if (Array.isArray(aiData.answers)) {
          aiData.answers.forEach((item: any) => {
            const qNum = Number(item?.questionNumber);
            if (!Number.isInteger(qNum) || qNum < 1 || qNum > exam.questionCount) return;

            const sel = typeof item.selected === 'string' ? item.selected.trim().toUpperCase() : '';
            const isBlank = Boolean(item.isBlank) || Boolean(item.isMultiple) || !validSet.has(sel);
            if (item.isMultiple) multipleCount++;

            answers[qNum] = isBlank ? null : sel;
            if (typeof item.confidence === 'number') {
              confidenceSum += item.confidence;
              confidenceCount++;
            }
          });
        }

        const avgConfidence =
          confidenceCount > 0 ? parseFloat((confidenceSum / confidenceCount).toFixed(2)) : 0.9;
        const rawBooklet = String(aiData.bookletType || 'A').trim().toUpperCase();
        const booklet: BookletType = (['A', 'B', 'C', 'D'].includes(rawBooklet) ? rawBooklet : 'A') as BookletType;

        const answeredCount = Object.values(answers).filter(Boolean).length;
        const needsManualReview = avgConfidence < 0.72 || multipleCount > 0 || answeredCount === 0;
        const warnings: string[] = [];
        if (multipleCount > 0) {
          warnings.push(`${multipleCount} soruda birden fazla şık işaretli göründü (boş sayıldı).`);
        }
        if (answeredCount === 0) {
          warnings.push('Görselde işaretli cevap tespit edilemedi; lütfen kağıdı inceleyiniz.');
        } else if (avgConfidence < 0.75) {
          warnings.push('Bazı işaretlemeler silik görünüyor; incelemeniz önerilir.');
        }

        return {
          studentNumber: String(aiData.studentNumber || '').trim(),
          studentName: String(aiData.studentName || '').trim(),
          booklet,
          answers,
          confidence: avgConfidence,
          analysisSource: 'ai',
          needsManualReview,
          warning: warnings.length > 0 ? warnings.join(' ') : undefined,
        };
      }

      const fallbackRes = await analyzeOpticalSheetImageFast(imageBase64, exam);
      return {
        ...fallbackRes,
        warning:
          payload?.error && fallbackRes.needsManualReview
            ? `${payload.error} ${fallbackRes.warning || ''}`.trim()
            : fallbackRes.warning,
      };
    } catch {
      return analyzeOpticalSheetImageFast(imageBase64, exam);
    }
  }

  return analyzeOpticalSheetImageFast(imageBase64, exam);
}

/**
 * Analyzes an uploaded answer-key image using Gemini Vision (/api/omr/analyze mode="answer-key").
 */
export async function analyzeAnswerKeySheetImage(
  file: File,
  questionCount: number,
  optionCount: number
): Promise<{
  answers: Record<number, string>;
  warning?: string;
}> {
  const dataUrl = await compressImageFileToDataUrl(file, 1400, 0.86);
  const answerOptions = optionCount === 5 ? ['A', 'B', 'C', 'D', 'E'] : ['A', 'B', 'C', 'D'];
  const validSet = new Set(answerOptions);

  try {
    const resp = await fetch('/api/omr/analyze', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        imageBase64: dataUrl,
        questionCount,
        optionCount,
        answerOptions,
        mode: 'answer-key',
      }),
    });

    const payload = await resp.json().catch(() => null);
    if (resp.ok && payload?.success && payload?.data && Array.isArray(payload.data.answers)) {
      const parsedAnswers: Record<number, string> = {};
      payload.data.answers.forEach((item: any) => {
        const qNum = Number(item?.questionNumber);
        const sel = typeof item?.selected === 'string' ? item.selected.trim().toUpperCase() : '';
        if (
          Number.isInteger(qNum) &&
          qNum >= 1 &&
          qNum <= questionCount &&
          !item.isBlank &&
          !item.isMultiple &&
          validSet.has(sel)
        ) {
          parsedAnswers[qNum] = sel;
        }
      });

      if (Object.keys(parsedAnswers).length > 0) {
        return { answers: parsedAnswers };
      }

      return {
        answers: {},
        warning: 'Görselde net bir cevap anahtarı şıkkı tespit edilemedi.',
      };
    }

    return {
      answers: {},
      warning:
        payload?.error ||
        'Cevap anahtarı görseli otomatik okunamadı. Lütfen "İnteraktif Tuşlama" veya "Hızlı Metin Yapıştır" kullanınız.',
    };
  } catch {
    return {
      answers: {},
      warning:
        'Cevap anahtarı okuma servisine ulaşılamadı. Lütfen "İnteraktif Tuşlama" veya "Hızlı Metin Yapıştır" ile giriniz.',
    };
  }
}

/**
 * Evaluates a student's answers against the exam answer key
 */
export function evaluateStudentPaper(
  exam: Exam,
  studentNumber: string,
  studentName: string,
  booklet: BookletType,
  markedAnswers: Record<number, string | null>,
  imageUrl?: string,
  confidenceScore = 0.98,
  school?: string
): StudentResult {
  const keyObj = exam.booklets.find((b) => b.booklet === booklet) || exam.booklets[0];
  const correctKey = keyObj?.answers || {};

  const evaluatedAnswers: StudentAnswer[] = [];
  let correctCount = 0;
  let wrongCount = 0;
  let blankCount = 0;
  let totalScore = 0;

  for (let q = 1; q <= exam.questionCount; q++) {
    const studentChoice = markedAnswers[q] || null;
    const correctChoice = correctKey[q] || '';
    const isBlank = studentChoice === null || studentChoice === '';
    const isCorrect =
      !isBlank &&
      correctChoice !== '' &&
      studentChoice.toUpperCase() === correctChoice.toUpperCase();

    // Check which section this question belongs to (for multi-subject exams)
    const section = exam.sections?.find((s) => q >= s.questionStart && q <= s.questionEnd);

    let pointsEarned = 0;
    const questionMaxPoints =
      exam.scoringType === 'custom'
        ? exam.questionPoints[q] ?? (100 / exam.questionCount)
        : 100 / exam.questionCount;

    if (isBlank) {
      blankCount++;
    } else if (isCorrect) {
      correctCount++;
      pointsEarned = questionMaxPoints;
    } else {
      wrongCount++;
    }

    evaluatedAnswers.push({
      questionNumber: q,
      subjectName: section?.name || exam.subject,
      selectedOption: studentChoice,
      correctOption: correctChoice || '-',
      isCorrect,
      isMultiple: false,
      isBlank,
      pointsEarned,
    });
  }

  // Calculate Net score according to penalty option and mode
  let penaltyDeduction = 0;
  if (exam.penalty === '3to1') {
    penaltyDeduction = exam.penaltyMode === 'floor'
      ? Math.floor(wrongCount / 3)
      : wrongCount / 3;
  } else if (exam.penalty === '4to1') {
    penaltyDeduction = exam.penaltyMode === 'floor'
      ? Math.floor(wrongCount / 4)
      : wrongCount / 4;
  }
  const netScore = Math.max(0, correctCount - penaltyDeduction);

  // Calculate Total Score (0 - 100 or sum of custom points)
  if (exam.scoringType === 'equal') {
    const pointsPerNet = 100 / exam.questionCount;
    totalScore = Math.max(0, parseFloat((netScore * pointsPerNet).toFixed(2)));
  } else {
    const rawSum = evaluatedAnswers.reduce((sum, a) => sum + a.pointsEarned, 0);
    const avgPoint = 100 / exam.questionCount;
    totalScore = Math.max(0, parseFloat((rawSum - penaltyDeduction * avgPoint).toFixed(2)));
  }

  return {
    id: 'res_' + Date.now() + '_' + Math.random().toString(36).substring(2, 7),
    examId: exam.id,
    studentNumber: studentNumber || 'Okunamadı',
    studentName: studentName || (studentNumber ? `Öğrenci #${studentNumber}` : 'İsimsiz Öğrenci'),
    school: school || exam.school || 'Cumhuriyet Ortaokulu',
    booklet,
    scannedAt: new Date().toISOString(),
    imageUrl,
    answers: markedAnswers,
    evaluatedAnswers,
    correctCount,
    wrongCount,
    blankCount,
    netScore: parseFloat(netScore.toFixed(2)),
    totalScore: parseFloat(totalScore.toFixed(2)),
    confidenceScore,
  };
}

export interface SectionStudentStats {
  sectionId: string;
  subjectName: string;
  questionStart: number;
  questionEnd: number;
  questionCount: number;
  correctCount: number;
  wrongCount: number;
  blankCount: number;
  netScore: number;
  totalScore: number;
  correct: number;
  wrong: number;
  blank: number;
  net: number;
  score: number;
}

/**
 * Computes individual subject/section stats for a student
 */
export function getStudentSectionStats(
  exam: Exam,
  result: StudentResult,
  section: ExamSubjectSection
): SectionStudentStats {
  const qStart = section.questionStart || ((section.startIndex ?? 0) + 1);
  const qEnd = section.questionEnd || (qStart + section.questionCount - 1);

  const answers = (result.evaluatedAnswers || []).filter(
    (a) => a.questionNumber >= qStart && a.questionNumber <= qEnd
  );
  const correctCount = answers.filter((a) => a.isCorrect).length;
  const wrongCount = answers.filter((a) => !a.isCorrect && !a.isBlank).length;
  const blankCount = answers.filter((a) => a.isBlank).length;

  let penaltyDeduction = 0;
  if (exam.penalty === '3to1') {
    penaltyDeduction = exam.penaltyMode === 'floor'
      ? Math.floor(wrongCount / 3)
      : wrongCount / 3;
  } else if (exam.penalty === '4to1') {
    penaltyDeduction = exam.penaltyMode === 'floor'
      ? Math.floor(wrongCount / 4)
      : wrongCount / 4;
  }
  const netScore = Math.max(0, correctCount - penaltyDeduction);

  let totalScore = 0;
  if (exam.scoringType === 'equal') {
    const pointsPerNet = 100 / exam.questionCount;
    totalScore = Math.max(0, parseFloat((netScore * pointsPerNet).toFixed(2)));
  } else {
    const rawSum = answers.reduce((sum, a) => sum + (a.isCorrect ? a.pointsEarned : 0), 0);
    const avgPoint = 100 / exam.questionCount;
    totalScore = Math.max(0, parseFloat((rawSum - penaltyDeduction * avgPoint).toFixed(2)));
  }

  const roundedNet = parseFloat(netScore.toFixed(2));
  const roundedScore = parseFloat(totalScore.toFixed(2));

  return {
    sectionId: section.id,
    subjectName: section.name,
    questionStart: qStart,
    questionEnd: qEnd,
    questionCount: section.questionCount,
    correctCount,
    wrongCount,
    blankCount,
    netScore: roundedNet,
    totalScore: roundedScore,
    correct: correctCount,
    wrong: wrongCount,
    blank: blankCount,
    net: roundedNet,
    score: roundedScore,
  };
}

/**
 * Computes detailed item analysis for each question across all student results
 */
export function computeItemAnalysis(exam: Exam, results: StudentResult[]): ItemAnalysisData[] {
  const analysis: ItemAnalysisData[] = [];
  const totalStudents = results.length;
  const standardKey = exam.booklets[0]?.answers || {};
  const options = exam.optionCount === 5 ? ['A', 'B', 'C', 'D', 'E'] : ['A', 'B', 'C', 'D'];

  for (let q = 1; q <= exam.questionCount; q++) {
    const defaultCorrect = standardKey[q] || 'A';
    let correctCount = 0;
    let wrongCount = 0;
    let blankCount = 0;
    const distribution: Record<string, number> = { Blank: 0 };
    options.forEach((opt) => {
      distribution[opt] = 0;
    });

    results.forEach((res) => {
      const ans = res.answers[q];
      if (ans === null || ans === undefined || ans === '') {
        blankCount++;
        distribution['Blank']++;
      } else {
        const norm = ans.toUpperCase();
        if (distribution[norm] !== undefined) {
          distribution[norm]++;
        } else {
          distribution[norm] = 1;
        }

        const studentBookletKey =
          exam.booklets.find((b) => b.booklet === res.booklet)?.answers || standardKey;
        if (norm === studentBookletKey[q]?.toUpperCase()) {
          correctCount++;
        } else {
          wrongCount++;
        }
      }
    });

    const successRate =
      totalStudents > 0 ? parseFloat(((correctCount / totalStudents) * 100).toFixed(1)) : 0;

    let maxDistractorCount = -1;
    let mostCommonDistractor = undefined;

    options.forEach((opt) => {
      if (opt !== defaultCorrect && distribution[opt] > maxDistractorCount && distribution[opt] > 0) {
        maxDistractorCount = distribution[opt];
        mostCommonDistractor = opt;
      }
    });

    const section = exam.sections?.find((s) => q >= s.questionStart && q <= s.questionEnd);

    analysis.push({
      questionNumber: q,
      subjectName: section?.name || exam.subject,
      correctAnswer: defaultCorrect,
      points: exam.questionPoints[q] ?? (100 / exam.questionCount),
      correctCount,
      wrongCount,
      blankCount,
      successRate,
      optionDistribution: distribution,
      mostCommonDistractor,
    });
  }

  return analysis;
}

/**
 * Parses user-entered quick text answer keys
 */
export function parseAnswerKeyInput(text: string, questionCount: number): Record<number, string> {
  const clean = text.trim();
  const result: Record<number, string> = {};

  const rawLettersOnly = clean.replace(/[^A-Ea-e]/g, '').toUpperCase();
  if (clean.length > 0 && !clean.includes('1') && !clean.includes('-') && !clean.includes('.')) {
    for (let i = 0; i < Math.min(rawLettersOnly.length, questionCount); i++) {
      result[i + 1] = rawLettersOnly[i];
    }
    return result;
  }

  const regex = /(\d+)\s*[-:.)\s]\s*([A-Ea-e])/g;
  let match;
  while ((match = regex.exec(clean)) !== null) {
    const qNum = parseInt(match[1], 10);
    const ans = match[2].toUpperCase();
    if (qNum >= 1 && qNum <= questionCount) {
      result[qNum] = ans;
    }
  }

  if (Object.keys(result).length === 0 && clean.length > 0) {
    const tokens = clean.split(/[\s,]+/);
    let q = 1;
    for (const tok of tokens) {
      const letter = tok.trim().toUpperCase();
      if (/^[A-E]$/.test(letter) && q <= questionCount) {
        result[q] = letter;
        q++;
      }
    }
  }

  return result;
}

/**
 * Generates an SVG or Canvas Data URL of an optical form preview or sample student filled paper
 */
/**
 * Generates an SVG or Canvas Data URL of an optical form preview or sample student filled paper
 */
export function generateSampleOpticalSheetImage(
  examTitle: string,
  studentNumber: string,
  studentName: string,
  booklet: BookletType,
  answers: Record<number, string | null>,
  questionCount: number,
  optionCount: number = 4,
  schoolName: string = 'testimgeldi Okulu',
  sections?: ExamSubjectSection[]
): string {
  const canvas = document.createElement('canvas');
  canvas.width = 600;
  canvas.height = 800;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';

  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  // Outer border & black corner fiducial markers for OMR alignment
  ctx.fillStyle = '#0F172A';
  const markerSize = 24;
  ctx.fillRect(20, 20, markerSize, markerSize);
  ctx.fillRect(canvas.width - 20 - markerSize, 20, markerSize, markerSize);
  ctx.fillRect(20, canvas.height - 20 - markerSize, markerSize, markerSize);
  ctx.fillRect(canvas.width - 20 - markerSize, canvas.height - 20 - markerSize, markerSize, markerSize);

  // Header Title
  ctx.fillStyle = '#0F172A';
  ctx.font = 'bold 18px "Plus Jakarta Sans", sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('testimgeldi - OPTİK CEVAP FORMU', canvas.width / 2, 45);

  ctx.font = '13px "Plus Jakarta Sans", sans-serif';
  ctx.fillStyle = '#475569';
  ctx.fillText(examTitle || 'Sınav Değerlendirme Formu', canvas.width / 2, 65);

  // Student Info Box
  ctx.strokeStyle = '#CBD5E1';
  ctx.lineWidth = 1;
  ctx.strokeRect(50, 80, canvas.width - 100, 75);

  ctx.font = 'bold 12px "Plus Jakarta Sans", sans-serif';
  ctx.fillStyle = '#1E293B';
  ctx.textAlign = 'left';
  ctx.fillText(`OKUL: ${schoolName}`, 60, 98);

  ctx.font = '12px "Plus Jakarta Sans", sans-serif';
  ctx.fillStyle = '#334155';
  ctx.fillText(`Adı Soyadı: ${studentName || '...........................................'}`, 60, 118);
  ctx.fillText(`Öğrenci No: ${studentNumber || '........'}`, 320, 118);
  ctx.fillText(`Kitapçık: [ ${booklet} ]`, 460, 118);

  // Booklet selection bubbles
  const bookletOptions: BookletType[] = ['A', 'B', 'C', 'D'];
  ctx.fillText('Kitapçık:', 60, 142);
  bookletOptions.forEach((b, idx) => {
    const bx = 120 + idx * 30;
    const by = 138;
    ctx.strokeStyle = '#64748B';
    ctx.beginPath();
    ctx.arc(bx, by, 8, 0, Math.PI * 2);
    ctx.stroke();

    if (b === booklet) {
      ctx.fillStyle = '#0F172A';
      ctx.beginPath();
      ctx.arc(bx, by, 7, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#FFFFFF';
    } else {
      ctx.fillStyle = '#64748B';
    }
    ctx.font = 'bold 9px "Plus Jakarta Sans", sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(b, bx, by + 3);
  });

  // Questions Columns
  const options = optionCount === 5 ? ['A', 'B', 'C', 'D', 'E'] : ['A', 'B', 'C', 'D'];

  if (sections && sections.length > 0) {
    // Multi-subject rendering: each section gets its own column or section block
    const numCols = Math.min(sections.length, 3);
    const colWidth = (canvas.width - 120) / numCols;

    sections.forEach((sec, sIdx) => {
      const colX = 60 + sIdx * colWidth;
      let startY = 175;

      // Section title badge
      ctx.fillStyle = '#1E293B';
      ctx.fillRect(colX, startY, colWidth - 15, 20);
      ctx.fillStyle = '#FFFFFF';
      ctx.font = 'bold 10px "Plus Jakarta Sans", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(sec.name.toUpperCase(), colX + (colWidth - 15) / 2, startY + 14);

      startY += 30;

      const start = sec.startIndex ?? (sec.questionStart - 1);
      for (let r = 0; r < sec.questionCount; r++) {
        const inSecNum = r + 1; // 1..N inside subject
        const globalQ = start + r + 1;
        const qY = startY + r * 22;

        ctx.font = 'bold 10px "JetBrains Mono", monospace';
        ctx.fillStyle = '#334155';
        ctx.textAlign = 'right';
        ctx.fillText(`${inSecNum}.`, colX + 18, qY + 4);

        options.forEach((opt, oIdx) => {
          const bubbleX = colX + 32 + oIdx * 20;
          const bubbleY = qY;
          const isMarked = answers[globalQ] === opt;

          ctx.strokeStyle = '#94A3B8';
          ctx.beginPath();
          ctx.arc(bubbleX, bubbleY, 7, 0, Math.PI * 2);
          ctx.stroke();

          if (isMarked) {
            ctx.fillStyle = '#1E293B';
            ctx.beginPath();
            ctx.arc(bubbleX, bubbleY, 6, 0, Math.PI * 2);
            ctx.fill();
            ctx.fillStyle = '#FFFFFF';
          } else {
            ctx.fillStyle = '#64748B';
          }

          ctx.font = '9px "Plus Jakarta Sans", sans-serif';
          ctx.textAlign = 'center';
          ctx.fillText(opt, bubbleX, bubbleY + 3);
        });
      }
    });
  } else {
    // Standard 2-column layout
    const cols = 2;
    const questionsPerCol = Math.ceil(questionCount / cols);
    const colWidth = (canvas.width - 120) / cols;

    for (let q = 1; q <= questionCount; q++) {
      const colIdx = Math.floor((q - 1) / questionsPerCol);
      const rowIdx = (q - 1) % questionsPerCol;

      const startX = 60 + colIdx * colWidth;
      const startY = 180 + rowIdx * 25;

      ctx.font = 'bold 11px "JetBrains Mono", monospace';
      ctx.fillStyle = '#334155';
      ctx.textAlign = 'right';
      ctx.fillText(`${q}.`, startX + 22, startY + 4);

      options.forEach((opt, oIdx) => {
        const bubbleX = startX + 42 + oIdx * 24;
        const bubbleY = startY;
        const isMarked = answers[q] === opt;

        ctx.strokeStyle = '#94A3B8';
        ctx.beginPath();
        ctx.arc(bubbleX, bubbleY, 8, 0, Math.PI * 2);
        ctx.stroke();

        if (isMarked) {
          ctx.fillStyle = '#1E293B';
          ctx.beginPath();
          ctx.arc(bubbleX, bubbleY, 7, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = '#FFFFFF';
        } else {
          ctx.fillStyle = '#64748B';
        }

        ctx.font = '10px "Plus Jakarta Sans", sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(opt, bubbleX, bubbleY + 3.5);
      });
    }
  }

  // Footer instructions
  ctx.font = '10px "Plus Jakarta Sans", sans-serif';
  ctx.fillStyle = '#94A3B8';
  ctx.textAlign = 'center';
  ctx.fillText('Kurşun kalem ile baloncukların içini taşırmadan doldurunuz.', canvas.width / 2, canvas.height - 35);

  return canvas.toDataURL('image/jpeg', 0.9);
}
