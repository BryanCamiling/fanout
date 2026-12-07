"use client";

import { useActionState } from "react";
import { SubmitButton } from "@/components/client";
import { signIn, signUp, type AuthFormState } from "./actions";

const initial: AuthFormState = {};

export function AuthForm({
  kind,
  next,
  invite,
  email,
}: {
  kind: "login" | "signup";
  next?: string;
  invite?: string;
  email?: string;
}) {
  const [state, action] = useActionState(kind === "login" ? signIn : signUp, initial);

  return (
    <form action={action} className="space-y-4">
      {next ? <input type="hidden" name="next" value={next} /> : null}
      {invite ? <input type="hidden" name="invite" value={invite} /> : null}

      {kind === "signup" ? (
        <div>
          <label className="label" htmlFor="full_name">
            Your name
          </label>
          <input className="input" id="full_name" name="full_name" autoComplete="name" />
        </div>
      ) : null}

      <div>
        <label className="label" htmlFor="email">
          Email
        </label>
        <input
          className="input"
          id="email"
          name="email"
          type="email"
          required
          autoComplete="email"
          defaultValue={email}
          readOnly={Boolean(invite && email)}
        />
      </div>

      <div>
        <label className="label" htmlFor="password">
          Password
        </label>
        <input
          className="input"
          id="password"
          name="password"
          type="password"
          required
          minLength={8}
          autoComplete={kind === "login" ? "current-password" : "new-password"}
        />
      </div>

      {state.error ? (
        <p className="notice notice-bad" role="alert">
          {state.error}
        </p>
      ) : null}
      {state.message ? (
        <p className="notice notice-ok" role="status">
          {state.message}
        </p>
      ) : null}

      <SubmitButton className="btn btn-primary w-full" pendingLabel="One moment…">
        {kind === "login" ? "Sign in" : "Create account"}
      </SubmitButton>
    </form>
  );
}
