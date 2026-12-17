import { writePsdUint8Array, type Layer, type Psd } from 'ag-psd';

function makeCanvas(width: number, height: number): {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
} {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('无法创建 2D Canvas 用于生成示例素材');
  }
  return { canvas, ctx };
}

function canvasToLayer(
  name: string,
  canvas: HTMLCanvasElement,
  options?: {
    readonly blendMode?: Layer['blendMode'];
    readonly opacity?: number;
    readonly clipping?: boolean;
  },
): Layer {
  const ctx = canvas.getContext('2d')!;
  const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const layer: Layer = {
    name,
    top: 0,
    left: 0,
    bottom: canvas.height,
    right: canvas.width,
    blendMode: options?.blendMode ?? 'normal',
    opacity: options?.opacity ?? 1,
    clipping: options?.clipping ?? false,
    imageData: {
      width: canvas.width,
      height: canvas.height,
      data: new Uint8ClampedArray(imgData.data),
    },
  };
  canvas.width = 0;
  canvas.height = 0;
  return layer;
}

/**
 * Generates an authentic, multi-group shaded anime illustration PSD (800x1040)
 * originally tinted in silver-lavender tones (mirroring real template recolor PSDs)
 * so Gradient Map transformations produce rich shaded results.
 */
export function generateDemoPsdBuffer(): {
  readonly fileName: string;
  readonly buffer: ArrayBuffer;
} {
  const W = 800;
  const H = 1040;

  // 1. Background soft glow
  const bg = makeCanvas(W, H);
  {
    const g = bg.ctx.createLinearGradient(0, 0, W, H);
    g.addColorStop(0, '#F6F3FA');
    g.addColorStop(0.55, '#ECE7F6');
    g.addColorStop(1, '#E2DCF2');
    bg.ctx.fillStyle = g;
    bg.ctx.fillRect(0, 0, W, H);

    const halo = bg.ctx.createRadialGradient(400, 380, 40, 400, 380, 360);
    halo.addColorStop(0, 'rgba(255,255,255,0.85)');
    halo.addColorStop(1, 'rgba(255,255,255,0)');
    bg.ctx.fillStyle = halo;
    bg.ctx.fillRect(0, 0, W, H);
  }

  // 2. Back hair (后发) - rich lavender-silver gradient shading
  const backHair = makeCanvas(W, H);
  {
    const ctx = backHair.ctx;
    ctx.beginPath();
    ctx.moveTo(220, 260);
    ctx.bezierCurveTo(130, 380, 120, 620, 175, 860);
    ctx.quadraticCurveTo(225, 820, 255, 895);
    ctx.quadraticCurveTo(325, 855, 400, 905);
    ctx.quadraticCurveTo(475, 855, 545, 895);
    ctx.quadraticCurveTo(575, 820, 625, 860);
    ctx.bezierCurveTo(680, 620, 670, 380, 580, 260);
    ctx.bezierCurveTo(530, 150, 270, 150, 220, 260);
    ctx.closePath();

    const g = ctx.createLinearGradient(400, 170, 400, 910);
    g.addColorStop(0, '#D8D1EA');
    g.addColorStop(0.42, '#AEA4CC');
    g.addColorStop(0.76, '#7C70A3');
    g.addColorStop(1, '#4D4270');
    ctx.fillStyle = g;
    ctx.fill();

    // Soft lock shadow streaks inside back hair
    ctx.save();
    ctx.clip();
    for (const sx of [210, 285, 515, 590]) {
      const lg = ctx.createLinearGradient(sx, 260, sx, 890);
      lg.addColorStop(0, 'rgba(70,58,110,0.08)');
      lg.addColorStop(0.6, 'rgba(58,46,96,0.38)');
      lg.addColorStop(1, 'rgba(38,30,68,0.62)');
      ctx.fillStyle = lg;
      ctx.beginPath();
      ctx.ellipse(sx, 610, 34, 290, sx < 400 ? 0.08 : -0.08, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  // 3. Skin (皮肤) - neck, collarbone, face oval, delicate warm/cool shading
  const skin = makeCanvas(W, H);
  {
    const ctx = skin.ctx;
    // Neck & shoulders
    ctx.beginPath();
    ctx.moveTo(356, 515);
    ctx.lineTo(356, 608);
    ctx.quadraticCurveTo(282, 626, 240, 690);
    ctx.lineTo(560, 690);
    ctx.quadraticCurveTo(518, 626, 444, 608);
    ctx.lineTo(444, 515);
    ctx.closePath();
    const neckG = ctx.createLinearGradient(400, 520, 400, 690);
    neckG.addColorStop(0, '#CFC4D8');
    neckG.addColorStop(0.32, '#EFE8F3');
    neckG.addColorStop(1, '#FDF9FC');
    ctx.fillStyle = neckG;
    ctx.fill();

    // Face contour
    ctx.beginPath();
    ctx.moveTo(270, 340);
    ctx.bezierCurveTo(265, 455, 315, 545, 400, 558);
    ctx.bezierCurveTo(485, 545, 535, 455, 530, 340);
    ctx.bezierCurveTo(525, 235, 275, 235, 270, 340);
    ctx.closePath();
    const faceG = ctx.createRadialGradient(400, 420, 25, 400, 415, 185);
    faceG.addColorStop(0, '#FFFDFD');
    faceG.addColorStop(0.68, '#F6EFF6');
    faceG.addColorStop(1, '#D8CBD9');
    ctx.fillStyle = faceG;
    ctx.fill();

    // Subtle blush tones (shaded values for gradient map)
    for (const bx of [324, 476]) {
      const bgGrad = ctx.createRadialGradient(bx, 466, 4, bx, 466, 36);
      bgGrad.addColorStop(0, 'rgba(222,165,190,0.48)');
      bgGrad.addColorStop(1, 'rgba(222,165,190,0)');
      ctx.fillStyle = bgGrad;
      ctx.beginPath();
      ctx.arc(bx, 466, 36, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // 4. Eyes (眼睛) - expressive layered anime irises
  const eyes = makeCanvas(W, H);
  {
    const ctx = eyes.ctx;
    for (const cx of [336, 464]) {
      // Sclera
      ctx.fillStyle = '#F7F5FA';
      ctx.beginPath();
      ctx.ellipse(cx, 428, 34, 28, 0, 0, Math.PI * 2);
      ctx.fill();

      // Iris gradient
      const ig = ctx.createLinearGradient(cx, 398, cx, 458);
      ig.addColorStop(0, '#2F254C');
      ig.addColorStop(0.45, '#6C56A8');
      ig.addColorStop(0.8, '#B8A6EA');
      ig.addColorStop(1, '#EFE8FF');
      ctx.fillStyle = ig;
      ctx.beginPath();
      ctx.ellipse(cx, 430, 23, 27, 0, 0, Math.PI * 2);
      ctx.fill();

      // Pupil
      ctx.fillStyle = '#241B3E';
      ctx.beginPath();
      ctx.ellipse(cx, 430, 10, 12, 0, 0, Math.PI * 2);
      ctx.fill();

      // Specular highlights
      ctx.fillStyle = '#FFFFFF';
      ctx.beginPath();
      ctx.arc(cx - 9, 418, 6.5, 0, Math.PI * 2);
      ctx.arc(cx + 9, 441, 3.5, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // 5. Dress main (衣服主体) - gothic bodice & ruffled sleeves
  const dressMain = makeCanvas(W, H);
  {
    const ctx = dressMain.ctx;
    ctx.beginPath();
    ctx.moveTo(255, 650);
    ctx.quadraticCurveTo(185, 725, 165, 920);
    ctx.lineTo(240, 1040);
    ctx.lineTo(560, 1040);
    ctx.lineTo(635, 920);
    ctx.quadraticCurveTo(615, 725, 545, 650);
    ctx.quadraticCurveTo(475, 622, 444, 626);
    ctx.quadraticCurveTo(400, 686, 356, 626);
    ctx.quadraticCurveTo(325, 622, 255, 650);
    ctx.closePath();

    const dg = ctx.createLinearGradient(400, 620, 400, 1040);
    dg.addColorStop(0, '#B5A8D6');
    dg.addColorStop(0.35, '#8678B4');
    dg.addColorStop(0.75, '#594C85');
    dg.addColorStop(1, '#362D57');
    ctx.fillStyle = dg;
    ctx.fill();

    // Drapery folds
    ctx.save();
    ctx.clip();
    for (const fx of [265, 340, 460, 535]) {
      const fg = ctx.createLinearGradient(fx - 26, 660, fx + 26, 1040);
      fg.addColorStop(0, 'rgba(255,255,255,0.22)');
      fg.addColorStop(0.5, 'rgba(25,18,52,0.0)');
      fg.addColorStop(1, 'rgba(25,18,52,0.45)');
      ctx.fillStyle = fg;
      ctx.beginPath();
      ctx.ellipse(fx, 890, 32, 210, fx < 400 ? 0.14 : -0.14, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  // 6. Dress trim & collar (衣服辅色/内衬)
  const dressTrim = makeCanvas(W, H);
  {
    const ctx = dressTrim.ctx;
    // Collar V-yoke & lace trim
    ctx.beginPath();
    ctx.moveTo(318, 636);
    ctx.quadraticCurveTo(400, 748, 482, 636);
    ctx.lineTo(520, 668);
    ctx.quadraticCurveTo(400, 815, 280, 668);
    ctx.closePath();
    const tg = ctx.createLinearGradient(400, 635, 400, 810);
    tg.addColorStop(0, '#F5F1FA');
    tg.addColorStop(0.55, '#D7CEE8');
    tg.addColorStop(1, '#ACA0C7');
    ctx.fillStyle = tg;
    ctx.fill();

    // Sleeve cuffs
    for (const side of [-1, 1]) {
      const cx = side === -1 ? 210 : 590;
      ctx.beginPath();
      ctx.ellipse(cx, 855, 58, 34, side * 0.25, 0, Math.PI * 2);
      const cg = ctx.createLinearGradient(cx, 820, cx, 890);
      cg.addColorStop(0, '#F2ECF9');
      cg.addColorStop(1, '#B3A6CE');
      ctx.fillStyle = cg;
      ctx.fill();
    }
  }

  // 7. Front hair (前发) - sweeping bangs & side locks
  const frontHair = makeCanvas(W, H);
  {
    const ctx = frontHair.ctx;
    ctx.beginPath();
    // Top crown
    ctx.moveTo(212, 340);
    ctx.bezierCurveTo(205, 175, 320, 128, 400, 128);
    ctx.bezierCurveTo(480, 128, 595, 175, 588, 340);
    // Right side lock
    ctx.bezierCurveTo(598, 468, 565, 620, 520, 700);
    ctx.quadraticCurveTo(506, 540, 520, 390);
    // Bangs tips right -> left
    ctx.quadraticCurveTo(485, 438, 466, 380);
    ctx.quadraticCurveTo(436, 452, 412, 368);
    ctx.quadraticCurveTo(382, 454, 348, 376);
    ctx.quadraticCurveTo(318, 440, 282, 386);
    // Left side lock
    ctx.quadraticCurveTo(294, 540, 280, 700);
    ctx.bezierCurveTo(235, 620, 202, 468, 212, 340);
    ctx.closePath();

    const fg = ctx.createLinearGradient(400, 130, 400, 700);
    fg.addColorStop(0, '#F4F1FA');
    fg.addColorStop(0.28, '#D7CEE8');
    fg.addColorStop(0.62, '#A598C7');
    fg.addColorStop(1, '#6C5E96');
    ctx.fillStyle = fg;
    ctx.fill();

    // Soft angel-ring sheen across crown
    ctx.save();
    ctx.clip();
    const sheen = ctx.createRadialGradient(400, 245, 25, 400, 270, 175);
    sheen.addColorStop(0, 'rgba(255,255,255,0.72)');
    sheen.addColorStop(0.6, 'rgba(255,255,255,0.18)');
    sheen.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = sheen;
    ctx.fillRect(190, 120, 420, 250);
    ctx.restore();
  }

  // 8. Hair streaks / highlights (挑染)
  const hairStreaks = makeCanvas(W, H);
  {
    const ctx = hairStreaks.ctx;
    const drawStreak = (pts: [number, number, number, number, number, number, number, number]) => {
      ctx.beginPath();
      ctx.moveTo(pts[0], pts[1]);
      ctx.quadraticCurveTo(pts[2], pts[3], pts[4], pts[5]);
      ctx.quadraticCurveTo(pts[6], pts[7], pts[0], pts[1]);
      ctx.closePath();
      const sg = ctx.createLinearGradient(pts[0], pts[1], pts[4], pts[5]);
      sg.addColorStop(0, '#E9E2F8');
      sg.addColorStop(0.5, '#C1B0E8');
      sg.addColorStop(1, '#7D6AB3');
      ctx.fillStyle = sg;
      ctx.fill();
    };
    drawStreak([356, 200, 315, 315, 342, 415, 376, 305]);
    drawStreak([265, 370, 242, 515, 272, 650, 286, 515]);
    drawStreak([536, 385, 558, 515, 528, 645, 514, 510]);
  }

  // 9. Headpiece & chest ribbon (蝴蝶结/发饰)
  const ribbons = makeCanvas(W, H);
  {
    const ctx = ribbons.ctx;
    // Left-top butterfly / gothic bow headpiece
    ctx.save();
    ctx.translate(274, 212);
    ctx.rotate(-0.34);
    const drawBowWing = (dir: number) => {
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.bezierCurveTo(dir * 52, -52, dir * 102, -32, dir * 88, 12);
      ctx.bezierCurveTo(dir * 72, 46, dir * 24, 34, 0, 10);
      ctx.closePath();
      const wg = ctx.createLinearGradient(0, -45, dir * 90, 35);
      wg.addColorStop(0, '#B9ADD6');
      wg.addColorStop(0.5, '#726596');
      wg.addColorStop(1, '#393052');
      ctx.fillStyle = wg;
      ctx.fill();
    };
    drawBowWing(-1);
    drawBowWing(1);
    ctx.restore();

    // Chest bow ribbon
    ctx.save();
    ctx.translate(400, 748);
    for (const dir of [-1, 1]) {
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.bezierCurveTo(dir * 45, -38, dir * 92, -16, dir * 74, 22);
      ctx.bezierCurveTo(dir * 52, 42, dir * 18, 22, 0, 8);
      ctx.closePath();
      const rg = ctx.createLinearGradient(0, -30, dir * 85, 30);
      rg.addColorStop(0, '#C2B7DF');
      rg.addColorStop(0.5, '#7A6CA3');
      rg.addColorStop(1, '#3C3359');
      ctx.fillStyle = rg;
      ctx.fill();

      // Tail
      ctx.beginPath();
      ctx.moveTo(dir * 6, 10);
      ctx.lineTo(dir * 52, 108);
      ctx.lineTo(dir * 26, 98);
      ctx.lineTo(dir * 16, 118);
      ctx.lineTo(0, 18);
      ctx.closePath();
      ctx.fillStyle = rg;
      ctx.fill();
    }
    ctx.restore();
  }

  // 10. Gems (宝石装饰)
  const gems = makeCanvas(W, H);
  {
    const ctx = gems.ctx;
    const drawGem = (cx: number, cy: number, rx: number, ry: number) => {
      ctx.beginPath();
      ctx.moveTo(cx, cy - ry);
      ctx.lineTo(cx + rx, cy);
      ctx.lineTo(cx, cy + ry);
      ctx.lineTo(cx - rx, cy);
      ctx.closePath();
      const gg = ctx.createLinearGradient(cx - rx, cy - ry, cx + rx, cy + ry);
      gg.addColorStop(0, '#F5ECFF');
      gg.addColorStop(0.42, '#9E78F0');
      gg.addColorStop(0.85, '#5234A6');
      gg.addColorStop(1, '#2D1A66');
      ctx.fillStyle = gg;
      ctx.fill();

      // Facet shine
      ctx.fillStyle = 'rgba(255,255,255,0.78)';
      ctx.beginPath();
      ctx.moveTo(cx, cy - ry * 0.65);
      ctx.lineTo(cx + rx * 0.45, cy - ry * 0.1);
      ctx.lineTo(cx, cy - ry * 0.05);
      ctx.lineTo(cx - rx * 0.35, cy - ry * 0.25);
      ctx.closePath();
      ctx.fill();
    };
    drawGem(274, 212, 18, 22);
    drawGem(400, 750, 20, 26);
  }

  // 11. Crisp lineart (线稿)
  const lineart = makeCanvas(W, H);
  {
    const ctx = lineart.ctx;
    ctx.strokeStyle = '#4B4068';
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    // Face outline
    ctx.lineWidth = 3.2;
    ctx.beginPath();
    ctx.moveTo(274, 370);
    ctx.bezierCurveTo(274, 466, 322, 544, 400, 558);
    ctx.bezierCurveTo(478, 544, 526, 466, 526, 370);
    ctx.stroke();

    // Nose & soft mouth
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    ctx.moveTo(398, 462);
    ctx.lineTo(401, 469);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(384, 504);
    ctx.quadraticCurveTo(400, 513, 416, 504);
    ctx.stroke();

    // Eyelashes
    ctx.lineWidth = 5;
    for (const dir of [-1, 1]) {
      const cx = dir === -1 ? 336 : 464;
      ctx.beginPath();
      ctx.moveTo(cx - 34, 416);
      ctx.quadraticCurveTo(cx, 396, cx + 34, 416);
      ctx.stroke();

      // Eyebrows
      ctx.lineWidth = 2.8;
      ctx.beginPath();
      ctx.moveTo(cx - 26, 384);
      ctx.quadraticCurveTo(cx, 376, cx + 26, 384);
      ctx.stroke();
      ctx.lineWidth = 5;
    }

    // Hair bangs contour lines
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(212, 340);
    ctx.bezierCurveTo(205, 175, 320, 128, 400, 128);
    ctx.bezierCurveTo(480, 128, 595, 175, 588, 340);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(282, 386);
    ctx.quadraticCurveTo(318, 440, 348, 376);
    ctx.quadraticCurveTo(382, 454, 412, 368);
    ctx.quadraticCurveTo(436, 452, 466, 380);
    ctx.quadraticCurveTo(485, 438, 520, 390);
    ctx.stroke();

    // Collar & bow outline
    ctx.beginPath();
    ctx.moveTo(318, 636);
    ctx.quadraticCurveTo(400, 748, 482, 636);
    ctx.stroke();
  }

  const psd: Psd = {
    width: W,
    height: H,
    channels: 4,
    bitsPerChannel: 8,
    children: [
      canvasToLayer('背景底色', bg.canvas),
      {
        name: '头发',
        opened: true,
        children: [
          canvasToLayer('后发', backHair.canvas),
        ],
      },
      {
        name: '身体与五官',
        opened: true,
        children: [
          canvasToLayer('皮肤', skin.canvas),
          canvasToLayer('眼睛', eyes.canvas),
        ],
      },
      {
        name: '服饰',
        opened: true,
        children: [
          canvasToLayer('衣服主体', dressMain.canvas),
          canvasToLayer('衣服内衬/花边', dressTrim.canvas),
        ],
      },
      {
        name: '前景发部与装饰',
        opened: true,
        children: [
          canvasToLayer('前发', frontHair.canvas),
          canvasToLayer('挑染', hairStreaks.canvas),
          canvasToLayer('蝴蝶结/发饰', ribbons.canvas),
          canvasToLayer('宝石装饰', gems.canvas),
        ],
      },
      canvasToLayer('线稿', lineart.canvas, { blendMode: 'multiply', opacity: 0.92 }),
    ],
  };

  const bytes = writePsdUint8Array(psd, { trimImageData: false, noBackground: false });
  const buffer = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(buffer).set(bytes);

  return {
    fileName: '演示模板_紫发少女分层.psd',
    buffer,
  };
}

/**
 * Generates a realistic chibi color-card PNG (880x700) inspired by commission color sheets:
 * - Left: Chibi character head & long hair (dark espresso brown back hair, rich burgundy bangs & streaks, sky-blue eyes, peach skin, rose-black butterfly headpiece)
 * - Right: Outfit miniature (charcoal-black gothic dress, coral-pink blouse/trim, crimson crystal gem)
 * - Distracting waste-color elements: top pink scalloped decorative header + semi-transparent gray Chinese remark text overlaid right across the middle!
 */
export async function generateDemoColorCardBlob(): Promise<{
  readonly fileName: string;
  readonly blob: Blob;
}> {
  const W = 880;
  const H = 700;
  const { canvas, ctx } = makeCanvas(W, H);

  // Clean off-white paper backdrop
  ctx.fillStyle = '#FAF8F8';
  ctx.fillRect(0, 0, W, H);

  // Subtle decorative dots
  ctx.fillStyle = '#EFEAEB';
  for (let y = 120; y < H - 40; y += 44) {
    for (let x = 44; x < W - 40; x += 44) {
      ctx.beginPath();
      ctx.arc(x, y, 3, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // === WASTE ELEMENT 1: Top pink scalloped decorative banner with black symbols ===
  ctx.fillStyle = '#FADBE4';
  for (let cx = 110; cx < W; cx += 220) {
    ctx.beginPath();
    ctx.ellipse(cx, 26, 102, 54, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#E0B4C0';
    ctx.lineWidth = 3;
    ctx.stroke();
  }
  ctx.fillStyle = '#1E1A1C';
  ctx.font = 'bold 34px sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('色卡展示', 110, 44);
  ctx.fillText('例图参考', 330, 44);
  ctx.fillText('请勿盗用', 550, 44);
  ctx.fillText('客制专属', 770, 44);

  // === LEFT: CHIBI HEAD & HAIR COLOR REFERENCE ===
  // Back hair (deep cocoa-espresso -> wine burgundy tips)
  ctx.beginPath();
  ctx.moveTo(145, 250);
  ctx.bezierCurveTo(85, 370, 88, 525, 138, 608);
  ctx.quadraticCurveTo(210, 565, 262, 616);
  ctx.quadraticCurveTo(315, 565, 380, 605);
  ctx.bezierCurveTo(426, 515, 424, 365, 366, 250);
  ctx.bezierCurveTo(328, 165, 185, 165, 145, 250);
  ctx.closePath();
  const bhGrad = ctx.createLinearGradient(255, 180, 255, 610);
  bhGrad.addColorStop(0, '#3C2323');
  bhGrad.addColorStop(0.55, '#59292E');
  bhGrad.addColorStop(1, '#7D2F3A');
  ctx.fillStyle = bhGrad;
  ctx.fill();

  // Warm peach skin face & neck
  ctx.fillStyle = '#F7DFD2';
  ctx.beginPath();
  ctx.ellipse(256, 344, 72, 66, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#ECC5B4';
  ctx.fillRect(240, 404, 32, 34);

  // Sky-cyan anime eyes
  for (const ex of [224, 288]) {
    ctx.fillStyle = '#FFFFFF';
    ctx.beginPath();
    ctx.ellipse(ex, 354, 21, 17, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#4B91C9';
    ctx.beginPath();
    ctx.ellipse(ex, 356, 14, 16, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#89CEF2';
    ctx.beginPath();
    ctx.arc(ex, 362, 7, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#FFFFFF';
    ctx.beginPath();
    ctx.arc(ex - 5, 349, 4.5, 0, Math.PI * 2);
    ctx.fill();
  }

  // Front hair bangs (rich dark brown + warm maroon)
  ctx.beginPath();
  ctx.moveTo(156, 305);
  ctx.bezierCurveTo(154, 195, 222, 172, 258, 172);
  ctx.bezierCurveTo(304, 172, 364, 200, 360, 310);
  ctx.quadraticCurveTo(334, 348, 316, 308);
  ctx.quadraticCurveTo(286, 356, 260, 306);
  ctx.quadraticCurveTo(234, 355, 204, 310);
  ctx.quadraticCurveTo(182, 348, 156, 305);
  ctx.closePath();
  const fhGrad = ctx.createLinearGradient(256, 175, 256, 355);
  fhGrad.addColorStop(0, '#4A2B29');
  fhGrad.addColorStop(0.55, '#683536');
  fhGrad.addColorStop(1, '#843F45');
  ctx.fillStyle = fhGrad;
  ctx.fill();

  // Prominent crimson-rose hair streak (挑染)
  ctx.fillStyle = '#B84A5E';
  ctx.beginPath();
  ctx.moveTo(228, 224);
  ctx.quadraticCurveTo(205, 325, 216, 465);
  ctx.quadraticCurveTo(236, 435, 246, 330);
  ctx.closePath();
  ctx.fill();

  ctx.fillStyle = '#D46A7C';
  ctx.beginPath();
  ctx.ellipse(226, 318, 9, 54, 0.08, 0, Math.PI * 2);
  ctx.fill();

  // Butterfly headpiece (pink-rose & dark charcoal wings)
  ctx.save();
  ctx.translate(348, 212);
  ctx.rotate(0.28);
  ctx.fillStyle = '#2B2326';
  ctx.beginPath();
  ctx.ellipse(-28, -8, 30, 18, -0.3, 0, Math.PI * 2);
  ctx.ellipse(28, -8, 30, 18, 0.3, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#E0758B';
  ctx.beginPath();
  ctx.ellipse(-24, -6, 18, 10, -0.3, 0, Math.PI * 2);
  ctx.ellipse(24, -6, 18, 10, 0.3, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  // === RIGHT: OUTFIT & ACCESSORY COLOR REFERENCE ===
  // Gothic dress main body (obsidian charcoal black + warm plum dark shadows)
  ctx.beginPath();
  ctx.moveTo(575, 290);
  ctx.lineTo(725, 290);
  ctx.lineTo(790, 565);
  ctx.lineTo(510, 565);
  ctx.closePath();
  const dressG = ctx.createLinearGradient(650, 290, 650, 565);
  dressG.addColorStop(0, '#2B2529');
  dressG.addColorStop(0.55, '#1D181C');
  dressG.addColorStop(1, '#3B2F36');
  ctx.fillStyle = dressG;
  ctx.fill();

  // Pink rose top yoke & waist ribbon trim
  ctx.fillStyle = '#E88B9C';
  ctx.beginPath();
  ctx.moveTo(572, 290);
  ctx.lineTo(728, 290);
  ctx.lineTo(712, 355);
  ctx.lineTo(588, 355);
  ctx.closePath();
  ctx.fill();

  ctx.fillStyle = '#F2B1BE';
  ctx.fillRect(558, 412, 184, 30);

  // Cream-white ruffled hem lace
  ctx.fillStyle = '#EFE6E8';
  for (let rx = 530; rx <= 770; rx += 34) {
    ctx.beginPath();
    ctx.arc(rx, 562, 20, 0, Math.PI * 2);
    ctx.fill();
  }

  // Ruby crystal brooch / prop accent
  ctx.fillStyle = '#D93B62';
  ctx.beginPath();
  ctx.moveTo(532, 342);
  ctx.lineTo(558, 378);
  ctx.lineTo(532, 422);
  ctx.lineTo(506, 378);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = '#FF94AE';
  ctx.beginPath();
  ctx.moveTo(532, 354);
  ctx.lineTo(545, 378);
  ctx.lineTo(532, 392);
  ctx.lineTo(519, 378);
  ctx.closePath();
  ctx.fill();

  // === WASTE ELEMENT 2: Semi-transparent overlay text remarks (just like real commission cards!) ===
  ctx.save();
  ctx.fillStyle = 'rgba(116, 112, 112, 0.68)';
  ctx.font = '600 32px sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('色块分布位置例图', W * 0.48, 430);
  ctx.fillText('以设定颜色位置为主', W * 0.48, 482);
  ctx.fillText('喜欢稍稍深一些的线稿', W * 0.48, 534);
  ctx.restore();

  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((b) => {
      canvas.width = 0;
      canvas.height = 0;
      if (b) resolve(b);
      else reject(new Error('示例色卡 PNG 编码失败'));
    }, 'image/png');
  });

  return {
    fileName: '演示色卡_酒红棕发与粉黑裙.png',
    blob,
  };
}
