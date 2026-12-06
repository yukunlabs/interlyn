import { sourceKey } from '../core/segment-id';
import type { ExtractedSegment } from './extractor';
import type { ParagraphReference } from './page-view';

/** IDs on component/frame hosts scope otherwise identical anchors in different DOM trees. */
function htmlReference(segment: ExtractedSegment, content: string): string {
  const { anchor } = segment;
  const hints = [anchor.kind === 'element' && anchor.element.id ? 'id' : segment.key];
  let node: Element | ShadowRoot | null =
    anchor.kind === 'element' ? anchor.element : anchor.parent;
  while (node) {
    if (node.nodeType === Node.ELEMENT_NODE) {
      const id = (node as Element).closest('[id]')?.id;
      if (id) hints.push(id);
    }
    const root = node.getRootNode() as Document | ShadowRoot;
    node = 'host' in root ? root.host : (root.defaultView?.frameElement ?? null);
  }
  return hints.length === 1 ? content : `html-${sourceKey(JSON.stringify(hints))}`;
}

/** Index reading locations separately from wire IDs. A peer can try the unique source text if
 * a page generated different DOM IDs in the two tabs. Ambiguous candidates stay local. */
export class ParagraphReferences {
  private readonly localPrefix = `local-${crypto.getRandomValues(new Uint32Array(2)).join('-')}/`;
  private readonly keys = new Map<string, string[]>();
  private readonly matches = new Map<string, Set<string>>();

  add(segment: ExtractedSegment, explicit?: string) {
    const content = `text-${segment.key}`;
    const primary = explicit ?? htmlReference(segment, content);
    const keys = explicit === undefined && primary !== content ? [primary, content] : [primary];
    this.keys.set(segment.id, keys);
    for (const key of keys) {
      const matches = this.matches.get(key);
      if (matches) matches.add(segment.id);
      else this.matches.set(key, new Set([segment.id]));
    }
  }

  remove(wireId: string) {
    for (const key of this.keys.get(wireId) ?? []) {
      const matches = this.matches.get(key)!;
      matches.delete(wireId);
      if (!matches.size) this.matches.delete(key);
    }
    this.keys.delete(wireId);
  }

  shared(wireId: string): ParagraphReference | undefined {
    const [id, fallbackId] = this.keys.get(wireId) ?? [];
    if (!id || this.matches.get(id)?.size !== 1) return;
    return fallbackId && this.matches.get(fallbackId)?.size === 1 ? { id, fallbackId } : { id };
  }

  local(wireId: string): ParagraphReference {
    return this.shared(wireId) ?? { id: this.localPrefix + wireId };
  }

  resolve(reference: string): string | undefined {
    if (reference.startsWith(this.localPrefix)) return reference.slice(this.localPrefix.length);
    const matches = this.matches.get(reference);
    return matches?.size === 1 ? matches.values().next().value : undefined;
  }
}
