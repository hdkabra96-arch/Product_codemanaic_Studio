import {
  Document,
  Paragraph,
  TextRun,
  HeadingLevel,
  Packer,
  Table,
  TableRow,
  TableCell,
  WidthType,
  BorderStyle,
  ShadingType,
  AlignmentType,
  Header,
  Footer,
  PageNumber,
  ImageRun,
  TabStopType,
  TabStopPosition,
} from 'docx';
import * as XLSX from 'xlsx';
import pptxgen from 'pptxgenjs';
import mammoth from 'mammoth';
import JSZip from 'jszip';
import { PDFDocument, PDFImage, PDFPage, StandardFonts, rgb } from 'pdf-lib';
import { extractTextFromPdf, renderPdfPageToCanvas, clonePdfBuffer, getPdfPageCount } from './pdfLibUtils';
import { pdfjsLib } from './pdfJsSetup';
import { drawSmartText, measureSmartTextWidth, wrapSmartText } from './pdfTextSupport';

export interface DocumentAnalysisResult {
  fileType: string;
  fileSize: number;
  totalPagesOrItems: number;
  itemType: 'pages' | 'slides' | 'worksheets';
  totalWords: number;
  totalCharacters: number;
  detectedTables: number;
  detectedHeadings: number;
  detectedImages: number;
  readinessScore: number; // 0 - 100
  summary: string;
  fidelityPlan: string[];
}

/**
 * Deep document inspection and pre-conversion analysis.
 * Analyzes structure, word density, tables, headings, and media before conversion.
 */
