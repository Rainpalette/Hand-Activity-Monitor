import type { TrackedHand } from './activity';

/** MediaPipe's 21-landmark hand skeleton. */
export const HAND_CONNECTIONS: readonly [number, number][] = [
  [0, 1], [1, 2], [2, 3], [3, 4],            // thumb
  [0, 5], [5, 6], [6, 7], [7, 8],            // index
  [9, 10], [10, 11], [11, 12],               // middle
  [13, 14], [14, 15], [15, 16],              // ring
  [0, 17], [17, 18], [18, 19], [19, 20],     // pinky
  [5, 9], [9, 13], [13, 17],                 // palm
];

/** Draw the skeleton onto the transparent canvas stacked over the <video>. */
export function drawHands(
  canvas: HTMLCanvasElement | null,
  video: HTMLVideoElement,
  hands: TrackedHand[],
  color: string | null,
) {
  if (!canvas) return;
  const w = video.videoWidth;
  const h = video.videoHeight;
  if (!w || !h) return;
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  ctx.clearRect(0, 0, w, h);
  if (!color) return;

  const scale = Math.max(w, h) / 640;
  for (const hand of hands) {
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.strokeStyle = color;
    ctx.lineWidth = 3 * scale;
    ctx.beginPath();
    for (const [a, b] of HAND_CONNECTIONS) {
      const p = hand.points[a];
      const q = hand.points[b];
      if (!p || !q) continue;
      ctx.moveTo(p.x, p.y);
      ctx.lineTo(q.x, q.y);
    }
    ctx.stroke();

    ctx.fillStyle = '#0b1120';
    ctx.lineWidth = 2 * scale;
    for (const p of hand.points) {
      ctx.beginPath();
      ctx.arc(p.x, p.y, 4 * scale, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
  }
}

/** Draw the detected phone box on top of the skeleton. */
export function drawBox(
  canvas: HTMLCanvasElement | null,
  box: { x: number; y: number; w: number; h: number } | null,
  color: string,
  label: string,
) {
  if (!canvas || !box) return;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const scale = Math.max(canvas.width, canvas.height) / 640;

  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = 3 * scale;
  ctx.setLineDash([10 * scale, 6 * scale]);
  ctx.strokeRect(box.x, box.y, box.w, box.h);

  ctx.setLineDash([]);
  ctx.font = `${Math.round(16 * scale)}px system-ui, sans-serif`;
  const text = label;
  const pad = 5 * scale;
  const tw = ctx.measureText(text).width;
  const th = 20 * scale;
  // If the box hugs the top edge, put the label inside so it stays on screen
  const ty = box.y - th - 2 * scale < 0 ? box.y + 2 * scale : box.y - th - 2 * scale;
  ctx.fillStyle = color;
  ctx.fillRect(box.x, ty, tw + pad * 2, th);
  ctx.fillStyle = '#0b1120';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, box.x + pad, ty + th / 2);
  ctx.restore();
}
