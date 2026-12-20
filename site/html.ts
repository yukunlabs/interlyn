const ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' };

export const esc = (text: string) => text.replace(/[&<>"]/g, (char) => ESCAPES[char]!);

export const each = <T>(items: readonly T[], render: (item: T, index: number) => string) =>
  items.map(render).join('');
