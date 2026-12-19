/**
 * markdown.ts — Bidirectional Markdown <-> Aurora TipTap document converter (#56).
 *
 * Shared between standard MCP content tools (`get_object`, `set_content`,
 * `update_object`, `append_block`, `append_to_daily_note`) and the Obsidian
 * importer (`src/obsidian/contentConverter.ts`) via optional hooks.
 *
 * Supported elements with stable round-trip:
 *   - Headings (ATX `#` through `######`, levels 1–6)
 *   - Paragraphs and inline marks (`**bold**`, `*italic*`, `~~strike~~`, `` `code` ``)
 *   - Links (`[label](href)` with safe schemes: http/https/mailto/tel/aurora-asset or relative `/`, `./`, `../`, `#`)
 *   - Bullet lists (`-`, `*`, `+`)
 *   - Ordered lists (`1.`, `2)`)
 *   - Checklists / task lists (`- [ ]`, `- [x]`)
 *   - Fenced code blocks (triple-or-longer backticks with optional language)
 *   - Blockquotes (`>`)
 *   - GFM pipe tables (with `\|` escaping inside cells)
 *   - Horizontal rules (`---`, `***`, `___`)
 *
 * Unsupported Markdown elements (raw HTML, images outside Obsidian import,
 * footnotes, reference-style links, definition lists, setext headings, math
 * blocks, nested sublists, unsafe link URLs) never fail — they degrade cleanly
 * to plain paragraphs or readable text.
 */

import { ToolInputError } from './errors.js'

export type ContentFormat = 'text' | 'markdown'

export type TipTapMark = {
  type: string
  attrs?: Record<string, unknown>
}

export type TipTapNode = {
  type: string
  attrs?: Record<string, unknown>
  marks?: TipTapMark[]
  text?: string
  content?: TipTapNode[]
}

export type TipTapDoc = {
  type: 'doc'
  content: TipTapNode[]
}

export type MarkdownParseHooks = {
  onFence?: (language: string, code: string[], warnings: string[]) => TipTapNode | 'skip' | null
  onWikiLink?: (raw: string, warnings: string[]) => TipTapNode[]
  onImage?: (raw: string, alt: string, destination: string, warnings: string[]) => TipTapNode[]
  onLink?: (raw: string, label: string, destination: string, marks: TipTapMark[], warnings: string[]) => TipTapNode[]
}

export type MarkdownParseResult = {
  document: TipTapDoc
  warnings: string[]
}

const ESCAPABLE_CHARS = new Set([
  '!', '"', '#', '$', '%', '&', "'", '(', ')', '*', '+', ',', '-', '.', '/',
  ':', ';', '<', '=', '>', '?', '@', '[', '\\', ']', '^', '_', '`', '{', '|', '}', '~',
])
const WORD_CHAR_RE = /[\p{L}\p{N}]/u
const HORIZONTAL_RULE_RE = /^\s*(?:---+|\*\*\*+|___+)\s*$/
const CHECKLIST_LINE_RE = /^\s*[-*+]\s+\[([ xX])\]\s+(.*)$/
const BULLET_LINE_RE = /^\s*[-*+]\s+(.*)$/
const ORDERED_LINE_RE = /^\s*\d+[.)]\s+(.*)$/

/** Read optional `format` input (`"text"` default, or `"markdown"`). Throws `ToolInputError` on invalid values. */
export function readContentFormat(input: Record<string, unknown>): ContentFormat {
  if (!Object.hasOwn(input, 'format') || input['format'] === undefined) return 'text'
  const raw = input['format']
  if (raw === 'text' || raw === 'markdown') return raw
  throw new ToolInputError('format must be "text" or "markdown"')
}

