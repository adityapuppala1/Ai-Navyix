import Link from 'next/link';
/** Shared "not enabled" state, styled like the workbench screens (see globals.css .ws-off). */
export function FeatureOff({ title, children }: Readonly<{ title: string; children?: React.ReactNode }>) {
  return <main className="ws-off">
    <section className="ws-off-card">
      <span className="brand-mark" aria-hidden="true">N</span>
      <h1>{title}</h1>
      {children && <p>{children}</p>}
      <Link className="ws-off-link" href="/workspace">Return to workspace</Link>
    </section>
  </main>;
}
