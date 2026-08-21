import type { ReactNode } from 'react';

type StatusTone = 'accent' | 'muted' | 'warning' | 'danger' | 'success';

export const StatusBadge = ({
  children,
  tone = 'muted',
}: {
  readonly children: ReactNode;
  readonly tone?: StatusTone;
}) => <span className={`status-badge status-badge-${tone}`}>{children}</span>;
