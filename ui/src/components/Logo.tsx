/**
 * LitSettle mark — the settlement rail compressed to an icon:
 * instrument panel, corner ticks, rail, two stations, one packet.
 * Pass `gif` to swap the SVG mark for a page-themed animated gif
 * (downloaded locally into /public/gifs — no hotlinking).
 */
export default function Logo({ size = 30, gif }: { size?: number; gif?: string }) {
  if (gif) {
    return (
      <img
        src={gif}
        width={size}
        height={size}
        alt=""
        aria-hidden="true"
        style={{ display: 'block', objectFit: 'contain', borderRadius: 2 }}
      />
    );
  }
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" fill="none" aria-hidden="true">
      <rect x="3.5" y="3.5" width="57" height="57" fill="#0a0c10" stroke="#1A616E" strokeWidth="1.5" />
      <path d="M3 16 V3 H16" stroke="#64BFD3" strokeWidth="3" />
      <path d="M61 48 V61 H48" stroke="#64BFD3" strokeWidth="3" />
      <line x1="13" y1="32" x2="51" y2="32" stroke="#2b3644" strokeWidth="2" />
      <circle cx="13" cy="32" r="3" fill="#64BFD3" />
      <circle cx="51" cy="32" r="3" fill="#64BFD3" />
      <rect x="25.5" y="25.5" width="13" height="13" transform="rotate(45 32 32)" fill="#64BFD3" />
    </svg>
  );
}
