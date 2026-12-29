// Draws the printable attendance poster (A4) around a QR code, one design per company.
import hollawallLogo from './assets/hollawall-logo-white.png'
import hojjaLogo from './assets/hojja-logo.png'
import texturinLogo from './assets/texturin-logo.png'

export type PosterBrand = 'holla' | 'hojja' | 'texturin'

export interface PosterOptions {
  company?: string
  /** Project name; leave out for the office poster. */
  projectName?: string
}

const WIDTH = 794
const HEIGHT = 1123
/** 2382 x 3369 px, about 290 dpi on A4. */
const SCALE = 3

export function posterBrand(company?: string): PosterBrand {
  const name = (company ?? '').toLowerCase()
  if (name.includes('hojja')) return 'hojja'
  if (name.includes('texturin')) return 'texturin'
  return 'holla'
}

export const POSTER_QR_COLOR: Record<PosterBrand, string> = { holla: '#0b2a33', hojja: '#3f382b', texturin: '#3d3b3a' }

const FONT: Record<PosterBrand, string> = {
  holla: 'Montserrat, sans-serif',
  hojja: "'Open Sauce One', Montserrat, sans-serif",
  texturin: "'Hanken Grotesk', Montserrat, sans-serif",
}

function loadImage(src: string) {
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image()
    image.onload = () => resolve(image)
    image.onerror = () => reject(new Error('Logo belum bisa dimuat'))
    image.src = src
  })
}

type Ctx = CanvasRenderingContext2D

function text(ctx: Ctx, value: string, x: number, y: number, font: string, color: string, align: CanvasTextAlign = 'center', spacing = 0) {
  ctx.save()
  ctx.font = font
  ctx.fillStyle = color
  ctx.textAlign = align
  ctx.textBaseline = 'middle'
  if (spacing) ctx.letterSpacing = `${spacing}px`
  ctx.fillText(value, x, y)
  ctx.restore()
}

/** Largest size at which the words fit in at most two lines; a very long name ends with an ellipsis. */
function fitLines(ctx: Ctx, value: string, family: string, maxWidth: number, maxSize: number, minSize: number) {
  const words = value.trim().split(/\s+/)
  const wrap = (size: number) => {
    ctx.font = `700 ${size}px ${family}`
    const lines: string[] = []
    for (const word of words) {
      const candidate = lines.length ? `${lines[lines.length - 1]} ${word}` : word
      if (lines.length && ctx.measureText(candidate).width <= maxWidth) lines[lines.length - 1] = candidate
      else lines.push(word)
    }
    return lines
  }
  const fits = (lines: string[]) => lines.length <= 2 && lines.every(line => ctx.measureText(line).width <= maxWidth)
  for (let size = maxSize; size >= minSize; size -= 2) {
    const lines = wrap(size)
    if (fits(lines)) return { lines, size }
  }
  const lines = wrap(minSize).slice(0, 2)
  const last = lines.length - 1
  if (ctx.measureText(lines[last]).width > maxWidth || lines.join(' ') !== words.join(' ')) {
    let cut = lines[last]
    while (cut && ctx.measureText(`${cut}…`).width > maxWidth) cut = cut.slice(0, -1)
    lines[last] = `${cut.trimEnd()}…`
  }
  return { lines, size: minSize }
}

function title(ctx: Ctx, value: string, family: string, color: string, x: number, centerY: number, maxWidth: number, maxSize = 46) {
  const { lines, size } = fitLines(ctx, value, family, maxWidth, maxSize, 24)
  const pitch = size * 1.16
  lines.forEach((line, index) => text(ctx, line, x, centerY + (index - (lines.length - 1) / 2) * pitch, `700 ${size}px ${family}`, color))
}

function box(ctx: Ctx, x: number, y: number, w: number, h: number, r: number, fill?: string, stroke?: string, line = 1) {
  ctx.beginPath()
  ctx.moveTo(x + r, y)
  ctx.arcTo(x + w, y, x + w, y + h, r)
  ctx.arcTo(x + w, y + h, x, y + h, r)
  ctx.arcTo(x, y + h, x, y, r)
  ctx.arcTo(x, y, x + w, y, r)
  ctx.closePath()
  if (fill) { ctx.fillStyle = fill; ctx.fill() }
  if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = line; ctx.stroke() }
}

