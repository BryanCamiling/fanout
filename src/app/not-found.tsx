import Link from "next/link";

export default function NotFound() {
  return (
    <main className="mx-auto flex min-h-screen w-full max-w-md flex-col justify-center px-6 py-12">
      <p className="eyebrow mb-2">Fanout</p>
      <h1 className="mb-3 text-3xl">Nothing here</h1>
      <p className="mb-6 text-sm text-muted">
        This page does not exist, or it belongs to a workspace your account is not part of.
      </p>
      <Link href="/" className="btn self-start">
        Go to your workspace
      </Link>
    </main>
  );
}
