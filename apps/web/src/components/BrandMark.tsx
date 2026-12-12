import { useEffect, useState } from 'react';

/**
 * The Simployees mark. The artwork is a private file (`public/brand/simployees-mono.svg`, kept out of the public
 * repository); it is drawn in `color` through a CSS mask. Without the file a plain "S" stands in.
 */
const SRC = '/brand/simployees-mono.svg';
let available: boolean | undefined;

export function BrandMark({ className, color = 'currentColor' }: { className?: string; color?: string }) {
  const [ok, setOk] = useState(available);
  useEffect(() => {
    if (available !== undefined) return;
    const img = new Image();
    img.onload = () => { available = true; setOk(true); };
    img.onerror = () => { available = false; setOk(false); };
    img.src = SRC;
  }, []);
  if (ok) {
    const mask = `url(${SRC}) center / contain no-repeat`;
    return <span data-brand-mark="logo" aria-hidden className={`inline-block ${className ?? ''}`} style={{ backgroundColor: color, WebkitMask: mask, mask }} />;
  }
  return (
    <span data-brand-mark="letter" aria-hidden className={`inline-grid place-items-center font-semibold leading-none ${className ?? ''}`} style={{ color }}>
      S
    </span>
  );
}
