import { cn } from '@/lib/utils';
import { PromptPill } from '../agent/AIBranding';

interface EmptyStateProps {
  icon?: React.ReactNode;
  title: string;
  description?: string;
  action?: {
    label: string;
    onClick: () => void;
  };
  /** AI prompt suggestions shown below the description */
  aiPrompts?: Array<{ label: string; onAsk: () => void }>;
  className?: string;
  /** `h1` when this is the whole page. */
  headingLevel?: 'h1' | 'h2' | 'h3';
}

export function EmptyState({
  icon,
  title,
  description,
  action,
  aiPrompts,
  className,
  headingLevel: Heading = 'h3',
}: EmptyStateProps) {
  return (
    <div className={cn('flex flex-col items-center justify-center p-12', className)}>
      {icon && (
        <div className="mb-4 flex h-16 w-16 items-center justify-center rounded-full bg-slate-800 text-slate-400">
          {icon}
        </div>
      )}
      <Heading className="mb-2 text-lg font-semibold text-slate-100">{title}</Heading>
      {description && (
        <p className="mb-6 max-w-md text-center text-sm text-slate-400">
          {description}
        </p>
      )}
      {action && (
        <button
          onClick={action.onClick}
          className="rounded-lg bg-blue-500 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-blue-600"
        >
          {action.label}
        </button>
      )}
      {aiPrompts && aiPrompts.length > 0 && (
        <div className="mt-4 flex flex-wrap justify-center gap-2">
          {aiPrompts.map((prompt) => (
            <PromptPill key={prompt.label} onClick={prompt.onAsk}>
              {prompt.label}
            </PromptPill>
          ))}
        </div>
      )}
    </div>
  );
}
