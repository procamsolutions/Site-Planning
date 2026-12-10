/**
 * Auvren mark: an abstract A built from two overlapping view planes that share one apex,
 * crossed by a horizon line, like two camera frustums meeting at a single point.
 */
export function LogoMark({ size = 28, className }: { size?: number; className?: string }) {
  return (
    <svg className={className} width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
      <path d="M16 4.5 L27 27 H20.8 L16 16.6 Z" fill="#FF6A2B" />
      <path d="M16 4.5 L5 27 H11.2 L16 16.6 Z" fill="#FFB547" fillOpacity="0.92" />
      <path d="M16 4.5 L16 16.6" stroke="#11100E" strokeWidth="0.9" />
      <path d="M8.6 21.1 H23.4" stroke="#F9F8F7" strokeWidth="2.2" strokeLinecap="round" />
    </svg>
  );
}

export function Logo({ className }: { className?: string }) {
  return (
    <span className={`logo ${className ?? ''}`}>
      <LogoMark />
      <span className="logo__word">AUVREN</span>
    </span>
  );
}
