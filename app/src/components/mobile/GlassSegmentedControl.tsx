
import { motion, useReducedMotion } from 'framer-motion';

import '../../styles/liquid-glass.css';

export interface GlassSegmentOption {
  value: string;
  label: string;
}

interface GlassSegmentedControlProps {
  options: readonly GlassSegmentOption[];
  value: string;
  onChange: (value: string) => void;
  ariaLabel: string;
  className?: string;
}

export function GlassSegmentedControl({
  options,
  value,
  onChange,
  ariaLabel,
  className = '',
}: GlassSegmentedControlProps) {
  const reducedMotion = useReducedMotion();

  return (
    <div
      className={`glass-segmented ${className}`}
      role="group"
      aria-label={ariaLabel}
    >
      {options.map((option) => {
        const selected = option.value === value;

        return (
          <button
            key={option.value}
            type="button"
            aria-pressed={selected}
            onClick={() => onChange(option.value)}
            className="relative isolate overflow-hidden"
          >
            {selected && (
              <motion.span
                layoutId="cloudplus-segment-selection"
                className="glass-selection-pill"
                style={{
                  inset: 0,
                  zIndex: -1,
                }}
                transition={
                  reducedMotion
                    ? { duration: 0 }
                    : {
                        type: 'spring',
                        stiffness: 400,
                        damping: 32,
                      }
                }
              />
            )}

            <span className="relative z-10">{option.label}</span>
          </button>
        );
      })}
    </div>
  );
}
