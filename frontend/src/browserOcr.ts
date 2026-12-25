import type { Worker } from 'tesseract.js';

export interface BrowserOcrPayload {
  filename: string;
  width: number;
  height: number;
  texts: { text: string; x: number; y: number; w: number; h: number }[];
  red_grid: number[][];
  green_grid: number[][];
}

let zhWorkerPromise: Promise<Worker> | null = null;
let engWorkerPromise: Promise<Worker> | null = null;
let workerQueue: Promise<unknown> = Promise.resolve();
let activeStatusCb: ((msg: string) => void) | null = null;

async function getZhWorker(onStatus?: (msg: string) => void): Promise<Worker> {
  if (!zhWorkerPromise) {
    zhWorkerPromise = (async () => {
      onStatus?.('首次載入繁體中文字庫（之後會自動快取）...');
      const Tesseract = await import('tesseract.js');
      const w = await Tesseract.createWorker('chi_tra', Tesseract.OEM.LSTM_ONLY, {
        logger: (m) => {
          if (!activeStatusCb) return;
          const pct = Math.round((m.progress || 0) * 100);
          if (m.status === 'loading language traineddata') {
            activeStatusCb(`下載繁體中文字庫 (${pct}%)...`);
          } else if (m.status === 'recognizing text') {
            activeStatusCb(`辨識球隊及聯賽 (${pct}%)...`);
          }
        },
      });
      await w.setParameters({
        tessedit_pageseg_mode: Tesseract.PSM.SINGLE_COLUMN,
      });
      return w;
    })().catch((err) => {
      zhWorkerPromise = null;
      throw err;
    });
  }
  return zhWorkerPromise;
}

async function getEngWorker(onStatus?: (msg: string) => void): Promise<Worker> {
  if (!engWorkerPromise) {
    engWorkerPromise = (async () => {
      onStatus?.('載入盤口數字字庫...');
      const Tesseract = await import('tesseract.js');
      const w = await Tesseract.createWorker('eng', Tesseract.OEM.LSTM_ONLY, {
        logger: (m) => {
          if (!activeStatusCb) return;
          const pct = Math.round((m.progress || 0) * 100);
          if (m.status === 'recognizing text') {
            activeStatusCb(`辨識讓球盤口及賠率 (${pct}%)...`);
          }
        },
      });
      await w.setParameters({
        tessedit_pageseg_mode: Tesseract.PSM.SPARSE_TEXT,
        tessedit_char_whitelist: '0123456789.+-/[]()',
      });
      return w;
    })().catch((err) => {
      engWorkerPromise = null;
      throw err;
    });
  }
  return engWorkerPromise;
}

function loadImageFromFile(file: File): Promise<{ img: HTMLImageElement; cleanup: () => void }> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => resolve({ img, cleanup: () => URL.revokeObjectURL(url) });
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('無法讀取圖片格式'));
    };
    img.src = url;
  });
}

function buildColorGrids(img: HTMLImageElement): { red_grid: number[][]; green_grid: number[][] } {
  const gridCols = 100;
  const gridRows = 200;
  const red_grid: number[][] = Array.from({ length: gridRows }, () => Array(gridCols).fill(0));
  const green_grid: number[][] = Array.from({ length: gridRows }, () => Array(gridCols).fill(0));

  const sw = Math.min(300, Math.max(1, img.naturalWidth));
  const sh = Math.min(600, Math.max(1, img.naturalHeight));
  const canvas = document.createElement('canvas');
  canvas.width = sw;
  canvas.height = sh;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return { red_grid, green_grid };

  ctx.drawImage(img, 0, 0, sw, sh);
  const data = ctx.getImageData(0, 0, sw, sh).data;

  for (let py = 0; py < sh; py++) {
    const gr = Math.min(gridRows - 1, Math.floor((py * gridRows) / sh));
    const rowOffset = py * sw * 4;
    for (let px = 0; px < sw; px++) {
      const idx = rowOffset + px * 4;
      const r = data[idx];
      const g = data[idx + 1];
      const b = data[idx + 2];
      if (r > 165 && g < 85 && b < 85 && r - g > 100) {
        const gc = Math.min(gridCols - 1, Math.floor((px * gridCols) / sw));
        red_grid[gr][gc] += 1;
      } else if (g > 135 && r < 70 && b < 110 && g - r > 85) {
        const gc = Math.min(gridCols - 1, Math.floor((px * gridCols) / sw));
        green_grid[gr][gc] += 1;
      }
    }
  }

  return { red_grid, green_grid };
}