export async function analyzeDocumentForConversion(
  buffer: ArrayBuffer,
  fileType:
    | 'pdf-to-word'
    | 'pdf-to-excel'
    | 'pdf-to-powerpoint'
    | 'word-to-pdf'
    | 'excel-to-pdf'
    | 'powerpoint-to-pdf'
): Promise<DocumentAnalysisResult> {
  const fileSize = buffer.byteLength;

  // 1. Analyze PDF Inputs (PDF to Word, PDF to Excel, PDF to PowerPoint)
  if (
    fileType === 'pdf-to-word' ||
    fileType === 'pdf-to-excel' ||
    fileType === 'pdf-to-powerpoint'
  ) {
    let totalPages = 1;
    let totalWords = 0;
    let totalChars = 0;
    let detectedTables = 0;
    let detectedHeadings = 0;
    let detectedImages = 0;

    try {
      const structured = await extractStructuredPdfDoc(buffer);
      totalPages = structured.pages.length || 1;

      for (const page of structured.pages) {
        detectedImages += page.images.length;
        let i = 0;
        while (i < page.lines.length) {
          const line = page.lines[i];
          const text = line.fullText.trim();
          totalChars += text.length;
          totalWords += text.split(/\s+/).filter(Boolean).length;

          if (line.cells.length >= 2) {
            let j = i + 1;
            while (j < page.lines.length && page.lines[j].cells.length >= 2) {
              const dy = page.lines[j - 1].y - page.lines[j].y;
              if (dy >= 9 && dy <= 30) {
                j++;
              } else {
                break;
              }
            }
            if (j - i >= 2) {
              detectedTables++;
              i = j;
              continue;
            }
          }

          if (
            (/^\d+\.\s+[A-Z]/.test(text) && text.length < 80) ||
            (line.fontSize >= 14 && text.length < 60)
          ) {
            detectedHeadings++;
          }

          i++;
        }
      }
    } catch {
      const pagesText = await extractTextFromPdf(buffer);
      totalPages = pagesText.length || 1;
      for (const p of pagesText) {
        totalChars += p.text.length;
        const words = p.text.trim().split(/\s+/).filter(Boolean);
        totalWords += words.length;
        for (const line of p.lines) {
          const trimmed = line.trim();
          if (/^[A-Z0-9\s:—–-]+$/.test(trimmed) && trimmed.length < 50) {
            detectedHeadings++;
          }
        }
      }
    }

    const hasDigitalText = totalWords > 10;
    const readinessScore = hasDigitalText ? 98 : 85;

    let summary = '';
    const fidelityPlan: string[] = [];

    if (fileType === 'pdf-to-word') {
      summary = `Detected ${totalPages} PDF pages with ${totalWords.toLocaleString()} words and ${detectedHeadings} section headings.`;
      fidelityPlan.push('Reconstruct headings, body paragraphs, and structured bullet lists');
      fidelityPlan.push('Insert clean page breaks matching PDF page boundaries');
      fidelityPlan.push('Generate a 100% editable Microsoft Word (.docx) document');
    } else if (fileType === 'pdf-to-excel') {
      summary = `Detected ${totalPages} PDF pages with ${detectedTables || 1} tabular datasets ready for spreadsheet extraction.`;
      fidelityPlan.push('Parse columnar text, comma-separated tokens, and tab stops');
      fidelityPlan.push('Map each page or detected table to dedicated XLSX worksheets');
      fidelityPlan.push('Auto-format numeric columns, dates, and column widths');
    } else {
      summary = `Detected ${totalPages} PDF pages with ${totalWords.toLocaleString()} words ready for slide generation.`;
      fidelityPlan.push('Render high-resolution 16:9 widescreen presentation slides');
      fidelityPlan.push('Embed extracted text content into slide notes and presentation body');
      fidelityPlan.push('Generate standard Microsoft PowerPoint (.pptx) presentation');
    }

    return {
      fileType: 'PDF Document',
      fileSize,
      totalPagesOrItems: totalPages,
      itemType: 'pages',
      totalWords,
      totalCharacters: totalChars,
      detectedTables,
      detectedHeadings,
      detectedImages,
      readinessScore,
      summary,
      fidelityPlan,
    };
  }

  // 2. Analyze Word Input (Word to PDF)
  if (fileType === 'word-to-pdf') {
    try {
      const inputOptions: any = {
        arrayBuffer: buffer,
        buffer: typeof Buffer !== 'undefined' ? Buffer.from(buffer) : buffer,
      };
      const result = await mammoth.extractRawText(inputOptions);
      const rawText = result.value || '';
      const lines = rawText.split('\n').filter((l) => l.trim().length > 0);
      const words = rawText.trim().split(/\s+/).filter(Boolean);
      const totalWords = words.length;
      const totalChars = rawText.length;

      // Estimate pages (~300 words per standard A4 page)
      const estimatedPages = Math.max(1, Math.ceil(totalWords / 280));
      const detectedHeadings = lines.filter(
        (l) => l.trim().length < 50 && (/^[A-Z0-9\s:—–-]+$/.test(l.trim()) || /^(Chapter|\d+\.)/i.test(l.trim()))
      ).length;

      return {
        fileType: 'Word Document (.docx)',
        fileSize,
        totalPagesOrItems: estimatedPages,
        itemType: 'pages',
        totalWords,
        totalCharacters: totalChars,
        detectedTables: 0,
        detectedHeadings,
        detectedImages: 0,
        readinessScore: 99,
        summary: `Parsed Word document containing ~${totalWords.toLocaleString()} words across ${lines.length} paragraphs.`,
        fidelityPlan: [
          `Format into clean standard A4 pages (~${estimatedPages} pages)`,
          'Preserve section headings, bold titles, and line breaks',
          'Add professional typography with clean margins and footer page numbering',
        ],
      };
    } catch {
      return {
        fileType: 'Word Document (.docx)',
        fileSize,
        totalPagesOrItems: 1,
        itemType: 'pages',
        totalWords: 0,
        totalCharacters: 0,
        detectedTables: 0,
        detectedHeadings: 0,
        detectedImages: 0,
        readinessScore: 90,
        summary: 'Word (.docx) package ready for parsing and PDF generation.',
        fidelityPlan: ['Extract document text', 'Generate standardized A4 PDF layout'],
      };
    }
  }

  // 3. Analyze Excel Input (Excel to PDF)
  if (fileType === 'excel-to-pdf') {
    try {
      const workbook = XLSX.read(buffer, { type: 'array' });
      const sheetCount = workbook.SheetNames.length;
      let totalRows = 0;
      let totalCells = 0;

      for (const name of workbook.SheetNames) {
        const sheet = workbook.Sheets[name];
        const data = XLSX.utils.sheet_to_json<string[]>(sheet, { header: 1 });
        totalRows += data.length;
        data.forEach((r) => {
          totalCells += r.length;
        });
      }

      return {
        fileType: 'Excel Workbook (.xlsx / .csv)',
        fileSize,
        totalPagesOrItems: sheetCount,
        itemType: 'worksheets',
        totalWords: totalCells,
        totalCharacters: 0,
        detectedTables: sheetCount,
        detectedHeadings: sheetCount,
        detectedImages: 0,
        readinessScore: 99,
        summary: `Workbook contains ${sheetCount} worksheet(s) with ${totalRows.toLocaleString()} rows and ${totalCells.toLocaleString()} data cells.`,
        fidelityPlan: [
          'Render high-contrast landscape A4 tables for each worksheet',
          'Apply bold header styling and alternating row background grids',
          'Auto-fit column widths to prevent cell truncation',
        ],
      };
    } catch {
      return {
        fileType: 'Excel Workbook',
        fileSize,
        totalPagesOrItems: 1,
        itemType: 'worksheets',
        totalWords: 0,
        totalCharacters: 0,
        detectedTables: 1,
        detectedHeadings: 1,
        detectedImages: 0,
        readinessScore: 90,
        summary: 'Spreadsheet loaded and ready for tabular PDF rendering.',
        fidelityPlan: ['Render worksheet data into landscape PDF pages'],
      };
    }
  }

  // 4. Analyze PowerPoint Input (PowerPoint to PDF)
  try {
    const zip = await JSZip.loadAsync(buffer);
    const slideFiles = Object.keys(zip.files).filter((name) =>
      /^ppt\/slides\/slide\d+\.xml$/.test(name)
    );
    const mediaFiles = Object.keys(zip.files).filter((name) => /^ppt\/media\//.test(name));
    const totalSlides = slideFiles.length || 1;

    let totalExtractedWords = 0;
    for (const slidePath of slideFiles) {
      try {
        const xml = await zip.files[slidePath].async('string');
        const textMatches = xml.match(/<a:t>([^<]+)<\/a:t>/g) || [];
        for (const t of textMatches) {
          totalExtractedWords += t.replace(/<\/?a:t>/g, '').trim().split(/\s+/).length;
        }
      } catch {
        // ignore
      }
    }

    return {
      fileType: 'PowerPoint Presentation (.pptx)',
      fileSize,
      totalPagesOrItems: totalSlides,
      itemType: 'slides',
      totalWords: totalExtractedWords,
      totalCharacters: 0,
      detectedTables: 0,
      detectedHeadings: totalSlides,
      detectedImages: mediaFiles.length,
      readinessScore: 98,
      summary: `Presentation contains ${totalSlides} slides with ~${totalExtractedWords} words and ${mediaFiles.length} media assets.`,
      fidelityPlan: [
        'Map each slide to a widescreen landscape 16:9 presentation PDF page',
        'Format slide headers in bold with clear bullet point typography',
        'Add slide index numbering and framing borders',
      ],
    };
  } catch {
    return {
      fileType: 'PowerPoint Presentation',
      fileSize,
      totalPagesOrItems: 1,
      itemType: 'slides',
      totalWords: 0,
      totalCharacters: 0,
      detectedTables: 0,
      detectedHeadings: 1,
      detectedImages: 0,
      readinessScore: 90,
      summary: 'PowerPoint (.pptx) presentation loaded and ready for conversion.',
      fidelityPlan: ['Convert presentation slides into high-fidelity landscape PDF pages'],
    };
  }
}

interface StructuredPdfItem {
  str: string;
  x: number;
  y: number;
  w: number;
  fontSize: number;
  isBold: boolean;
  isItalic: boolean;
  fontFamily: 'Times New Roman' | 'Calibri' | 'Courier New';
  script?: 'normal' | 'super' | 'sub';
}

interface StructuredPdfSpan {
  text: string;
  isBold: boolean;
  isItalic: boolean;
  fontFamily: 'Times New Roman' | 'Calibri' | 'Courier New';
  fontSize: number;
  script: 'normal' | 'super' | 'sub';
}

interface StructuredPdfCell {
  text: string;
  x: number;
  w: number;
  fontSize: number;
  spans: StructuredPdfSpan[];
}

interface StructuredPdfLine {
  y: number;
  fontSize: number;
  xStart: number;
  xEnd: number;
  alignment: 'left' | 'center' | 'right';
  cells: StructuredPdfCell[];
  fullText: string;
}

interface StructuredPdfImage {
  yTop: number;
  yBottom: number;
  xLeft: number;
  widthPts: number;
  heightPts: number;
  alignment: 'left' | 'center' | 'right';
  pngData: Uint8Array;
}

interface StructuredPdfPage {
  pageNumber: number;
  pageWidth: number;
  pageHeight: number;
  lines: StructuredPdfLine[];
  images: StructuredPdfImage[];
}

interface StructuredPdfDoc {
  runningHeader: string;
  hasFooter: boolean;
  pages: StructuredPdfPage[];
}

function resolvePdfFontStyle(
  page: any,
  styles: Record<string, any>,
  fontName: string
): { isBold: boolean; isItalic: boolean; fontFamily: 'Times New Roman' | 'Calibri' | 'Courier New' } {
  let isBold = false;
  let isItalic = false;
  let fontObjName = '';

  try {
    const fObj = page.commonObjs?.get(fontName);
    if (fObj) {
      isBold = Boolean(fObj.bold);
      isItalic = Boolean(fObj.italic);
      fontObjName = String(fObj.name || '');
    }
  } catch {
    // ignore unresolved font lookup
  }

  const cssFamily = String(styles?.[fontName]?.fontFamily || '');
  const combined = `${fontObjName} ${cssFamily}`.toLowerCase();

  if (!isBold && /bold|black|heavy|semibold|demibold/.test(combined)) isBold = true;
  if (!isItalic && /italic|oblique/.test(combined)) isItalic = true;

  let fontFamily: 'Times New Roman' | 'Calibri' | 'Courier New' = 'Calibri';
  if (/courier|mono/.test(combined)) {
    fontFamily = 'Courier New';
  } else if (/times|serif/.test(combined) && !/sans-serif/.test(combined)) {
    fontFamily = 'Times New Roman';
  }

  return { isBold, isItalic, fontFamily };
}

async function extractPageVisualImages(
  page: any,
  pageWidth: number,
  pageHeight: number,
  rawTextItems: StructuredPdfItem[]
): Promise<StructuredPdfImage[]> {
  if (typeof document === 'undefined') return [];

  const ops = await page.getOperatorList();
  const OPS = pdfjsLib.OPS as Record<string, number>;
  const Util = pdfjsLib.Util;

  const detectedBoxes: Array<{ minX: number; minY: number; maxX: number; maxY: number; isVector: boolean }> = [];
  let ctm: number[] = [1, 0, 0, 1, 0, 0];
  const stack: number[][] = [];
  const formDepthStack: number[] = [];

  const highestTextY =
    rawTextItems.length > 0 ? Math.max(...rawTextItems.map((t) => t.y)) : 0;

  const vectorHeaderBoxes: Array<{ minX: number; minY: number; maxX: number; maxY: number }> = [];

  for (let i = 0; i < ops.fnArray.length; i++) {
    const fn = ops.fnArray[i];
    const args = ops.argsArray[i];

    if (fn === OPS.save) {
      stack.push([...ctm]);
    } else if (fn === OPS.restore) {
      ctm = stack.pop() || [1, 0, 0, 1, 0, 0];
    } else if (fn === OPS.transform && Array.isArray(args) && args.length === 6) {
      ctm = Util.transform(ctm, args);
    } else if (fn === OPS.paintFormXObjectBegin) {
      formDepthStack.push(stack.length);
      stack.push([...ctm]);
      if (Array.isArray(args) && Array.isArray(args[0]) && args[0].length === 6) {
        ctm = Util.transform(ctm, args[0]);
      }
    } else if (fn === OPS.paintFormXObjectEnd) {
      const targetDepth = formDepthStack.pop();
      if (targetDepth !== undefined) {
        while (stack.length > targetDepth + 1) stack.pop();
      }
      ctm = stack.pop() || [1, 0, 0, 1, 0, 0];
    } else if (
      fn === OPS.paintImageXObject ||
      fn === OPS.paintInlineImageXObject ||
      fn === OPS.paintImageMaskXObject
    ) {
      const corners = [
        [0, 0],
        [1, 0],
        [0, 1],
        [1, 1],
      ].map(([u, v]) => [ctm[0] * u + ctm[2] * v + ctm[4], ctm[1] * u + ctm[3] * v + ctm[5]]);

      const xs = corners.map((c) => c[0]);
      const ys = corners.map((c) => c[1]);
      const minX = Math.max(0, Math.min(...xs));
      const maxX = Math.min(pageWidth, Math.max(...xs));
      const minY = Math.max(0, Math.min(...ys));
      const maxY = Math.min(pageHeight, Math.max(...ys));
      const w = maxX - minX;
      const h = maxY - minY;

      // Ignore 1px spacers and full-page solid backgrounds
      if (w >= 12 && h >= 12 && !(w > pageWidth * 0.92 && h > pageHeight * 0.92)) {
        detectedBoxes.push({ minX, minY, maxX, maxY, isVector: false });
      }
    } else if (fn === OPS.constructPath && Array.isArray(args) && Array.isArray(args[2]) && args[2].length === 4) {
      // args[2] is path minMax [minX, minY, maxX, maxY] in current user space
      const [bx0, by0, bx1, by1] = args[2];
      if (Number.isFinite(bx0) && Number.isFinite(by0) && Number.isFinite(bx1) && Number.isFinite(by1)) {
        const corners = [
          [bx0, by0],
          [bx1, by0],
          [bx0, by1],
          [bx1, by1],
        ].map(([u, v]) => [ctm[0] * u + ctm[2] * v + ctm[4], ctm[1] * u + ctm[3] * v + ctm[5]]);
        const minX = Math.max(0, Math.min(...corners.map((c) => c[0])));
        const maxX = Math.min(pageWidth, Math.max(...corners.map((c) => c[0])));
        const minY = Math.max(0, Math.min(...corners.map((c) => c[1])));
        const maxY = Math.min(pageHeight, Math.max(...corners.map((c) => c[1])));
        const w = maxX - minX;
        const h = maxY - minY;
        // Track vector artwork positioned strictly above the first text line (e.g., school/company vector logo)
        if (minY > highestTextY + 4 && w >= 4 && h >= 4 && w < pageWidth * 0.9 && h < 200) {
          vectorHeaderBoxes.push({ minX, minY, maxX, maxY });
        }
      }
    }
  }

  // Merge overlapping/adjacent raster image boxes (or vector header logo boxes)
  const mergedBoxes: Array<{ minX: number; minY: number; maxX: number; maxY: number }> = [];
  for (const box of detectedBoxes) {
    // Skip if normal body text sits inside this image (e.g., shaded background card)
    const overlappingChars = rawTextItems
      .filter((t) => t.x >= box.minX + 2 && t.x <= box.maxX - 2 && t.y >= box.minY + 2 && t.y <= box.maxY - 2)
      .reduce((acc, t) => acc + t.str.trim().length, 0);
    if (overlappingChars > 12) continue;

    const existing = mergedBoxes.find(
      (m) =>
        !(
          box.maxX < m.minX - 6 ||
          box.minX > m.maxX + 6 ||
          box.maxY < m.minY - 6 ||
          box.minY > m.maxY + 6
        )
    );
    if (existing) {
      existing.minX = Math.min(existing.minX, box.minX);
      existing.minY = Math.min(existing.minY, box.minY);
      existing.maxX = Math.max(existing.maxX, box.maxX);
      existing.maxY = Math.max(existing.maxY, box.maxY);
    } else {
      mergedBoxes.push({ minX: box.minX, minY: box.minY, maxX: box.maxX, maxY: box.maxY });
    }
  }

  // If no raster logo was detected in the top band above text, merge top vector logo paths
  if (vectorHeaderBoxes.length >= 2 && mergedBoxes.every((m) => m.maxY <= highestTextY + 2)) {
    const vMinX = Math.min(...vectorHeaderBoxes.map((b) => b.minX));
    const vMaxX = Math.max(...vectorHeaderBoxes.map((b) => b.maxX));
    const vMinY = Math.min(...vectorHeaderBoxes.map((b) => b.minY));
    const vMaxY = Math.max(...vectorHeaderBoxes.map((b) => b.maxY));
    if (vMaxX - vMinX >= 25 && vMaxY - vMinY >= 18) {
      mergedBoxes.push({ minX: vMinX, minY: vMinY, maxX: vMaxX, maxY: vMaxY });
    }
  }

  if (mergedBoxes.length === 0) return [];

  // Render the page once at 2.5x DPI and cleanly crop each detected visual box
  const scale = 2.5;
  const viewport = page.getViewport({ scale });
  const pageCanvas = document.createElement('canvas');
  pageCanvas.width = Math.ceil(viewport.width);
  pageCanvas.height = Math.ceil(viewport.height);
  const pageCtx = pageCanvas.getContext('2d');
  if (!pageCtx) return [];

  pageCtx.fillStyle = '#ffffff';
  pageCtx.fillRect(0, 0, pageCanvas.width, pageCanvas.height);
  await page.render({ canvasContext: pageCtx, viewport }).promise;

  const images: StructuredPdfImage[] = [];
  for (const box of mergedBoxes) {
    const pad = 2;
    const sx = Math.max(0, Math.floor((box.minX - pad) * scale));
    const sy = Math.max(0, Math.floor((pageHeight - box.maxY - pad) * scale));
    const sw = Math.min(pageCanvas.width - sx, Math.ceil((box.maxX - box.minX + pad * 2) * scale));
    const sh = Math.min(pageCanvas.height - sy, Math.ceil((box.maxY - box.minY + pad * 2) * scale));
    if (sw < 16 || sh < 16) continue;

    const cropCanvas = document.createElement('canvas');
    cropCanvas.width = sw;
    cropCanvas.height = sh;
    const cropCtx = cropCanvas.getContext('2d');
    if (!cropCtx) continue;

    cropCtx.drawImage(pageCanvas, sx, sy, sw, sh, 0, 0, sw, sh);
    const dataUrl = cropCanvas.toDataURL('image/png');
    const b64 = dataUrl.split(',')[1];
    if (!b64) continue;
    const bin = atob(b64);
    const pngData = new Uint8Array(bin.length);
    for (let k = 0; k < bin.length; k++) pngData[k] = bin.charCodeAt(k);

    const widthPts = box.maxX - box.minX;
    const heightPts = box.maxY - box.minY;
    const leftGap = box.minX;
    const rightGap = pageWidth - box.maxX;
    let alignment: 'left' | 'center' | 'right' = 'left';
    if (leftGap > 60 && rightGap > 60 && Math.abs(leftGap - rightGap) <= 35) {
      alignment = 'center';
    } else if (leftGap > pageWidth * 0.45 && rightGap < 95) {
      alignment = 'right';
    }

    images.push({
      yTop: box.maxY,
      yBottom: box.minY,
      xLeft: box.minX,
      widthPts,
      heightPts,
      alignment,
      pngData,
    });
  }

  return images.sort((a, b) => b.yTop - a.yTop);
}

/**
 * Extracts spatially grouped lines, columns, superscripts/subscripts, font styles,
 * horizontal alignments, and embedded visual images from PDF pages.
 */
async function extractStructuredPdfDoc(pdfData: ArrayBuffer): Promise<StructuredPdfDoc> {
  const safeData = clonePdfBuffer(pdfData);
  const loadingTask = pdfjsLib.getDocument({ data: safeData });
  const pdf = await loadingTask.promise;
  const numPages = pdf.numPages;

  let docRunningHeader = '';
  let hasFooter = false;
  const pages: StructuredPdfPage[] = [];

  for (let pageNum = 1; pageNum <= numPages; pageNum++) {
    const page = await pdf.getPage(pageNum);
    const viewport = page.getViewport({ scale: 1.0 });
    const pageWidth = viewport.width || 595.28;
    const pageHeight = viewport.height || 841.89;

    // Populate commonObjs fonts before inspecting text styles
    try {
      await page.getOperatorList();
    } catch {
      // ignore
    }

    const content = await page.getTextContent();
    const styles = (content.styles || {}) as Record<string, any>;

    const rawItems: StructuredPdfItem[] = (content.items as Array<any>)
      .filter((it) => it.str && it.str.trim())
      .map((it) => {
        const fontStyle = resolvePdfFontStyle(page, styles, it.fontName);
        return {
          str: it.str,
          x: it.transform[4],
          y: it.transform[5],
          w: it.width || 0,
          fontSize: Math.hypot(it.transform[0], it.transform[1]) || it.height || 10,
          isBold: fontStyle.isBold,
          isItalic: fontStyle.isItalic,
          fontFamily: fontStyle.fontFamily,
          script: 'normal',
        };
      });

    // Extract images & top logos, and skip text items fully contained inside cropped images
    let pageImages: StructuredPdfImage[] = [];
    try {
      pageImages = await extractPageVisualImages(page, pageWidth, pageHeight, rawItems);
    } catch {
      pageImages = [];
    }

    const nonImageTextItems = rawItems.filter(
      (it) =>
        !pageImages.some(
          (img) =>
            it.x >= img.xLeft - 2 &&
            it.x <= img.xLeft + img.widthPts + 2 &&
            it.y >= img.yBottom - 2 &&
            it.y <= img.yTop + 2
        )
    );

    // Group items into horizontal line buckets.
    // Assign larger font items first so superscripts/subscripts (e.g. "7" + "th") attach cleanly
    // to the base line instead of spawning a separate line above!
    const itemsForBucketing = [...nonImageTextItems].sort(
      (a, b) => b.fontSize - a.fontSize || b.y - a.y
    );

    const lineBuckets: Array<{ y: number; maxFont: number; items: StructuredPdfItem[] }> = [];

    for (const item of itemsForBucketing) {
      let bucket = lineBuckets.find((b) => Math.abs(b.y - item.y) <= 3.5);

      if (!bucket && item.fontSize <= 11.5) {
        // Check for superscript/subscript adjacent to an existing line
        bucket = lineBuckets.find((b) => {
          if (item.fontSize > b.maxFont * 0.82) return false;
          const dy = item.y - b.y;
          const withinSuperscriptBand = dy >= -b.maxFont * 0.35 && dy <= b.maxFont * 0.65;
          if (!withinSuperscriptBand) return false;
          return b.items.some(
            (existing) =>
              (item.x >= existing.x - 4 && item.x <= existing.x + existing.w + 16) ||
              (existing.x >= item.x - 4 && existing.x <= item.x + item.w + 16)
          );
        });

        if (bucket) {
          const dy = item.y - bucket.y;
          if (dy >= 2.0) item.script = 'super';
          else if (dy <= -2.0) item.script = 'sub';
        }
      }

      if (!bucket) {
        bucket = { y: item.y, maxFont: item.fontSize, items: [] };
        lineBuckets.push(bucket);
      } else {
        bucket.maxFont = Math.max(bucket.maxFont, item.fontSize);
      }
      bucket.items.push(item);
    }

    lineBuckets.sort((a, b) => b.y - a.y);

    // Detect genuine running footer only if present at bottom (y < 35)
    for (const b of lineBuckets) {
      if (b.y < 35) {
        const text = b.items.map((i) => i.str).join(' ').trim();
        if (text) {
          hasFooter = true;
          if (!docRunningHeader && text.includes('|')) {
            docRunningHeader = text.replace(/Page\s+\d+.*$/i, '').trim();
          }
        }
      }
    }

    // Filter out bottom running footer (y < 35)
    const contentLines = lineBuckets.filter((b) => b.y >= 35);

    // Segment lines into columns based on horizontal gaps
    const structuredLines: StructuredPdfLine[] = contentLines.map((b) => {
      b.items.sort((a, b) => a.x - b.x);
      const cells: StructuredPdfCell[] = [];
      let currentCell: StructuredPdfCell | null = null;

      for (const it of b.items) {
        const span: StructuredPdfSpan = {
          text: it.str,
          isBold: it.isBold,
          isItalic: it.isItalic,
          fontFamily: it.fontFamily,
          fontSize: it.fontSize,
          script: it.script || 'normal',
        };

        if (!currentCell) {
          currentCell = {
            text: it.str,
            x: it.x,
            w: it.w,
            fontSize: it.fontSize,
            spans: [span],
          };
        } else {
          const gap = it.x - (currentCell.x + currentCell.w);
          if (gap >= 22) {
            cells.push({ ...currentCell, text: currentCell.text.trim() });
            currentCell = {
              text: it.str,
              x: it.x,
              w: it.w,
              fontSize: it.fontSize,
              spans: [span],
            };
          } else {
            const prevText = currentCell.text;
            const needsSpace =
              span.script === 'normal' &&
              gap >= 1.5 &&
              !prevText.endsWith(' ') &&
              !it.str.startsWith(' ');
            if (needsSpace) {
              currentCell.spans.push({ ...span, text: ' ' + it.str });
              currentCell.text += ' ' + it.str;
            } else {
              currentCell.spans.push(span);
              currentCell.text += it.str;
            }
            currentCell.w = Math.max(currentCell.w, it.x + it.w - currentCell.x);
          }
        }
      }
      if (currentCell) {
        cells.push({ ...currentCell, text: currentCell.text.trim() });
      }

      const normalItems = b.items.filter((it) => it.script !== 'super' && it.script !== 'sub');
      const fontSample = normalItems.length > 0 ? normalItems : b.items;
      const avgFontSize =
        fontSample.reduce((acc, it) => acc + it.fontSize, 0) / (fontSample.length || 1);

      const xStart = cells[0]?.x ?? 0;
      const xEnd = cells.length > 0 ? cells[cells.length - 1].x + cells[cells.length - 1].w : 0;
      const leftSpace = xStart;
      const rightSpace = pageWidth - xEnd;

      let alignment: 'left' | 'center' | 'right' = 'left';
      if (
        cells.length === 1 &&
        leftSpace > 75 &&
        rightSpace > 75 &&
        Math.abs(leftSpace - rightSpace) <= 28
      ) {
        alignment = 'center';
      } else if (cells.length === 1 && leftSpace > pageWidth * 0.45 && rightSpace < 95) {
        alignment = 'right';
      }

      return {
        y: b.y,
        fontSize: avgFontSize,
        xStart,
        xEnd,
        alignment,
        cells,
        fullText: cells.map((c) => c.text).join(' '),
      };
    });

    pages.push({
      pageNumber: pageNum,
      pageWidth,
      pageHeight,
      lines: structuredLines,
      images: pageImages,
    });
  }

  return {
    runningHeader: docRunningHeader,
    hasFooter,
    pages,
  };
}

function buildTextRunsFromCell(
  cell: StructuredPdfCell,
  overrides?: { color?: string; bold?: boolean; sizeHalfPts?: number }
): TextRun[] {
  return cell.spans.map((s) => {
    const baseSize = overrides?.sizeHalfPts ?? Math.max(14, Math.round(s.fontSize * 2));
    return new TextRun({
      text: s.text,
      font: s.fontFamily,
      size: s.script !== 'normal' ? Math.max(12, Math.round(baseSize * 0.85)) : baseSize,
      bold: overrides?.bold !== undefined ? overrides.bold : s.isBold,
      italics: s.isItalic,
      superScript: s.script === 'super',
      subScript: s.script === 'sub',
      color: overrides?.color ?? '111111',
    });
  });
}

/**
 * PDF to Word (.docx)
 * High-fidelity layout, image, superscript, alignment, and table reconstruction engine.
 */
export async function convertPdfToWord(
  pdfData: ArrayBuffer,
  fileName: string
): Promise<Blob> {
  const structuredDoc = await extractStructuredPdfDoc(pdfData);
  const sectionsChildren: (Paragraph | Table)[] = [];

  for (let pageIdx = 0; pageIdx < structuredDoc.pages.length; pageIdx++) {
    const page = structuredDoc.pages[pageIdx];
    const pageLines = page.lines;
    const pageImages = [...page.images];
    const isFirstPage = pageIdx === 0;

    let i = 0;
    let imgCursor = 0;
    let isPageStart = true;

    const flushImagesAboveY = (targetY: number) => {
      while (imgCursor < pageImages.length && pageImages[imgCursor].yTop >= targetY) {
        const img = pageImages[imgCursor];
        // Convert PDF points (72 DPI) -> docx transformation pixels (96 DPI), capped cleanly
        const pxScale = 96 / 72;
        let widthPx = Math.round(img.widthPts * pxScale);
        let heightPx = Math.round(img.heightPts * pxScale);
        const maxWPx = 600;
        if (widthPx > maxWPx) {
          const ratio = maxWPx / widthPx;
          widthPx = maxWPx;
          heightPx = Math.round(heightPx * ratio);
        }

        sectionsChildren.push(
          new Paragraph({
            pageBreakBefore: !isFirstPage && isPageStart,
            alignment:
              img.alignment === 'center'
                ? AlignmentType.CENTER
                : img.alignment === 'right'
                ? AlignmentType.RIGHT
                : AlignmentType.LEFT,
            spacing: { after: 140 },
            children: [
              new ImageRun({
                type: 'png',
                data: img.pngData,
                transformation: {
                  width: Math.max(20, widthPx),
                  height: Math.max(20, heightPx),
                },
              }),
            ],
          })
        );
        isPageStart = false;
        imgCursor++;
      }
    };

    while (i < pageLines.length) {
      const line = pageLines[i];
      flushImagesAboveY(line.y);

      const trimmedText = line.fullText.trim();
      if (!trimmedText) {
        i++;
        continue;
      }

      // 1. Detect Callout / Notice Box (e.g. "Submission note:", "Scope rule:", "Important:")
      const isCallout =
        /^(Submission note|Scope rule|Important|Note|Notice|Warning|Caution):/i.test(trimmedText) ||
        /^This is the correct way to comply/i.test(trimmedText);

      if (isCallout) {
        let calloutText = trimmedText;
        while (
          i + 1 < pageLines.length &&
          pageLines[i + 1].cells.length === 1 &&
          !/^(Submission note|Scope rule|Important|Note|Notice|Warning|Caution|\d+\.)/i.test(
            pageLines[i + 1].fullText
          ) &&
          pageLines[i].y - pageLines[i + 1].y <= 18 &&
          pageLines[i].y - pageLines[i + 1].y > 8
        ) {
          i++;
          calloutText += ' ' + pageLines[i].fullText.trim();
        }

        const colonIdx = calloutText.indexOf(':');
        let prefix = '';
        let body = calloutText;
        if (colonIdx > 0 && colonIdx < 30) {
          prefix = calloutText.slice(0, colonIdx + 1);
          body = calloutText.slice(colonIdx + 1).trim();
        }

        const calloutTable = new Table({
          width: { size: 100, type: WidthType.PERCENTAGE },
          rows: [
            new TableRow({
              children: [
                new TableCell({
                  shading: { fill: 'FEF9E7', type: ShadingType.CLEAR },
                  borders: {
                    top: { style: BorderStyle.NONE },
                    bottom: { style: BorderStyle.NONE },
                    right: { style: BorderStyle.NONE },
                    left: { style: BorderStyle.SINGLE, size: 24, color: 'E67E22' },
                  },
                  margins: { top: 120, bottom: 120, left: 180, right: 180 },
                  children: [
                    new Paragraph({
                      spacing: { line: 276 },
                      children: [
                        ...(prefix
                          ? [
                              new TextRun({
                                text: prefix + ' ',
                                bold: true,
                                color: '793D00',
                                size: 19,
                              }),
                            ]
                          : []),
                        new TextRun({
                          text: body,
                          color: '5A3E1B',
                          size: 19,
                        }),
                      ],
                    }),
                  ],
                }),
              ],
            }),
          ],
        });

        sectionsChildren.push(calloutTable);
        sectionsChildren.push(new Paragraph({ spacing: { after: 120 } }));
        i++;
        isPageStart = false;
        continue;
      }

      // 2. Detect Multi-Row Tables (2 or more consecutive rows with >= 2 columns)
      if (line.cells.length >= 2) {
        const tableLines: StructuredPdfLine[] = [line];
        let j = i + 1;
        while (j < pageLines.length && pageLines[j].cells.length >= 2) {
          const dy = pageLines[j - 1].y - pageLines[j].y;
          if (dy >= 9 && dy <= 30) {
            tableLines.push(pageLines[j]);
            j++;
          } else {
            break;
          }
        }

        if (tableLines.length >= 2) {
          const maxCols = Math.max(...tableLines.map((tl) => tl.cells.length));

          const colLens: number[] = new Array(maxCols).fill(10);
          for (const tl of tableLines) {
            tl.cells.forEach((c, cIdx) => {
              colLens[cIdx] = Math.max(colLens[cIdx], c.text.length);
            });
          }
          const totalLen = colLens.reduce((a, b) => a + b, 0);
          const colWidthsPct = colLens.map((l) => Math.max(10, Math.round((l / totalLen) * 100)));
          const adjustedSum = colWidthsPct.reduce((a, b) => a + b, 0);
          if (adjustedSum !== 100) {
            colWidthsPct[colWidthsPct.length - 1] += 100 - adjustedSum;
          }

          const tableRows: TableRow[] = tableLines.map((tl, rowIdx) => {
            const isHeader = rowIdx === 0;
            const cells: TableCell[] = [];

            for (let c = 0; c < maxCols; c++) {
              const cellData = tl.cells[c];
              const cellText = cellData ? cellData.text : '';

              const isNumeric =
                !isHeader &&
                (/^[\$€£]?\s*-?[\d,]+(\.\d+)?%?$/.test(cellText) ||
                  /^\d{1,2}\.\d{1,2}%$/.test(cellText) ||
                  /^\d+\s*days?$/i.test(cellText));

              cells.push(
                new TableCell({
                  width: { size: colWidthsPct[c], type: WidthType.PERCENTAGE },
                  shading: isHeader
                    ? { fill: '1669AA', type: ShadingType.CLEAR }
                    : rowIdx % 2 === 0
                    ? { fill: 'F2F6FB', type: ShadingType.CLEAR }
                    : { fill: 'FFFFFF', type: ShadingType.CLEAR },
                  borders: {
                    top: { style: BorderStyle.SINGLE, size: 4, color: 'D4DFE8' },
                    bottom: { style: BorderStyle.SINGLE, size: 4, color: 'D4DFE8' },
                    left: { style: BorderStyle.SINGLE, size: 4, color: 'D4DFE8' },
                    right: { style: BorderStyle.SINGLE, size: 4, color: 'D4DFE8' },
                  },
                  margins: { top: 90, bottom: 90, left: 140, right: 140 },
                  children: [
                    new Paragraph({
                      alignment: isNumeric
                        ? AlignmentType.RIGHT
                        : isHeader && maxCols > 3 && c > 1
                        ? AlignmentType.RIGHT
                        : AlignmentType.LEFT,
                      children: cellData
                        ? buildTextRunsFromCell(cellData, {
                            bold: isHeader,
                            color: isHeader ? 'FFFFFF' : '222222',
                            sizeHalfPts: 17,
                          })
                        : [new TextRun({ text: '' })],
                    }),
                  ],
                })
              );
            }

            return new TableRow({
              tableHeader: isHeader,
              cantSplit: true,
              children: cells,
            });
          });

          const table = new Table({
            width: { size: 100, type: WidthType.PERCENTAGE },
            rows: tableRows,
          });

          sectionsChildren.push(table);
          sectionsChildren.push(new Paragraph({ spacing: { after: 140 } }));

          i = j;
          isPageStart = false;
          continue;
        }

        // Single split line (e.g., "Class – 7th" on left + "Subject – Computer" on right)
        if (line.cells.length === 2) {
          const leftRuns = buildTextRunsFromCell(line.cells[0]);
          const rightRuns = buildTextRunsFromCell(line.cells[1]);
          sectionsChildren.push(
            new Paragraph({
              pageBreakBefore: !isFirstPage && isPageStart,
              tabStops: [{ type: TabStopType.RIGHT, position: TabStopPosition.MAX }],
              spacing: { before: 120, after: 180 },
              children: [
                ...leftRuns,
                new TextRun({ text: '\t' }),
                ...rightRuns,
              ],
            })
          );
          i++;
          isPageStart = false;
          continue;
        }
      }

      // 3. Numbered Section Heading (e.g. "1. Executive Summary" without trailing period)
      const isNumberedSectionHeading =
        /^\d+\.\s+[A-Z]/.test(trimmedText) &&
        trimmedText.length < 75 &&
        !trimmedText.endsWith('.');

      if (isNumberedSectionHeading) {
        sectionsChildren.push(
          new Paragraph({
            pageBreakBefore: !isFirstPage && isPageStart,
            heading: HeadingLevel.HEADING_1,
            spacing: { before: 260, after: 120 },
            children: [
              new TextRun({
                text: trimmedText,
                bold: true,
                color: '113B5D',
                size: Math.max(24, Math.round(line.fontSize * 2)),
              }),
            ],
          })
        );
        i++;
        isPageStart = false;
        continue;
      }

      // 4. Findings with Lead-in Bold ("Finding 1 – ... Evidence: ... Business meaning: ...")
      if (/^Finding\s+\d+/i.test(trimmedText)) {
        let findingFull = trimmedText;
        while (
          i + 1 < pageLines.length &&
          pageLines[i + 1].cells.length === 1 &&
          !/^Finding\s+\d+/i.test(pageLines[i + 1].fullText) &&
          !/^\d+\./i.test(pageLines[i + 1].fullText) &&
          pageLines[i].y - pageLines[i + 1].y <= 18
        ) {
          i++;
          findingFull += ' ' + pageLines[i].fullText.trim();
        }

        const parts = findingFull.split(/(Evidence:|Business meaning:)/g);
        const textRuns: TextRun[] = [];

        for (let pIdx = 0; pIdx < parts.length; pIdx++) {
          const part = parts[pIdx];
          if (part === 'Evidence:' || part === 'Business meaning:') {
            textRuns.push(new TextRun({ text: ' ' + part + ' ', bold: true, color: '113B5D' }));
          } else if (pIdx === 0 && part.includes('.')) {
            const firstDot = part.indexOf('.');
            const titlePart = part.slice(0, firstDot + 1);
            const rest = part.slice(firstDot + 1);
            textRuns.push(new TextRun({ text: titlePart, bold: true, color: '113B5D' }));
            if (rest) textRuns.push(new TextRun({ text: rest, color: '333333' }));
          } else {
            textRuns.push(new TextRun({ text: part, color: '333333' }));
          }
        }

        sectionsChildren.push(
          new Paragraph({
            spacing: { after: 140, line: 260 },
            children: textRuns,
          })
        );
        i++;
        isPageStart = false;
        continue;
      }

      // 5. Centered Title / Subtitle / Centered Heading preserved from actual PDF alignment
      if (line.alignment === 'center') {
        const lineRuns = line.cells.flatMap((c) => buildTextRunsFromCell(c));
        sectionsChildren.push(
          new Paragraph({
            pageBreakBefore: !isFirstPage && isPageStart,
            alignment: AlignmentType.CENTER,
            spacing: { before: isPageStart ? 180 : 120, after: 160 },
            children: lineRuns,
          })
        );
        i++;
        isPageStart = false;
        continue;
      }

      // 6. Multi-sentence Recommendation Lead-in (only when PDF itself bolded lead-in OR has 2 sentences where 1st is <=55 chars and no list question pattern)
      const isMultiSentenceRec =
        /^\d+\.\s+[A-Z]/.test(trimmedText) &&
        !trimmedText.startsWith('1. Write ') &&
        (() => {
          const firstDot = trimmedText.indexOf('.');
          const secondDot = trimmedText.indexOf('.', firstDot + 1);
          return secondDot > 0 && secondDot - firstDot < 55 && trimmedText.length - secondDot > 20;
        })();

      if (isMultiSentenceRec) {
        let recFull = trimmedText;
        while (
          i + 1 < pageLines.length &&
          pageLines[i + 1].cells.length === 1 &&
          !/^\d+\./i.test(pageLines[i + 1].fullText) &&
          pageLines[i].y - pageLines[i + 1].y <= 18
        ) {
          i++;
          recFull += ' ' + pageLines[i].fullText.trim();
        }

        const firstDotIdx = recFull.indexOf('.');
        const secondDotIdx = recFull.indexOf('.', firstDotIdx + 1);
        sectionsChildren.push(
          new Paragraph({
            spacing: { after: 140, line: 260 },
            children: [
              new TextRun({
                text: recFull.slice(0, secondDotIdx + 1),
                bold: true,
                color: '113B5D',
              }),
              new TextRun({
                text: recFull.slice(secondDotIdx + 1),
                color: '333333',
              }),
            ],
          })
        );
        i++;
        isPageStart = false;
        continue;
      }

      // 7. Flowing Text Paragraph — accumulate tightly wrapped lines, keeping separate items (e.g. numbered questions, list rows) distinct!
      const mergedRuns: TextRun[] = line.cells.flatMap((c) => buildTextRunsFromCell(c));
      let nextLineIdx = i + 1;
      const maxWrapSpacing = Math.max(17, line.fontSize * 1.48);

      while (
        nextLineIdx < pageLines.length &&
        pageLines[nextLineIdx].cells.length === 1 &&
        pageLines[nextLineIdx].alignment === line.alignment &&
        !/^(Submission note|Scope rule|Important|Note|Notice|Finding\s+\d+|\d+\.\s*\S|Percentage\b|[•\-*]\s+)/i.test(
          pageLines[nextLineIdx].fullText.trim()
        )
      ) {
        const dy = pageLines[nextLineIdx - 1].y - pageLines[nextLineIdx].y;
        const hasImageBetween = pageImages.some(
          (img) => img.yTop <= pageLines[nextLineIdx - 1].y && img.yTop >= pageLines[nextLineIdx].y
        );
        if (!hasImageBetween && dy >= 8 && dy <= maxWrapSpacing) {
          mergedRuns.push(
            new TextRun({
              text: ' ',
              font: line.cells[0]?.spans[0]?.fontFamily || 'Calibri',
              size: Math.max(14, Math.round(line.fontSize * 2)),
            })
          );
          mergedRuns.push(...pageLines[nextLineIdx].cells.flatMap((c) => buildTextRunsFromCell(c)));
          nextLineIdx++;
        } else {
          break;
        }
      }

      const nextDy =
        nextLineIdx < pageLines.length ? pageLines[nextLineIdx - 1].y - pageLines[nextLineIdx].y : 18;
      const afterSpacing = nextDy > line.fontSize * 1.6 ? 160 : 110;

      sectionsChildren.push(
        new Paragraph({
          pageBreakBefore: !isFirstPage && isPageStart,
          alignment:
            line.alignment === 'right'
              ? AlignmentType.RIGHT
              : AlignmentType.LEFT,
          spacing: { after: afterSpacing, line: 250 },
          children: mergedRuns,
        })
      );

      i = nextLineIdx;
      isPageStart = false;
    }

    // Flush any remaining images below the last text line on this page
    flushImagesAboveY(-9999);
  }

  const cleanDocTitle = fileName.replace(/\.[^/.]+$/, '');

  const sectionConfig: any = {
    properties: {
      page: {
        margin: {
          top: 900,
          bottom: 900,
          left: 1000,
          right: 1000,
        },
      },
    },
    children: sectionsChildren,
  };

  if (structuredDoc.runningHeader) {
    sectionConfig.headers = {
      default: new Header({
        children: [
          new Paragraph({
            alignment: AlignmentType.RIGHT,
            spacing: { after: 200 },
            children: [
              new TextRun({
                text: structuredDoc.runningHeader,
                color: '888888',
                size: 16,
              }),
            ],
          }),
        ],
      }),
    };
  }

  if (structuredDoc.hasFooter) {
    sectionConfig.footers = {
      default: new Footer({
        children: [
          new Paragraph({
            alignment: AlignmentType.RIGHT,
            spacing: { before: 200 },
            children: [
              new TextRun({
                text: 'Page ',
                color: '888888',
                size: 16,
              }),
              new TextRun({
                children: [PageNumber.CURRENT],
                color: '888888',
                size: 16,
              }),
            ],
          }),
        ],
      }),
    };
  }

  const doc = new Document({
    creator: 'Codemaniac Studio PDF to Word Engine',
    title: cleanDocTitle,
    sections: [sectionConfig],
  });

  return await Packer.toBlob(doc);
}

/**
 * PDF to Excel (.xlsx)
 * Extracts detected tabular data into an actual XLSX workbook with multiple sheets.
 * Preserves structured table columns and numbers.
 */
export async function convertPdfToExcel(
  pdfData: ArrayBuffer
): Promise<Blob> {
  const structuredDoc = await extractStructuredPdfDoc(pdfData);
  const workbook = XLSX.utils.book_new();

  let hasData = false;
  let tableIndex = 1;
  const allTablesData: Array<Array<string | number>> = [];

  for (const page of structuredDoc.pages) {
    const pageLines = page.lines;
    let i = 0;

    while (i < pageLines.length) {
      const line = pageLines[i];

      // Detect table block
      if (line.cells.length >= 2) {
        const tableLines: StructuredPdfLine[] = [line];
        let j = i + 1;
        while (j < pageLines.length && pageLines[j].cells.length >= 2) {
          const dy = pageLines[j - 1].y - pageLines[j].y;
          if (dy >= 9 && dy <= 30) {
            tableLines.push(pageLines[j]);
            j++;
          } else {
            break;
          }
        }

        if (tableLines.length >= 2) {
          hasData = true;
          const maxCols = Math.max(...tableLines.map((tl) => tl.cells.length));
          const rows: Array<Array<string | number>> = [];

          for (const tl of tableLines) {
            const rowCells: Array<string | number> = [];
            for (let c = 0; c < maxCols; c++) {
              const cellData = tl.cells[c];
              const cellText = cellData ? cellData.text.trim() : '';

              // Clean number parsing
              const cleanNum = cellText.replace(/[$,]/g, '');
              if (/^-?\d+(\.\d+)?$/.test(cleanNum) && cleanNum.length < 15) {
                rowCells.push(parseFloat(cleanNum));
              } else {
                rowCells.push(cellText);
              }
            }
            rows.push(rowCells);
          }

          // Use first cell of header for sheet title when readable
          const headerPrefix = String(rows[0]?.[0] || `Table_${tableIndex}`).replace(/[^a-zA-Z0-9]/g, '_');
          const sheetName = `P${page.pageNumber}_${headerPrefix}`.slice(0, 31);

          const worksheet = XLSX.utils.aoa_to_sheet(rows);

          // Auto-calculate column widths
          const colWidths = rows.reduce<number[]>((acc, row) => {
            row.forEach((cell, colIdx) => {
              const len = String(cell).length;
              acc[colIdx] = Math.max(acc[colIdx] || 10, Math.min(40, len + 3));
            });
            return acc;
          }, []);
          worksheet['!cols'] = colWidths.map((w) => ({ wch: w }));

          XLSX.utils.book_append_sheet(workbook, worksheet, sheetName);

          // Append to combined tables
          allTablesData.push([`=== Page ${page.pageNumber}: Table ${tableIndex} ===`]);
          allTablesData.push(...rows);
          allTablesData.push([]); // blank row separator

          tableIndex++;
          i = j;
          continue;
        }
      }

      i++;
    }
  }

  // If tables were detected, prepend the master combined sheet
  if (hasData && allTablesData.length > 0) {
    const combinedSheet = XLSX.utils.aoa_to_sheet(allTablesData);
    XLSX.utils.book_append_sheet(workbook, combinedSheet, 'All_Tables');
  }

  if (!hasData) {
    // Fallback if no multi-column tables found (e.g. text-only PDF)
    const pagesText = await extractTextFromPdf(pdfData);
    pagesText.forEach((page, idx) => {
      const rows: Array<Array<string | number>> = [];
      for (const line of page.lines) {
        const cells = line.split(/\t|,| {2,}/).map((c) => c.trim()).filter((c) => c.length > 0);
        if (cells.length > 0) {
          rows.push(cells);
        }
      }
      const ws = XLSX.utils.aoa_to_sheet(rows.length > 0 ? rows : [['No tabular data detected']]);
      XLSX.utils.book_append_sheet(workbook, ws, `Page_${idx + 1}`.slice(0, 31));
    });
  }

  const excelBuffer = XLSX.write(workbook, { bookType: 'xlsx', type: 'array' });
  return new Blob([excelBuffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
}

/**
 * PDF to PowerPoint (.pptx)
 * Converts PDF pages into genuine PowerPoint presentation slides using high-fidelity rendering.
 */
export async function convertPdfToPowerPoint(
  pdfData: ArrayBuffer,
  progressCallback?: (pct: number) => void
): Promise<Blob> {
  const pres = new pptxgen();
  pres.layout = 'LAYOUT_16x9';

  const safeBuffer = clonePdfBuffer(pdfData);
  const pagesText = await extractTextFromPdf(safeBuffer);
  const totalPages = pagesText.length;

  let pdf: any = null;
  try {
    const loadingTask = pdfjsLib.getDocument({ data: clonePdfBuffer(pdfData) });
    pdf = await loadingTask.promise;
  } catch (err) {
    console.warn('PDF.js failed in convertPdfToPowerPoint:', err);
  }

  for (let i = 1; i <= totalPages; i++) {
    if (progressCallback) {
      progressCallback(Math.round((i / totalPages) * 80));
    }

    const slide = pres.addSlide();

    let imageAdded = false;
    if (pdf) {
      try {
        const page = await pdf.getPage(i);
        const viewport = page.getViewport({ scale: 1.5 });
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(viewport.width);
        canvas.height = Math.round(viewport.height);
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          await page.render({ canvasContext: ctx, viewport }).promise;
          const dataUrl = canvas.toDataURL('image/png');
          slide.addImage({
            data: dataUrl,
            x: 0.5,
            y: 0.5,
            w: 9.0,
            h: 4.5,
            sizing: { type: 'contain', w: 9.0, h: 4.5 },
          });
          imageAdded = true;
        }
      } catch {
        // fallback
      }
    }

    if (!imageAdded) {
      const pageInfo = pagesText[i - 1];
      slide.addText(`Slide ${i}`, { x: 0.5, y: 0.5, fontSize: 22, bold: true, color: '102A43' });
      if (pageInfo && pageInfo.lines.length > 0) {
        slide.addText(pageInfo.lines.slice(0, 10).join('\n'), {
          x: 0.5,
          y: 1.2,
          w: 9.0,
          h: 3.5,
          fontSize: 12,
          color: '333333',
        });
      }
    }

    // Add speaker notes with extracted text
    const pageText = pagesText[i - 1]?.text || '';
    if (pageText) {
      slide.addNotes(pageText.slice(0, 1000));
    }
  }

  const pptxBlob = (await pres.write({ outputType: 'blob' })) as Blob;
  return pptxBlob;
}

async function embedDataUrlImage(pdfDoc: PDFDocument, dataUrl: string): Promise<PDFImage | null> {
  try {
    const commaIdx = dataUrl.indexOf(',');
    if (commaIdx === -1) return null;
    const header = dataUrl.slice(0, commaIdx).toLowerCase();
    const base64 = dataUrl.slice(commaIdx + 1);
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }

    if (header.includes('image/png')) {
      return await pdfDoc.embedPng(bytes);
    }
    if (header.includes('image/jpeg') || header.includes('image/jpg')) {
      return await pdfDoc.embedJpg(bytes);
    }

    // Fallback for WebP/GIF/SVG/BMP: convert to PNG via offscreen canvas in browser
    if (typeof document !== 'undefined') {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = reject;
        el.src = dataUrl;
      });
      const canvas = document.createElement('canvas');
      canvas.width = img.naturalWidth || 400;
      canvas.height = img.naturalHeight || 300;
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.drawImage(img, 0, 0);
        const pngUrl = canvas.toDataURL('image/png');
        const pngB64 = pngUrl.split(',')[1];
        const pngBin = atob(pngB64);
        const pngBytes = new Uint8Array(pngBin.length);
        for (let i = 0; i < pngBin.length; i++) {
          pngBytes[i] = pngBin.charCodeAt(i);
        }
        return await pdfDoc.embedPng(pngBytes);
      }
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Word (.docx) to PDF
 * Converts DOCX files to clean, formatted multi-page PDFs preserving Unicode scripts
 * (Hindi/Devanagari, Gujarati, Arabic, emojis, rupee symbols), tables, headings, lists, and photos.
 */
export async function convertWordToPdf(docxBuffer: ArrayBuffer): Promise<Blob> {
  const inputOptions: any = {
    arrayBuffer: docxBuffer,
    buffer: typeof Buffer !== 'undefined' ? Buffer.from(docxBuffer) : docxBuffer,
  };

  const pdfDoc = await PDFDocument.create();
  pdfDoc.setProducer('Codemaniac Studio Word to PDF Converter');
  pdfDoc.setModificationDate(new Date());

  const font = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const boldFont = await pdfDoc.embedFont(StandardFonts.HelveticaBold);

  const pageWidth = 595.28; // Standard A4
  const pageHeight = 841.89;
  const margin = 50;
  const contentWidth = pageWidth - margin * 2;
  const footerReserve = 42;

  let currentPage: PDFPage = pdfDoc.addPage([pageWidth, pageHeight]);
  let y = pageHeight - margin;
  let pageNumber = 1;

  const addNewPage = async () => {
    await drawSmartText(pdfDoc, currentPage, `Page ${pageNumber}`, {
      x: pageWidth / 2 - 15,
      y: 25,
      size: 9,
      font,
      color: rgb(0.5, 0.5, 0.5),
    });
    currentPage = pdfDoc.addPage([pageWidth, pageHeight]);
    pageNumber++;
    y = pageHeight - margin;
  };

  const ensureSpace = async (neededHeight: number) => {
    if (y - neededHeight < margin + footerReserve) {
      await addNewPage();
    }
  };

  const drawTextParagraph = async (
    text: string,
    opts: { size: number; bold: boolean; color: ReturnType<typeof rgb>; indent?: number; spaceAfter?: number }
  ) => {
    const clean = text.replace(/\s+/g, ' ').trim();
    if (!clean) return;
    const indent = opts.indent || 0;
    const activeFont = opts.bold ? boldFont : font;
    const lineHeight = opts.size * 1.45;
    const wrapped = wrapSmartText(activeFont, clean, opts.size, contentWidth - indent, opts.bold);

    for (const line of wrapped) {
      await ensureSpace(lineHeight);
      await drawSmartText(pdfDoc, currentPage, line, {
        x: margin + indent,
        y,
        size: opts.size,
        font: activeFont,
        bold: opts.bold,
        color: opts.color,
      });
      y -= lineHeight;
    }
    y -= opts.spaceAfter ?? 5;
  };

  // Prefer rich HTML extraction (preserves images, tables, headings, bold, lists)
  let renderedRichHtml = false;
  if (typeof DOMParser !== 'undefined') {
    try {
      const htmlResult = await mammoth.convertToHtml(inputOptions);
      const html = htmlResult.value;
      if (html && html.trim()) {
        renderedRichHtml = true;
        const parser = new DOMParser();
        const dom = parser.parseFromString(html, 'text/html');

        const processElement = async (el: Element) => {
          const tag = el.tagName.toLowerCase();

          if (tag === 'img') {
            const src = el.getAttribute('src') || '';
            if (src.startsWith('data:image/')) {
              const embedded = await embedDataUrlImage(pdfDoc, src);
              if (embedded) {
                const maxImgW = Math.min(contentWidth, 260);
                const maxImgH = 260;
                const dims = embedded.scaleToFit(maxImgW, maxImgH);
                await ensureSpace(dims.height + 12);
                currentPage.drawImage(embedded, {
                  x: margin,
                  y: y - dims.height,
                  width: dims.width,
                  height: dims.height,
                });
                y -= dims.height + 12;
              }
            }
            return;
          }

          if (tag === 'h1' || tag === 'h2' || tag === 'h3' || tag === 'h4' || tag === 'h5' || tag === 'h6') {
            const sizeMap: Record<string, number> = { h1: 17, h2: 14, h3: 12, h4: 11, h5: 10.5, h6: 10 };
            y -= 4;
            await drawTextParagraph(el.textContent || '', {
              size: sizeMap[tag] || 12,
              bold: true,
              color: rgb(0.06, 0.23, 0.36),
              spaceAfter: 6,
            });
            return;
          }

          if (tag === 'ul' || tag === 'ol') {
            const items = Array.from(el.children).filter((c) => c.tagName.toLowerCase() === 'li');
            for (let idx = 0; idx < items.length; idx++) {
              const prefix = tag === 'ol' ? `${idx + 1}. ` : '•  ';
              const itemText = `${prefix}${(items[idx].textContent || '').trim()}`;
              await drawTextParagraph(itemText, {
                size: 10,
                bold: false,
                color: rgb(0.15, 0.15, 0.15),
                indent: 14,
                spaceAfter: 4,
              });
            }
            y -= 3;
            return;
          }

          if (tag === 'table') {
            const rows = Array.from(el.querySelectorAll('tr'));
            if (rows.length === 0) return;

            const maxCols = Math.max(1, ...rows.map((r) => r.querySelectorAll('th, td').length));
            const colWidth = contentWidth / maxCols;
            const cellPadX = 6;
            const cellPadY = 5;
            const cellFontSize = 9;
            const cellLineHeight = 13;

            for (let rIdx = 0; rIdx < rows.length; rIdx++) {
              const cells = Array.from(rows[rIdx].querySelectorAll('th, td'));
              const isHeader = rIdx === 0 || cells.some((c) => c.tagName.toLowerCase() === 'th');
              const cellFont = isHeader ? boldFont : font;

              // Also extract any images inside table cells
              const cellImgs = rows[rIdx].querySelectorAll('img');
              for (const imgEl of Array.from(cellImgs)) {
                const src = imgEl.getAttribute('src') || '';
                if (src.startsWith('data:image/')) {
                  const embedded = await embedDataUrlImage(pdfDoc, src);
                  if (embedded) {
                    const dims = embedded.scaleToFit(140, 140);
                    await ensureSpace(dims.height + 10);
                    currentPage.drawImage(embedded, {
                      x: margin,
                      y: y - dims.height,
                      width: dims.width,
                      height: dims.height,
                    });
                    y -= dims.height + 8;
                  }
                }
              }

              const wrappedCols: string[][] = [];
              let maxLinesInRow = 1;
              for (let cIdx = 0; cIdx < maxCols; cIdx++) {
                const txt = (cells[cIdx]?.textContent || '').replace(/\s+/g, ' ').trim();
                const wrapped = wrapSmartText(cellFont, txt, cellFontSize, colWidth - cellPadX * 2, isHeader);
                wrappedCols.push(wrapped);
                maxLinesInRow = Math.max(maxLinesInRow, wrapped.length);
              }

              const rowHeight = maxLinesInRow * cellLineHeight + cellPadY * 2;
              await ensureSpace(rowHeight);

              const rowTopY = y;
              const rowBottomY = y - rowHeight;

              // Background shading
              if (isHeader) {
                currentPage.drawRectangle({
                  x: margin,
                  y: rowBottomY,
                  width: contentWidth,
                  height: rowHeight,
                  color: rgb(0.09, 0.41, 0.67),
                });
              } else if (rIdx % 2 === 0) {
                currentPage.drawRectangle({
                  x: margin,
                  y: rowBottomY,
                  width: contentWidth,
                  height: rowHeight,
                  color: rgb(0.95, 0.96, 0.98),
                });
              }

              // Cell borders & text
              for (let cIdx = 0; cIdx < maxCols; cIdx++) {
                const cellX = margin + cIdx * colWidth;
                currentPage.drawRectangle({
                  x: cellX,
                  y: rowBottomY,
                  width: colWidth,
                  height: rowHeight,
                  borderColor: rgb(0.83, 0.87, 0.91),
                  borderWidth: 0.5,
                });

                const lines = wrappedCols[cIdx];
                for (let lIdx = 0; lIdx < lines.length; lIdx++) {
                  const textY = rowTopY - cellPadY - cellFontSize - lIdx * cellLineHeight + 2;
                  await drawSmartText(pdfDoc, currentPage, lines[lIdx], {
                    x: cellX + cellPadX,
                    y: textY,
                    size: cellFontSize,
                    font: cellFont,
                    bold: isHeader,
                    color: isHeader ? rgb(1, 1, 1) : rgb(0.15, 0.15, 0.15),
                  });
                }
              }

              y = rowBottomY;
            }
            y -= 10;
            return;
          }

          if (tag === 'p' || tag === 'div' || tag === 'blockquote') {
            // Render any inline images inside the paragraph first
            const imgs = Array.from(el.querySelectorAll('img'));
            for (const imgEl of imgs) {
              const src = imgEl.getAttribute('src') || '';
              if (src.startsWith('data:image/')) {
                const embedded = await embedDataUrlImage(pdfDoc, src);
                if (embedded) {
                  const dims = embedded.scaleToFit(Math.min(contentWidth, 240), 240);
                  await ensureSpace(dims.height + 10);
                  currentPage.drawImage(embedded, {
                    x: margin,
                    y: y - dims.height,
                    width: dims.width,
                    height: dims.height,
                  });
                  y -= dims.height + 10;
                }
              }
            }

            const text = (el.textContent || '').trim();
            if (text) {
              const isAllBold =
                el.children.length === 1 &&
                (el.children[0].tagName.toLowerCase() === 'strong' || el.children[0].tagName.toLowerCase() === 'b') &&
                text.length < 80;
              await drawTextParagraph(text, {
                size: isAllBold ? 11 : 10,
                bold: isAllBold,
                color: isAllBold ? rgb(0.06, 0.23, 0.36) : rgb(0.15, 0.15, 0.15),
                spaceAfter: 5,
              });
            }
            return;
          }

          // Recurse for wrapper containers
          for (const child of Array.from(el.children)) {
            await processElement(child);
          }
        };

        for (const child of Array.from(dom.body.children)) {
          await processElement(child);
        }
      }
    } catch {
      renderedRichHtml = false;
    }
  }

  // Fallback to raw text extraction if HTML rendering wasn't used
  if (!renderedRichHtml) {
    const result = await mammoth.extractRawText(inputOptions);
    const rawText = result.value || 'Empty Word document';
    const lines = rawText.split('\n');

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line) {
        y -= 12;
        continue;
      }

      const isHeading =
        line.length < 55 &&
        !line.endsWith('.') &&
        (/^[A-Z0-9\s:—–-]+$/.test(line) || /^(Chapter|Section|\d+\.)/i.test(line));

      await drawTextParagraph(line, {
        size: isHeading ? 14 : 10,
        bold: isHeading,
        color: isHeading ? rgb(0.06, 0.16, 0.26) : rgb(0.15, 0.15, 0.15),
        spaceAfter: isHeading ? 8 : 4,
      });
    }
  }

  // Draw footer on final page
  await drawSmartText(pdfDoc, currentPage, `Page ${pageNumber}`, {
    x: pageWidth / 2 - 15,
    y: 25,
    size: 9,
    font,
    color: rgb(0.5, 0.5, 0.5),
  });

  const pdfBytes = await pdfDoc.save({ useObjectStreams: true });
  return new Blob([pdfBytes as any], { type: 'application/pdf' });
}