function dot(ctx: Ctx, x: number, y: number, r: number, color: string) {
  ctx.beginPath()
  ctx.arc(x, y, r, 0, Math.PI * 2)
  ctx.fillStyle = color
  ctx.fill()
}

function path(ctx: Ctx, d: string, fill?: string, stroke?: string, line = 1) {
  const shape = new Path2D(d)
  if (fill) { ctx.fillStyle = fill; ctx.fill(shape) }
  if (stroke) {
    ctx.strokeStyle = stroke
    ctx.lineWidth = line
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'
    ctx.stroke(shape)
  }
}

function steps(ctx: Ctx, family: string, centerX: number, y: number, badge: string, badgeInk: string, ink: string) {
  const labels = ['Scan QR', 'Tulis nama', 'Selfie + lokasi']
  const font = `700 18px ${family}`
  ctx.font = font
  const widths = labels.map(label => 44 + ctx.measureText(label).width)
  const gap = 34
  let x = centerX - (widths.reduce((sum, w) => sum + w, 0) + gap * (labels.length - 1)) / 2
  labels.forEach((label, index) => {
    dot(ctx, x + 17, y, 17, badge)
    text(ctx, String(index + 1), x + 17, y + 1, font, badgeInk)
    text(ctx, label, x + 44, y + 1, font, ink, 'left')
    x += widths[index] + gap
  })
}

const DRIP = 'M0 0H794V360H731C719 360 719 372 719 382V413A18 18 0 0 1 683 413V382C683 372 683 360 671 360H640C631 360 631 368 631 374V385A11 11 0 0 1 609 385V374C609 368 609 360 600 360H202C193 360 193 368 193 374V390A11 11 0 0 1 171 390V374C171 368 171 360 162 360H125C113 360 113 372 113 382V421A18 18 0 0 1 77 421V382C77 372 77 360 65 360H0Z'

function hollaHeader(ctx: Ctx, logo: HTMLImageElement) {
  ctx.save()
  ctx.translate(0, 13)
  path(ctx, DRIP, '#fb9202')
  ctx.restore()
  path(ctx, DRIP, '#18b8c6')

  ctx.save()
  ctx.globalAlpha = 0.22
  for (const wave of ['M0 300C130 230 230 350 397 285S660 170 794 240', 'M0 328C140 260 250 372 420 312S670 205 794 268', 'M0 62C90 20 190 80 280 32S420 4 470 0']) path(ctx, wave, undefined, '#ffffff', 2)
  ctx.restore()

  path(ctx, 'M0 0H122C128 22 108 30 92 34C74 39 82 62 62 70C42 78 32 58 18 66C10 71 4 74 0 72Z', '#fb9202')
  path(ctx, 'M794 262C770 258 762 276 744 280C722 285 716 306 736 316C750 323 748 342 770 344C782 345 790 338 794 334Z', '#ffc53d')

  // Brush painting a yellow stroke.
  path(ctx, 'M-20 232C28 150 96 236 168 118', undefined, '#ffc53d', 34)
  ctx.save()
  ctx.translate(168, 118)
  ctx.rotate(-Math.PI / 6)
  path(ctx, 'M-17 -6C-10 -14 8 -14 17 -6L17 34H-17Z', '#ffc53d')
  box(ctx, -18, 30, 36, 24, 4, '#ffffff')
  path(ctx, 'M-18 38H18M-18 46H18', undefined, '#9fb4bb', 2)
  path(ctx, 'M-11 54H11L8 140A8 8 0 0 1 -8 140Z', '#0b2a33')
  dot(ctx, 0, 130, 3.5, '#ffffff')
  ctx.restore()

  // Roller painting an orange stripe.
  path(ctx, 'M830 58C748 70 706 122 634 152', undefined, '#fb9202', 62)
  path(ctx, 'M642 188L672 200L630 236', undefined, '#0b2a33', 7)
  path(ctx, 'M630 236L604 288', undefined, '#0b2a33', 20)
  ctx.save()
  ctx.translate(628, 156)
  ctx.rotate(66 * Math.PI / 180)
  box(ctx, -40, -18, 80, 36, 12, '#ffffff')
  path(ctx, 'M-40 -2C-24 6 -12 -6 4 0S28 6 40 -2V6A12 12 0 0 1 28 18H-28A12 12 0 0 1 -40 6Z', '#fb9202')
  ctx.restore()

  for (const [x, y, r] of [[196, 62, 7], [216, 80, 3.5], [182, 88, 2.5], [566, 308, 6], [586, 326, 3], [96, 292, 4]]) dot(ctx, x, y, r, '#ffffff')
  path(ctx, 'M560 58C564 76 570 82 588 86C570 90 564 96 560 114C556 96 550 90 532 86C550 82 556 76 560 58Z', '#ffffff')
  path(ctx, 'M232 282C234 292 238 296 248 298C238 300 234 304 232 314C230 304 226 300 216 298C226 296 230 292 232 282Z', '#ffffff')
  for (const [x, y, r] of [[140, 44, 6], [68, 100, 4], [156, 268, 9], [176, 288, 4], [716, 232, 5]]) dot(ctx, x, y, r, '#fb9202')
  for (const [x, y, r] of [[642, 42, 8], [662, 62, 3.5], [538, 196, 5]]) dot(ctx, x, y, r, '#ffc53d')

  ctx.drawImage(logo, 287, 32, 220, 250)
  box(ctx, 249, 298, 296, 34, 17, '#0b2a33')
  text(ctx, 'MURAL · ARTS · ILLUSTRATION', 398, 316, `700 14px ${FONT.holla}`, '#ffffff', 'center', 2)
}

