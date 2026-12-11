"use client";

import { useState } from "react";
import type { DetailField } from "@alembic/package-ops";
import { SubmitButton } from "../../../submit-button";

/**
 * The course's details (owner 2026-11-26): one field per detail the course's type declares, pre-filled, each with its
 * limit. A thin client: the check is the server's (`checkCourseDetails`), the save the `setCourseDetails` operation's.
 * `was:<id>` carries what the field was filled with, so only what the person changed is saved.
 */
export function CourseDetailsForm({ fields, save, hint }: { fields: readonly DetailField[]; save: (form: FormData) => Promise<void>; hint: string }) {
  return (
    <form action={save} className="mt-2 space-y-3" data-testid="course-details-form">
      {fields.map((f) => <Field key={f.id} f={f} />)}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <SubmitButton className="btn btn-ghost btn-sm" pending="Saving…">Save details</SubmitButton>
        <span className="text-xs text-muted" data-testid="details-hint">{hint}</span>
      </div>
    </form>
  );
}

function Field({ f }: { f: DetailField }) {
  const [text, setText] = useState(f.value);
  const id = `detail-${f.id}`;
  const over = text.length > f.max;
  const count = <span className={`text-xs ${over ? "text-danger" : "text-muted"}`} id={`${id}-count`}>{text.length.toLocaleString("en-US")} / {f.max.toLocaleString("en-US")} characters</span>;
  return (
    <div>
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <label className="font-medium" htmlFor={id}>{f.label}</label>
        {count}
      </div>
      <input type="hidden" name={`was:${f.id}`} value={f.value} />
      {f.type === "text" ? (
        <textarea id={id} name={`detail:${f.id}`} rows={5} value={text} onChange={(e) => setText(e.target.value)} aria-describedby={`${id}-count`} className="input mt-1 w-full" />
      ) : (
        <input id={id} name={`detail:${f.id}`} type={f.type === "url" ? "url" : "text"} value={text} onChange={(e) => setText(e.target.value)} aria-describedby={`${id}-count`}
          className="input mt-1 w-full" {...(f.type === "url" ? { placeholder: "https://", pattern: "https://.*" } : {})} />
      )}
    </div>
  );
}
