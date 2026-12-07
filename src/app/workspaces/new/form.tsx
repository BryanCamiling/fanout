"use client";

import { useActionState } from "react";
import { createWorkspace, type FormState } from "@/app/actions";
import { SubmitButton } from "@/components/client";

const initial: FormState = {};

export function NewWorkspaceForm({ placeholder }: { placeholder: string }) {
  const [state, action] = useActionState(createWorkspace, initial);
  return (
    <form action={action} className="space-y-4">
      <div>
        <label className="label" htmlFor="name">
          Name
        </label>
        <input className="input" id="name" name="name" required minLength={2} maxLength={80} placeholder={placeholder} />
      </div>
      {state.error ? (
        <p className="notice notice-bad" role="alert">
          {state.error}
        </p>
      ) : null}
      <SubmitButton pendingLabel="Creating…">Create workspace</SubmitButton>
    </form>
  );
}
