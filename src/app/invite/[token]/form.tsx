"use client";

import { useActionState } from "react";
import { acceptInvite, type FormState } from "@/app/actions";
import { SubmitButton } from "@/components/client";

const initial: FormState = {};

export function AcceptInviteForm({ token }: { token: string }) {
  const [state, action] = useActionState(acceptInvite, initial);
  return (
    <form action={action} className="space-y-4">
      <input type="hidden" name="token" value={token} />
      {state.error ? (
        <p className="notice notice-bad" role="alert">
          {state.error}
        </p>
      ) : null}
      <SubmitButton pendingLabel="Joining…">Join workspace</SubmitButton>
    </form>
  );
}
