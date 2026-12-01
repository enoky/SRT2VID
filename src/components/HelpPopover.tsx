import { useEffect, useId, useRef, useState } from 'react';
import { HelpCircle, X } from 'lucide-react';

interface HelpPopoverProps {
  title: string;
  text: string;
}

export function HelpPopover({ title, text }: HelpPopoverProps) {
  const [open, setOpen] = useState(false);
  const popoverId = useId();
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    function handleOutside(e: MouseEvent | TouchEvent) {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    }
    function handleKey(e: KeyboardEvent) {
      if (e.key === 'Escape') setOpen(false);
    }
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('touchstart', handleOutside);
    document.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('touchstart', handleOutside);
      document.removeEventListener('keydown', handleKey);
    };
  }, [open]);

  return (
    <div ref={containerRef} className="relative inline-flex shrink-0">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-controls={popoverId}
        aria-label={`Help: ${title}`}
        className="inline-flex h-11 w-11 items-center justify-center rounded-lg text-[#78716C] hover:text-[#9A742B] dark:text-[#A69F93] dark:hover:text-[#C5A059] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#C5A059] transition-colors"
      >
        <HelpCircle className="h-5 w-5" aria-hidden="true" />
      </button>

      {open && (
        <div
          id={popoverId}
          role="dialog"
          aria-label={title}
          className="absolute right-0 top-12 z-30 w-72 sm:w-80 rounded-xl border border-[#DDD7CB] dark:border-[#322F39] bg-white dark:bg-[#1E1C22] p-4 shadow-lg text-sm text-[#3F3A35] dark:text-[#D9D3C7]"
        >
          <div className="flex items-start justify-between gap-2 mb-1.5">
            <span className="font-semibold text-[#1C1917] dark:text-[#F0ECE3]">{title}</span>
            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label={`Close ${title} help`}
              className="inline-flex h-8 w-8 -mr-1.5 -mt-1.5 items-center justify-center rounded-md text-[#78716C] hover:text-[#1C1917] dark:text-[#A69F93] dark:hover:text-white"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
          <p className="leading-relaxed text-[13px]">{text}</p>
        </div>
      )}
    </div>
  );
}