function drawHolla(ctx: Ctx, logo: HTMLImageElement, qr: CanvasImageSource, projectName?: string) {
  const family = FONT.holla
  hollaHeader(ctx, logo)
  if (projectName) {
    title(ctx, projectName, family, '#0b2a33', 397, 488, 700, 44)
    text(ctx, 'Presensi Project · scan saat datang dan pulang', 397, 550, `500 19px ${family}`, '#33525c')
  } else {
    text(ctx, 'PRESENSI KANTOR', 397, 486, `700 54px ${family}`, '#0b2a33')
    text(ctx, 'Scan saat datang dan saat pulang', 397, 537, `500 22px ${family}`, '#33525c')
  }
  for (const corner of ['M200 642V605A20 20 0 0 1 220 585H257', 'M537 585H574A20 20 0 0 1 594 605V642', 'M594 922V959A20 20 0 0 1 574 979H537', 'M257 979H220A20 20 0 0 1 200 959V922']) path(ctx, corner, undefined, '#fb9202', 10)
  ctx.drawImage(qr, 227, 612, 340, 340)
  steps(ctx, family, 397, 1031, '#18b8c6', '#0b2a33', '#0b2a33')
  text(ctx, `Tidak bisa scan? Buka hollawall.com/presensi lalu pilih ${projectName ? 'nama Project ini' : 'Kantor'}`, 397, 1078, `500 14px ${family}`, '#4a6068')
}

function drawHojja(ctx: Ctx, logo: HTMLImageElement, qr: CanvasImageSource, projectName: string) {
  const family = FONT.hojja
  const ink = '#897b65'
  const deep = '#4f4636'
  ctx.fillStyle = '#e5e1d8'
  ctx.fillRect(0, 0, WIDTH, HEIGHT)
  // The ruled frame of the Hojja documents.
  path(ctx, 'M57 0V1123', undefined, ink, 1.4)
  path(ctx, 'M0 968H794', undefined, ink, 1.4)

  ctx.drawImage(logo, 275, 56, 300, 300 * logo.height / logo.width)
  text(ctx, 'PRESENSI PROJECT', 425, 205, `600 15px ${family}`, ink, 'center', 5)

  ctx.fillStyle = '#768276'
  ctx.fillRect(57, 238, WIDTH - 57, 124)
  title(ctx, projectName, family, '#f1eee6', 425, 301, 660, 42)

  // An arch, for the Art House.
  path(ctx, 'M205 905V615A220 220 0 0 1 645 615V905Z', '#f4f2ec', ink, 2)
  path(ctx, 'M191 919V615A234 234 0 0 1 659 615V919Z', undefined, ink, 1)
  text(ctx, 'Scan saat datang dan pulang', 425, 500, `600 17px ${family}`, deep)
  ctx.drawImage(qr, 265, 540, 320, 320)

  steps(ctx, family, 425, 940, '#768276', '#f1eee6', deep)
  text(ctx, 'HOJJA Arthouse', 90, 1012, `700 20px ${family}`, ink, 'left')
  text(ctx, 'Reach us at', 90, 1042, `400 15px ${family}`, ink, 'left')
  text(ctx, '+62 887-7669-989', 90, 1066, `400 15px ${family}`, ink, 'left')
  text(ctx, 'Tidak bisa scan? Buka', 750, 1042, `400 13px ${family}`, ink, 'right')
  text(ctx, 'hollawall.com/presensi', 750, 1066, `600 14px ${family}`, deep, 'right')
}

