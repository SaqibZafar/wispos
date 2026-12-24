import type { ReactNode } from "react";

/** One setting: what it is, what it does, and its control at the right or below. */
export function Setting({ title, note, control, children }: { title: string; note?: ReactNode; control?: ReactNode; children?: ReactNode }) {
  return (
    <section className="space-y-3">
      <div className="flex items-start justify-between gap-6">
        <div className="min-w-0 space-y-1">
          <h2 className="text-sm font-semibold">{title}</h2>
          {note ? <p className="max-w-2xl text-sm text-pretty text-muted-foreground">{note}</p> : null}
        </div>
        {control}
      </div>
      {children}
    </section>
  );
}
