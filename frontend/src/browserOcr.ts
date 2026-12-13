import type { Worker } from 'tesseract.js';

export interface BrowserOcrPayload {
  filename: string;
  width: number;
  height: number;
  texts: { text: string; x: number; y: number; w: number; h: number }[];
  red_grid: number[][];
  green_grid: number[][];
}

let workerPromise: Promise<Worker> | null = null;
let workerQueue: Promise<unknown> = Promise.resolve();
let activeStatusCb: ((msg: string) => void) | null = null;

async function getOcrWorker(onStatus?: (msg: string) => void): Promise<Worker> {
  if (!workerPromise) {
    workerPromise = (async () => {
      onStatus?.('首次載入繁體中文 OCR 字庫（之後會自動快取，唔使再等）...');
      const Tesseract = await import('tesseract.js');
      const w = await Tesseract.createWorker('chi_tra+eng', Tesseract.OEM.LSTM_ONLY, {
        logger: (m) => {
          if (!activeStatusCb) return;
          const pct = Math.round((m.progress || 0) * 100);
          if (m.status === 'loading language traineddata') {
            activeStatusCb(`正在下載繁體字庫 (${pct}%)...`);
          } else if (m.status === 'initializing api') {
            activeStatusCb('正在初始化離線讀圖引擎...');
          } else if (m.status === 'recognizing text') {
            activeStatusCb(`手機離線讀圖中 (${pct}%)...`);
          }
        },
      });
      await w.setParameters({
        tessedit_pageseg_mode: Tesseract.PSM.SINGLE_BLOCK,
      });
      return w;
    })().catch((err) => {
      workerPromise = null;
      throw err;
    });
  }
  return workerPromise;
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

function buildOcrCanvas(img: HTMLImageElement): HTMLCanvasElement {
  const nw = Math.max(1, img.naturalWidth);
  const nh = Math.max(1, img.naturalHeight);
  // Target crisp ~1200px width (upscale small screenshots, keep retina iPhone screenshots fast)
  const scale = Math.min(2.0, Math.max(1.0, 1200 / nw));
  const cw = Math.round(nw * scale);
  const ch = Math.round(nh * scale);
  const canvas = document.createElement('canvas');
  canvas.width = cw;
  canvas.height = ch;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (ctx) {
    ctx.filter = 'grayscale(100%) contrast(115%)';
    ctx.drawImage(img, 0, 0, cw, ch);
  }
  return canvas;
}

export function extractOcrAndColorGridInBrowser(
  file: File,
  onStatus?: (msg: string) => void
): Promise<BrowserOcrPayload> {
  // Serialize calls so the single WASM worker never collides across batch uploads
  const task = workerQueue.then(async () => {
    activeStatusCb = onStatus || null;
    try {
      const { img, cleanup } = await loadImageFromFile(file);
      let red_grid: number[][];
      let green_grid: number[][];
      let ocrCanvas: HTMLCanvasElement;
      const width = img.naturalWidth;
      const height = img.naturalHeight;
      try {
        const grids = buildColorGrids(img);
        red_grid = grids.red_grid;
        green_grid = grids.green_grid;
        ocrCanvas = buildOcrCanvas(img);
      } finally {
        cleanup();
      }

      const worker = await getOcrWorker(onStatus);
      const cw = ocrCanvas.width;
      const ch = ocrCanvas.height;
      const result = await worker.recognize(ocrCanvas, {}, { blocks: true });

      const wordBoxes: { text: string; x: number; y: number; w: number; h: number }[] = [];
      for (const block of result.data.blocks || []) {
        for (const para of block.paragraphs || []) {
          for (const line of para.lines || []) {
            for (const word of line.words || []) {
              const txt = (word.text || '').trim();
              if (!txt || word.confidence < 15) continue;
              const { x0, y0, x1, y1 } = word.bbox;
              wordBoxes.push({
                text: txt,
                x: x0 / cw,
                y: y0 / ch,
                w: (x1 - x0) / cw,
                h: (y1 - y0) / ch,
              });
            }
          }
        }
      }

      // Merge adjacent tokens on the same horizontal band & same column (matching Python parser)
      wordBoxes.sort((a, b) => {
        const ya = Math.round(a.y / 0.012);
        const yb = Math.round(b.y / 0.012);
        return ya !== yb ? ya - yb : a.x - b.x;
      });

      const merged: { text: string; x: number; y: number; w: number; h: number }[] = [];
      for (const wb of wordBoxes) {
        if (merged.length > 0) {
          const prev = merged[merged.length - 1];
          const sameY = Math.abs(wb.y - prev.y) < 0.014;
          const gapX = wb.x - (prev.x + prev.w);
          if (sameY && gapX >= -0.01 && gapX <= 0.032) {
            prev.text = prev.text + wb.text;
            prev.w = wb.x + wb.w - prev.x;
            continue;
          }
        }
        merged.push({ ...wb });
      }

      return {
        filename: file.name || 'screenshot.jpg',
        width,
        height,
        texts: merged,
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