/**
 * Crop a vertical slice [xFrac0..xFrac1] of the screenshot, upscale cleanly,
 * erase colored UI icons / red pen marks (saturation > 45 -> pure white),
 * auto-handle dark mode, and boost contrast directly on pixel data (iOS Safari safe!).
 */
function buildCroppedCleanCanvas(
  img: HTMLImageElement,
  xFrac0: number,
  xFrac1: number,
  targetWidth: number
): HTMLCanvasElement {
  const nw = Math.max(1, img.naturalWidth);
  const nh = Math.max(1, img.naturalHeight);
  const sx = Math.floor(nw * xFrac0);
  const sw = Math.max(1, Math.floor(nw * (xFrac1 - xFrac0)));
  const scale = Math.min(2.4, Math.max(1.0, targetWidth / sw));
  const cw = Math.round(sw * scale);
  const ch = Math.round(nh * scale);

  const canvas = document.createElement('canvas');
  canvas.width = cw;
  canvas.height = ch;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return canvas;

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, sx, 0, sw, nh, 0, 0, cw, ch);

  const imgData = ctx.getImageData(0, 0, cw, ch);
  const d = imgData.data;

  // Detect dark-mode screenshots using mid-body luminance sample
  let lumSum = 0;
  let lumCnt = 0;
  const startRow = Math.floor(ch * 0.25);
  const endRow = Math.floor(ch * 0.85);
  for (let y = startRow; y < endRow; y += 8) {
    const off = y * cw * 4;
    for (let x = 0; x < cw; x += 8) {
      const i = off + x * 4;
      lumSum += 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
      lumCnt++;
    }
  }
  const isDarkBg = lumCnt > 0 && lumSum / lumCnt < 110;

  for (let i = 0; i < d.length; i += 4) {
    const r = d[i];
    const g = d[i + 1];
    const b = d[i + 2];
    const maxC = Math.max(r, g, b);
    const minC = Math.min(r, g, b);
    // Erase colored icons (green [$->], red clock, red/green checkmarks, green top bar)
    if (maxC - minC > 45) {
      d[i] = 255;
      d[i + 1] = 255;
      d[i + 2] = 255;
      continue;
    }
    let gray = 0.299 * r + 0.587 * g + 0.114 * b;
    if (isDarkBg) {
      gray = 255 - gray;
    }
    // Crisp contrast stretch so light-grey league names turn dark & clean on white
    let out = (gray - 165) * 2.1 + 165;
    if (out > 230) out = 255;
    else if (out < 0) out = 0;
    d[i] = out;
    d[i + 1] = out;
    d[i + 2] = out;
  }

  ctx.putImageData(imgData, 0, 0);
  return canvas;
}

function cleanZhLineText(raw: string): string {
  // Strip spaces inserted by Tesseract between Chinese characters while keeping date/time readable
  let s = raw.trim();
  // Remove spaces adjacent to CJK characters
  s = s.replace(/([\u4e00-\u9fff])\s+/g, '$1').replace(/\s+([\u4e00-\u9fff])/g, '$1');
  // Collapse multiple spaces
  s = s.replace(/\s+/g, ' ').trim();
  return s;
}

