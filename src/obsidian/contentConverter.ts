import { extractWikiLinks, safeVaultReference } from './links.js'
import type { ResolvedVaultLink } from './analyzer.js'
import { parseMarkdownToTipTap, type TipTapMark, type TipTapNode } from '../markdown.js'

export type AttachmentDestination = { attachmentId: string; url: string }
export type MarkdownConversionContext = {
  sourcePath: string
  objectIdsByPath: Map<string, string>
  resolvedLinks: ResolvedVaultLink[]
  attachmentsByPath: Map<string, AttachmentDestination>
  unsupportedPolicy?: 'preserve' | 'skip'
}
export type MarkdownConversionResult = {
  document: Record<string, unknown>
  warnings: string[]
  referencedAttachmentIds: string[]
}

function textNode(text: string, marks?: TipTapMark[]): TipTapNode {
  return { type: 'text', text, ...(marks?.length ? { marks } : {}) }
}

export function convertObsidianMarkdown(markdown: string, context: MarkdownConversionContext): MarkdownConversionResult {
  const attachmentIds = new Set<string>()
  const parsed = parseMarkdownToTipTap(markdown, {
    onFence(language, _code, warnings) {
      if (context.unsupportedPolicy === 'skip' && /^(?:dataview|dataviewjs|javascript|js)$/i.test(language)) {
        warnings.push(`Dynamic ${language || 'plugin'} block was skipped.`)
        return 'skip'
      }
      return null
    },
    onWikiLink(raw, warnings) {
      const wiki = extractWikiLinks(raw)[0]
      if (!wiki) return [textNode(raw)]
      if (wiki.embed) {
        const assetPath = context.attachmentsByPath.has(wiki.target)
          ? wiki.target
          : safeVaultReference(context.sourcePath, wiki.target)
        const attachment = assetPath ? context.attachmentsByPath.get(assetPath) : undefined
        if (attachment) {
          attachmentIds.add(attachment.attachmentId)
          return [{ type: 'attachment', attrs: { id: attachment.attachmentId, href: attachment.url, label: wiki.alias ?? wiki.target } }]
        }
        const resolved = context.resolvedLinks.find((link) => link.sourcePath === context.sourcePath && link.target === wiki.target && link.anchor === wiki.anchor)
        const objectId = resolved?.resolvedPath ? context.objectIdsByPath.get(resolved.resolvedPath) : undefined
        if (objectId) {
          warnings.push(`Embedded note ${wiki.target} became an object link.`)
          return [textNode(wiki.alias ?? wiki.target, [{ type: 'link', attrs: { href: `/object/${objectId}` } }])]
        }
        warnings.push(`Unresolved attachment embed ${wiki.target} was ${context.unsupportedPolicy === 'skip' ? 'skipped' : 'preserved as readable text'}.`)
        return context.unsupportedPolicy === 'skip' ? [] : [textNode(raw)]
      }
      const resolved = context.resolvedLinks.find((link) => link.sourcePath === context.sourcePath && link.target === wiki.target && link.anchor === wiki.anchor)
      const objectId = resolved?.resolvedPath ? context.objectIdsByPath.get(resolved.resolvedPath) : undefined
      const label = wiki.alias ?? wiki.target
      if (objectId) {
        if (wiki.anchor) warnings.push(`Anchor ${wiki.anchor} on ${wiki.target} was reduced to an object-level link.`)
        return [textNode(label, [{ type: 'link', attrs: { href: `/object/${objectId}` } }])]
      }
      warnings.push(`${resolved?.status === 'ambiguous' ? 'Ambiguous' : 'Broken'} wiki link ${wiki.target} was ${context.unsupportedPolicy === 'skip' ? 'skipped' : 'preserved as readable text'}.`)
      return context.unsupportedPolicy === 'skip' ? [] : [textNode(label)]
    },
    onImage(raw, alt, target, warnings) {
      const assetPath = context.attachmentsByPath.has(target) ? target : safeVaultReference(context.sourcePath, target)
      const attachment = assetPath ? context.attachmentsByPath.get(assetPath) : undefined
      if (attachment) {
        attachmentIds.add(attachment.attachmentId)
        return [{ type: 'attachment', attrs: { id: attachment.attachmentId, href: attachment.url, label: alt || target } }]
      }
      warnings.push(`Unresolved attachment ${target} was ${context.unsupportedPolicy === 'skip' ? 'skipped' : 'preserved as readable text'}.`)
      return context.unsupportedPolicy === 'skip' ? [] : [textNode(raw)]
    },
    onLink(_raw, label, target, marks, warnings) {
      const localPath = safeVaultReference(context.sourcePath, target)
      const objectId = context.objectIdsByPath.get(target) ?? (localPath ? context.objectIdsByPath.get(localPath) : undefined)
      const attachment = context.attachmentsByPath.get(target) ?? (localPath ? context.attachmentsByPath.get(localPath) : undefined)
      if (objectId) return [textNode(label, [...marks, { type: 'link', attrs: { href: `/object/${objectId}` } }])]
      if (attachment) {
        attachmentIds.add(attachment.attachmentId)
        return [textNode(label, [...marks, { type: 'link', attrs: { href: attachment.url } }])]
      }
      if (/^(?:https?:|mailto:|tel:|#|\/)/i.test(target)) return [textNode(label, [...marks, { type: 'link', attrs: { href: target } }])]
      warnings.push(`Unresolved local Markdown link ${target} was ${context.unsupportedPolicy === 'skip' ? 'skipped' : 'preserved as readable text'}.`)
      return context.unsupportedPolicy === 'skip' ? [] : [textNode(label, marks.length ? [...marks] : undefined)]
    },
  })
  return {
    document: parsed.document,
    warnings: parsed.warnings,
    referencedAttachmentIds: [...attachmentIds],
  }
}
