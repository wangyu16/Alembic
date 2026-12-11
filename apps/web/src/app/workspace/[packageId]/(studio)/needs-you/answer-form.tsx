"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

/** The words box a chosen answer needs, empty (G9 critic 4): its question, or null when every chosen answer has its words. */
function missingWords(form: HTMLFormElement): HTMLTextAreaElement | null {
  for (const box of form.querySelectorAll<HTMLTextAreaElement>("textarea[data-words-required]")) {
    const set = box.closest("fieldset");
    if (!set || box.value.trim()) continue;
    const chosen = [...set.querySelectorAll<HTMLInputElement>("input[name^='q:']")].some((i) => (i.type === "radio" ? i.checked : i.value.trim() !== ""));
    if (chosen) return box;
  }
  return null;
}

/**
 * A Needs-you answer form whose page catches up as soon as the answer is saved (G9 blind run): the answered item
 * leaves the list and the count in the bar drops at once, without a reload. The answer itself is the server
 * action's (checked there); this only refreshes what is shown, beside the panel too. A chosen answer whose question
 * asks for the person's own words is stopped here with the box pointed out (G9 critic 4: it was dropped silently);
 * what the action says back (the same rule, checked there too) shows under the form.
 */
export function AnswerForm({ action, className, children, testId }: { action: (form: FormData) => Promise<string | undefined | void>; className?: string; children: React.ReactNode; testId?: string }) {
  const router = useRouter();
  const [, startRefresh] = useTransition();
  const [said, setSaid] = useState<string | null>(null);
  return (
    <form
      className={className}
      data-testid={testId}
      onSubmit={(e) => {
        // "Accept all suggested" brings its own words; only a person's own choices are checked.
        if ((e.nativeEvent as SubmitEvent).submitter?.getAttribute("name") === "acceptAll") return;
        const box = missingWords(e.currentTarget);
        if (!box) return;
        e.preventDefault();
        box.setCustomValidity("Add a few words of your own to send this answer.");
        box.reportValidity();
        box.addEventListener("input", () => box.setCustomValidity(""), { once: true });
      }}
      action={async (form) => {
        const r = await action(form);
        setSaid(typeof r === "string" && r ? r : null);
        startRefresh(() => router.refresh());
      }}
    >
      {children}
      {said ? <p className="notice mt-2 basis-full text-sm" role="status" data-testid="answer-said">{said}</p> : null}
    </form>
  );
}