/** Extract the URL destination from a Markdown link/image target (stripping angle brackets and optional title). */
export function extractMarkdownDestination(value: string): string {
  const trimmed = value.trim()
  const match = /^(?:<([^>]+)>|(\S+?))(?:\s+(?:"[^"]*"|'[^']*'|\([^)]*\)))?$/.exec(trimmed)
  return (match?.[1] ?? match?.[2] ?? trimmed).trim()
}

/** Allow only safe link destinations (never `javascript:`, `vbscript:`, `data:`, or control characters). */
export function isSafeMarkdownHref(href: string): boolean {
  const trimmed = href.trim()
  if (!trimmed || /[\u0000-\u001f\u007f]/.test(trimmed)) return false
  if (trimmed.startsWith('/') || trimmed.startsWith('#') || trimmed.startsWith('./') || trimmed.startsWith('../')) {
    return true
  }
  return /^(?:https?|mailto|tel|aurora-asset):/i.test(trimmed)
}

function isWordChar(ch: string | undefined): boolean {
  return Boolean(ch && WORD_CHAR_RE.test(ch))
}

function makeTextNode(text: string, marks?: TipTapMark[]): TipTapNode | null {
  if (!text) return null
  return marks?.length ? { type: 'text', text, marks } : { type: 'text', text }
}

function sameMarks(left: TipTapMark[] | undefined, right: TipTapMark[] | undefined): boolean {
  if (!left?.length && !right?.length) return true
  if ((left?.length ?? 0) !== (right?.length ?? 0)) return false
  return JSON.stringify(left) === JSON.stringify(right)
}

function pushInlineNode(target: TipTapNode[], node: TipTapNode | null): void {
  if (!node) return
  if (node.type === 'text') {
    if (!node.text) return
    const previous = target[target.length - 1]
    if (previous?.type === 'text' && sameMarks(previous.marks, node.marks)) {
      previous.text = `${previous.text ?? ''}${node.text}`
      return
    }
  }
  target.push(node)
}

/**
 * Scan `[label](destination)` starting at `bracketStart` (the `[` index).
 * Supports balanced parentheses inside URLs (e.g. Wikipedia links) and rejects
 * spans crossing line breaks.
 */
function scanBracketedLink(source: string, bracketStart: number): { label: string; rawDestination: string; end: number } | null {
  if (source[bracketStart] !== '[') return null
  let bracketDepth = 0
  let closeBracket = -1
  for (let i = bracketStart; i < source.length; i += 1) {
    const ch = source[i]!
    if (ch === '\n') return null
    if (ch === '\\' && i + 1 < source.length) {
      i += 1
      continue
    }
    if (ch === '[') bracketDepth += 1
    else if (ch === ']') {
      bracketDepth -= 1
      if (bracketDepth === 0) {
        closeBracket = i
        break
      }
    }
  }
  if (closeBracket === -1 || source[closeBracket + 1] !== '(') return null

  let parenDepth = 0
  let closeParen = -1
  for (let i = closeBracket + 1; i < source.length; i += 1) {
    const ch = source[i]!
    if (ch === '\n') return null
    if (ch === '\\' && i + 1 < source.length) {
      i += 1
      continue
    }
    if (ch === '(') parenDepth += 1
    else if (ch === ')') {
      parenDepth -= 1
      if (parenDepth === 0) {
        closeParen = i
        break
      }
    }
  }
  if (closeParen === -1) return null

  const label = source.slice(bracketStart + 1, closeBracket)
  const rawDestination = source.slice(closeBracket + 2, closeParen)
  if (!rawDestination.trim()) return null
  return { label, rawDestination, end: closeParen + 1 }
}

function isBackslashEscaped(source: string, index: number): boolean {
  let backslashes = 0
  for (let i = index - 1; i >= 0 && source[i] === '\\'; i -= 1) {
    backslashes += 1
  }
  return backslashes % 2 === 1
}

function escapeTableCodeSpanPipes(text: string): string {
  if (!text.includes('|')) return text
  let out = ''
  let i = 0
  while (i < text.length) {
    if (text[i] === '\\') {
      let runEnd = i
      while (runEnd < text.length && text[runEnd] === '\\') runEnd += 1
      const count = runEnd - i
      if (text[runEnd] === '|') {
        out += `${'\\'.repeat(count * 2 + 1)}|`
        i = runEnd + 1
        continue
      }
      out += text.slice(i, runEnd)
      i = runEnd
      continue
    }
    if (text[i] === '|') {
      out += '\\|'
      i += 1
      continue
    }
    out += text[i]!
    i += 1
  }
  return out
}

function unescapeTableCodeSpanPipes(text: string): string {
  if (!text.includes('|')) return text
  let out = ''
  let i = 0
  while (i < text.length) {
    if (text[i] === '\\') {
      let runEnd = i
      while (runEnd < text.length && text[runEnd] === '\\') runEnd += 1
      const count = runEnd - i
      if (text[runEnd] === '|' && count % 2 === 1) {
        out += `${'\\'.repeat((count - 1) / 2)}|`
        i = runEnd + 1
        continue
      }
      out += text.slice(i, runEnd)
      i = runEnd
      continue
    }
    out += text[i]!
    i += 1
  }
  return out
}

function findDoubleDelimiterClose(source: string, from: number, delimiter: string, checkWordBoundary: boolean): number {
  let idx = from
  for (;;) {
    let found = source.indexOf(delimiter, idx)
    if (found === -1) return -1
    if (isBackslashEscaped(source, found)) {
      idx = found + 1
      continue
    }
    // For runs like `***bold italic***`, close the outer double delimiter at the end of the run.
    while (source[found + delimiter.length] === delimiter[0]) found += 1
    const prev = source[found - 1]
    const next = source[found + delimiter.length]
    const valid = prev !== ' ' && prev !== '\t' && (!checkWordBoundary || !isWordChar(next))
    if (valid) return found
    idx = found + 1
  }
}

function findSingleDelimiterClose(source: string, from: number, ch: string, checkWordBoundary: boolean): number {
  let idx = from
  for (;;) {
    const found = source.indexOf(ch, idx)
    if (found === -1) return -1
    if (isBackslashEscaped(source, found)) {
      idx = found + 1
      continue
    }
    const prev = source[found - 1]
    const next = source[found + 1]
    const flankedBefore = prev === ch && !isBackslashEscaped(source, found - 1)
    const flankedAfter = next === ch
    const valid = !flankedBefore && !flankedAfter && prev !== ' ' && prev !== '\t' && (!checkWordBoundary || !isWordChar(next))
    if (valid) return found
    idx = found + 1
  }
}

function parseInline(
  source: string,
  marks: TipTapMark[],
  hooks: MarkdownParseHooks | undefined,
  warnings: string[],
  inTableCell = false,
): TipTapNode[] {
  if (!source) return []
  const nodes: TipTapNode[] = []
  let buffer = ''
  let i = 0

  const flush = () => {
    if (buffer) {
      pushInlineNode(nodes, makeTextNode(buffer, marks.length ? [...marks] : undefined))
      buffer = ''
    }
  }

  while (i < source.length) {
    const ch = source[i]!

    if (ch === '\\' && i + 1 < source.length && ESCAPABLE_CHARS.has(source[i + 1]!)) {
      buffer += source[i + 1]
      i += 2
      continue
    }

    if (hooks?.onWikiLink && (source.startsWith('![[', i) || source.startsWith('[[', i))) {
      const openLen = source.startsWith('![[', i) ? 3 : 2
      const close = source.indexOf(']]', i + openLen)
      const newline = source.indexOf('\n', i)
      if (close !== -1 && (newline === -1 || close < newline) && close > i + openLen) {
        flush()
        const raw = source.slice(i, close + 2)
        for (const node of hooks.onWikiLink(raw, warnings)) pushInlineNode(nodes, node)
        i = close + 2
        continue
      }
    }

    if (ch === '!' && source[i + 1] === '[') {
      const scanned = scanBracketedLink(source, i + 1)
      if (scanned) {
        const raw = source.slice(i, scanned.end)
        if (hooks?.onImage) {
          flush()
          const dest = extractMarkdownDestination(scanned.rawDestination)
          for (const node of hooks.onImage(raw, scanned.label, dest, warnings)) pushInlineNode(nodes, node)
        } else {
          // Standard Markdown tools do not upload or fetch images; preserve as readable text.
          buffer += raw
        }
        i = scanned.end
        continue
      }
    }

    if (ch === '[') {
      const scanned = scanBracketedLink(source, i)
      if (scanned && scanned.label.length > 0) {
        const raw = source.slice(i, scanned.end)
        const dest = extractMarkdownDestination(scanned.rawDestination)
        flush()
        if (hooks?.onLink) {
          for (const node of hooks.onLink(raw, scanned.label, dest, marks, warnings)) pushInlineNode(nodes, node)
        } else {
          const inner = parseInline(scanned.label, [], hooks, warnings, inTableCell)
          if (isSafeMarkdownHref(dest)) {
            for (const child of inner) {
              if (child.type === 'text' && child.text) {
                const childMarks = (child.marks ?? []).filter((mark) => mark.type !== 'link')
                pushInlineNode(nodes, makeTextNode(child.text, [...marks, ...childMarks, { type: 'link', attrs: { href: dest } }]))
              } else {
                pushInlineNode(nodes, child)
              }
            }
          } else {
            // Unsafe or unsupported URL scheme: degrade to readable label text without a link mark.
            for (const child of inner) {
              if (child.type === 'text' && child.text) {
                pushInlineNode(nodes, makeTextNode(child.text, marks.length || child.marks?.length ? [...marks, ...(child.marks ?? [])] : undefined))
              } else {
                pushInlineNode(nodes, child)
              }
            }
          }
        }
        i = scanned.end
        continue
      }
    }

    if (ch === '`') {
      let fenceLen = 1
      while (source[i + fenceLen] === '`') fenceLen += 1
      const newline = source.indexOf('\n', i + fenceLen)
      const searchEnd = newline === -1 ? source.length : newline
      let close = -1
      let scan = i + fenceLen
      while (scan < searchEnd) {
        if (source[scan] === '`') {
          let runLen = 1
          while (scan + runLen < searchEnd && source[scan + runLen] === '`') runLen += 1
          if (runLen === fenceLen) {
            close = scan
            break
          }
          scan += runLen
          continue
        }
        scan += 1
      }
      if (close !== -1 && close > i + fenceLen) {
        let rawCode = source.slice(i + fenceLen, close)
        if (
          rawCode.length >= 2
          && rawCode.startsWith(' ')
          && rawCode.endsWith(' ')
          && rawCode.trim().length > 0
        ) {
          rawCode = rawCode.slice(1, -1)
        }
        const codeText = inTableCell ? unescapeTableCodeSpanPipes(rawCode) : rawCode
        flush()
        pushInlineNode(nodes, makeTextNode(codeText, [...marks, { type: 'code' }]))
        i = close + fenceLen
        continue
      }
      buffer += source.slice(i, i + fenceLen)
      i += fenceLen
      continue
    }

    if (source.startsWith('**', i) || (source.startsWith('__', i) && !isWordChar(source[i - 1]))) {
      const delimiter = source.slice(i, i + 2)
      const next = source[i + 2]
      if (next !== undefined && next !== ' ' && next !== '\t') {
        const close = findDoubleDelimiterClose(source, i + 2, delimiter, delimiter === '__')
        if (close !== -1 && close > i + 2) {
          flush()
          for (const node of parseInline(source.slice(i + 2, close), [...marks, { type: 'bold' }], hooks, warnings, inTableCell)) {
            pushInlineNode(nodes, node)
          }
          i = close + 2
          continue
        }
      }
    }

    if (source.startsWith('~~', i)) {
      const next = source[i + 2]
      if (next !== undefined && next !== ' ' && next !== '\t') {
        const close = findDoubleDelimiterClose(source, i + 2, '~~', false)
        if (close !== -1 && close > i + 2) {
          flush()
          for (const node of parseInline(source.slice(i + 2, close), [...marks, { type: 'strike' }], hooks, warnings, inTableCell)) {
            pushInlineNode(nodes, node)
          }
          i = close + 2
          continue
        }
      }
    }

    if ((ch === '*' || (ch === '_' && !isWordChar(source[i - 1]))) && source[i + 1] !== ch) {
      const next = source[i + 1]
      if (next !== undefined && next !== ' ' && next !== '\t') {
        const close = findSingleDelimiterClose(source, i + 1, ch, ch === '_')
        if (close !== -1 && close > i + 1) {
          flush()
          for (const node of parseInline(source.slice(i + 1, close), [...marks, { type: 'italic' }], hooks, warnings, inTableCell)) {
            pushInlineNode(nodes, node)
          }
          i = close + 1
          continue
        }
      }
    }

    buffer += ch
    i += 1
  }

  flush()
  return nodes
}

function isTableSeparatorLine(line: string): boolean {
  return line.includes('|') && /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)*\|?\s*$/.test(line)
}

