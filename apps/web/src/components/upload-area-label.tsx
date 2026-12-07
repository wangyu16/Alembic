/**
 * The persistent label of an upload area (course-map-v3 §1 V7): outside Private every place a teacher adds files or
 * pages says **Public**, with one line on what that means; Private's say they are never published. Not a one-time
 * notice: shown every time, on the area itself. No state, no hooks: usable from server and client components.
 */
import { Lock } from "lucide-react";

/** The owner-agreed line under "Public" (V7). */
export const PUBLIC_UPLOAD_LINE = "Anyone can download this from your course’s public GitHub repository once it is published.";
export const PRIVATE_UPLOAD_LINE = "Private: never published.";

export function UploadAreaLabel({ variant, children, className = "", testId }: {
  variant: "public" | "private";
  /** One more sentence for this place (optional), after the line. */
  children?: React.ReactNode;
  className?: string;
  testId?: string;
}) {
  if (variant === "private") {
    return (
      <p className={`flex flex-wrap items-baseline gap-1.5 text-xs text-muted ${className}`} data-upload-label="private" data-testid={testId ?? "upload-label-private"}>
        <Lock aria-hidden className="size-3 shrink-0 self-center text-accent" />
        <span className="min-w-0 flex-1"><strong className="font-semibold text-ink">Private:</strong> never published.{children ? <> {children}</> : null}</span>
      </p>
    );
  }
  return (
    <p className={`flex flex-wrap items-baseline gap-2 text-sm text-muted ${className}`} data-upload-label="public" data-testid={testId ?? "upload-label-public"}>
      <span className="rounded border border-edge px-1.5 text-[11px] font-semibold uppercase tracking-wide text-ink">Public</span>
      <span className="min-w-0 flex-1">{PUBLIC_UPLOAD_LINE}{children ? <> {children}</> : null}</span>
    </p>
  );
}
