import type { Metadata } from "next";
import Link from "next/link";
import { safeNext } from "@/lib/slug";
import { AuthForm } from "../auth-form";

export const metadata: Metadata = { title: "Sign in" };

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  const { next } = await searchParams;
  return (
    <>
      <h1 className="mb-6 text-3xl">Sign in</h1>
      <AuthForm kind="login" next={safeNext(next, "/")} />
      <p className="mt-6 text-sm text-muted">
        New here?{" "}
        <Link className="text-ink underline" href="/signup">
          Create an account
        </Link>
      </p>
    </>
  );
}