function parseTableRow(line: string): string[] {
  let trimmed = line.trim()
  if (trimmed.startsWith('|')) trimmed = trimmed.slice(1)
  if (trimmed.endsWith('|') && !isBackslashEscaped(trimmed, trimmed.length - 1)) {
    trimmed = trimmed.slice(0, -1)
  }
  const cells: string[] = []
  let current = ''
  for (let i = 0; i < trimmed.length; i += 1) {
    if (trimmed[i] === '\\' && i + 1 < trimmed.length) {
      current += `${trimmed[i]!}${trimmed[i + 1]!}`
      i += 1
      continue
    }
    if (trimmed[i] === '|') {
      cells.push(current.trim())
      current = ''
      continue
    }
    current += trimmed[i]
  }
  cells.push(current.trim())
  return cells
}

function startsBlock(line: string, nextLine: string | undefined): boolean {
  return Boolean(
    /^`{3,}/.test(line)
    || /^(#{1,6})\s+/.test(line)
    || HORIZONTAL_RULE_RE.test(line)
    || /^>\s?/.test(line)
    || CHECKLIST_LINE_RE.test(line)
    || BULLET_LINE_RE.test(line)
    || ORDERED_LINE_RE.test(line)
    || (line.includes('|') && isTableSeparatorLine(nextLine ?? '')),
  )
}

/**
 * Shared Markdown -> Aurora TipTap parser used by both MCP content tools and
 * `src/obsidian/contentConverter.ts`.
 */
export function parseMarkdownToTipTap(markdown: string, hooks?: MarkdownParseHooks): MarkdownParseResult {
  const warnings: string[] = []
  const content: TipTapNode[] = []
  const lines = markdown.replace(/\r\n/g, '\n').split('\n')

  const paragraph = (text: string, inTableCell = false): TipTapNode => ({
    type: 'paragraph',
    content: parseInline(text, [], hooks, warnings, inTableCell),
  })

  for (let index = 0; index < lines.length;) {
    const line = lines[index] ?? ''
    if (!line.trim()) {
      index += 1
      continue
    }

    const fence = /^(`{3,})([^\s`]*)\s*$/.exec(line)
    if (fence) {
      const fenceLen = fence[1]!.length
      const language = fence[2] ?? ''
      const closingFenceRe = new RegExp(`^\`{${fenceLen},}\\s*$`)
      const code: string[] = []
      index += 1
      while (index < lines.length && !closingFenceRe.test(lines[index] ?? '')) {
        code.push(lines[index] ?? '')
        index += 1
      }
      if (index < lines.length) index += 1
      else warnings.push('Unclosed fenced code block was preserved.')

      if (hooks?.onFence) {
        const custom = hooks.onFence(language, code, warnings)
        if (custom === 'skip') continue
        if (custom !== null) {
          content.push(custom)
          continue
        }
      }
      const codeText = code.join('\n')
      content.push({
        type: 'codeBlock',
        attrs: { language: language || null },
        content: codeText ? [{ type: 'text', text: codeText }] : [],
      })
      continue
    }

    const heading = /^(#{1,6})\s+(.+?)\s*$/.exec(line)
    if (heading) {
      const headingText = (heading[2] ?? '').replace(/\s+#+\s*$/, '').trim()
      content.push({
        type: 'heading',
        attrs: { level: heading[1]?.length ?? 1 },
        content: parseInline(headingText, [], hooks, warnings),
      })
      index += 1
      continue
    }

    if (HORIZONTAL_RULE_RE.test(line)) {
      content.push({ type: 'horizontalRule' })
      index += 1
      continue
    }

    if (/^>\s?/.test(line)) {
      const quote: string[] = []
      while (index < lines.length && /^>\s?/.test(lines[index] ?? '')) {
        quote.push((lines[index] ?? '').replace(/^>\s?/, ''))
        index += 1
      }
      content.push({
        type: 'blockquote',
        content: quote.map((entry) => paragraph(entry)),
      })
      continue
    }

    if (CHECKLIST_LINE_RE.test(line)) {
      const items: Array<{ checked: boolean; text: string }> = []
      while (index < lines.length) {
        const match = CHECKLIST_LINE_RE.exec(lines[index] ?? '')
        if (!match) break
        items.push({ checked: match[1]!.toLowerCase() === 'x', text: match[2] ?? '' })
        index += 1
      }
      content.push({
        type: 'taskList',
        content: items.map((item) => ({
          type: 'taskItem',
          attrs: { checked: item.checked },
          content: [paragraph(item.text)],
        })),
      })
      continue
    }

    if (BULLET_LINE_RE.test(line)) {
      const items: string[] = []
      while (index < lines.length) {
        const current = lines[index] ?? ''
        if (CHECKLIST_LINE_RE.test(current)) break
        const match = BULLET_LINE_RE.exec(current)
        if (!match) break
        items.push(match[1] ?? '')
        index += 1
      }
      content.push({
        type: 'bulletList',
        content: items.map((item) => ({
          type: 'listItem',
          content: [paragraph(item)],
        })),
      })
      continue
    }

    if (ORDERED_LINE_RE.test(line)) {
      const items: string[] = []
      while (index < lines.length) {
        const match = ORDERED_LINE_RE.exec(lines[index] ?? '')
        if (!match) break
        items.push(match[1] ?? '')
        index += 1
      }
      content.push({
        type: 'orderedList',
        content: items.map((item) => ({
          type: 'listItem',
          content: [paragraph(item)],
        })),
      })
      continue
    }

    if (line.includes('|') && isTableSeparatorLine(lines[index + 1] ?? '')) {
      const rows: string[][] = [parseTableRow(line)]
      index += 2
      while (index < lines.length && (lines[index] ?? '').trim() && (lines[index] ?? '').includes('|')) {
        rows.push(parseTableRow(lines[index] ?? ''))
        index += 1
      }
      content.push({
        type: 'table',
        content: rows.map((row, rowIndex) => ({
          type: 'tableRow',
          content: row.map((cell) => ({
            type: rowIndex === 0 ? 'tableHeader' : 'tableCell',
            content: [paragraph(cell, true)],
          })),
        })),
      })
      continue
    }

    const paragraphLines = [line]
    index += 1
    while (
      index < lines.length
      && (lines[index] ?? '').trim()
      && !startsBlock(lines[index] ?? '', lines[index + 1])
    ) {
      paragraphLines.push(lines[index] ?? '')
      index += 1
    }
    content.push(paragraph(paragraphLines.join(' ')))
  }

  return {
    document: { type: 'doc', content },
    warnings: [...new Set(warnings)],
  }
}

/**
 * Convert standard Markdown into an Aurora TipTap document for MCP content
 * write tools. Always produces at least one paragraph node and never throws
 * on unsupported elements.
 */
export function markdownToTipTapDoc(markdown: string): MarkdownParseResult {
  const result = parseMarkdownToTipTap(markdown)
  if (result.document.content.length === 0) {
    return {
      document: { type: 'doc', content: [{ type: 'paragraph', content: [] }] },
      warnings: result.warnings,
    }
  }
  return result
}

// ── TipTap -> Markdown serialization ─────────────────────────────────────────

type SerializeContext = {
  inTableCell: boolean
}

const DEFAULT_SERIALIZE_CONTEXT: SerializeContext = { inTableCell: false }
const TABLE_CELL_SERIALIZE_CONTEXT: SerializeContext = { inTableCell: true }

/**
 * Escape literal Markdown metacharacters in non-code text before mark
 * delimiters are added. Keeps intraword single underscores (`snake_case`)
 * readable while protecting backslashes, emphasis/strike/code/link delimiters,
 * and table cell pipes.
 */
function escapeInlineText(text: string, context: SerializeContext): string {
  if (!text) return ''
  let out = ''
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!
    switch (ch) {
      case '\\':
      case '`':
      case '*':
      case '~':
      case '[':
      case ']':
        out += `\\${ch}`
        break
      case '_':
        out += isWordChar(text[i - 1]) && isWordChar(text[i + 1]) ? '_' : '\\_'
        break
      case '|':
        out += context.inTableCell ? '\\|' : '|'
        break
      default:
        out += ch
        break
    }
  }
  return out
}

