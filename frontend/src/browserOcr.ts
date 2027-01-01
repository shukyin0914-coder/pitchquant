import type { Worker } from 'tesseract.js';

export interface BrowserOcrPayload {
  filename: string;
  width: number;
  height: number;
  texts: { text: string; x: number; y: number; w: number; h: number; src?: string }[];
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
  targetWidth: number,
  yFrac0 = 0.0,
  yFrac1 = 1.0
): HTMLCanvasElement {
  const nw = Math.max(1, img.naturalWidth);
  const nh = Math.max(1, img.naturalHeight);
  const sx = Math.floor(nw * xFrac0);
  const sy = Math.floor(nh * yFrac0);
  const sw = Math.max(1, Math.floor(nw * (xFrac1 - xFrac0)));
  const sh = Math.max(1, Math.floor(nh * (yFrac1 - yFrac0)));
  const scale = Math.min(2.4, Math.max(1.0, targetWidth / sw));
  const cw = Math.round(sw * scale);
  const ch = Math.round(sh * scale);

  const canvas = document.createElement('canvas');
  canvas.width = cw;
  canvas.height = ch;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return canvas;

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, sx, sy, sw, sh, 0, 0, cw, ch);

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

      // Compute dynamic rowStep once for both right-column line rescue & left-column team rescue
      let rowStep = 0.105;
      if (oddsAnchors.length >= 2) {
        let minGap = 1.0;
        for (let i = 0; i < oddsAnchors.length - 1; i++) {
          const g = oddsAnchors[i + 1] - oddsAnchors[i];
          if (g > 0.04 && g < minGap) minGap = g;
        }
        if (minGap < 1.0) rowStep = Math.max(0.082, Math.min(0.145, minGap));
      }

      // Pass 1b: Right-Column Handicap Line Rescue (catches short lines like [-1] / [+1] / [0] dropped by PSM 11!)
      const looksLikeLine = (raw: string): boolean => {
        const s = raw.replace(/[\[\]()（）\s]/g, '');
        return /^[+-]?\d(?:\.5)?(?:\/[+-]?\d(?:\.5)?)?$/.test(s);
      };
      if (oddsAnchors.length > 0) {
        const missingLineAnchors: number[] = [];
        for (const oy of oddsAnchors) {
          const hasLine = texts.some(
            (t) =>
              t.x >= 0.44 &&
              t.x <= 0.96 &&
              t.y >= oy - rowStep * 0.42 &&
              t.y <= oy - 0.004 &&
              looksLikeLine(t.text)
          );
          if (!hasLine) missingLineAnchors.push(oy);
        }
        if (missingLineAnchors.length > 0) {
          const Tesseract = await import('tesseract.js');
          try {
            await engWorker.setParameters({
              tessedit_pageseg_mode: Tesseract.PSM.SINGLE_BLOCK,
              tessedit_char_whitelist: '0123456789.+-/[]()',
            });
            const padY = 18;
            for (const oy of missingLineAnchors) {
              const bandTop = Math.max(0.05, oy - rowStep * 0.44);
              const bandBot = Math.max(bandTop + 0.015, oy - 0.002);
              const rTop = Math.max(0, Math.floor(bandTop * rh));
              const rH = Math.max(18, Math.min(rh - rTop, Math.ceil((bandBot - bandTop) * rh)));
              const lineCanvas = document.createElement('canvas');
              lineCanvas.width = rw;
              lineCanvas.height = rH + padY * 2;
              const lCtx = lineCanvas.getContext('2d');
              if (!lCtx) continue;
              lCtx.fillStyle = '#ffffff';
              lCtx.fillRect(0, 0, lineCanvas.width, lineCanvas.height);
              lCtx.drawImage(rightCanvas, 0, rTop, rw, rH, 0, padY, rw, rH);
              const lRes = await engWorker.recognize(lineCanvas, {}, { blocks: true });
              for (const block of lRes.data.blocks || []) {
                for (const para of block.paragraphs || []) {
                  for (const line of para.lines || []) {
                    for (const word of line.words || []) {
                      const txt = (word.text || '').trim();
                      if (!txt || word.confidence < 15 || !looksLikeLine(txt)) continue;
                      const { x0, y0, x1, y1 } = word.bbox;
                      texts.push({
                        text: txt,
                        x: rightX0 + (x0 / rw) * rightSpan,
                        y: (rTop + Math.max(0, y0 - padY)) / rh,
                        w: ((x1 - x0) / rw) * rightSpan,
                        h: (y1 - y0) / rh,
                      });
                    }
                  }
                }
              }
            }
          } finally {
            await engWorker.setParameters({
              tessedit_pageseg_mode: Tesseract.PSM.SPARSE_TEXT,
              tessedit_char_whitelist: '0123456789.+-/[]()',
            });
          }
        }
      }

      // Pass 2: Left Column (HKJC Traditional Chinese leagues, teams, dates, kickoff times)
      const zhWorker = await getZhWorker(onStatus);
      const leftRes = await zhWorker.recognize(leftCanvas, {}, { blocks: true });
      const lw = leftCanvas.width;
      const lh = leftCanvas.height;
      const leftSpan = leftX1 - leftX0;
      const leftTexts: { text: string; x: number; y: number; w: number; h: number; src?: string }[] = [];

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

      // Detect bottom HKJC footer ("更新時間" / "加入注項" / bottom tab bar) so Pass 2b NEVER crops across it!
      let footerY = 0.96;
      for (const lt of leftTexts) {
        if (
          lt.y > 0.50 &&
          (lt.text.includes('更新時間') ||
            lt.text.includes('更新') ||
            lt.text.includes('加入注項') ||
            lt.text === '主頁' ||
            lt.text === '馬上發現' ||
            lt.text === '投注區')
        ) {
          footerY = Math.min(footerY, lt.y - 0.005);
        }
      }

      // Pass 2b: Automatic Single-Row Rescue (tight white-padded crop + non-destructive merge)
      // Catches any match row whose teams/league (e.g. 狼隊 / 史雲斯 / 熱刺) were dropped by full-column PSM 4!
      if (oddsAnchors.length > 0) {
        const cjkRe = /[\u4e00-\u9fff]{2,}/;
        const latinClubRe = /^(?:(?:FC|SC|CF|AC|AFC)\s*[A-Z0-9&\-]{2,14}|[A-Z0-9&\-]{2,14}\s*(?:FC|SC|CF|AC|AFC)|NAC|AVS|PAOK|AIK|AZ|PSV|AEK|CSKA|BATE|QPR|WBA|RKC|NEC|PEC|HSV|TSG)$/;
        const dateTimeRe = /(\d{1,2}\s*[/\-／]\s*\d{1,2}\s*[/\-／]\s*20\d{2}|\d{1,2}\s*[:：;；]\s*\d{2})/;
        const timeOnlyRe = /(\d{1,2}\s*[:：;；]\s*\d{2})/;
        const isTeamOrLeagueLine = (txt: string) =>
          (cjkRe.test(txt) || latinClubRe.test(txt.trim())) && !dateTimeRe.test(txt);
        const missingBands: { top: number; bot: number }[] = [];

        for (let i = 0; i < oddsAnchors.length; i++) {
          const oy = oddsAnchors[i];
          // NEVER force-rescue a bottom row physically sliced in half by the 更新時間 footer bar (causes nn'.2n上 / 出過7?k王)!
          if (footerY < 0.95 && footerY - oy < rowStep * 0.46) {
            continue;
          }
          let top = Math.max(0.05, oy - rowStep * 0.48);
          let bot = Math.min(footerY, oy + rowStep * 0.64);
          if (i > 0) top = Math.max(top, (oddsAnchors[i - 1] + oy) / 2 + 0.002);
          if (i + 1 < oddsAnchors.length) bot = Math.min(bot, (oy + oddsAnchors[i + 1]) / 2 + 0.006);
          if (bot <= top + 0.025) continue;

          const cjkLinesInRow = leftTexts.filter(
            (t) =>
              t.x < 0.25 &&
              t.y >= top &&
              t.y <= bot &&
              isTeamOrLeagueLine(t.text)
          );
          if (cjkLinesInRow.length < 3) {
            missingBands.push({ top, bot });
          }
        }

        if (missingBands.length > 0) {
          const Tesseract = await import('tesseract.js');
          onStatus?.(`補掃漏網賽事 (${missingBands.length} 場)...`);
          // Crop tightly around the actual left text column (x=0..0.38 of screenshot) so 2-char club names aren't dwarfed by empty space
          const cropW = Math.max(120, Math.min(lw, Math.round(lw * 0.80)));
          const padX = 16;
          const padY = 18;
          const runRowRecognize = async (
            rowCanvas: HTMLCanvasElement,
            rectTop: number,
            psm: (typeof Tesseract.PSM)[keyof typeof Tesseract.PSM]
          ) => {
            await zhWorker.setParameters({ tessedit_pageseg_mode: psm });
            const rRes = await zhWorker.recognize(rowCanvas, {}, { blocks: true });
            const found: { text: string; x: number; y: number; w: number; h: number }[] = [];
            for (const block of rRes.data.blocks || []) {
              for (const para of block.paragraphs || []) {
                for (const line of para.lines || []) {
                  const txt = cleanZhLineText(line.text || '');
                  // Require >= 38 confidence and non-sliver height so sliced bottom pixels NEVER hallucinate nn'.2n上 / 出過7?k王
                  if (!txt || line.confidence < 38) continue;
                  const { x0, y0, x1, y1 } = line.bbox;
                  const hNorm = (y1 - y0) / lh;
                  if (hNorm < 0.008) continue;
                  found.push({
                    text: txt,
                    x: leftX0 + (Math.max(0, x0 - padX) / lw) * leftSpan,
                    y: (rectTop + Math.max(0, y0 - padY)) / lh,
                    w: ((x1 - x0) / lw) * leftSpan,
                    h: hNorm,
                  });
                }
              }
            }
            return found;
          };

          try {
            for (const band of missingBands) {
              const rectTop = Math.max(0, Math.floor(band.top * lh));
              const rectH = Math.max(24, Math.min(lh - rectTop, Math.ceil((band.bot - band.top) * lh)));
              const rowCanvas = document.createElement('canvas');
              rowCanvas.width = cropW + padX * 2;
              rowCanvas.height = rectH + padY * 2;
              const rCtx = rowCanvas.getContext('2d');
              if (!rCtx) continue;
              rCtx.fillStyle = '#ffffff';
              rCtx.fillRect(0, 0, rowCanvas.width, rowCanvas.height);
              rCtx.drawImage(leftCanvas, 0, rectTop, cropW, rectH, padX, padY, cropW, rectH);

              let rescued = await runRowRecognize(rowCanvas, rectTop, Tesseract.PSM.SINGLE_BLOCK);
              const validCount = (arr: typeof rescued) =>
                arr.filter((t) => t.x < 0.25 && isTeamOrLeagueLine(t.text)).length;

              // Second fallback with PSM 4 on the tight mini-canvas if PSM 6 missed a line
              if (validCount(rescued) < 3) {
                const alt = await runRowRecognize(rowCanvas, rectTop, Tesseract.PSM.SINGLE_COLUMN);
                if (validCount(alt) > validCount(rescued)) {
                  rescued = alt;
                }
              }

              if (rescued.length > 0) {
                // Non-destructive Y-merge: keep any existing line in this band that rescue missed!
                const existingInBand = leftTexts.filter((t) => t.y >= band.top && t.y <= band.bot);
                for (let j = leftTexts.length - 1; j >= 0; j--) {
                  if (leftTexts[j].y >= band.top && leftTexts[j].y <= band.bot) {
                    leftTexts.splice(j, 1);
                  }
                }
                const merged = [...rescued];
                for (const ex of existingInBand) {
                  const hasNear = merged.some((m) => Math.abs(m.y - ex.y) < 0.012);
                  // Preserve BOTH team/league lines AND date/kickoff-time lines (never wipe 02:00 / 25/12/2026!)
                  if (!hasNear && (isTeamOrLeagueLine(ex.text) || dateTimeRe.test(ex.text))) {
                    merged.push(ex);
                  }
                }
                leftTexts.push(...merged);
              }
            }
          } finally {
            await zhWorker.setParameters({ tessedit_pageseg_mode: Tesseract.PSM.SINGLE_COLUMN });
          }
        }

        // Pass 2c: Precision Kickoff-Time Digit Pass (runs fast engWorker with '0123456789:' whitelist on EVERY row!)
        // Strictly crops BELOW the Away Team text and ABOVE footerY / next row midpoint so engWorker NEVER reads
        // Away Team strokes or the "更新時間" footer clock as kickoff time, and overrides fuzzy chi_tra digit guesses!
        const timeScanAnchors: { oy: number; top: number; bot: number }[] = [];
        for (let i = 0; i < oddsAnchors.length; i++) {
          const oy = oddsAnchors[i];
          if (footerY < 0.95 && footerY - oy < rowStep * 0.44) continue;
          let bot = Math.min(footerY - 0.004, oy + rowStep * 0.64);
          if (i + 1 < oddsAnchors.length) {
            bot = Math.min(bot, (oy + oddsAnchors[i + 1]) / 2 - 0.003);
          }
          // Find detected away team line below oy (oy - 0.004 .. oy + rowStep * 0.34) so we start strictly BELOW it
          const awayLines = leftTexts.filter(
            (t) =>
              t.x < 0.28 &&
              t.y >= oy - 0.004 &&
              t.y <= oy + rowStep * 0.34 &&
              isTeamOrLeagueLine(t.text)
          );
          let top = Math.max(0.05, oy + rowStep * 0.22);
          if (awayLines.length > 0) {
            const awayBottom = Math.max(...awayLines.map((t) => t.y + Math.max(0.010, t.h)));
            top = Math.max(oy + rowStep * 0.16, Math.min(bot - 0.014, awayBottom - 0.002));
          }
          if (bot > top + 0.012) {
            timeScanAnchors.push({ oy, top, bot });
          }
        }

        const dateBannerRe = /\d{1,2}\s*[/\-／]\s*\d{1,2}\s*[/\-／]\s*20\d{2}/;
        const hasAnyDateBanner = leftTexts.some((t) => t.y < Math.min(0.86, footerY) && dateBannerRe.test(t.text));
        // Detect inter-row gaps (> 1.15 * rowStep) where HKJC inserts a 2nd date banner (e.g. next day 02:00)
        const hasUnparsedMidBannerGap = oddsAnchors.some((oy, i) => {
          if (i + 1 >= oddsAnchors.length) return false;
          const nextOy = oddsAnchors[i + 1];
          if (nextOy - oy <= rowStep * 1.15) return false;
          const hasBannerInGap = leftTexts.some(
            (t) => t.y > oy + 0.02 && t.y < nextOy - 0.01 && dateBannerRe.test(t.text)
          );
          return !hasBannerInGap;
        });

        if (timeScanAnchors.length > 0 || !hasAnyDateBanner || hasUnparsedMidBannerGap) {
          const Tesseract = await import('tesseract.js');
          try {
            if (timeScanAnchors.length > 0) {
              await engWorker.setParameters({
                tessedit_pageseg_mode: Tesseract.PSM.SPARSE_TEXT,
                tessedit_char_whitelist: '0123456789:',
              });
              const timeCropW = Math.max(90, Math.min(lw, Math.round(lw * 0.44)));
              const padX = 12;
              const padY = 10;
              for (const slot of timeScanAnchors) {
                const rTop = Math.max(0, Math.floor(slot.top * lh));
                const rH = Math.max(18, Math.min(lh - rTop, Math.ceil((slot.bot - slot.top) * lh)));
                const tCanvas = document.createElement('canvas');
                tCanvas.width = timeCropW + padX * 2;
                tCanvas.height = rH + padY * 2;
                const tCtx = tCanvas.getContext('2d');
                if (!tCtx) continue;
                tCtx.fillStyle = '#ffffff';
                tCtx.fillRect(0, 0, tCanvas.width, tCanvas.height);
                tCtx.drawImage(leftCanvas, 0, rTop, timeCropW, rH, padX, padY, timeCropW, rH);
                const tRes = await engWorker.recognize(tCanvas, {}, { blocks: true });
                let foundTime: string | null = null;
                let foundConf = 0;
                let foundX = 0.04;
                let foundY = (slot.top + slot.bot) / 2;
                for (const block of tRes.data.blocks || []) {
                  for (const para of block.paragraphs || []) {
                    for (const line of para.lines || []) {
                      if ((line.confidence || 0) < 35) continue;
                      const raw = (line.text || '').replace(/\s+/g, '');
                      const m = raw.match(/(?<!\d)([01]?\d|2[0-3]):([0-5]\d)(?!\d)/);
                      if (m && (line.confidence || 0) >= foundConf) {
                        foundTime = `${m[1].padStart(2, '0')}:${m[2]}`;
                        foundConf = line.confidence || 0;
                        const { x0, y0 } = line.bbox;
                        foundX = leftX0 + (Math.max(0, x0 - padX) / lw) * leftSpan;
                        foundY = (rTop + Math.max(0, y0 - padY)) / lh;
                      }
                    }
                  }
                }
                if (foundTime) {
                  // Replace any fuzzy chi_tra kickoff time inside this exact row's time band with crisp engWorker digits
                  for (let j = leftTexts.length - 1; j >= 0; j--) {
                    const lt = leftTexts[j];
                    if (
                      lt.x < 0.28 &&
                      lt.y >= slot.oy + rowStep * 0.14 &&
                      lt.y <= slot.bot + 0.004 &&
                      timeOnlyRe.test(lt.text) &&
                      !dateBannerRe.test(lt.text)
                    ) {
                      leftTexts.splice(j, 1);
                    }
                  }
                  leftTexts.push({
                    text: foundTime,
                    x: Math.min(0.20, foundX),
                    y: Math.max(slot.oy + rowStep * 0.20, foundY),
                    w: 0.08,
                    h: 0.018,
                    src: 'eng_time',
                  });
                }
              }
            }

            // Rescue missing top or mid-page date banners (e.g. grey "25/12/2026" / "02/01/2027" missed by chi_tra)
            if (!hasAnyDateBanner || hasUnparsedMidBannerGap) {
              await engWorker.setParameters({
                tessedit_pageseg_mode: Tesseract.PSM.SPARSE_TEXT,
                tessedit_char_whitelist: '0123456789/-',
              });
              const dRes = await engWorker.recognize(leftCanvas, {}, { blocks: true });
              for (const block of dRes.data.blocks || []) {
                for (const para of block.paragraphs || []) {
                  for (const line of para.lines || []) {
                    const raw = (line.text || '').replace(/\s+/g, '');
                    const dm = raw.match(/(\d{1,2}[\/\-]\d{1,2}[\/\-]20\d{2})/);
                    if (dm) {
                      const { x0, y0, x1, y1 } = line.bbox;
                      const ny = y0 / lh;
                      if (ny >= footerY) continue;
                      leftTexts.push({
                        text: dm[1].replace(/-/g, '/'),
                        x: leftX0 + (x0 / lw) * leftSpan,
                        y: ny,
                        w: ((x1 - x0) / lw) * leftSpan,
                        h: (y1 - y0) / lh,
                      });
                    }
                  }
                }
              }
            }
          } finally {
            await engWorker.setParameters({
              tessedit_pageseg_mode: Tesseract.PSM.SPARSE_TEXT,
              tessedit_char_whitelist: '0123456789.+-/[]()',
            });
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

/**
 * Dual-pass OCR specifically tuned for ALL HKJC bet slip screenshots:
 *   - Format A: 投注區 / 已接納注項 (full-width single-column card)
 *   - Format B: 是次交易紀錄 / 交易紀錄 (2-column table with left labels & right bet details)
 * Uses zhWorker for Chinese team names + auto right-column crop for 2-column slips,
 * then engWorker line-by-line rescue on every handicap/odds line (e.g. "主 [-0.5/-1] @ 1.80")
 * and gap rescue directly below "讓球" so NO leg is ever dropped by chi_tra misreading @ / [] / +-.
 */
export function extractBetSlipLinesInBrowser(
  file: File,
  onStatus?: (msg: string) => void
): Promise<{ filename: string; lines: string[] }> {
  interface SlipLineBox {
    text: string;
    rawText: string;
    conf: number;
    bbox: { x0: number; y0: number; x1: number; y1: number };
    words: { text: string; bbox: { x0: number; y0: number; x1: number; y1: number } }[];
  }

  const formatSlipLine = (
    words: { text: string; bbox: { x0: number; y0: number; x1: number; y1: number } }[],
    fallback: string
  ): string => {
    const valid = words.filter((w) => (w.text || '').trim().length > 0);
    if (valid.length === 0) return cleanZhLineText(fallback);
    const heights = valid.map((w) => Math.max(8, w.bbox.y1 - w.bbox.y0));
    const medH = heights[Math.floor(heights.length / 2)] || 20;
    let out = valid[0].text.trim();
    for (let i = 1; i < valid.length; i++) {
      const prev = valid[i - 1];
      const cur = valid[i];
      const prevTxt = prev.text.trim();
      const curTxt = cur.text.trim();
      const gap = cur.bbox.x0 - prev.bbox.x1;
      const bothCjk = /[\u4e00-\u9fff]$/.test(prevTxt) && /^[\u4e00-\u9fff]/.test(curTxt);
      // Preserve intentional visual gaps (e.g. "諾域治 對 林肯城") while joining tight CJK characters
      if (!bothCjk || gap > medH * 0.42) {
        out += ' ' + curTxt;
      } else {
        out += curTxt;
      }
    }
    return out.replace(/\s+/g, ' ').trim();
  };

  const collectLineBoxes = (
    blocks: {
      paragraphs: {
        lines: {
          text: string;
          confidence: number;
          bbox: { x0: number; y0: number; x1: number; y1: number };
          words: { text: string; bbox: { x0: number; y0: number; x1: number; y1: number } }[];
        }[];
      }[];
    }[]
  ): SlipLineBox[] => {
    const out: SlipLineBox[] = [];
    for (const block of blocks || []) {
      for (const para of block.paragraphs || []) {
        for (const line of para.lines || []) {
          const words = (line.words || []).map((w) => ({
            text: (w.text || '').trim(),
            bbox: w.bbox,
          }));
          const txt = formatSlipLine(words, line.text || '');
          if (txt && line.confidence >= 8) {
            out.push({
              text: txt,
              rawText: (line.text || '').trim(),
              conf: line.confidence,
              bbox: line.bbox,
              words,
            });
          }
        }
      }
    }
    out.sort((a, b) => a.bbox.y0 - b.bbox.y0 || a.bbox.x0 - b.bbox.x0);
    return out;
  };

  const cropStrip = (
    src: HTMLCanvasElement,
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    padX = 14,
    padY = 10
  ): HTMLCanvasElement | null => {
    const sx = Math.max(0, Math.floor(x0));
    const sy = Math.max(0, Math.floor(y0));
    const ex = Math.min(src.width, Math.ceil(x1));
    const ey = Math.min(src.height, Math.ceil(y1));
    const sw = ex - sx;
    const sh = ey - sy;
    if (sw < 10 || sh < 8) return null;
    const c = document.createElement('canvas');
    c.width = sw + padX * 2;
    c.height = sh + padY * 2;
    const ctx = c.getContext('2d');
    if (!ctx) return null;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.drawImage(src, sx, sy, sw, sh, padX, padY, sw, sh);
    return c;
  };

  const extractSideZh = (txt: string): '主' | '客' | '' => {
    const s = txt.replace(/\s+/g, '');
    if (/^[主土王]/.test(s)) return '主';
    if (/^[客容各]/.test(s)) return '客';
    const m = s.slice(0, 3).match(/[主客]/);
    return m ? (m[0] as '主' | '客') : '';
  };

  const isRangQiuLine = (txt: string): boolean => {
    const s = txt.replace(/\s+/g, '');
    return s.length <= 6 && (s.includes('讓球') || s === '讓' || (s.includes('讓') && s.includes('球')));
  };

  const task = workerQueue.then(async () => {
    activeStatusCb = onStatus || null;
    const { img, cleanup } = await loadImageFromFile(file);
    try {
      const fullCanvas = buildCroppedCleanCanvas(img, 0.0, 1.0, 960);
      const zhWorker = await getZhWorker(onStatus);
      const Tesseract = await import('tesseract.js');

      let activeCanvas = fullCanvas;
      let activeLines: SlipLineBox[] = [];
      let pass1BetTypeLine: string | null = null;

      try {
        await zhWorker.setParameters({ tessedit_pageseg_mode: Tesseract.PSM.SINGLE_BLOCK });
        const fullRes = await zhWorker.recognize(fullCanvas, {}, { blocks: true });
        const fullLines = collectLineBoxes(fullRes.data.blocks || []);
        activeLines = fullLines;

        for (const l of fullLines) {
          if (/過關|\d+\s*[串xX×]\s*\d+/.test(l.text)) {
            pass1BetTypeLine = l.text;
            break;
          }
        }

        // Detect HKJC 2-column "是次交易紀錄 / 交易紀錄" layout (left labels: 參考編號/投注類別/成交詳情)
        const cw = Math.max(1, fullCanvas.width);
        const ch = Math.max(1, fullCanvas.height);
        let maxLeftLabelX1 = 0;
        let minLeftLabelY0 = 1.0;
        let hasLeftTableLabel = false;
        const rightDetailX0s: number[] = [];

        for (const l of fullLines) {
          const compact = l.text.replace(/\s+/g, '');
          const ny0 = l.bbox.y0 / ch;
          if (ny0 > 0.94) continue;
          for (const w of l.words) {
            const wt = w.text.replace(/\s+/g, '');
            const wx1 = w.bbox.x1 / cw;
            if (
              wx1 < 0.44 &&
              /(?:成交詳情|交易詳情|投注類別|參考編號|金額|成交|詳情|類別)/.test(wt)
            ) {
              hasLeftTableLabel = true;
              if (wx1 > maxLeftLabelX1) maxLeftLabelX1 = wx1;
              if (ny0 < minLeftLabelY0) minLeftLabelY0 = ny0;
            }
          }
          const lx0 = l.bbox.x0 / cw;
          if (
            lx0 >= 0.34 &&
            lx0 <= 0.48 &&
            (/^[FE][B8]\d{3,5}/i.test(compact) || isRangQiuLine(compact) || compact.includes('對'))
          ) {
            rightDetailX0s.push(lx0);
            if (ny0 < minLeftLabelY0) minLeftLabelY0 = ny0;
          }
        }

        if (hasLeftTableLabel || rightDetailX0s.length >= 2) {
          const minRightX0 =
            rightDetailX0s.length > 0
              ? Math.min(...rightDetailX0s)
              : Math.max(0.36, maxLeftLabelX1 + 0.05);
          const splitX = Math.max(0.30, Math.min(0.43, minRightX0 - 0.018));
          const cropY0 = Math.max(0.0, Math.min(0.20, minLeftLabelY0 - 0.03));
          onStatus?.('偵測到交易紀錄表格，高清放大右欄解析...');
          const detailCanvas = buildCroppedCleanCanvas(img, splitX, 0.985, 960, cropY0, 0.95);
          await zhWorker.setParameters({ tessedit_pageseg_mode: Tesseract.PSM.SINGLE_COLUMN });
          const detailRes = await zhWorker.recognize(detailCanvas, {}, { blocks: true });
          const detailLines = collectLineBoxes(detailRes.data.blocks || []);
          if (detailLines.length >= 4) {
            activeCanvas = detailCanvas;
            activeLines = detailLines;
          }
        }

        // Pass 2: engWorker precision rescue on every bet line (handicap + @ odds) & FB code,
        // plus gap rescue right below "讓球" in case chi_tra dropped the entire bet line!
        const engWorker = await getEngWorker(onStatus);
        const outLines: string[] = [];
        if (pass1BetTypeLine) outLines.push(pass1BetTypeLine);

        try {
          await engWorker.setParameters({
            tessedit_pageseg_mode: Tesseract.PSM.SINGLE_LINE,
            tessedit_char_whitelist: '0123456789.+-/[]()@xXFB',
          });

          const medLineH =
            activeLines.length > 0
              ? activeLines
                  .map((l) => Math.max(14, l.bbox.y1 - l.bbox.y0))
                  .sort((a, b) => a - b)[Math.floor(activeLines.length / 2)]
              : 26;

          const looksLikeEngBet = (s: string): boolean => {
            const c = s.replace(/\s+/g, '');
            return /\d\.\d{2}/.test(c) && (c.includes('/') || c.includes('[') || c.includes('@') || /[+-]\d/.test(c));
          };

          for (let i = 0; i < activeLines.length; i++) {
            const ln = activeLines[i];
            const prevLn = i > 0 ? activeLines[i - 1] : null;
            const prevIsRq = prevLn ? isRangQiuLine(prevLn.text) : false;
            const compact = ln.text.replace(/\s+/g, '');
            const sideZh = extractSideZh(ln.text);
            const isBetCandidate =
              prevIsRq ||
              (sideZh !== '' && /[\[\]()【】「」@＠©0-9./+\-−－]/.test(compact) && compact.length >= 5);

            if (isBetCandidate) {
              // Crop pure ASCII tail (after 主/客) when cleanly separated, else full line
              let engX0 = ln.bbox.x0;
              if (
                ln.words.length >= 2 &&
                /^[主客土王容各]$/.test(ln.words[0].text.replace(/\s+/g, '')) &&
                ln.words[0].bbox.x1 < ln.bbox.x1 - 15
              ) {
                engX0 = ln.words[0].bbox.x1 - 2;
              }
              const strip = cropStrip(activeCanvas, engX0, ln.bbox.y0, ln.bbox.x1, ln.bbox.y1, 14, 10);
              let rescued: string | null = null;
              if (strip) {
                const eRes = await engWorker.recognize(strip);
                let engTxt = (eRes.data.text || '').replace(/\s+/g, '').trim();
                // If full line was cropped, drop any leading non-bracket noise generated from the CJK char
                if (engX0 === ln.bbox.x0) {
                  const mStart = engTxt.match(/[\[\(+\-0-9].*/);
                  if (mStart) engTxt = mStart[0];
                }
                if (looksLikeEngBet(engTxt)) {
                  let finalSide = sideZh;
                  if (!finalSide) {
                    const sideStrip = cropStrip(
                      activeCanvas,
                      ln.bbox.x0 - 4,
                      ln.bbox.y0,
                      ln.bbox.x0 + medLineH * 1.45,
                      ln.bbox.y1,
                      10,
                      10
                    );
                    if (sideStrip) {
                      await zhWorker.setParameters({ tessedit_pageseg_mode: Tesseract.PSM.SINGLE_LINE });
                      const sRes = await zhWorker.recognize(sideStrip);
                      finalSide = extractSideZh(sRes.data.text || '');
                    }
                  }
                  if (finalSide) {
                    rescued = `${finalSide} ${engTxt}`;
                  }
                }
              }
              outLines.push(rescued || ln.text);
              if (rescued && rescued !== ln.text) {
                // Keep only the rescued clean line so dedup isn't confused
              }
              continue;
            }

            // Rescue short FB match code lines (e.g. chi_tra reads FB1071 as EB1071 or F81071)
            if (/^[FE][B8]\s*[0-9OIl]{3,5}$/i.test(compact)) {
              const strip = cropStrip(activeCanvas, ln.bbox.x0, ln.bbox.y0, ln.bbox.x1, ln.bbox.y1, 12, 8);
              if (strip) {
                const eRes = await engWorker.recognize(strip);
                const engCode = (eRes.data.text || '').replace(/\s+/g, '').toUpperCase();
                const mCode = engCode.match(/FB\d{3,5}/);
                if (mCode) {
                  outLines.push(mCode[0]);
                  continue;
                }
              }
            }

            outLines.push(ln.text);

            // Gap rescue: if this line is "讓球" and the next line is NOT a bet line (e.g. jumped straight to FBxxxx / teams / bottom),
            // crop the physical gap right underneath "讓球" and read side (zh) + handicap/odds (eng)!
            if (isRangQiuLine(ln.text)) {
              const nextLn = i + 1 < activeLines.length ? activeLines[i + 1] : null;
              const nextLooksLikeBet =
                nextLn !== null &&
                (extractSideZh(nextLn.text) !== '' ||
                  /[\[\]@＠]\s*\d\.\d{2}/.test(nextLn.text));
              if (!nextLooksLikeBet) {
                const gapTop = ln.bbox.y1 + 2;
                const maxBot = nextLn ? nextLn.bbox.y0 - 2 : Math.min(activeCanvas.height, gapTop + medLineH * 2.2);
                const gapBot = Math.min(maxBot, gapTop + medLineH * 2.2);
                if (gapBot - gapTop >= medLineH * 0.65) {
                  const sideStrip = cropStrip(
                    activeCanvas,
                    Math.max(0, ln.bbox.x0 - 8),
                    gapTop,
                    Math.min(activeCanvas.width, ln.bbox.x0 + medLineH * 1.55),
                    gapBot,
                    10,
                    10
                  );
                  const engStrip = cropStrip(
                    activeCanvas,
                    Math.min(activeCanvas.width - 12, ln.bbox.x0 + medLineH * 1.15),
                    gapTop,
                    activeCanvas.width - 2,
                    gapBot,
                    12,
                    10
                  );
                  if (sideStrip && engStrip) {
                    await zhWorker.setParameters({ tessedit_pageseg_mode: Tesseract.PSM.SINGLE_LINE });
                    const [sRes, eRes] = await Promise.all([
                      zhWorker.recognize(sideStrip),
                      engWorker.recognize(engStrip),
                    ]);
                    const gSide = extractSideZh(sRes.data.text || '');
                    const gEng = (eRes.data.text || '').replace(/\s+/g, '').trim();
                    if (gSide && looksLikeEngBet(gEng)) {
                      outLines.push(`${gSide} ${gEng}`);
                    }
                  }
                }
              }
            }
          }
        } finally {
          await engWorker.setParameters({
            tessedit_pageseg_mode: Tesseract.PSM.SPARSE_TEXT,
            tessedit_char_whitelist: '0123456789.+-/[]()',
          });
        }

        return {
          filename: file.name || 'betslip.jpg',
          lines: outLines,
        };
      } finally {
        await zhWorker.setParameters({ tessedit_pageseg_mode: Tesseract.PSM.SINGLE_COLUMN });
      }
    } finally {
      cleanup();
      activeStatusCb = null;
    }
  });

  workerQueue = task.catch(() => undefined);
  return task;
}
