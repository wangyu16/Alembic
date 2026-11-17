"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";

/**
 * A Needs-you answer form whose page catches up as soon as the answer is saved (G9 blind run): the answered item
 * leaves the list and the count in the bar drops at once, without a reload. The answer itself is the server
 * action's (checked there); this only refreshes what is shown, beside the panel too.
 */
export function AnswerForm({ action, className, children, testId }: { action: (form: FormData) => Promise<void>; className?: string; children: React.ReactNode; testId?: string }) {
  const router = useRouter();
  const [, startRefresh] = useTransition();
  return (
    <form
      className={className}
      data-testid={testId}
      action={async (form) => {
        await action(form);
        startRefresh(() => router.refresh());
      }}
    >
      {children}
    </form>
  );
}
