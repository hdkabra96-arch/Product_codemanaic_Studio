import { PDFDocument, PDFFont, PDFImage, PDFPage, RGB, Rotation, rgb } from 'pdf-lib';

const embeddedTextImageCache = new WeakMap<PDFDocument, Map<string, PDFImage>>();

/**
 * Normalizes control characters (tabs, CR, non-breaking spaces) that break WinAnsi encoding.
 */
export function normalizePdfText(text: string): string {
  return text
    .replace(/\r/g, '')
    .replace(/\t/g, '    ')
    .replace(/[\u00A0\u2007\u202F]/g, ' ');
}

/**
 * Checks whether a string can be natively encoded using a pdf-lib StandardFont (WinAnsi).
 */
export function canEncodeWinAnsi(font: PDFFont, text: string): boolean {
  try {
    font.encodeText(text);
    return true;
  } catch {
    return false;
  }
}

/**
 * Replaces characters outside WinAnsi with safe ASCII fallbacks (for non-DOM SSR fallback).
 */
export function sanitizeForWinAnsi(font: PDFFont, text: string): string {
  const normalized = normalizePdfText(text)
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/[—–]/g, '-')
    .replace(/₹/g, 'Rs.')
    .replace(/→/g, '->')
    .replace(/←/g, '<-');

  if (canEncodeWinAnsi(font, normalized)) return normalized;

  let out = '';
  for (const ch of normalized) {
    if (canEncodeWinAnsi(font, ch)) {
      out += ch;
    } else if (!/[\u200B-\u200D\uFEFF]/.test(ch)) {
      out += '?';
    }
  }
  return out;
}

function getCanvasContext(size: number, bold: boolean): CanvasRenderingContext2D | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.font = `${bold ? '700 ' : '400 '}${size}px system-ui, -apple-system, "Segoe UI", "Noto Sans Devanagari", "Noto Sans", Roboto, Arial, sans-serif`;
  return ctx;
}

/**
 * Measures text width in PDF points, falling back to browser Canvas shaping for Unicode scripts.
 */
export function measureSmartTextWidth(
  font: PDFFont,
  text: string,
  size: number,
  bold: boolean = false
): number {
  const normalized = normalizePdfText(text);
  if (!normalized) return 0;

  if (canEncodeWinAnsi(font, normalized)) {
    return font.widthOfTextAtSize(normalized, size);
  }

  const ctx = getCanvasContext(size, bold);
  if (ctx) {
    return ctx.measureText(normalized).width;
  }

  return sanitizeForWinAnsi(font, normalized).length * size * 0.55;
}

export interface DrawSmartTextOptions {
  x: number;
  y: number;
  size: number;
  font: PDFFont;
  bold?: boolean;
  color?: RGB;
  opacity?: number;
  rotate?: Rotation;
}

function colorToCss(color?: RGB): string {
  const c = color as unknown as { red?: number; green?: number; blue?: number } | undefined;
  const r = Math.round((c?.red ?? 0.1) * 255);
  const g = Math.round((c?.green ?? 0.1) * 255);
  const b = Math.round((c?.blue ?? 0.1) * 255);
  return `rgb(${r}, ${g}, ${b})`;
}

async function renderUnicodeLineToPng(
  text: string,
  size: number,
  bold: boolean,
  color?: RGB
): Promise<{ pngBytes: Uint8Array; widthPts: number; heightPts: number; descenderPts: number } | null> {
  if (typeof document === 'undefined') return null;

  const scale = 3; // ~216 DPI crisp rendering for non-Latin scripts
  const scaledFontSize = size * scale;
  const fontSpec = `${bold ? '700 ' : '400 '}${scaledFontSize}px system-ui, -apple-system, "Segoe UI", "Noto Sans Devanagari", "Noto Sans", Roboto, Arial, sans-serif`;

  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.font = fontSpec;
  const metrics = ctx.measureText(text);
  const measuredWidth = Math.max(1, Math.ceil(metrics.width) + Math.ceil(scaledFontSize * 0.2));
  const ascent = metrics.actualBoundingBoxAscent || scaledFontSize * 0.95;
  const descent = metrics.actualBoundingBoxDescent || scaledFontSize * 0.35;
  const totalHeight = Math.max(Math.ceil(scaledFontSize * 1.45), Math.ceil(ascent + descent + 6));
  const baselineY = Math.ceil(ascent + 3);

  canvas.width = measuredWidth;
  canvas.height = totalHeight;

  ctx.font = fontSpec;
  ctx.fillStyle = colorToCss(color);
  ctx.textBaseline = 'alphabetic';
  ctx.fillText(text, 0, baselineY);

  const dataUrl = canvas.toDataURL('image/png');
  const base64 = dataUrl.split(',')[1];
  if (!base64) return null;

  const binary = atob(base64);
  const pngBytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    pngBytes[i] = binary.charCodeAt(i);
  }

  return {
    pngBytes,
    widthPts: measuredWidth / scale,
    heightPts: totalHeight / scale,
    descenderPts: (totalHeight - baselineY) / scale,
  };
}

