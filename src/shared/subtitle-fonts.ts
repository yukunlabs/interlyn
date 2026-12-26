/**
 * Fonts for subtitles: each pairs one for the original with one for Chinese that suits it. Only
 * fonts that come with the system, the Mac's first; none is loaded from anywhere.
 */

export const SUBTITLE_FONT_NAMES = ['standard', 'modern', 'rounded', 'book'] as const;
export type SubtitleFont = (typeof SUBTITLE_FONT_NAMES)[number];

export const SUBTITLE_FONTS: Record<
  SubtitleFont,
  { label: string; family: string; weight: number; translationWeight: number }
> = {
  standard: {
    label: 'Standard',
    family:
      "'YouTube Noto', Roboto, -apple-system, 'Segoe UI', 'PingFang SC', 'Microsoft YaHei', sans-serif",
    weight: 500,
    translationWeight: 400,
  },
  modern: {
    label: 'Modern',
    family: "'Avenir Next', 'Segoe UI', 'PingFang SC', 'Microsoft YaHei', sans-serif",
    weight: 600,
    translationWeight: 400,
  },
  rounded: {
    label: 'Rounded',
    family: "'Yuanti SC', 'Arial Rounded MT Bold', YouYuan, 'PingFang SC', sans-serif",
    weight: 500,
    translationWeight: 400,
  },
  book: {
    label: 'Book',
    family: "Charter, 'Iowan Old Style', Cambria, Georgia, 'Songti SC', SimSun, serif",
    weight: 500,
    // The thin strokes of Song type get lost on a moving picture.
    translationWeight: 600,
  },
};