/**
 * Excel (.xlsx / .csv) to PDF
 * Converts spreadsheets into cleanly formatted landscape PDF tables.
 */
export async function convertExcelToPdf(xlsxBuffer: ArrayBuffer): Promise<Blob> {
  const workbook = XLSX.read(xlsxBuffer, { type: 'array' });
  const pdfDoc = await PDFDocument.create();
  pdfDoc.setProducer('Codemaniac Studio Excel to PDF Converter');

  const font = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const boldFont = await pdfDoc.embedFont(StandardFonts.HelveticaBold);

  const pageWidth = 841.89; // Landscape A4 for tables
  const pageHeight = 595.28;
  const margin = 40;
  const rowHeight = 20;

  for (const sheetName of workbook.SheetNames) {
    const worksheet = workbook.Sheets[sheetName];
    const data = XLSX.utils.sheet_to_json<string[]>(worksheet, { header: 1 });

    if (!data || data.length === 0) continue;

    let currentPage = pdfDoc.addPage([pageWidth, pageHeight]);
    let y = pageHeight - margin;

    // Sheet Header
    await drawSmartText(pdfDoc, currentPage, `Sheet: ${sheetName}`, {
      x: margin,
      y,
      size: 15,
      font: boldFont,
      bold: true,
      color: rgb(0.06, 0.16, 0.26),
    });
    y -= 26;

    // Determine max columns
    const maxCols = Math.min(10, Math.max(...data.map((r) => r.length)));
    const colWidth = (pageWidth - margin * 2) / Math.max(1, maxCols);

    for (let rIdx = 0; rIdx < data.length; rIdx++) {
      const row = data[rIdx];
      if (y < margin + rowHeight) {
        currentPage = pdfDoc.addPage([pageWidth, pageHeight]);
        y = pageHeight - margin;
      }

      const isHeader = rIdx === 0;
      const currentFont = isHeader ? boldFont : font;

      // Draw light background for alternating rows or header
      if (isHeader) {
        currentPage.drawRectangle({
          x: margin,
          y: y - 4,
          width: pageWidth - margin * 2,
          height: rowHeight,
          color: rgb(0.92, 0.94, 0.96),
        });
      } else if (rIdx % 2 === 0) {
        currentPage.drawRectangle({
          x: margin,
          y: y - 4,
          width: pageWidth - margin * 2,
          height: rowHeight,
          color: rgb(0.98, 0.98, 0.98),
        });
      }

      // Draw bottom row divider line
      currentPage.drawLine({
        start: { x: margin, y: y - 4 },
        end: { x: pageWidth - margin, y: y - 4 },
        thickness: 0.5,
        color: rgb(0.85, 0.85, 0.85),
      });

      for (let cIdx = 0; cIdx < maxCols; cIdx++) {
        const val = row[cIdx] !== undefined && row[cIdx] !== null ? String(row[cIdx]) : '';
        const truncated = val.length > 25 ? val.slice(0, 22) + '...' : val;

        await drawSmartText(pdfDoc, currentPage, truncated, {
          x: margin + cIdx * colWidth + 5,
          y: y + 2,
          size: isHeader ? 9.5 : 8.5,
          font: currentFont,
          bold: isHeader,
          color: isHeader ? rgb(0.06, 0.16, 0.26) : rgb(0.15, 0.15, 0.15),
        });
      }

      y -= rowHeight;
    }
  }

  if (pdfDoc.getPageCount() === 0) {
    const fallback = pdfDoc.addPage([pageWidth, pageHeight]);
    await drawSmartText(pdfDoc, fallback, 'Excel document contains no readable sheets.', {
      x: margin,
      y: pageHeight - margin,
      size: 12,
      font,
    });
  }

  const bytes = await pdfDoc.save({ useObjectStreams: true });
  return new Blob([bytes as any], { type: 'application/pdf' });
}