/**
 * Draws a line of text onto a PDFPage safely.
 * Uses crisp native vector PDF text for WinAnsi characters, and high-DPI browser-shaped
 * rendering for Devanagari/Hindi, CJK, Arabic, emojis, rupee symbols, etc.
 */
export async function drawSmartText(
  pdfDoc: PDFDocument,
  page: PDFPage,
  text: string,
  options: DrawSmartTextOptions
): Promise<void> {
  const normalized = normalizePdfText(text);
  if (!normalized.trim()) return;

  if (canEncodeWinAnsi(options.font, normalized)) {
    page.drawText(normalized, {
      x: options.x,
      y: options.y,
      size: options.size,
      font: options.font,
      color: options.color ?? rgb(0.15, 0.15, 0.15),
      opacity: options.opacity,
      rotate: options.rotate,
    });
    return;
  }

  const bold = Boolean(options.bold);
  const colorCss = colorToCss(options.color);
  const cacheKey = `${normalized}|${options.size}|${bold}|${colorCss}`;

  let docCache = embeddedTextImageCache.get(pdfDoc);
  if (!docCache) {
    docCache = new Map<string, PDFImage>();
    embeddedTextImageCache.set(pdfDoc, docCache);
  }

  const rendered = await renderUnicodeLineToPng(normalized, options.size, bold, options.color);
  if (rendered) {
    let pngImage = docCache.get(cacheKey);
    if (!pngImage) {
      pngImage = await pdfDoc.embedPng(rendered.pngBytes);
      docCache.set(cacheKey, pngImage);
    }

    page.drawImage(pngImage, {
      x: options.x,
      y: options.y - rendered.descenderPts,
      width: rendered.widthPts,
      height: rendered.heightPts,
      opacity: options.opacity,
      rotate: options.rotate,
    });
    return;
  }

  // Non-DOM fallback: strip unencodable characters rather than throwing WinAnsi error
  const safeText = sanitizeForWinAnsi(options.font, normalized);
  if (safeText.trim()) {
    page.drawText(safeText, {
      x: options.x,
      y: options.y,
      size: options.size,
      font: options.font,
      color: options.color ?? rgb(0.15, 0.15, 0.15),
      opacity: options.opacity,
      rotate: options.rotate,
    });
  }
}

/**
 * Wraps a text string into lines fitting within maxWidth using smart Unicode width measurement.
 */
export function wrapSmartText(
  font: PDFFont,
  text: string,
  size: number,
  maxWidth: number,
  bold: boolean = false
): string[] {
  const normalized = normalizePdfText(text).trim();
  if (!normalized) return [];

  const words = normalized.split(/\s+/);
  const lines: string[] = [];
  let currentLine = '';

  for (const word of words) {
    // Handle ultra-long unbroken tokens
    if (measureSmartTextWidth(font, word, size, bold) > maxWidth) {
      if (currentLine) {
        lines.push(currentLine);
        currentLine = '';
      }
      let chunk = '';
      for (const ch of word) {
        const nextChunk = chunk + ch;
        if (measureSmartTextWidth(font, nextChunk, size, bold) > maxWidth && chunk) {
          lines.push(chunk);
          chunk = ch;
        } else {
          chunk = nextChunk;
        }
      }
      currentLine = chunk;
      continue;
    }

    const testLine = currentLine ? `${currentLine} ${word}` : word;
    if (measureSmartTextWidth(font, testLine, size, bold) > maxWidth && currentLine) {
      lines.push(currentLine);
      currentLine = word;
    } else {
      currentLine = testLine;
    }
  }

  if (currentLine) {
    lines.push(currentLine);
  }

  return lines;
}
