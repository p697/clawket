import { useEffect, useRef, type ReactNode } from 'react';
import { mountBreezeMotion } from './breeze-motion';
import cat from '../../mobile/src/brand/companion.json';

export function CatMark() {
  return (
    <svg viewBox={`0 0 ${cat.width} ${cat.height}`} aria-hidden="true" fill="currentColor">
      {cat.parts.map(({ role, d, transform }) => (
        <path key={role} d={d} transform={transform} />
      ))}
      {cat.eyes.map((eye) => (
        <rect key={eye.x} {...eye} fill="var(--eyes, var(--canvasGrouped))" />
      ))}
    </svg>
  );
}

export function Brand() {
  return (
    <span className="brand">
      <CatMark />
      Clawket
    </span>
  );
}

export function Breeze() {
  const ref = useRef<HTMLPictureElement>(null);
  useEffect(() => {
    const host = ref.current;
    const image = host?.querySelector('img');
    return host && image ? mountBreezeMotion(host, image) : undefined;
  }, []);
  return (
    <picture className="breeze" ref={ref}>
      <source media="(prefers-color-scheme: dark)" srcSet="/breeze-dusk.jpg" />
      <img src="/breeze.jpg" alt="" width={1200} height={800} decoding="async" />
    </picture>
  );
}

export function WelcomePanel({
  title,
  children,
  extra,
}: {
  title: string;
  children: ReactNode;
  extra?: ReactNode;
}) {
  return (
    <div className="welcomePanel">
      <div className="windowSeat">
        <Brand />
        <Breeze />
        {extra}
      </div>
      <div className="firstAction">
        <h1>{title}</h1>
        {children}
      </div>
    </div>
  );
}
