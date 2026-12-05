"use client";

import { useActionState, useState } from "react";
import { BusyButton } from "@/components/busy-button";
import { SubmitButton } from "../../../submit-button";
import { inviteAction, type InviteState } from "./actions";

export function InviteForm({ packageId }: { packageId: string }) {
  const [state, action] = useActionState<InviteState, FormData>(inviteAction, {});
  const [copied, setCopied] = useState(false);
  return (
    <div>
      <form action={action} className="flex flex-wrap items-end gap-2">
        <input type="hidden" name="packageId" value={packageId} />
        <label className="flex flex-col text-sm">
          GitHub user name
          <input name="login" required className="input mt-1 w-56 max-w-full" placeholder="e.g. octocat" autoComplete="off" />
        </label>
        <SubmitButton className="btn btn-primary" pending="Inviting…">Invite as co-author</SubmitButton>
      </form>
      {state.error ? <p className="mt-2 text-danger" role="alert">{state.error}</p> : null}
      {state.ok ? (
        <div className="notice mt-3" role="status">
          <p>
            Invitation for <b>{state.ok.login}</b> made.{" "}
            {state.ok.emailed ? "We emailed it to them too." : "Send them this link (it is shown only once):"}
          </p>
          <div className="mt-2 flex gap-2">
            <input readOnly value={state.ok.link} className="input w-full font-mono text-xs" onFocus={(e) => e.currentTarget.select()} />
            <BusyButton
              className="btn btn-ghost btn-sm"
              pending="Copying…"
              onClick={() => navigator.clipboard.writeText(state.ok!.link).then(() => setCopied(true))}
            >
              {copied ? "Copied" : "Copy"}
            </BusyButton>
          </div>
          <p className="mt-2 text-muted">They sign in with that GitHub account to accept. The link works for 14 days.</p>
        </div>
      ) : null}
    </div>
  );
}
