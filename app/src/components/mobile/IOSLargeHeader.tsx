
import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { Search, X } from 'lucide-react';

import '../../styles/liquid-glass.css';

interface IOSLargeHeaderProps {
  title: string;
  subtitle?: string;
  scrollContainer?: HTMLElement | null;
  searchValue?: string;
  onSearchChange?: (value: string) => void;
  searchPlaceholder?: string;
  actions?: ReactNode;
  children?: ReactNode;
}

export function IOSLargeHeader({
  title,
  subtitle,
  scrollContainer,
  searchValue,
  onSearchChange,
  searchPlaceholder = 'Search',
  actions,
  children,
}: IOSLargeHeaderProps) {
  const [collapsed, setCollapsed] = useState(false);
  const [searchFocused, setSearchFocused] = useState(false);

  useEffect(() => {
    if (!scrollContainer) return;

    const update = () => {
      setCollapsed(scrollContainer.scrollTop > 48);
    };

    update();
    scrollContainer.addEventListener('scroll', update, { passive: true });

    return () => {
      scrollContainer.removeEventListener('scroll', update);
    };
  }, [scrollContainer]);

  return (
    <header
      className={[
        'glass-toolbar glass-top-bar sticky top-0',
        'z-40 transition-all duration-300',
        collapsed ? 'shadow-lg' : '',
      ].join(' ')}
    >
      <div className="px-5 pb-3 pt-3">
        <div className="flex min-h-10 items-center justify-between gap-3">
          <div className="min-w-0 flex-1">
            <p
              className={[
                'glass-caption truncate transition-all duration-200',
                collapsed ? 'max-h-0 opacity-0' : 'max-h-5 opacity-100',
              ].join(' ')}
            >
              {subtitle}
            </p>

            <h1
              className={[
                'truncate text-app-text transition-all duration-200',
                collapsed
                  ? 'text-lg font-semibold tracking-tight'
                  : 'glass-large-title',
              ].join(' ')}
            >
              {title}
            </h1>
          </div>

          {actions && (
            <div className="flex shrink-0 items-center gap-2">
              {actions}
            </div>
          )}
        </div>

        {onSearchChange && searchValue !== undefined && (
          <div
            className={[
              'glass-search mt-4',
              searchFocused ? 'ring-1 ring-app-accent/20' : '',
            ].join(' ')}
          >
            <Search
              size={19}
              strokeWidth={1.8}
              aria-hidden="true"
            />

            <input
              type="search"
              value={searchValue}
              onChange={(event) => onSearchChange(event.target.value)}
              onFocus={() => setSearchFocused(true)}
              onBlur={() => setSearchFocused(false)}
              placeholder={searchPlaceholder}
              aria-label={searchPlaceholder}
            />

            {searchValue.length > 0 && (
              <button
                type="button"
                className="glass-control h-7 w-7"
                onClick={() => onSearchChange('')}
                aria-label="Clear search"
              >
                <X size={15} />
              </button>
            )}
          </div>
        )}

        {children}
      </div>
    </header>
  );
}
