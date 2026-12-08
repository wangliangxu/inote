import html2canvas from 'html2canvas'
import type { NoteExportFormat } from './noteExportTypes'
import './noteExport.css'

const width = 704
const maxCanvasPixels = 16_000_000

function pngBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error('Could not encode the image')), 'image/png')
  })
}

function pageBreaks(content: HTMLElement, height: number, pageHeight: number): number[] {
  if (height <= pageHeight) return [0, height]

  const top = content.getBoundingClientRect().top
  const occupied: Array<[number, number]> = []
  function record(rect: DOMRect) {
    if (rect.height > 0) occupied.push([Math.floor(rect.top - top), Math.ceil(rect.bottom - top)])
  }
  const walker = document.createTreeWalker(content, NodeFilter.SHOW_TEXT)
  const range = document.createRange()
  while (walker.nextNode()) {
    if (!walker.currentNode.textContent?.trim()) continue
    range.selectNodeContents(walker.currentNode)
    Array.from(range.getClientRects()).forEach(record)
  }
  content.querySelectorAll('img, hr, tr').forEach((element) => record(element.getBoundingClientRect()))
  occupied.sort((a, b) => a[0] - b[0])

  // Merge overlapping lines and table rows so a cut can move before them.
  const bands: Array<[number, number]> = []
  for (const interval of occupied) {
    const last = bands[bands.length - 1]
    if (last && interval[0] < last[1]) last[1] = Math.max(last[1], interval[1])
    else bands.push(interval)
  }

  const breaks = [0]
  let start = 0
  while (start + pageHeight < height) {
    const limit = start + pageHeight
    const band = bands.find(([from, to]) => from < limit && limit < to)
    // An indivisible block taller than a page must span two pages.
    start = band && band[0] > start ? band[0] : limit
    breaks.push(start)
  }
  return [...breaks, height]
}

export async function renderVisualExport(content: HTMLElement, format: Exclude<NoteExportFormat, 'docx'>, title: string): Promise<Blob> {
  content.className = 'note-export-page'
  content.setAttribute('aria-hidden', 'true')
  document.body.append(content)
  try {
    await document.fonts.ready
    const height = Math.ceil(content.getBoundingClientRect().height)
    function capture(top: number, height: number, scale: number) {
      return html2canvas(content, {
        width, height, y: top, scale, backgroundColor: '#ffffff', logging: false,
        ignoreElements: (element) => element.parentElement === document.body && element !== content,
        onclone: (cloned) => {
          cloned.documentElement.style.backgroundColor = '#ffffff'
          cloned.body.style.backgroundColor = '#ffffff'
        },
      })
    }

    if (format === 'png') {
      const scale = Math.min(2, 16384 / height, Math.sqrt(maxCanvasPixels / (width * height)))
      if (scale < 1) throw new Error('pngTooLong')
      const canvas = await capture(0, height, scale)
      return await pngBlob(canvas)
    }

    const { PDFDocument } = await import('pdf-lib')
    const pdf = await PDFDocument.create()
    pdf.setTitle(title)
    const pageWidth = 595.28
    const pageHeight = 841.89
    const margin = 28
    const pointsPerPixel = (pageWidth - 2 * margin) / width
    const breaks = pageBreaks(content, height, Math.floor((pageHeight - 2 * margin) / pointsPerPixel))
    for (let index = 1; index < breaks.length; index++) {
      const top = breaks[index - 1]
      const sliceHeight = breaks[index] - top
      const canvas = await capture(top, sliceHeight, 2)
      const png = await pngBlob(canvas)
      canvas.width = 0
      const image = await pdf.embedPng(await png.arrayBuffer())
      const page = pdf.addPage([pageWidth, pageHeight])
      page.drawImage(image, {
        x: margin,
        y: pageHeight - margin - sliceHeight * pointsPerPixel,
        width: pageWidth - 2 * margin,
        height: sliceHeight * pointsPerPixel,
      })
    }
    return new Blob([new Uint8Array(await pdf.save())], { type: 'application/pdf' })
  } finally {
    content.remove()
  }
}