function escapeLineBlockPrefix(line: string): string {
  const trimmed = line.trim()
  if (!trimmed) return line
  if (/^#{1,6}(?:\s|$)/.test(trimmed)) {
    return line.replace(/^(\s*)(#)/, '$1\\$2')
  }
  if (trimmed.startsWith('>')) {
    return line.replace(/^(\s*)(>)/, '$1\\$2')
  }
  if (/^(?:-(?:[ \t]*-){2,}|=(?:[ \t]*=){2,})$/.test(trimmed)) {
    return line.replace(/^(\s*)([-=])/, '$1\\$2')
  }
  if (/^[-+](?:\s|$)/.test(trimmed)) {
    return line.replace(/^(\s*)([-+])/, '$1\\$2')
  }
  if (/^\d+[.)](?:\s|$)/.test(trimmed)) {
    return line.replace(/^(\s*\d+)([.)])/, '$1\\$2')
  }
  if (isTableSeparatorLine(line)) {
    return line.replace(/^(\s*)([|:-])/, '$1\\$2')
  }
  return line
}

function escapeParagraphBlockPrefixes(serialized: string): string {
  if (!serialized) return serialized
  return serialized.split('\n').map(escapeLineBlockPrefix).join('\n')
}

function serializeCodeSpan(text: string, inTableCell: boolean): string {
  const body = inTableCell ? escapeTableCodeSpanPipes(text) : text
  let maxRun = 0
  let currentRun = 0
  for (let i = 0; i < body.length; i += 1) {
    if (body[i] === '`') {
      currentRun += 1
      if (currentRun > maxRun) maxRun = currentRun
    } else {
      currentRun = 0
    }
  }
  const fence = '`'.repeat(maxRun + 1)
  const needsPadding = body.length > 0 && (
    body.startsWith('`')
    || body.endsWith('`')
    || (body.startsWith(' ') && body.endsWith(' ') && body.trim().length > 0)
  )
  return needsPadding ? `${fence} ${body} ${fence}` : `${fence}${body}${fence}`
}

