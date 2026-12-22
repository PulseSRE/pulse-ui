import { useEffect, useRef, useState } from 'react';
import { Search, X } from 'lucide-react';
import { cn } from '@/lib/utils';

interface SearchInputProps {
  /** Accessible name. The placeholder disappears once you type, so it cannot be the label. */
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  className?: string;
  autoFocus?: boolean;
  /** `sm` for toolbars whose other controls are small. */
  size?: 'sm' | 'md';
  /** Report every keystroke at once: for lists already in the browser. The default waits 150 ms. */
  immediate?: boolean;
}

export function SearchInput({
  label,
  value,
  onChange,
  placeholder = 'Search...',
  className,
  autoFocus = false,
  size = 'md',
  immediate = false,
}: SearchInputProps) {
  const [internalValue, setInternalValue] = useState(value);
  const timeoutRef = useRef<NodeJS.Timeout | undefined>(undefined);

  useEffect(() => {
    setInternalValue(value);
  }, [value]);

  useEffect(() => {
    if (immediate) return;
    if (timeoutRef.current) {
      clearTimeout(timeoutRef.current);
    }

    timeoutRef.current = setTimeout(() => {
      onChange(internalValue);
    }, 150);

    return () => {
      if (timeoutRef.current) {
        clearTimeout(timeoutRef.current);
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [internalValue]);

  const handleClear = () => {
    setInternalValue('');
    onChange('');
  };

  const sm = size === 'sm';
  return (
    <div className={cn('relative', className)}>
      <Search aria-hidden="true" className={cn('absolute top-1/2 -translate-y-1/2 text-slate-400', sm ? 'left-2.5 h-3.5 w-3.5' : 'left-3 h-4 w-4')} />
      <input
        type="text"
        aria-label={label}
        value={internalValue}
        onChange={(e) => {
          setInternalValue(e.target.value);
          if (immediate) onChange(e.target.value);
        }}
        placeholder={placeholder}
        autoFocus={autoFocus}
        className={cn(
          'w-full border border-slate-700 bg-slate-900 text-slate-200 placeholder-slate-500 outline-hidden transition-colors focus:border-blue-500 focus:ring-1 focus:ring-blue-500',
          sm ? 'rounded-md py-1.5 pl-8 pr-8 text-xs' : 'rounded-lg py-2 pl-9 pr-9 text-sm',
        )}
      />
      {internalValue && (
        <button
          type="button"
          onClick={handleClear}
          className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 transition-colors hover:text-slate-200"
          aria-label={`Clear ${label.toLowerCase()}`}
        >
          <X className={sm ? 'h-3.5 w-3.5' : 'h-4 w-4'} />
        </button>
      )}
    </div>
  );
}
