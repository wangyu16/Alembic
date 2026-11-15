"use client";

import { useEffect, useRef, useState } from "react";

type Look = "dark" | "light";

/**
 * A live result on the Writing formats page: the example's own page in a
 * sandboxed frame (its scripts run, but it cannot reach this page). The frame
 * grows to the height its page reports, and follows the light/dark switch.
 */
export function ResultFrame({ id, title, look, estimate }: { id: string; title: string; look: Look; estimate: number }) {
  const ref = useRef<HTMLIFrameElement>(null);
  const [current, setCurrent] = useState<Look>(look);
  const [height, setHeight] = useState(estimate);

  useEffect(() => {
    const root = document.documentElement;
    const sync = () => setCurrent(root.dataset.theme === "light" ? "light" : "dark");
    sync();
    const watch = new MutationObserver(sync);
    watch.observe(root, { attributes: true, attributeFilter: ["data-theme"] });
    return () => watch.disconnect();
  }, []);

  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      if (!ref.current || e.source !== ref.current.contentWindow) return;
      const h = (e.data as { guideResultHeight?: unknown } | null)?.guideResultHeight;
      if (typeof h === "number" && h > 0 && h < 4000) setHeight(h);
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);

  return (
    <iframe
      ref={ref}
      title={title}
      src={`/guide/formats/result/${current}/${id}`}
      sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox"
      loading="lazy"
      style={{ height }}
      className="block w-full border-0 bg-transparent"
    />
  );
}
