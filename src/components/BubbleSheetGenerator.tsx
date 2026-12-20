import React, { useState, useRef, useEffect } from 'react';
import { useAuth } from '../context/AuthContext';
import { StorageService } from '../lib/storage';
import { useToast } from './Toast';
import { Printer, Plus, Trash2, Layers, Download } from 'lucide-react';

const A4_WIDTH_PX = 794;

interface SheetSubjectSection {
  id: string;
  name: string;
  questionCount: number;
}

export const BubbleSheetGenerator: React.FC = () => {
  const { currentUser, addCustomSchool } = useAuth();
  const { showToast } = useToast();

  const teacherSchools = currentUser
    ? StorageService.getUserSchools(currentUser)
    : ['Cumhuriyet Ortaokulu', 'Gazi İmam Hatip Ortaokulu', 'Merkez Anadolu Lisesi'];
  const teacherBranches = currentUser
    ? StorageService.getUserBranches(currentUser)
    : ['Matematik', 'Türkçe', 'Fen Bilimleri'];

  const [examTitle, setExamTitle] = useState('testimgeldi - Çoklu Ders Optik Değerlendirme Formu');
  const [schoolName, setSchoolName] = useState(currentUser?.school || teacherSchools[0] || 'Cumhuriyet Ortaokulu');
  const [optionCount, setOptionCount] = useState<number>(4); // 4 or 5
  const [layoutMode, setLayoutMode] = useState<'single' | 'double'>('double'); // 1 or 2 per A4
  const [showIdGrid, setShowIdGrid] = useState<boolean>(true);

  // Inline custom school addition
  const [isAddingSchool, setIsAddingSchool] = useState(false);
  const [newSchoolInput, setNewSchoolInput] = useState('');

  const handleCreateCustomSchool = () => {
    const trimmed = newSchoolInput.trim();
    if (!trimmed) return;
    addCustomSchool(trimmed);
    setSchoolName(trimmed);
    setNewSchoolInput('');
    setIsAddingSchool(false);
    showToast(`"${trimmed}" okulu eklendi ve seçildi.`, 'success');
  };

  const STANDARD_BRANCHES = [
    'Matematik',
    'Türkçe',
    'Fen Bilimleri',
    'Sosyal Bilgiler',
    'T.C. İnkılap Tarihi',
    'İngilizce',
    'Din Kültürü',
    'Fizik',
    'Kimya',
    'Biyoloji',
    'Tarih',
    'Coğrafya',
    'Edebiyat',
  ];

  const selectableBranches = Array.from(
    new Set([...teacherBranches, ...STANDARD_BRANCHES])
  );

  // Subject sections list (allows 1 or multiple subjects on the same sheet!)
  const [sections, setSections] = useState<SheetSubjectSection[]>(() => {
    const firstBr = teacherBranches[0] || 'Matematik';
    const secondBr = teacherBranches[1] || (firstBr === 'Fen Bilimleri' ? 'Matematik' : 'Fen Bilimleri');
    return [
      { id: 'sec_1', name: firstBr, questionCount: 20 },
      { id: 'sec_2', name: secondBr, questionCount: 20 },
    ];
  });

  const [newSubjectName, setNewSubjectName] = useState(selectableBranches[0] || 'Matematik');
  const [newSubjectCount, setNewSubjectCount] = useState(15);
  const [isAddingSection, setIsAddingSection] = useState(false);

  useEffect(() => {
    if (selectableBranches.length > 0 && !selectableBranches.includes(newSubjectName)) {
      setNewSubjectName(selectableBranches[0]);
    }
  }, [teacherBranches.join('|')]);

  const options = optionCount === 5 ? ['A', 'B', 'C', 'D', 'E'] : ['A', 'B', 'C', 'D'];
  const booklets = ['A', 'B', 'C', 'D'];
  const idDigits = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
  const idColumns = 4;

  // Responsive mobile fit scale for A4 optical sheet preview
  const previewContainerRef = useRef<HTMLDivElement>(null);
  const sheetInnerRef = useRef<HTMLDivElement>(null);
  const [sheetFitScale, setSheetFitScale] = useState(1);
  const [sheetNaturalHeight, setSheetNaturalHeight] = useState(1123);

  useEffect(() => {
    const container = previewContainerRef.current;
    if (!container) return;

    const updateScale = () => {
      const available = container.clientWidth;
      if (!available) return;
      const computed = Math.min(1, Math.max(0.32, (available - 16) / A4_WIDTH_PX));
      setSheetFitScale(Number(computed.toFixed(3)));
    };

    updateScale();
    const ro = new ResizeObserver(updateScale);
    ro.observe(container);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const inner = sheetInnerRef.current;
    if (!inner) return;

    const updateHeight = () => {
      if (inner.offsetHeight) setSheetNaturalHeight(inner.offsetHeight);
    };

    updateHeight();
    const ro = new ResizeObserver(updateHeight);
    ro.observe(inner);
    return () => ro.disconnect();
  }, [sections, layoutMode, showIdGrid, optionCount, examTitle, schoolName]);

  // Robust print function with isolated iframe cloning active Tailwind v4 styles + exact print rules
  const handlePrint = () => {
    try {
      const printableElem = document.getElementById('printable-optical-sheets');
      if (!printableElem) {
        window.print();
        return;
      }

      const printIframe = document.createElement('iframe');
      printIframe.style.position = 'fixed';
      printIframe.style.right = '0';
      printIframe.style.bottom = '0';
      printIframe.style.width = '0';
      printIframe.style.height = '0';
      printIframe.style.border = '0';
      document.body.appendChild(printIframe);

      const doc = printIframe.contentWindow?.document;
      if (doc) {
        // Clone current app stylesheets (Tailwind v4 compiled CSS + fonts)
        const headStyleTags = Array.from(
          document.querySelectorAll('head style, head link[rel="stylesheet"]')
        )
          .map((el) => el.outerHTML)
          .join('\n');

        doc.open();
        doc.write(`
          <!DOCTYPE html>
          <html lang="tr">
            <head>
              <base href="${window.location.origin}/" />
              <title>${examTitle}</title>
              <meta charset="utf-8" />
              ${headStyleTags}
              <style>
                @page { size: A4 portrait; margin: 6mm; }
                * {
                  box-sizing: border-box;
                  -webkit-print-color-adjust: exact !important;
                  print-color-adjust: exact !important;
                }
                html, body {
                  margin: 0 !important;
                  padding: 0 !important;
                  background: #ffffff !important;
                  color: #0f172a !important;
                  font-family: 'Plus Jakarta Sans', -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
                }
                .no-print { display: none !important; }
                .print-break-inside-avoid { break-inside: avoid; page-break-inside: avoid; }
                #printable-optical-sheets {
                  width: 100% !important;
                  max-width: 198mm !important;
                  margin: 0 auto !important;
                  padding: 0 !important;
                  box-shadow: none !important;
                  background: #ffffff !important;
                }
                .omr-double-stack {
                  display: flex !important;
                  flex-direction: column !important;
                  gap: 4mm !important;
                }
                .omr-cut-divider {
                  border-top: 1px dashed #64748b !important;
                  margin: 0 !important;
                  padding-top: 1mm !important;
                  text-align: center !important;
                  font-size: 8px !important;
                  color: #64748b !important;
                  line-height: 1 !important;
                }
              </style>
            </head>
            <body>
              ${printableElem.outerHTML}
            </body>
          </html>
        `);
        doc.close();

        let printed = false;
        const triggerPrint = () => {
          if (printed) return;
          printed = true;
          printIframe.contentWindow?.focus();
          printIframe.contentWindow?.print();
          setTimeout(() => {
            if (document.body.contains(printIframe)) {
              document.body.removeChild(printIframe);
            }
          }, 3000);
        };

        const linkEls = Array.from(doc.querySelectorAll('link[rel="stylesheet"]'));
        if (linkEls.length === 0) {
          setTimeout(triggerPrint, 250);
        } else {
          let loaded = 0;
          const onAssetDone = () => {
            loaded++;
            if (loaded >= linkEls.length) {
              setTimeout(triggerPrint, 180);
            }
          };
          linkEls.forEach((lk) => {
            lk.addEventListener('load', onAssetDone);
            lk.addEventListener('error', onAssetDone);
          });
          // Fallback safety timer if browser caches stylesheet without firing load
          setTimeout(triggerPrint, 900);
        }

        showToast('Yazdırma penceresi açıldı.', 'info');
        return;
      }
    } catch (e) {
      console.warn('Iframe print error, falling back to window.print():', e);
    }

    window.print();
  };

  // High Resolution A4 PNG / PDF-ready Image Exporter (1240 x 1754px @ ~150dpi)
  const handleDownloadImage = () => {
    try {
      const canvas = document.createElement('canvas');
      canvas.width = 1240;
      canvas.height = 1754;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, canvas.width, canvas.height);

      const formsCount = layoutMode === 'double' ? 2 : 1;
      const paddingX = 34;
      const paddingY = 28;
      const formGap = 36;
      const formWidth = canvas.width - paddingX * 2;
      const formHeight = layoutMode === 'double'
        ? Math.floor((canvas.height - paddingY * 2 - formGap) / 2)
        : canvas.height - paddingY * 2;

      for (let f = 0; f < formsCount; f++) {
        const formY = paddingY + f * (formHeight + formGap);

        // Cut divider line between forms in double mode
        if (layoutMode === 'double' && f === 1) {
          const cutY = formY - formGap / 2;
          ctx.save();
          ctx.setLineDash([8, 6]);
          ctx.strokeStyle = '#94A3B8';
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.moveTo(paddingX, cutY);
          ctx.lineTo(canvas.width - paddingX, cutY);
          ctx.stroke();
          ctx.restore();
        }

        // Outer sheet border
        ctx.strokeStyle = '#0F172A';
        ctx.lineWidth = 3;
        ctx.strokeRect(paddingX, formY, formWidth, formHeight);

        // Corner fiducial squares
        const mSize = 18;
        ctx.fillStyle = '#020617';
        ctx.fillRect(paddingX + 10, formY + 10, mSize, mSize);
        ctx.fillRect(paddingX + formWidth - 10 - mSize, formY + 10, mSize, mSize);
        ctx.fillRect(paddingX + 10, formY + formHeight - 10 - mSize, mSize, mSize);
        ctx.fillRect(paddingX + formWidth - 10 - mSize, formY + formHeight - 10 - mSize, mSize, mSize);

        // Header Title
        ctx.fillStyle = '#0F172A';
        ctx.font = 'bold 19px "Plus Jakarta Sans", sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(examTitle.toUpperCase(), canvas.width / 2, formY + 34);

        ctx.fillStyle = '#475569';
        ctx.font = 'bold 13px "Plus Jakarta Sans", sans-serif';
        ctx.fillText(`${schoolName} · Toplam ${totalQuestions} Soru · Kitapçık: A/B/C/D`, canvas.width / 2, formY + 54);

        ctx.beginPath();
        ctx.moveTo(paddingX + 16, formY + 66);
        ctx.lineTo(paddingX + formWidth - 16, formY + 66);
        ctx.strokeStyle = '#0F172A';
        ctx.lineWidth = 2;
        ctx.stroke();

        // Student Info Box (left)
        const leftX = paddingX + 24;
        const boxRightEdge = showIdGrid ? paddingX + formWidth * 0.56 : paddingX + formWidth - 24;
        const infoBoxW = boxRightEdge - leftX;

        ctx.fillStyle = '#334155';
        ctx.font = 'bold 11px "Plus Jakarta Sans", sans-serif';
        ctx.textAlign = 'left';
        ctx.fillText('ÖĞRENCİ ADI SOYADI:', leftX, formY + 86);
        ctx.strokeStyle = '#94A3B8';
        ctx.lineWidth = 1.5;
        ctx.strokeRect(leftX, formY + 92, infoBoxW, 24);

        ctx.fillText('SINIF / ŞUBE:', leftX, formY + 134);
        ctx.fillText('TARİH:', leftX + infoBoxW * 0.52, formY + 134);
        ctx.strokeRect(leftX, formY + 140, infoBoxW * 0.48, 22);
        ctx.strokeRect(leftX + infoBoxW * 0.52, formY + 140, infoBoxW * 0.48, 22);

        // Booklet selection
        ctx.fillStyle = '#0F172A';
        ctx.fillText('KİTAPÇIK TÜRÜ:', leftX, formY + 186);
        booklets.forEach((b, bIdx) => {
          const bx = leftX + 122 + bIdx * 34;
          const by = formY + 182;
          ctx.strokeStyle = '#0F172A';
          ctx.lineWidth = 1.75;
          ctx.beginPath();
          ctx.arc(bx, by, 10, 0, Math.PI * 2);
          ctx.stroke();
          ctx.font = 'bold 11px sans-serif';
          ctx.textAlign = 'center';
          ctx.fillStyle = '#0F172A';
          ctx.fillText(b, bx, by + 4);
        });

        // Student ID Grid (right)
        let infoSectionBottom = formY + 210;
        if (showIdGrid) {
          const idAreaX = paddingX + formWidth * 0.60;
          ctx.beginPath();
          ctx.moveTo(idAreaX - 18, formY + 72);
          ctx.lineTo(idAreaX - 18, formY + 266);
          ctx.strokeStyle = '#CBD5E1';
          ctx.lineWidth = 1.5;
          ctx.stroke();

          ctx.textAlign = 'left';
          ctx.fillStyle = '#0F172A';
          ctx.font = 'bold 11px sans-serif';
          ctx.fillText('ÖĞRENCİ NUMARASI (KODLAYINIZ)', idAreaX, formY + 86);

          for (let col = 0; col < 4; col++) {
            const colX = idAreaX + col * 30;
            ctx.strokeStyle = '#475569';
            ctx.lineWidth = 1.5;
            ctx.strokeRect(colX, formY + 94, 22, 18);

            for (let row = 0; row < 10; row++) {
              const digitY = formY + 124 + row * 14.5;
              ctx.strokeStyle = '#334155';
              ctx.lineWidth = 1.2;
              ctx.beginPath();
              ctx.arc(colX + 11, digitY, 6, 0, Math.PI * 2);
              ctx.stroke();
              ctx.fillStyle = '#334155';
              ctx.font = 'bold 8.5px monospace';
              ctx.textAlign = 'center';
              ctx.fillText(row.toString(), colX + 11, digitY + 3);
            }
          }
          infoSectionBottom = formY + 272;
        }

        // Horizontal divider below info section
        ctx.beginPath();
        ctx.moveTo(paddingX + 16, infoSectionBottom);
        ctx.lineTo(paddingX + formWidth - 16, infoSectionBottom);
        ctx.strokeStyle = '#CBD5E1';
        ctx.lineWidth = 1.5;
        ctx.stroke();

        // Subject sections grid (up to 3 columns per row, wrapped into rows if >3 sections)
        const secAreaTop = infoSectionBottom + 12;
        const secAreaBottom = formY + formHeight - 36;
        const availableH = Math.max(120, secAreaBottom - secAreaTop);

        const numCols = Math.min(Math.max(sections.length, 1), 3);
        const numSecRows = Math.ceil(sections.length / numCols);
        const rowGap = 14;
        const colGap = 16;
        const innerW = formWidth - 48;
        const cardW = (innerW - colGap * (numCols - 1)) / numCols;
        const cardH = (availableH - rowGap * (numSecRows - 1)) / numSecRows;

        sections.forEach((sec, sIdx) => {
          const secRowIdx = Math.floor(sIdx / numCols);
          const secColIdx = sIdx % numCols;
          const boxX = paddingX + 24 + secColIdx * (cardW + colGap);
          const boxY = secAreaTop + secRowIdx * (cardH + rowGap);

          // OUTER FRAME FOR THIS SUBJECT MARKING AREA
          ctx.fillStyle = '#FFFFFF';
          ctx.fillRect(boxX, boxY, cardW, cardH);
          ctx.strokeStyle = '#0F172A';
          ctx.lineWidth = 2.2;
          ctx.strokeRect(boxX, boxY, cardW, cardH);

          // Dark Section Header Bar
          const headerH = 26;
          ctx.fillStyle = '#0F172A';
          ctx.fillRect(boxX, boxY, cardW, headerH);
          ctx.fillStyle = '#FFFFFF';
          ctx.font = 'bold 12px "Plus Jakarta Sans", sans-serif';
          ctx.textAlign = 'left';
          ctx.fillText(sec.name.toUpperCase(), boxX + 10, boxY + 17);
          ctx.font = 'bold 11px monospace';
          ctx.textAlign = 'right';
          ctx.fillText(`${sec.questionCount} SORU`, boxX + cardW - 10, boxY + 17);

          // Determine if we split into 2 internal sub-columns inside this subject frame
          const splitThreshold = layoutMode === 'double' ? 10 : 25;
          const subCols = sec.questionCount > splitThreshold ? 2 : 1;
          const rowsInSubCol = Math.ceil(sec.questionCount / subCols);

          const contentTop = boxY + headerH + 10;
          const contentBottom = boxY + cardH - 8;
          const usableRowH = Math.max(12, contentBottom - contentTop);
          const rowStep = Math.min(layoutMode === 'double' ? 24 : 26, usableRowH / Math.max(rowsInSubCol, 1));
          const subColW = (cardW - 16) / subCols;
          const bubbleR = Math.min(8.5, Math.max(5.5, rowStep * 0.36));
          const bubbleGap = optionCount === 5 ? Math.min(20, (subColW - 38) / 5) : Math.min(24, (subColW - 38) / 4);

          if (subCols === 2) {
            ctx.save();
            ctx.setLineDash([4, 4]);
            ctx.strokeStyle = '#CBD5E1';
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(boxX + cardW / 2, boxY + headerH + 4);
            ctx.lineTo(boxX + cardW / 2, boxY + cardH - 4);
            ctx.stroke();
            ctx.restore();
          }

          for (let q = 1; q <= sec.questionCount; q++) {
            const scIdx = q <= rowsInSubCol ? 0 : 1;
            const localR = scIdx === 0 ? q - 1 : q - 1 - rowsInSubCol;
            const qCenterY = contentTop + localR * rowStep + rowStep * 0.45;
            const subStartX = boxX + 8 + scIdx * subColW;

            // Subtle guide line every 5 questions for student ease
            if ((localR + 1) % 5 === 0 && localR + 1 < rowsInSubCol) {
              ctx.beginPath();
              ctx.moveTo(subStartX + 4, qCenterY + rowStep * 0.5);
              ctx.lineTo(subStartX + subColW - 6, qCenterY + rowStep * 0.5);
              ctx.strokeStyle = '#E2E8F0';
              ctx.lineWidth = 1;
              ctx.stroke();
            }

            ctx.font = 'bold 10px monospace';
            ctx.fillStyle = '#0F172A';
            ctx.textAlign = 'right';
            ctx.fillText(`${q}.`, subStartX + 24, qCenterY + 3.5);

            options.forEach((opt, oIdx) => {
              const bx = subStartX + 36 + oIdx * bubbleGap;
              const by = qCenterY;
              ctx.strokeStyle = '#1E293B';
              ctx.lineWidth = 1.4;
              ctx.beginPath();
              ctx.arc(bx, by, bubbleR, 0, Math.PI * 2);
              ctx.stroke();

              ctx.fillStyle = '#1E293B';
              ctx.font = `bold ${Math.max(8, Math.round(bubbleR * 1.05))}px sans-serif`;
              ctx.textAlign = 'center';
              ctx.fillText(opt, bx, by + 3);
            });
          }
        });

        // Footer inside sheet
        ctx.fillStyle = '#64748B';
        ctx.font = '10px monospace';
        ctx.textAlign = 'left';
        ctx.fillText('testimgeldi Multi-OMR Engine', paddingX + 24, formY + formHeight - 12);
        ctx.textAlign = 'right';
        ctx.fillText('www.testimgeldi.com', paddingX + formWidth - 24, formY + formHeight - 12);
      }

      const link = document.createElement('a');
      link.download = `testimgeldi-optik-form-${Date.now()}.png`;
      link.href = canvas.toDataURL('image/png');
      link.click();
      showToast('A4 Yüksek Kalite Optik Form Resmi (PNG/PDF Baskı Hazır) İndirildi!', 'success');
    } catch (err) {
      console.error('Download error:', err);
      showToast('İndirme sırasında hata oluştu.', 'error');
    }
  };

  const handleAddSection = () => {
    const targetName = newSubjectName.trim() || selectableBranches[0] || 'Matematik';
    const newSec: SheetSubjectSection = {
      id: 'sec_' + Date.now(),
      name: targetName,
      questionCount: Number(newSubjectCount) || 15,
    };
    setSections([...sections, newSec]);
    setNewSubjectName(selectableBranches[0] || 'Matematik');
    setIsAddingSection(false);
  };

  const handleRemoveSection = (id: string) => {
    if (sections.length <= 1) return;
    setSections(sections.filter((s) => s.id !== id));
  };

  const totalQuestions = sections.reduce((sum, s) => sum + s.questionCount, 0);

  // Render an individual optical form (identical on screen preview and in print/PDF)
  const renderSingleSheet = (formIdx: number) => {
    const isDouble = layoutMode === 'double';
    const gridCols = Math.min(Math.max(sections.length, 1), 3);
    const splitThreshold = isDouble ? 10 : 25;
    const isUltraDense = isDouble && gridCols >= 3 && optionCount === 5;

    return (
      <div
        key={formIdx}
        className="bg-white rounded-none relative text-slate-900 select-none print-break-inside-avoid"
        style={{
          border: '2px solid #0f172a',
          padding: isDouble ? '10px 14px' : '16px 20px',
          minHeight: isDouble ? '126mm' : '268mm',
          backgroundColor: '#ffffff',
          color: '#0f172a',
        }}
      >
        {/* Corner fiducial markers for OMR readers (SVG ensures they always print even without background graphics) */}
        {[
          { top: '6px', left: '6px' },
          { top: '6px', right: '6px' },
          { bottom: '6px', left: '6px' },
          { bottom: '6px', right: '6px' },
        ].map((pos, idx) => (
          <div
            key={idx}
            style={{
              position: 'absolute',
              ...pos,
              width: isDouble ? '12px' : '16px',
              height: isDouble ? '12px' : '16px',
              border: `${isDouble ? 6 : 8}px solid #020617`,
              backgroundColor: '#020617',
            }}
          />
        ))}

        {/* Header */}
        <div
          style={{
            textAlign: 'center',
            paddingBottom: isDouble ? '6px' : '10px',
            borderBottom: '2px solid #0f172a',
            marginBottom: isDouble ? '8px' : '12px',
          }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              padding: '0 20px',
            }}
          >
            <span
              style={{
                fontSize: '9px',
                fontFamily: 'monospace',
                letterSpacing: '0.08em',
                color: '#475569',
                fontWeight: 700,
                textTransform: 'uppercase',
              }}
            >
              TC-OMR-MULTI
            </span>
            <div style={{ textAlign: 'center' }}>
              <h2
                style={{
                  margin: 0,
                  fontSize: isDouble ? '12px' : '14px',
                  fontWeight: 800,
                  textTransform: 'uppercase',
                  letterSpacing: '-0.01em',
                  color: '#0f172a',
                }}
              >
                {examTitle}
              </h2>
              <span
                style={{
                  display: 'block',
                  fontSize: isDouble ? '10px' : '11px',
                  fontWeight: 600,
                  color: '#475569',
                }}
              >
                {schoolName} · Toplam {totalQuestions} Soru
              </span>
            </div>
            <span
              style={{
                fontSize: '9px',
                fontFamily: 'monospace',
                color: '#475569',
                fontWeight: 700,
              }}
            >
              A4 BASKI
            </span>
          </div>
        </div>

        {/* Top Info Grid: Student Name & Student ID Bubble Matrix & Booklet */}
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: showIdGrid ? '1.15fr 0.85fr' : '1fr',
            gap: isDouble ? '10px' : '16px',
            paddingBottom: isDouble ? '6px' : '10px',
            borderBottom: '1px solid #cbd5e1',
            marginBottom: isDouble ? '8px' : '12px',
            fontSize: '11px',
          }}
        >
          {/* Left: Written Student info & Booklet */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: isDouble ? '5px' : '8px' }}>
            <div>
              <span
                style={{
                  display: 'block',
                  fontSize: '9.5px',
                  textTransform: 'uppercase',
                  fontWeight: 700,
                  color: '#334155',
                  marginBottom: '2px',
                }}
              >
                Öğrenci Adı Soyadı:
              </span>
              <div
                style={{
                  height: isDouble ? '20px' : '24px',
                  border: '1px solid #94a3b8',
                  backgroundColor: '#f8fafc',
                }}
              >
                &nbsp;
              </div>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
              <div>
                <span
                  style={{
                    display: 'block',
                    fontSize: '9.5px',
                    textTransform: 'uppercase',
                    fontWeight: 700,
                    color: '#334155',
                    marginBottom: '2px',
                  }}
                >
                  Sınıf / Şube:
                </span>
                <div
                  style={{
                    height: isDouble ? '18px' : '22px',
                    border: '1px solid #94a3b8',
                    backgroundColor: '#f8fafc',
                  }}
                />
              </div>
              <div>
                <span
                  style={{
                    display: 'block',
                    fontSize: '9.5px',
                    textTransform: 'uppercase',
                    fontWeight: 700,
                    color: '#334155',
                    marginBottom: '2px',
                  }}
                >
                  Tarih:
                </span>
                <div
                  style={{
                    height: isDouble ? '18px' : '22px',
                    border: '1px solid #94a3b8',
                    backgroundColor: '#f8fafc',
                  }}
                />
              </div>
            </div>

            {/* Booklet Selection */}
            <div style={{ paddingTop: '2px' }}>
              <span
                style={{
                  display: 'block',
                  fontSize: '9.5px',
                  textTransform: 'uppercase',
                  fontWeight: 700,
                  color: '#1e293b',
                  marginBottom: '3px',
                }}
              >
                Kitapçık Türü
              </span>
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                {booklets.map((b) => (
                  <div key={b} style={{ display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
                    <span style={{ fontSize: '9px', fontWeight: 700, color: '#334155', marginBottom: '1px' }}>{b}</span>
                    <div
                      style={{
                        width: isDouble ? '17px' : '20px',
                        height: isDouble ? '17px' : '20px',
                        borderRadius: '9999px',
                        border: '1.5px solid #0f172a',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        fontWeight: 700,
                        fontSize: '8.5px',
                        color: '#334155',
                        backgroundColor: '#ffffff',
                      }}
                    >
                      {b}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>

          {/* Right: Student ID Coding Grid */}
          {showIdGrid && (
            <div style={{ borderLeft: '1px solid #cbd5e1', paddingLeft: isDouble ? '10px' : '14px' }}>
              <div
                style={{
                  fontSize: '9.5px',
                  fontWeight: 700,
                  textTransform: 'uppercase',
                  color: '#1e293b',
                  marginBottom: '3px',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                }}
              >
                <span>Öğrenci Numarası</span>
                <span style={{ fontSize: '8.5px', fontWeight: 400, color: '#64748b' }}>(Kodlayınız)</span>
              </div>
              <div style={{ display: 'flex', gap: '5px', marginBottom: '3px' }}>
                {Array.from({ length: idColumns }).map((_, cIdx) => (
                  <div
                    key={cIdx}
                    style={{
                      width: isDouble ? '18px' : '20px',
                      height: isDouble ? '15px' : '18px',
                      border: '1px solid #475569',
                      backgroundColor: '#f1f5f9',
                    }}
                  />
                ))}
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: isDouble ? '1.5px' : '2px' }}>
                {idDigits.map((digit) => (
                  <div key={digit} style={{ display: 'flex', gap: '5px', alignItems: 'center' }}>
                    {Array.from({ length: idColumns }).map((_, cIdx) => (
                      <div
                        key={cIdx}
                        style={{
                          width: isDouble ? '18px' : '20px',
                          height: isDouble ? '11.5px' : '14px',
                          borderRadius: '9999px',
                          border: '1px solid #334155',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          fontSize: isDouble ? '7.5px' : '8px',
                          fontFamily: 'monospace',
                          fontWeight: 600,
                          color: '#334155',
                          backgroundColor: '#ffffff',
                        }}
                      >
                        {digit}
                      </div>
                    ))}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* MULTI-SUBJECT SECTIONS GRID (Side-by-Side on BOTH Screen & Print, each framed clearly) */}
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: `repeat(${gridCols}, minmax(0, 1fr))`,
            gap: isDouble ? '8px' : '12px',
            alignItems: 'start',
          }}
        >
          {sections.map((sec) => {
            const subCols = sec.questionCount > splitThreshold ? 2 : 1;
            const rowsPerSubCol = Math.ceil(sec.questionCount / subCols);

            return (
              <div
                key={sec.id}
                className="print-break-inside-avoid"
                style={{
                  border: '1.75px solid #0f172a',
                  backgroundColor: '#ffffff',
                  padding: isDouble ? '5px 7px' : '8px 10px',
                }}
              >
                {/* Branch Header */}
                <div
                  style={{
                    backgroundColor: '#0f172a',
                    color: '#ffffff',
                    padding: isDouble ? '3px 6px' : '4px 8px',
                    fontWeight: 700,
                    textTransform: 'uppercase',
                    fontSize: isDouble ? '9.5px' : '10.5px',
                    letterSpacing: '0.03em',
                    marginBottom: isDouble ? '4px' : '7px',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    borderBottom: '1px solid #0f172a',
                  }}
                >
                  <span>{sec.name}</span>
                  <span style={{ fontFamily: 'monospace', fontSize: isDouble ? '8.5px' : '9.5px', fontWeight: 500 }}>
                    {sec.questionCount} Soru
                  </span>
                </div>

                {/* Question Bubble Columns inside the framed branch box */}
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: subCols === 2 ? '1fr 1fr' : '1fr',
                    gap: subCols === 2 ? (isDouble ? '6px' : '10px') : '0px',
                  }}
                >
                  {Array.from({ length: subCols }).map((_, subColIdx) => {
                    const startQ = subColIdx * rowsPerSubCol + 1;
                    const endQ = Math.min(sec.questionCount, (subColIdx + 1) * rowsPerSubCol);
                    const countInSub = Math.max(0, endQ - startQ + 1);

                    return (
                      <div
                        key={subColIdx}
                        style={{
                          display: 'flex',
                          flexDirection: 'column',
                          gap: isDouble ? '2px' : '3px',
                          borderLeft: subColIdx === 1 ? '1px dashed #cbd5e1' : 'none',
                          paddingLeft: subColIdx === 1 ? (isDouble ? '6px' : '10px') : '0px',
                        }}
                      >
                        {Array.from({ length: countInSub }).map((__, rIdx) => {
                          const qNum = startQ + rIdx;
                          const isGroupEnd = (rIdx + 1) % 5 === 0 && rIdx + 1 < countInSub;
                          return (
                            <div
                              key={qNum}
                              style={{
                                display: 'flex',
                                alignItems: 'center',
                                gap: isDouble ? '4px' : '6px',
                                paddingTop: '1px',
                                paddingBottom: isGroupEnd ? (isDouble ? '3px' : '4px') : '1px',
                                borderBottom: isGroupEnd ? '1px solid #e2e8f0' : 'none',
                              }}
                            >
                              <span
                                style={{
                                  width: isUltraDense ? '16px' : isDouble ? '18px' : '22px',
                                  textAlign: 'right',
                                  fontFamily: 'monospace',
                                  fontWeight: 700,
                                  color: '#0f172a',
                                  fontSize: isUltraDense ? '8px' : isDouble ? '9px' : '10px',
                                  fontVariantNumeric: 'tabular-nums',
                                  flexShrink: 0,
                                }}
                              >
                                {qNum}.
                              </span>
                              <div style={{ display: 'flex', alignItems: 'center', gap: isUltraDense ? '1.5px' : isDouble ? '3px' : '4px' }}>
                                {options.map((opt) => (
                                  <div
                                    key={opt}
                                    style={{
                                      width: isUltraDense ? '12.5px' : isDouble ? '14px' : '16px',
                                      height: isUltraDense ? '12.5px' : isDouble ? '14px' : '16px',
                                      borderRadius: '9999px',
                                      border: '1.25px solid #1e293b',
                                      display: 'flex',
                                      alignItems: 'center',
                                      justifyContent: 'center',
                                      fontSize: isUltraDense ? '7.5px' : isDouble ? '8px' : '9px',
                                      fontWeight: 700,
                                      color: '#1e293b',
                                      backgroundColor: '#ffffff',
                                      lineHeight: 1,
                                    }}
                                  >
                                    {opt}
                                  </div>
                                ))}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>

        {/* Optical Footer instruction */}
        <div
          style={{
            marginTop: isDouble ? '7px' : '14px',
            paddingTop: isDouble ? '4px' : '6px',
            borderTop: '1px solid #cbd5e1',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            fontSize: '8.5px',
            color: '#64748b',
            fontFamily: 'monospace',
          }}
        >
          <span>testimgeldi Multi-OMR Engine © 2026</span>
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
            <span>Doğru:</span>
            <div
              style={{
                width: '10px',
                height: '10px',
                borderRadius: '9999px',
                backgroundColor: '#0f172a',
                border: '5px solid #0f172a',
              }}
            />
            <span>Hatalı:</span>
            <span style={{ textDecoration: 'line-through' }}>✕</span>
          </div>
          <span>www.testimgeldi.com</span>
        </div>
      </div>
    );
  };

  return (
    <div className="max-w-7xl mx-auto px-3 sm:px-6 lg:px-8 py-5 sm:py-8">
      {/* Control Panel */}
      <div className="no-print bg-white rounded-xl border border-slate-200 p-4 sm:p-6 mb-6 sm:mb-8 shadow-xs space-y-5 sm:space-y-6">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 pb-4 border-b border-slate-100">
          <div>
            <h1 className="text-lg sm:text-xl font-bold text-slate-900 flex items-center gap-2">
              <Printer className="w-5 h-5 text-indigo-600 shrink-0" />
              <span>Çoklu Ders Optik Form Şablonu Oluşturucu &amp; Yazdır</span>
            </h1>
            <p className="text-xs text-slate-500 mt-1">
              Tek bir optik kağıda birden fazla ders (Matematik, Fizik, Türkçe vb.) ekleyerek çerçeveli A4 baskıya uygun çıktı alın.
            </p>
          </div>

          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5 shrink-0">
            <button
              onClick={handleDownloadImage}
              className="w-full sm:w-auto px-4 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold rounded-lg shadow-sm transition-colors flex items-center justify-center gap-2 cursor-pointer min-h-[42px]"
              title="Yüksek çözünürlüklü A4 PNG olarak doğrudan bilgisayarınıza indirin"
            >
              <Download className="w-4 h-4 shrink-0" />
              <span>Optik Formu İndir (A4 PNG)</span>
            </button>

            <button
              onClick={handlePrint}
              className="w-full sm:w-auto px-4 py-2.5 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold rounded-lg shadow-sm transition-colors flex items-center justify-center gap-2 cursor-pointer min-h-[42px]"
            >
              <Printer className="w-4 h-4 shrink-0" />
              <span>Yazdır / PDF Olarak Kaydet</span>
            </button>
          </div>
        </div>

        {/* Basic Settings */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 text-xs">
          <div>
            <label className="block font-semibold text-slate-700 mb-1">Sınav / Form Başlığı</label>
            <input
              type="text"
              value={examTitle}
              onChange={(e) => setExamTitle(e.target.value)}
              className="w-full px-3 py-1.5 border border-slate-300 rounded-lg text-xs"
            />
          </div>

          <div>
            <div className="flex items-center justify-between mb-1">
              <label className="font-semibold text-slate-700">Okul Adı</label>
              {!isAddingSchool && (
                <button
                  type="button"
                  onClick={() => setIsAddingSchool(true)}
                  className="text-[11px] text-indigo-600 hover:text-indigo-800 font-medium flex items-center gap-0.5 cursor-pointer"
                >
                  <Plus className="w-3 h-3" /> Yeni Ekle
                </button>
              )}
            </div>

            {isAddingSchool ? (
              <div className="flex gap-1.5">
                <input
                  type="text"
                  value={newSchoolInput}
                  onChange={(e) => setNewSchoolInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      handleCreateCustomSchool();
                    }
                  }}
                  placeholder="Yeni Okul Adı"
                  className="flex-1 px-2.5 py-1 text-xs border border-indigo-400 rounded-lg focus:outline-none"
                />
                <button
                  type="button"
                  onClick={handleCreateCustomSchool}
                  className="px-2 py-1 bg-indigo-600 text-white rounded text-xs font-bold"
                >
                  Ekle
                </button>
                <button
                  type="button"
                  onClick={() => setIsAddingSchool(false)}
                  className="px-1.5 py-1 text-slate-400 hover:text-slate-600 text-xs"
                >
                  ✕
                </button>
              </div>
            ) : (
              <select
                value={schoolName}
                onChange={(e) => setSchoolName(e.target.value)}
                className="w-full px-3 py-1.5 border border-slate-300 rounded-lg text-xs bg-white"
              >
                {teacherSchools.map((sch) => (
                  <option key={sch} value={sch}>{sch}</option>
                ))}
              </select>
            )}
          </div>

          <div>
            <label className="block font-semibold text-slate-700 mb-1">Sayfa Düzeni</label>
            <div className="flex rounded-lg border border-slate-300 p-0.5 bg-slate-50">
              <button
                type="button"
                onClick={() => setLayoutMode('double')}
                className={`flex-1 py-1 text-xs font-semibold rounded cursor-pointer ${
                  layoutMode === 'double' ? 'bg-white text-indigo-700 shadow-xs' : 'text-slate-600'
                }`}
              >
                1 Sayfada 2 Form (Tasarruflu)
              </button>
              <button
                type="button"
                onClick={() => setLayoutMode('single')}
                className={`flex-1 py-1 text-xs font-semibold rounded cursor-pointer ${
                  layoutMode === 'single' ? 'bg-white text-indigo-700 shadow-xs' : 'text-slate-600'
                }`}
              >
                Tam Sayfa (1 Form)
              </button>
            </div>
          </div>
        </div>

        {/* Option count & Student ID grid quick controls */}
        <div className="flex flex-wrap items-center gap-4 text-xs pt-1">
          <div className="flex items-center gap-2">
            <span className="font-semibold text-slate-700">Şık Sayısı:</span>
            <div className="flex rounded-lg border border-slate-300 p-0.5 bg-slate-50">
              <button
                type="button"
                onClick={() => setOptionCount(4)}
                className={`px-2.5 py-1 text-xs font-semibold rounded cursor-pointer ${
                  optionCount === 4 ? 'bg-white text-indigo-700 shadow-xs' : 'text-slate-600'
                }`}
              >
                4 Şık (A-D)
              </button>
              <button
                type="button"
                onClick={() => setOptionCount(5)}
                className={`px-2.5 py-1 text-xs font-semibold rounded cursor-pointer ${
                  optionCount === 5 ? 'bg-white text-indigo-700 shadow-xs' : 'text-slate-600'
                }`}
              >
                5 Şık (A-E)
              </button>
            </div>
          </div>

          <label className="flex items-center gap-2 cursor-pointer select-none font-medium text-slate-700">
            <input
              type="checkbox"
              checked={showIdGrid}
              onChange={(e) => setShowIdGrid(e.target.checked)}
              className="rounded border-slate-300 text-indigo-600"
            />
            <span>Öğrenci Numarası Kodlama Alanı Göster</span>
          </label>
        </div>

        {/* Subject Sections Manager */}
        <div className="p-4 bg-slate-50 rounded-xl border border-slate-200 space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-slate-800 flex items-center gap-1.5">
              <Layers className="w-4 h-4 text-indigo-600" />
              Optik Formdaki Ders Bölümleri ({sections.length} Ders · Toplam {totalQuestions} Soru)
            </span>

            {!isAddingSection && (
              <button
                type="button"
                onClick={() => {
                  if (!newSubjectName || !selectableBranches.includes(newSubjectName)) {
                    setNewSubjectName(selectableBranches[0] || 'Matematik');
                  }
                  setIsAddingSection(true);
                }}
                className="px-3 py-1 bg-white border border-slate-300 hover:bg-indigo-50 text-indigo-700 font-semibold text-xs rounded-lg flex items-center gap-1 shadow-xs cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>+ Yeni Ders Ekle</span>
              </button>
            )}
          </div>

          {/* New Section Input Row */}
          {isAddingSection && (
            <div className="p-3 bg-white border border-indigo-300 rounded-lg flex flex-wrap items-center gap-3 text-xs">
              <div className="flex-1 min-w-[150px]">
                <select
                  value={newSubjectName}
                  onChange={(e) => setNewSubjectName(e.target.value)}
                  className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg text-xs bg-white font-medium"
                >
                  {selectableBranches.map((br) => (
                    <option key={br} value={br}>{br}</option>
                  ))}
                </select>
              </div>

              <div className="w-28">
                <select
                  value={newSubjectCount}
                  onChange={(e) => setNewSubjectCount(Number(e.target.value))}
                  className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg text-xs bg-white"
                >
                  {[5, 10, 15, 20, 25, 30, 40].map((c) => (
                    <option key={c} value={c}>{c} Soru</option>
                  ))}
                </select>
              </div>

              <button
                type="button"
                onClick={handleAddSection}
                className="px-3 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs rounded-lg cursor-pointer"
              >
                Dersi Ekle
              </button>
              <button
                type="button"
                onClick={() => setIsAddingSection(false)}
                className="px-2 py-1.5 text-slate-500 hover:text-slate-700 text-xs cursor-pointer"
              >
                İptal
              </button>
            </div>
          )}

          {/* List of defined subject sections */}
          <div className="flex flex-wrap gap-2 pt-1">
            {sections.map((sec) => (
              <div
                key={sec.id}
                className="flex items-center gap-2 px-3 py-1.5 bg-white border border-slate-200 rounded-lg text-xs shadow-xs"
              >
                <span className="font-bold text-slate-900">{sec.name}</span>
                <span className="text-[11px] font-mono text-indigo-700 bg-indigo-50 px-1.5 py-0.5 rounded">
                  {sec.questionCount} Soru
                </span>
                {sections.length > 1 && (
                  <button
                    type="button"
                    onClick={() => handleRemoveSection(sec.id)}
                    className="text-slate-400 hover:text-rose-600 ml-1 cursor-pointer"
                    title="Dersi Sil"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Printable Sheet Viewport */}
      <div
        ref={previewContainerRef}
        className="bg-slate-200 p-3 sm:p-6 md:p-8 rounded-xl shadow-inner max-w-4xl mx-auto overflow-hidden"
      >
        <div className="text-center text-xs text-slate-600 mb-3 no-print font-medium flex flex-wrap items-center justify-center gap-2">
          <span>A4 Baskı Çıktısı Önizlemesi ({Math.round(sheetFitScale * 100)}% ekrana sığdırıldı) · Gerçek 210mm A4 basılır.</span>
        </div>

        <div
          className="mx-auto relative"
          style={
            Math.abs(sheetFitScale - 1) < 0.005
              ? { width: '210mm' }
              : {
                  width: `${Math.round(A4_WIDTH_PX * sheetFitScale)}px`,
                  height: `${Math.round(sheetNaturalHeight * sheetFitScale)}px`,
                }
          }
        >
          <div
            ref={sheetInnerRef}
            style={
              Math.abs(sheetFitScale - 1) < 0.005
                ? { width: '210mm' }
                : {
                    width: '210mm',
                    transform: `scale(${sheetFitScale})`,
                    transformOrigin: 'top left',
                  }
            }
          >
            <div id="printable-optical-sheets" className="bg-white shadow-xl p-6" style={{ width: '210mm' }}>
              {layoutMode === 'double' ? (
                <div className="omr-double-stack flex flex-col gap-4">
                  {renderSingleSheet(1)}
                  <div className="omr-cut-divider border-t border-dashed border-slate-400 pt-1 text-center text-[9px] text-slate-500 font-mono">
                    ✂️ Buradan Kesiniz (2. Öğrenci Formu)
                  </div>
                  {renderSingleSheet(2)}
                </div>
              ) : (
                renderSingleSheet(1)
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
