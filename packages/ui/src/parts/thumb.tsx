import { useEffect, useLayoutEffect, useRef } from 'react';

/** The ground that slides under the selected tab beside it. `on` changes whenever another one is selected. */
export function Thumb({ on }: { on: string }) {
  const thumb = useRef<HTMLElement>(null);
  const place = () => {
    const chosen = thumb.current?.parentElement?.querySelector<HTMLElement>(':scope > [aria-selected=true]');
    if (!thumb.current || !chosen) return;
    // offsetLeft counts from the left in every reading direction, so this is not mirrored.
    thumb.current.style.transform = `translate(${chosen.offsetLeft}px,${chosen.offsetTop}px)`;
    thumb.current.style.width = `${chosen.offsetWidth}px`;
    thumb.current.style.height = `${chosen.offsetHeight}px`;
  };
  useLayoutEffect(place, [on]);
  useEffect(() => {
    const list = thumb.current?.parentElement;
    if (!list) return;
    // Text that grows moves the tabs without another being selected.
    const watcher = new ResizeObserver(place);
    watcher.observe(list);
    list.querySelectorAll('button').forEach((tab) => watcher.observe(tab));
    // The first placing is not a movement.
    const frame = requestAnimationFrame(() => thumb.current?.classList.add('moves'));
    return () => {
      watcher.disconnect();
      cancelAnimationFrame(frame);
    };
  }, []);
  return <i className="thumb" ref={thumb} aria-hidden="true" />;
}
