/** The app icon as inline SVG for the extension pages (same artwork as assets/brand/icon-32.svg). */
export function Logo({ size = 32 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true" className="logo">
      <rect x="2" y="2" width="28" height="28" rx="10" fill="#0a6cff" />
      <rect x="9" y="11" width="14" height="4" rx="2" fill="#fff" />
      <rect x="9" y="17" width="10" height="4" rx="2" fill="#fff" fillOpacity="0.85" />
    </svg>
  );
}
