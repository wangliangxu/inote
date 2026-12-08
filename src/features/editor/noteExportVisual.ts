import html2canvas from 'html2canvas'
import type { NoteExportFormat } from './noteExportTypes'
import './noteExport.css'

const width = 704
const maxCanvasPixels = 16_000_000
const pdfScale = 2
const pageBreakSearchHeight = 96
const pageBreakGap = 3

function pngBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error('Could not encode the image')), 'image/png')
  })
}

function indivisibleBlocks(content: HTMLElement) {
  const top = content.getBoundingClientRect().top
  return Array.from(content.querySelectorAll('img, hr, tr'), (element) => {
    const rect = element.getBoundingClientRect()
    return { top: Math.floor(rect.top - top) - 2, bottom: Math.ceil(rect.bottom - top) }
  })
}

function rasterPageHeight(canvas: HTMLCanvasElement, top: number, limit: number, blocks: ReturnType<typeof indivisibleBlocks>): number {
  const windowHeight = Math.min(canvas.height, pageBreakSearchHeight * pdfScale)
  const windowTop = canvas.height - windowHeight
  const context = canvas.getContext('2d')!
  const { data } = context.getImageData(0, windowTop, canvas.width, windowHeight)
  const rowSize = canvas.width * 4
  const minimumGap = pageBreakGap * pdfScale
  let blankRows = 0
  for (let row = windowHeight - 1; row >= 0; row--) {
    let hasInk = false
    const end = (row + 1) * rowSize
    for (let pixel = row * rowSize; pixel < end; pixel += 4) {
      // Text and markers are dark. The light code backgrounds and rules are not ink.
      if (data[pixel] < 192 && data[pixel + 1] < 192 && data[pixel + 2] < 192) {
        hasInk = true
        break
      }
    }
    blankRows = hasInk ? 0 : blankRows + 1
    if (blankRows >= minimumGap) {
      const cut = Math.floor((windowTop + row + minimumGap / 2) / pdfScale)
      const position = top + cut
      if (cut > 0 && position <= limit && !blocks.some((block) => block.top < position && position < block.bottom)) {
        return cut
      }
    }
  }
  return limit - top
}

function addOrderedListMarkers(content: HTMLElement) {
  for (const list of content.querySelectorAll('ol')) {
    const items = Array.from(list.children).filter((child) => child.tagName === 'LI')
    const digits = Math.max(String(list.start).length, String(list.start + items.length - 1).length)
    list.style.paddingInlineStart = `${1.75 + (digits - 1) * 0.55}em`
    items.forEach((item, index) => {
      // Render the number through the same text path as the list item's first line.
      const marker = document.createElement('span')
      marker.className = 'note-export-list-number'
      marker.textContent = `${list.start + index}.`
      item.prepend(marker)
    })
  }
}

export async function renderVisualExport(content: HTMLElement, format: Exclude<NoteExportFormat, 'docx'>, title: string): Promise<Blob> {
  content.className = 'note-export-page'
  content.setAttribute('aria-hidden', 'true')
  addOrderedListMarkers(content)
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
    const usableHeight = Math.floor((pageHeight - 2 * margin) / pointsPerPixel)
    const contentTop = content.getBoundingClientRect().top
    const contentBottom = content.lastElementChild?.getBoundingClientRect().bottom ?? contentTop + height
    // PDF pages already have their own bottom margin.
    const pdfHeight = Math.min(height, Math.ceil(contentBottom - contentTop) + 2)
    const blocks = indivisibleBlocks(content).filter((block) => block.bottom - block.top < usableHeight)
    for (let top = 0; top < pdfHeight;) {
      const limit = Math.min(top + usableHeight, pdfHeight)
      // Keep an image or table row together whenever it fits on a fresh page.
      const block = blocks.find((block) => top < block.top && block.top < limit && limit < block.bottom)
      const breakLimit = block?.top ?? limit
      const nearbyBlocks = blocks.filter((block) => block.bottom > breakLimit - pageBreakSearchHeight && block.top < breakLimit)
      const captureHeight = Math.min(breakLimit + pageBreakGap, pdfHeight) - top
      const canvas = await capture(top, captureHeight, pdfScale)
      // The canvas renderer can paint CJK glyphs outside their DOM text rectangles.
      const sliceHeight = limit === pdfHeight ? captureHeight : rasterPageHeight(canvas, top, breakLimit, nearbyBlocks)
      let pageCanvas = canvas
      if (sliceHeight < captureHeight) {
        pageCanvas = document.createElement('canvas')
        pageCanvas.width = canvas.width
        pageCanvas.height = sliceHeight * pdfScale
        pageCanvas.getContext('2d')!.drawImage(canvas, 0, 0)
      }
      const png = await pngBlob(pageCanvas)
      canvas.width = 0
      if (pageCanvas !== canvas) pageCanvas.width = 0
      const image = await pdf.embedPng(await png.arrayBuffer())
      const page = pdf.addPage([pageWidth, pageHeight])
      page.drawImage(image, {
        x: margin,
        y: pageHeight - margin - sliceHeight * pointsPerPixel,
        width: pageWidth - 2 * margin,
        height: sliceHeight * pointsPerPixel,
      })
      top += sliceHeight
    }
    return new Blob([new Uint8Array(await pdf.save())], { type: 'application/pdf' })
  } finally {
    content.remove()
  }
}