function wrapWithMarks(text: string, markTypes: readonly string[], context: SerializeContext): string {
  let wrapped = text
  if (markTypes.includes('code')) wrapped = serializeCodeSpan(wrapped, context.inTableCell)
  if (markTypes.includes('bold')) wrapped = `**${wrapped}**`
  if (markTypes.includes('italic')) wrapped = `*${wrapped}*`
  if (markTypes.includes('strike')) wrapped = `~~${wrapped}~~`
  return wrapped
}

function serializeTextNode(node: TipTapNode, context: SerializeContext): string {
  const markTypes = (node.marks ?? [])
    .filter((mark) => mark.type !== 'link')
    .map((mark) => mark.type)
  const raw = node.text ?? ''
  const prepared = markTypes.includes('code') ? raw : escapeInlineText(raw, context)
  return wrapWithMarks(prepared, markTypes, context)
}

function serializeLinkRun(run: readonly TipTapNode[], href: string, context: SerializeContext): string {
  const nonLinkMarkKeys = run.map((node) =>
    (node.marks ?? [])
      .filter((mark) => mark.type !== 'link')
      .map((mark) => mark.type)
      .sort()
      .join(','),
  )
  const uniform = nonLinkMarkKeys.every((key) => key === nonLinkMarkKeys[0])
  if (uniform && nonLinkMarkKeys[0]) {
    const rawLabel = run.map((node) => node.text ?? '').join('')
    const markTypes = nonLinkMarkKeys[0].split(',')
    const textForMarks = rawLabel || href
    const prepared = markTypes.includes('code')
      ? textForMarks
      : escapeInlineText(textForMarks, context)
    const wrapped = wrapWithMarks(prepared, markTypes, context)
    return href ? `[${wrapped}](${href})` : wrapped
  }
  const label = run.map((node) => serializeTextNode(node, context)).join('')
  const fallbackLabel = label || escapeInlineText(href, context)
  return href ? `[${fallbackLabel}](${href})` : label
}

