import { useLayoutEffect, useState } from "react";
import type { ReactNode } from "react";

/* Shrink-to-fit for stage content (AGENTS §8): when the content is taller than
   the box it is laid out wider and scaled down, only as much as needed. Below
   `min` the box gets `is-scroll` and scrolls as the last resort — nothing is
   ever clipped. Nodes are held in state (callback refs) because stages mount
   late; `fitKey` must change whenever the content's natural size can change
   (head count, phase, density). */
export const FitBox = ({
  fitKey,
  min = 0.45,
  className,
  main = false,
  children,
}: {
  fitKey: string | number;
  min?: number;
  className?: string;
  /** this box is the game's main play element (`data-gf-main`, README §5) */
  main?: boolean;
  children: ReactNode;
}) => {
  const [outer, setOuter] = useState<HTMLDivElement | null>(null);
  const [inner, setInner] = useState<HTMLDivElement | null>(null);

  useLayoutEffect(() => {
    if (!outer || !inner) return;
    let raf = 0;
    const fit = () => {
      inner.style.width = "100%";
      inner.style.transform = "none";
      // `--gf-fit` = the scale in force. Touch targets inside divide by it
      // (`calc(var(--size-touch) / var(--gf-fit, 1))`) so they stay 44px on
      // screen however far the stage shrinks; it is set at every probe so the
      // measured height already includes that compensation.
      outer.style.setProperty("--gf-fit", "1");
      const box = getComputedStyle(outer);
      const avail = outer.clientHeight - parseFloat(box.paddingTop) - parseFloat(box.paddingBottom);
      let scale = 1;
      if (avail > 0 && inner.scrollHeight > avail + 0.5) {
        let lo = min;
        let hi = 1;
        for (let i = 0; i < 8; i += 1) {
          const mid = (lo + hi) / 2;
          inner.style.width = `${100 / mid}%`;
          outer.style.setProperty("--gf-fit", String(mid));
          if (inner.scrollHeight * mid <= avail) lo = mid;
          else hi = mid;
        }
        scale = lo;
        outer.style.setProperty("--gf-fit", String(scale));
        inner.style.width = `${100 / scale}%`;
        inner.style.transform = `scale(${scale})`;
      }
      outer.classList.toggle("is-scroll", inner.scrollHeight * scale > avail + 1);
      outer.dataset.fit = scale.toFixed(3);
    };
    fit();
    // only the BOX is observed: the content's size is changed by fit() itself
    const ro = new ResizeObserver(() => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(fit);
    });
    ro.observe(outer);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
    };
  }, [outer, inner, fitKey, min]);

  return (
    <div ref={setOuter} className={`gf-fit${className ? ` ${className}` : ""}`} data-gf-main={main ? "" : undefined}>
      <div ref={setInner} className="gf-fit__inner">
        {children}
      </div>
    </div>
  );
};
