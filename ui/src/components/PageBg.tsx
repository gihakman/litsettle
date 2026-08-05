/**
 * PageBg — static full-bleed page background (image + dim gradient).
 * Portal-mounted to document.body with z-index:-1 so it sits behind all
 * content and escapes the <main class="page-in"> transform trap
 * (same pattern as PixtuoidOffice).
 */
import { createPortal } from 'react-dom';

export function PageBg({
  src,
  dim = 'linear-gradient(180deg, rgba(10,12,16,0.68) 0%, rgba(10,12,16,0.30) 42%, rgba(10,12,16,0.90) 100%)',
}: {
  src: string;
  dim?: string;
}) {
  return createPortal(
    <>
      <div
        aria-hidden="true"
        style={{
          position: 'fixed', inset: 0, zIndex: -1, pointerEvents: 'none',
          backgroundImage: `url(${src})`, backgroundSize: 'cover', backgroundPosition: 'center',
        }}
      />
      <div
        aria-hidden="true"
        style={{ position: 'fixed', inset: 0, zIndex: -1, pointerEvents: 'none', background: dim }}
      />
    </>,
    document.body,
  );
}
