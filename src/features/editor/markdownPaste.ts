import { EditorView } from '@codemirror/view'
import TurndownService from 'turndown'
import { normalizeMarkdownBody } from '../../shared/normalizeMarkdown'

const structuredHtml = [
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'strong', 'b', 'em', 'i', 'del', 's', 'strike',
  'a[href]', 'img[src]', 'blockquote', 'ol', 'ul', 'pre', 'code', 'table', 'hr', 'br',
  'math', '.katex',
].join(', ')

const converter = new TurndownService({
  headingStyle: 'atx',
  bulletListMarker: '-',
  codeBlockStyle: 'fenced',
  hr: '---',
  preformattedCode: true,
})

converter.addRule('fencedCode', {
  filter: 'pre',
  replacement: (_content, node) => {
    const code = node.querySelector('code') ?? node
    const language = [code, node].map(element =>
      element?.getAttribute('data-language') ?? element?.className.match(/\blanguage-([\w+-]+)/)?.[1],
    ).find(value => value && /^[\w+-]+$/.test(value)) ?? ''
    code.querySelectorAll('br').forEach(lineBreak => lineBreak.replaceWith('\n'))
    const text = (code.textContent ?? '').replace(/\n$/, '')
    let fenceLength = 3
    for (const match of text.matchAll(/^ {0,3}(`{3,})/gm)) {
      fenceLength = Math.max(fenceLength, match[1].length + 1)
    }
    const fence = '`'.repeat(fenceLength)
    return `\n\n${fence}${language}\n${text}\n${fence}\n\n`
  },
})

converter.addRule('strikethrough', {
  filter: node => node.matches('del, s, strike'),
  replacement: content => `~~${content}~~`,
})

converter.addRule('taskCheckbox', {
  filter: node => node.matches('input[type="checkbox"]') && !!node.closest('li'),
  replacement: (_content, node) => node.hasAttribute('checked') ? '[x] ' : '[ ] ',
})

converter.addRule('tableCell', {
  filter: ['th', 'td'],
  replacement: (content, node) => {
    const cell = content.trim().replace(/[ \t]*\n+[ \t]*/g, ' ').replace(/\|/g, '\\|')
    return ` ${cell} |${'  |'.repeat((node as HTMLTableCellElement).colSpan - 1)}`
  },
})

converter.addRule('tableRow', {
  filter: 'tr',
  replacement: (content, node) => {
    const row = node as HTMLTableRowElement
    if (!row.cells.length) return ''
    const table = row.closest('table')
    if (table?.rows[0] !== row) return `\n|${content}`
    const cells = Array.from(row.cells)
    const divider = cells.map(cell => {
      const align = (cell.style.textAlign || cell.getAttribute('align'))?.toLowerCase()
      const marker = align === 'center' ? ':---:' : align === 'right' ? '---:' : align === 'left' ? ':---' : '---'
      return ` ${marker} |${' --- |'.repeat(cell.colSpan - 1)}`
    }).join('')
    if (row.parentElement?.tagName === 'THEAD' || cells.some(cell => cell.tagName === 'TH')) {
      return `\n|${content}\n|${divider}`
    }
    return `\n|${'  |'.repeat(cells.reduce((count, cell) => count + cell.colSpan, 0))}\n|${divider}\n|${content}`
  },
})

converter.addRule('table', {
  filter: 'table',
  replacement: content => `\n\n${content.trim()}\n\n`,
})

converter.addRule('tableSection', {
  filter: ['thead', 'tbody', 'tfoot'],
  replacement: content => content,
})

converter.addRule('math', {
  filter: node => node.hasAttribute('data-clipboard-tex'),
  replacement: (_content, node) => {
    const tex = node.textContent
    return node.tagName === 'DIV' ? `\n\n$$\n${tex}\n$$\n\n` : `$${tex}$`
  },
})

function convertClipboardHtml(html: string, plain: string): string | undefined {
  // A template keeps clipboard markup inert while we extract its document structure.
  const template = document.createElement('template')
  template.innerHTML = html
  const fragment = template.content
  fragment.querySelectorAll('script, style, button, [hidden], [role="button"]').forEach(node => node.remove())
  fragment.querySelectorAll('code-block').forEach(block => {
    const pre = block.querySelector('pre')
    if (!pre) return
    const language = block.getAttribute('data-language')
    if (language && !pre.hasAttribute('data-language')) pre.setAttribute('data-language', language)
    block.replaceWith(pre)
  })
  fragment.querySelectorAll('a[href], img[src]').forEach(node => {
    const attribute = node.tagName === 'A' ? 'href' : 'src'
    const url = node.getAttribute(attribute)?.replace(/[\u0000-\u0020]/g, '') ?? ''
    if (/^(?:javascript|vbscript|data):/i.test(url)) node.removeAttribute(attribute)
  })
  if (plain && !fragment.querySelector(structuredHtml)) return

  fragment.querySelectorAll('.katex-display, .katex, math').forEach(node => {
    if (!fragment.contains(node)) return
    const tex = node.querySelector('annotation[encoding="application/x-tex"]')?.textContent
    if (!tex) return
    const display = node.matches('.katex-display, math[display="block"]')
    const replacement = document.createElement(display ? 'div' : 'span')
    replacement.setAttribute('data-clipboard-tex', '')
    replacement.textContent = tex
    node.replaceWith(replacement)
  })

  const markdown = converter.turndown(fragment)
  if (!markdown || (plain && normalizeMarkdownBody(markdown.trim()) === normalizeMarkdownBody(plain.trim()))) return
  return markdown
}

export const markdownPasteExtension = EditorView.domEventHandlers({
  paste: (event, view) => {
    const clipboard = event.clipboardData
    if (view.state.readOnly || !view.dom.closest('.mdxeditor-source-editor') || !clipboard) return false
    const html = clipboard.getData('text/html')
    if (!html) return false

    let markdown: string | undefined
    try {
      markdown = convertClipboardHtml(html, clipboard.getData('text/plain'))
    } catch {
      return false
    }
    if (markdown === undefined) return false
    view.dispatch(view.state.replaceSelection(markdown), { userEvent: 'input.paste', scrollIntoView: true })
    return true
  },
})
