"use client";

import { useActionState } from "react";
import { CopyField, SubmitButton } from "@/components/client";
import {
  createApiKeyAction,
  inviteMemberAction,
  renameWorkspaceAction,
  type SettingsFormState,
} from "../actions";

const initial: SettingsFormState = {};

function FormError({ state }: { state: SettingsFormState }) {
  return state.error ? (
    <p className="notice notice-bad" role="alert">
      {state.error}
    </p>
  ) : null;
}

export function RenameForm({ slug, name }: { slug: string; name: string }) {
  const [state, action] = useActionState(renameWorkspaceAction, initial);
  return (
    <form action={action} className="space-y-3">
      <input type="hidden" name="slug" value={slug} />
      <div className="flex gap-2">
        <input className="input" name="name" defaultValue={name} required minLength={2} maxLength={80} aria-label="Workspace name" />
        <SubmitButton className="btn shrink-0" pendingLabel="Saving…">
          Save
        </SubmitButton>
      </div>
      <FormError state={state} />
      {state.saved ? <p className="text-sm text-ok">Saved.</p> : null}
    </form>
  );
}

export function InviteForm({ slug }: { slug: string }) {
  const [state, action] = useActionState(inviteMemberAction, initial);
  return (
    <form action={action} className="space-y-3">
      <input type="hidden" name="slug" value={slug} />
      <div className="flex flex-wrap gap-2">
        <input className="input min-w-48 flex-1" name="email" type="email" required placeholder="teammate@example.com" aria-label="Email" />
        <select className="input w-auto" name="role" defaultValue="editor" aria-label="Role">
          <option value="admin">Admin</option>
          <option value="editor">Editor</option>
          <option value="viewer">Viewer</option>
        </select>
        <SubmitButton className="btn shrink-0" pendingLabel="Creating…">
          Create invite link
        </SubmitButton>
      </div>
      <FormError state={state} />
      {state.reveal ? (
        <div className="notice notice-ok space-y-2">
          <p>Send this link to your teammate. It works once and expires in 14 days. It is not shown again.</p>
          <CopyField label="Invite link" value={state.reveal} />
        </div>
      ) : null}
    </form>
  );
}

export function ApiKeyForm({ slug }: { slug: string }) {
  const [state, action] = useActionState(createApiKeyAction, initial);
  return (
    <form action={action} className="space-y-3">
      <input type="hidden" name="slug" value={slug} />
      <div className="flex gap-2">
        <input className="input" name="name" required maxLength={80} placeholder="Key name, for example n8n" aria-label="Key name" />
        <SubmitButton className="btn shrink-0" pendingLabel="Creating…">
          Create key
        </SubmitButton>
      </div>
      <FormError state={state} />
      {state.reveal ? (
        <div className="notice notice-ok space-y-2">
          <p>Copy this key now. Only a hash is stored, so it cannot be shown again.</p>
          <CopyField label="API key" value={state.reveal} />
        </div>
      ) : null}
    </form>
  );
}
