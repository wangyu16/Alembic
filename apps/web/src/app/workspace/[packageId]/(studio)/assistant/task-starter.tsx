"use client";

import { useState } from "react";
import { SubmitButton } from "../../../submit-button";
import { startTaskAction } from "./actions";
import { WHOLE_COURSE_REMINDER } from "./reminder";

/**
 * One ready-made task's Start (owner 2026-12-01). A task that may run on one chapter or on the whole course lets the
 * person pick (a chapter picker; from a chapter's page that chapter is picked already). Starting one on the whole
 * course, when it could have run on one chapter, first says how long it can take, with Start and Cancel.
 */
export type StarterTask = { id: string; title: string; summary: string; scopes: Array<"chapter" | "course"> };
export type StarterChapter = { slug: string; title: string };


export function TaskStarter({ packageId, from, task, chapters, here, unit, short, panel = false }: {
  packageId: string; from: string | null;
  /** In the studio's side panel: the action refreshes the screen instead of redirecting. */
  panel?: boolean; task: StarterTask; chapters: readonly StarterChapter[]; here: string | null;
  /** The course type's word for a chapter ("chapter"), lower case. */
  unit: string; short: boolean;
}) {
  const canChapter = task.scopes.includes("chapter") && chapters.length > 0;
  const canCourse = task.scopes.includes("course");
  const hereKnown = here && chapters.some((c) => c.slug === here) ? here : null;
  const [scope, setScope] = useState<"chapter" | "course">(canChapter && (hereKnown || !canCourse) ? "chapter" : "course");
  const [chapter, setChapter] = useState<string>(hereKnown ?? chapters[0]?.slug ?? "");
  const [confirming, setConfirming] = useState(false);
  // Only a chapter scope and no chapter to pick: nothing can start.
  const none = task.scopes.includes("chapter") && !canCourse && chapters.length === 0;
  const remind = !none && scope === "course" && task.scopes.includes("chapter");
  const choose = canChapter && canCourse;
  const name = `task-${task.id}`;
  return (
    <form action={startTaskAction} className="grid gap-2" data-testid={`assistant-task-${task.id}`}>
      <input type="hidden" name="packageId" value={packageId} />
      <input type="hidden" name="task" value={task.id} />
      <input type="hidden" name="scope" value={scope} />
      {scope === "chapter" ? <input type="hidden" name="chapter" value={chapter} /> : null}
      {from ? <input type="hidden" name="from" value={from} /> : null}
      {panel ? <input type="hidden" name="panel" value="1" /> : null}
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <p className="font-medium">{task.title}</p>
          <p className="text-muted">{task.summary}</p>
        </div>
        {confirming ? null : remind ? (
          <button type="button" className="btn btn-ghost btn-sm" disabled={short} onClick={() => setConfirming(true)}>Start</button>
        ) : (
          <SubmitButton className="btn btn-ghost btn-sm" pending="Starting…" disabled={short || none || (scope === "chapter" && !chapter)}>Start</SubmitButton>
        )}
      </div>
      {choose || (canChapter && !canCourse) ? (
        <fieldset className="flex flex-wrap items-center gap-x-4 gap-y-2" disabled={confirming}>
          <legend className="sr-only">Run it on</legend>
          {choose ? (
            <label className="flex items-center gap-1.5">
              <input type="radio" name={`${name}-scope`} checked={scope === "course"} onChange={() => setScope("course")} />
              The whole course
            </label>
          ) : null}
          <label className="flex items-center gap-1.5">
            {choose ? <input type="radio" name={`${name}-scope`} checked={scope === "chapter"} onChange={() => setScope("chapter")} /> : null}
            <span>One {unit}:</span>
            <select className="input py-1 text-sm" aria-label={`Which ${unit}`} value={chapter}
              onChange={(e) => { setChapter(e.target.value); setScope("chapter"); }}>
              {chapters.map((c) => <option key={c.slug} value={c.slug}>{c.title}</option>)}
            </select>
          </label>
        </fieldset>
      ) : null}
      {none ? <p className="text-xs text-muted">This task runs on one {unit}, and the course has none yet.</p> : null}
      {confirming ? (
        <div className="notice text-sm" role="alertdialog" aria-label="Before it starts" data-testid="assistant-whole-course-reminder">
          <p>{WHOLE_COURSE_REMINDER}</p>
          <div className="mt-2 flex gap-2">
            <SubmitButton className="btn btn-primary btn-sm" pending="Starting…" disabled={short}>Start</SubmitButton>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setConfirming(false)}>Cancel</button>
          </div>
        </div>
      ) : null}
    </form>
  );
}