function serializeInline(nodes: readonly TipTapNode[] | undefined, context: SerializeContext): string {
  if (!nodes?.length) return ''
  const parts: string[] = []
  let i = 0
  while (i < nodes.length) {
    const node = nodes[i]!
    let rendered: string
    if (node.type !== 'text') {
      rendered = serializeNode(node, context)
      i += 1
    } else {
      const link = (node.marks ?? []).find((mark) => mark.type === 'link')
      if (link) {
        const href = typeof link.attrs?.['href'] === 'string' ? link.attrs['href'] : ''
        const run: TipTapNode[] = []
        while (i < nodes.length) {
          const candidate = nodes[i]!
          if (candidate.type !== 'text') break
          const candidateLink = (candidate.marks ?? []).find((mark) => mark.type === 'link')
          const candidateHref = typeof candidateLink?.attrs?.['href'] === 'string' ? candidateLink.attrs['href'] : ''
          if (!candidateLink || candidateHref !== href) break
          run.push(candidate)
          i += 1
        }
        rendered = serializeLinkRun(run, href, context)
      } else {
        rendered = serializeTextNode(node, context)
        i += 1
      }
    }
    if (rendered.startsWith('[') && parts.length > 0) {
      const prev = parts[parts.length - 1]!
      if (prev.endsWith('!') && !isBackslashEscaped(prev, prev.length - 1)) {
        parts[parts.length - 1] = `${prev.slice(0, -1)}\\!`
      }
    }
    parts.push(rendered)
  }
  return parts.join('')
}

