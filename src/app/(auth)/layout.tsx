export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <main className="mx-auto flex min-h-screen w-full max-w-sm flex-col justify-center px-6 py-12">
      <p className="eyebrow mb-2">Fanout</p>
      {children}
      <p className="mt-10 text-xs text-muted">Open source. Write once, publish everywhere.</p>
    </main>
  );
}
