import MarkdownIt from 'markdown-it'
import { convertFileSrc, invoke, isTauri } from '@tauri-apps/api/core'
import { toMarkdownImagePreviewSrc } from '../../shared/markdownImages'
import { getFilenameForTitle } from '../../shared/notePaths'
import type { Note } from '../../shared/types'
import type { NoteExportFormat } from './noteExportTypes'

const markdown = new MarkdownIt({ breaks: true, linkify: true })

export function renderNoteExport(title: string, body: string): HTMLElement {
  const content = document.createElement('article')
  const heading = document.createElement('h1')
  heading.className = 'note-export-title'
  heading.textContent = title
  const template = document.createElement('template')
  template.innerHTML = markdown.render(body)
  content.append(heading, template.content)

  for (const item of content.querySelectorAll('li')) {
    const first = item.firstElementChild?.tagName === 'P' ? item.firstElementChild : item
    const text = first.firstChild
    if (text?.nodeType === Node.TEXT_NODE && text.textContent) {
      text.textContent = text.textContent.replace(/^\[([ xX])\]\s+/, (_, marker: string) => marker === ' ' ? '☐ ' : '☑ ')
    }
  }
  return content
}

async function embedImage(element: HTMLImageElement, src: string): Promise<void> {
  const image = new Image()
  image.crossOrigin = 'anonymous'
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    image.src = src
    await Promise.race([
      image.decode(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Image load timed out')), 8000)
      }),
    ])
    if (!image.naturalWidth || !image.naturalHeight) throw new Error('Invalid image')
    const scale = Math.min(1, 1440 / image.naturalWidth, 1600 / image.naturalHeight)
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale))
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale))
    const context = canvas.getContext('2d')
    if (!context) throw new Error('Cannot render image')
    context.drawImage(image, 0, 0, canvas.width, canvas.height)
    element.src = canvas.toDataURL('image/png')
    await element.decode()
  } finally {
    clearTimeout(timer)
  }
}

async function prepareImages(content: HTMLElement, vaultRoot: string, path: string, fallback: string) {
  let missing = 0
  const desktop = isTauri()
  const images = Array.from(content.querySelectorAll('img'))
  // Limit concurrent decoding of large attachments.
  for (let index = 0; index < images.length; index += 4) {
    await Promise.all(images.slice(index, index + 4).map(async (image) => {
      try {
        const source = image.getAttribute('src') ?? ''
        if (!source) throw new Error('Missing image source')
        const src = desktop && vaultRoot && !source.startsWith('//')
          ? toMarkdownImagePreviewSrc(vaultRoot, path, source, convertFileSrc)
          : source
        await embedImage(image, src)
      } catch {
        missing++
        image.replaceWith(document.createTextNode(`[${image.alt || fallback}]`))
      }
    }))
  }
  return missing
}

async function saveExport(filename: string, file: Blob): Promise<boolean> {
  if (isTauri()) {
    if (file.size > 64 * 1024 * 1024) throw new Error('exportTooLarge')
    const dataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(reader.result as string)
      reader.onerror = () => reject(reader.error)
      reader.readAsDataURL(file)
    })
    const encoded = dataUrl.slice(dataUrl.indexOf(',') + 1)
    return invoke<boolean>('save_note_export', { filename, encoded })
  }

  const url = URL.createObjectURL(file)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  document.body.append(anchor)
  anchor.click()
  anchor.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
  return true
}

export async function exportNote(note: Note, format: NoteExportFormat, vaultRoot: string, imageFallback: string) {
  const content = renderNoteExport(note.title, note.rawMarkdown ?? note.body)
  const missingImages = await prepareImages(content, vaultRoot, note.path, imageFallback)
  let file: Blob
  if (format === 'docx') {
    const [{ Document, Packer }, { htmlToContent }] = await Promise.all([import('docx'), import('docx/html')])
    file = await Packer.toBlob(new Document({
      title: note.title,
      sections: [{ children: htmlToContent(content.innerHTML) }],
    }))
  } else {
    const { renderVisualExport } = await import('./noteExportVisual')
    file = await renderVisualExport(content, format, note.title)
  }
  const stem = getFilenameForTitle(Array.from(note.title.split(/\r?\n/)[0]).slice(0, 60).join(''))
  const saved = await saveExport(`${stem}.${format}`, file)
  return { saved, missingImages }
}