function serializeListItemContent(node: TipTapNode, context: SerializeContext): string {
  if (!node.content?.length) return ''
  const first = node.content[0]!
  if (node.content.length === 1 && first.type === 'paragraph') {
    return serializeInline(first.content, context)
  }
  return node.content.map((child) => serializeNode(child, context)).filter(Boolean).join(' ')
}

function plainCodeText(nodes: readonly TipTapNode[] | undefined): string {
  if (!nodes?.length) return ''
  return nodes.map((child) => (child.type === 'text' ? child.text ?? '' : plainCodeText(child.content))).join('')
}

function serializeFallbackNode(node: TipTapNode, context: SerializeContext): string {
  const children = node.content ?? []
  if (children.length > 0) {
    if (children.every((child) => child.type === 'text' || child.type === 'hardBreak')) {
      return serializeInline(children, context)
    }
    return children.map((child) => serializeNode(child, context)).filter(Boolean).join('\n\n')
  }
  const attrs = node.attrs ?? {}
  for (const key of ['latex', 'code', 'source', 'text', 'title', 'label', 'name'] as const) {
    const value = attrs[key]
    if (typeof value === 'string' && value.trim()) return value.trim()
  }
  return ''
}

function escapeTrailingHeadingHashes(text: string): string {
  let end = text.length
  while (end > 0 && /\s/.test(text[end - 1]!)) end -= 1
  let hashStart = end
  while (hashStart > 0 && text[hashStart - 1] === '#') hashStart -= 1
  if (hashStart === end || hashStart === 0 || !/\s/.test(text[hashStart - 1]!)) {
    return text
  }
  return `${text.slice(0, hashStart)}\\${text.slice(hashStart)}`
}