function drawTexturin(ctx: Ctx, logo: HTMLImageElement, qr: CanvasImageSource, projectName: string, branch: string) {
  const family = FONT.texturin
  const ink = '#3d3b3a'
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, WIDTH, HEIGHT)

  // A trowelled plaster wall across the top. The strokes are seeded, so every print is the same.
  const wall = 'M0 0H794V318C700 346 610 300 500 322S300 352 190 320S60 332 0 314Z'
  path(ctx, wall, '#e3dcd4')
  ctx.save()
  ctx.clip(new Path2D(wall))
  let seed = 7
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647
  for (let index = 0; index < 90; index += 1) {
    const x = random() * WIDTH
    const y = random() * 360
    const length = 90 + random() * 190
    const lift = 20 + random() * 50
    ctx.beginPath()
    ctx.moveTo(x - length / 2, y + lift / 2)
    ctx.quadraticCurveTo(x, y - lift, x + length / 2, y)
    ctx.strokeStyle = index % 2 ? 'rgba(255,255,255,0.2)' : 'rgba(190,176,160,0.14)'
    ctx.lineWidth = 16 + random() * 30
    ctx.lineCap = 'round'
    ctx.stroke()
  }
  ctx.restore()

  box(ctx, 187, 50, 420, 196, 6, '#ffffff')
  ctx.drawImage(logo, 217, 74, 360, 360 * logo.height / logo.width)
  if (branch) {
    box(ctx, 327, 228, 140, 36, 18, ink)
    text(ctx, branch.toUpperCase(), 399, 247, `700 15px ${family}`, '#ffffff', 'center', 4)
  }

  text(ctx, 'PRESENSI PROJECT', 397, 376, `700 15px ${family}`, '#736c66', 'center', 6)
  title(ctx, projectName, family, ink, 397, 436, 700, 46)
  text(ctx, 'Scan saat datang dan pulang', 397, 514, `400 21px ${family}`, '#5f5a56', 'center', 1)

  box(ctx, 209, 548, 376, 376, 4, '#e3dcd4')
  box(ctx, 225, 564, 344, 344, 2, '#ffffff')
  ctx.drawImage(qr, 237, 576, 320, 320)

  steps(ctx, family, 397, 970, '#e3dcd4', ink, ink)
  ;['#3d3b3a', '#8f857b', '#b8ab9d', '#e3dcd4', '#b86f4b'].forEach((color, index) => box(ctx, 277 + index * 50, 1016, 40, 22, 3, color))
  text(ctx, 'Tidak bisa scan? Buka hollawall.com/presensi lalu pilih nama Project ini', 397, 1078, `400 14px ${family}`, '#6b645e')
}

/** Draws the poster for one QR code onto the canvas. */
export async function drawPresensiPoster(canvas: HTMLCanvasElement, qr: CanvasImageSource, { company, projectName }: PosterOptions) {
  // The office poster is always the Hollawall one.
  const brand = projectName ? posterBrand(company) : 'holla'
  const family = FONT[brand]
  const [logo] = await Promise.all([
    loadImage(brand === 'hojja' ? hojjaLogo : brand === 'texturin' ? texturinLogo : hollawallLogo),
    // Canvas text does not wait for web fonts by itself.
    ...['400', '600', '700'].map(weight => document.fonts?.load(`${weight} 20px ${family}`).catch(() => [])),
  ])
  canvas.width = WIDTH * SCALE
  canvas.height = HEIGHT * SCALE
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('Poster belum bisa dibuat')
  ctx.scale(SCALE, SCALE)
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, WIDTH, HEIGHT)
  if (brand === 'hojja') drawHojja(ctx, logo, qr, projectName!)
  else if (brand === 'texturin') drawTexturin(ctx, logo, qr, projectName!, /bali/i.test(company ?? '') ? 'Bali' : /surabaya|sby/i.test(company ?? '') ? 'Surabaya' : '')
  else drawHolla(ctx, logo, qr, projectName)
}