/**
 * PowerPoint (.pptx) to PDF
 * Converts PPTX presentation slides into formatted 16:9 presentation PDF pages.
 */
export async function convertPowerPointToPdf(pptxBuffer: ArrayBuffer): Promise<Blob> {
  const zip = await JSZip.loadAsync(pptxBuffer);
  const pdfDoc = await PDFDocument.create();
  pdfDoc.setProducer('Codemaniac Studio PowerPoint to PDF Converter');

  const font = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const boldFont = await pdfDoc.embedFont(StandardFonts.HelveticaBold);

  const pageWidth = 841.89; // Landscape 16:9 widescreen
  const pageHeight = 595.28;
  const margin = 50;

  // Find slide XML files in ppt/slides/slide*.xml
  const slideFiles = Object.keys(zip.files).filter((name) =>
    /^ppt\/slides\/slide\d+\.xml$/.test(name)
  );

  slideFiles.sort((a, b) => {
    const numA = parseInt(a.match(/\d+/)![0], 10);
    const numB = parseInt(b.match(/\d+/)![0], 10);
    return numA - numB;
  });

  if (slideFiles.length === 0) {
    const page = pdfDoc.addPage([pageWidth, pageHeight]);
    await drawSmartText(pdfDoc, page, 'PowerPoint Presentation (Converted)', {
      x: margin,
      y: pageHeight - margin,
      size: 20,
      font: boldFont,
      bold: true,
    });
  } else {
    for (let i = 0; i < slideFiles.length; i++) {
      const slidePath = slideFiles[i];
      const xmlText = await zip.files[slidePath].async('string');

      const textMatches = xmlText.match(/<a:t>([^<]+)<\/a:t>/g) || [];
      const extractedLines: string[] = textMatches
        .map((m) => m.replace(/<\/?a:t>/g, '').trim())
        .filter(Boolean);

      const page = pdfDoc.addPage([pageWidth, pageHeight]);

      // Slide framing card
      page.drawRectangle({
        x: 20,
        y: 20,
        width: pageWidth - 40,
        height: pageHeight - 40,
        borderColor: rgb(0.85, 0.85, 0.85),
        borderWidth: 1,
      });

      // Top slide indicator
      await drawSmartText(pdfDoc, page, `Slide ${i + 1}`, {
        x: pageWidth - margin - 50,
        y: pageHeight - 40,
        size: 10,
        font,
        color: rgb(0.5, 0.5, 0.5),
      });

      let y = pageHeight - margin;
      let isFirst = true;

      for (const line of extractedLines) {
        if (y < margin + 25) break;

        if (isFirst) {
          await drawSmartText(pdfDoc, page, line.slice(0, 60), {
            x: margin,
            y,
            size: 22,
            font: boldFont,
            bold: true,
            color: rgb(0.06, 0.16, 0.26),
          });
          y -= 38;
          isFirst = false;
        } else {
          await drawSmartText(pdfDoc, page, `•  ${line.slice(0, 95)}`, {
            x: margin + 15,
            y,
            size: 13,
            font,
            color: rgb(0.2, 0.2, 0.2),
          });
          y -= 24;
        }
      }

      if (extractedLines.length === 0) {
        await drawSmartText(pdfDoc, page, `Slide ${i + 1} (Visual Slide Content)`, {
          x: margin,
          y: pageHeight / 2,
          size: 16,
          font: boldFont,
          bold: true,
          color: rgb(0.4, 0.4, 0.4),
        });
      }
    }
  }

  const bytes = await pdfDoc.save({ useObjectStreams: true });
  return new Blob([bytes as any], { type: 'application/pdf' });
}