function serializeNode(node: TipTapNode, context: SerializeContext = DEFAULT_SERIALIZE_CONTEXT): string {
  const content = node.content ?? []
  const attrs = node.attrs ?? {}

  switch (node.type) {
    case 'doc':
      return content.map((child) => serializeNode(child, context)).filter(Boolean).join('\n\n')
    case 'paragraph': {
      const inline = serializeInline(content, context)
      return context.inTableCell ? inline : escapeParagraphBlockPrefixes(inline)
    }
    case 'heading': {
      const level = Math.max(1, Math.min(6, Number(attrs['level'] ?? 1)))
      const body = escapeTrailingHeadingHashes(serializeInline(content, context))
      return body ? `${'#'.repeat(level)} ${body}` : '#'.repeat(level)
    }
    case 'bulletList':
      return content.map((item) => `- ${serializeListItemContent(item, context)}`.trimEnd()).join('\n')
    case 'orderedList':
      return content.map((item, index) => `${index + 1}. ${serializeListItemContent(item, context)}`.trimEnd()).join('\n')
    case 'taskList':
      return content.map((item) => {
        const checked = Boolean(item.attrs?.['checked'])
        return `- [${checked ? 'x' : ' '}] ${serializeListItemContent(item, context)}`.trimEnd()
      }).join('\n')
    case 'listItem':
    case 'taskItem': {
      if (typeof attrs['checked'] === 'boolean') {
        return `- [${attrs['checked'] ? 'x' : ' '}] ${serializeListItemContent(node, context)}`.trimEnd()
      }
      return serializeListItemContent(node, context)
    }
    case 'blockquote': {
      const renderedLines: string[] = []
      for (const child of content) {
        const rendered = serializeNode(child, context)
        for (const line of rendered.split('\n')) {
          renderedLines.push(line ? `> ${line}` : '>')
        }
      }
      return renderedLines.join('\n')
    }
    case 'codeBlock': {
      const language = typeof attrs['language'] === 'string' && attrs['language'].trim()
        ? attrs['language'].trim()
        : ''
      const body = plainCodeText(content)
      let fence = '```'
      while (body.includes(fence)) fence += '`'
      return body ? `${fence}${language}\n${body}\n${fence}` : `${fence}${language}\n${fence}`
    }
    case 'horizontalRule':
      return '---'
    case 'table': {
      const rows = content.filter((row) => row.type === 'tableRow')
      const colCount = rows.reduce((max, row) => Math.max(max, row.content?.length ?? 0), 0)
      if (colCount === 0) return ''
      const lines = rows.map((row) => {
        const cells = Array.from({ length: colCount }, (_, index) => {
          const cell = row.content?.[index]
          return cell ? serializeListItemContent(cell, TABLE_CELL_SERIALIZE_CONTEXT) : ''
        })
        return `| ${cells.join(' | ')} |`
      })
      lines.splice(1, 0, `| ${Array(colCount).fill('---').join(' | ')} |`)
      return lines.join('\n')
    }
    case 'image': {
      const src = typeof attrs['src'] === 'string' ? attrs['src'].trim() : ''
      const alt = typeof attrs['alt'] === 'string' ? attrs['alt'] : ''
      const escapedAlt = escapeInlineText(alt, context)
      return src ? `![${escapedAlt}](${src})` : escapedAlt
    }
    case 'attachment':
    case 'fileBlock': {
      const href = typeof attrs['href'] === 'string' && attrs['href'].trim()
        ? attrs['href'].trim()
        : typeof attrs['url'] === 'string' && attrs['url'].trim()
          ? attrs['url'].trim()
          : ''
      const label = typeof attrs['label'] === 'string' && attrs['label'].trim()
        ? attrs['label'].trim()
        : typeof attrs['name'] === 'string' && attrs['name'].trim()
          ? attrs['name'].trim()
          : 'Attachment'
      const escapedLabel = escapeInlineText(label, context)
      return href ? `[${escapedLabel}](${href})` : escapedLabel
    }
    case 'hardBreak':
      return context.inTableCell ? ' ' : '\n'
    default:
      return serializeFallbackNode(node, context)
  }
}

/**
 * Convert an Aurora TipTap document to Markdown. Unsupported or unknown Aurora
 * block types fall back gracefully to readable text without throwing.
 */
export function tipTapDocToMarkdown(doc: unknown): string {
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return ''
  const record = doc as Record<string, unknown>
  if (record['type'] !== 'doc' && !Array.isArray(record['content'])) return ''
  const content = Array.isArray(record['content']) ? record['content'] as TipTapNode[] : []
  return serializeNode({ type: 'doc', content })
}