export function extractOcrAndColorGridInBrowser(
  file: File,
  onStatus?: (msg: string) => void
): Promise<BrowserOcrPayload> {
  const task = workerQueue.then(async () => {
    activeStatusCb = onStatus || null;
    try {
      const { img, cleanup } = await loadImageFromFile(file);
      let red_grid: number[][];
      let green_grid: number[][];
      let leftCanvas: HTMLCanvasElement;
      let rightCanvas: HTMLCanvasElement;
      const width = img.naturalWidth;
      const height = img.naturalHeight;

      const leftX0 = 0.0;
      const leftX1 = 0.48;
      const rightX0 = 0.46;
      const rightX1 = 0.98;

      try {
        const grids = buildColorGrids(img);
        red_grid = grids.red_grid;
        green_grid = grids.green_grid;
        leftCanvas = buildCroppedCleanCanvas(img, leftX0, leftX1, 760);
        rightCanvas = buildCroppedCleanCanvas(img, rightX0, rightX1, 680);
      } finally {
        cleanup();
      }

      const texts: { text: string; x: number; y: number; w: number; h: number }[] = [];

      // Pass 1: Right Column (HKJC handicap lines & decimal odds) with eng + numeric whitelist
      const engWorker = await getEngWorker(onStatus);
      const rightRes = await engWorker.recognize(rightCanvas, {}, { blocks: true });
      const rw = rightCanvas.width;
      const rh = rightCanvas.height;
      const rightSpan = rightX1 - rightX0;

      const homeOddsYs: number[] = [];
      const awayOddsYs: number[] = [];
      const parseOddsVal = (raw: string): number | null => {
        const s = raw.trim().replace(',', '.');
        if (/^\d\.\d{2}$/.test(s)) {
          const v = parseFloat(s);
          return v >= 1.05 && v <= 6.5 ? v : null;
        }
        if (/^[1-5]\d{2}$/.test(s)) {
          const v = parseInt(s, 10) / 100;
          return v >= 1.1 && v <= 5.99 ? v : null;
        }
        return null;
      };

      for (const block of rightRes.data.blocks || []) {
        for (const para of block.paragraphs || []) {
          for (const line of para.lines || []) {
            for (const word of line.words || []) {
              const txt = (word.text || '').trim();
              if (!txt || word.confidence < 20) continue;
              const { x0, y0, x1, y1 } = word.bbox;
              const nx = rightX0 + (x0 / rw) * rightSpan;
              const ny = y0 / rh;
              texts.push({
                text: txt,
                x: nx,
                y: ny,
                w: ((x1 - x0) / rw) * rightSpan,
                h: (y1 - y0) / rh,
              });
              if (parseOddsVal(txt) !== null && ny > 0.15 && ny < 0.90) {
                if (nx >= 0.48 && nx <= 0.70) homeOddsYs.push(ny);
                else if (nx > 0.70 && nx <= 0.96) awayOddsYs.push(ny);
              }
            }
          }
        }
      }

      // Pair Home & Away odds Y-positions so we know EVERY visible match row on the screenshot
      homeOddsYs.sort((a, b) => a - b);
      awayOddsYs.sort((a, b) => a - b);
      const oddsAnchors: number[] = [];
      const usedAway = new Set<number>();
      for (const hy of homeOddsYs) {
        let bestIdx = -1;
        let bestDy = 0.025;
        for (let ai = 0; ai < awayOddsYs.length; ai++) {
          if (usedAway.has(ai)) continue;
          const dy = Math.abs(awayOddsYs[ai] - hy);
          if (dy <= bestDy) {
            bestDy = dy;
            bestIdx = ai;
          }
        }
        if (bestIdx >= 0) {
          usedAway.add(bestIdx);
          oddsAnchors.push((hy + awayOddsYs[bestIdx]) / 2);
        }
      }

      // Pass 2: Left Column (HKJC Traditional Chinese leagues, teams, dates, kickoff times)
      const zhWorker = await getZhWorker(onStatus);
      const leftRes = await zhWorker.recognize(leftCanvas, {}, { blocks: true });
      const lw = leftCanvas.width;
      const lh = leftCanvas.height;
      const leftSpan = leftX1 - leftX0;
      const leftTexts: { text: string; x: number; y: number; w: number; h: number }[] = [];

      for (const block of leftRes.data.blocks || []) {
        for (const para of block.paragraphs || []) {
          for (const line of para.lines || []) {
            const txt = cleanZhLineText(line.text || '');
            if (!txt || line.confidence < 25) continue;
            const { x0, y0, x1, y1 } = line.bbox;
            leftTexts.push({
              text: txt,
              x: leftX0 + (x0 / lw) * leftSpan,
              y: y0 / lh,
              w: ((x1 - x0) / lw) * leftSpan,
              h: (y1 - y0) / lh,
            });
          }
        }
      }

      // Pass 2b: Automatic Single-Row Rescue (PSM 6) for any match row whose teams/league were dropped by full-column PSM 4!
      if (oddsAnchors.length > 0) {
        let rowStep = 0.105;
        if (oddsAnchors.length >= 2) {
          let minGap = 1.0;
          for (let i = 0; i < oddsAnchors.length - 1; i++) {
            const g = oddsAnchors[i + 1] - oddsAnchors[i];
            if (g > 0.04 && g < minGap) minGap = g;
          }
          if (minGap < 1.0) rowStep = Math.max(0.082, Math.min(0.145, minGap));
        }

        const cjkRe = /[\u4e00-\u9fff]/;
        const dateTimeRe = /(\d{2}\/\d{2}\/\d{4}|\d{1,2}:\d{2})/;
        const missingBands: { top: number; bot: number }[] = [];

        for (let i = 0; i < oddsAnchors.length; i++) {
          const oy = oddsAnchors[i];
          let top = Math.max(0.05, oy - rowStep * 0.48);
          let bot = Math.min(0.95, oy + rowStep * 0.56);
          if (i > 0) top = Math.max(top, (oddsAnchors[i - 1] + oy) / 2 + 0.002);
          if (i + 1 < oddsAnchors.length) bot = Math.min(bot, (oy + oddsAnchors[i + 1]) / 2 - 0.002);

          const cjkLinesInRow = leftTexts.filter(
            (t) =>
              t.x < 0.25 &&
              t.y >= top &&
              t.y <= bot &&
              cjkRe.test(t.text) &&
              !dateTimeRe.test(t.text)
          );
          if (cjkLinesInRow.length < 3) {
            missingBands.push({ top, bot });
          }
        }

        if (missingBands.length > 0) {
          const Tesseract = await import('tesseract.js');
          onStatus?.(`補掃漏網賽事 (${missingBands.length} 場)...`);
          try {
            await zhWorker.setParameters({ tessedit_pageseg_mode: Tesseract.PSM.SINGLE_BLOCK });
            const padY = 16;
            for (const band of missingBands) {
              const rectTop = Math.max(0, Math.floor(band.top * lh));
              const rectH = Math.max(24, Math.min(lh - rectTop, Math.ceil((band.bot - band.top) * lh)));
              // IMPORTANT: Crop into a standalone padded mini-canvas instead of using Tesseract's
              // `rectangle` option (which corrupts coordinates/text on tall upscaled canvases!).
              const rowCanvas = document.createElement('canvas');
              rowCanvas.width = lw;
              rowCanvas.height = rectH + padY * 2;
              const rCtx = rowCanvas.getContext('2d');
              if (!rCtx) continue;
              rCtx.fillStyle = '#ffffff';
              rCtx.fillRect(0, 0, rowCanvas.width, rowCanvas.height);
              rCtx.drawImage(leftCanvas, 0, rectTop, lw, rectH, 0, padY, lw, rectH);

              const rRes = await zhWorker.recognize(rowCanvas, {}, { blocks: true });
              const rescued: { text: string; x: number; y: number; w: number; h: number }[] = [];
              for (const block of rRes.data.blocks || []) {
                for (const para of block.paragraphs || []) {
                  for (const line of para.lines || []) {
                    const txt = cleanZhLineText(line.text || '');
                    if (!txt || line.confidence < 22) continue;
                    const { x0, y0, x1, y1 } = line.bbox;
                    rescued.push({
                      text: txt,
                      x: leftX0 + (x0 / lw) * leftSpan,
                      y: (rectTop + Math.max(0, y0 - padY)) / lh,
                      w: ((x1 - x0) / lw) * leftSpan,
                      h: (y1 - y0) / lh,
                    });
                  }
                }
              }
              if (rescued.length > 0) {
                // Keep existing lines outside this band and replace incomplete band with rescued lines
                for (let j = leftTexts.length - 1; j >= 0; j--) {
                  if (leftTexts[j].y >= band.top && leftTexts[j].y <= band.bot) {
                    leftTexts.splice(j, 1);
                  }
                }
                leftTexts.push(...rescued);
              }
            }
          } finally {
            await zhWorker.setParameters({ tessedit_pageseg_mode: Tesseract.PSM.SINGLE_COLUMN });
          }
        }
      }

      texts.push(...leftTexts);

      return {
        filename: file.name || 'screenshot.jpg',
        width,
        height,
        texts,
        red_grid,
        green_grid,
      };
    } finally {
      activeStatusCb = null;
    }
  });

  workerQueue = task.catch(() => undefined);
  return task;
}
