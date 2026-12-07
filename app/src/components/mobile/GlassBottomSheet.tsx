
import { useEffect, type ReactNode } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import { X } from 'lucide-react';

import '../../styles/liquid-glass.css';

interface GlassBottomSheetProps {
  open: boolean;
  onClose: () => void;
  title?: string;
  children: ReactNode;
  showCloseButton?: boolean;
}

export function GlassBottomSheet({
  open,
  onClose,
  title,
  children,
  showCloseButton = true,
}: GlassBottomSheetProps) {
  const reducedMotion = useReducedMotion();

  useEffect(() => {
    if (!open) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
      }
    };

    window.addEventListener('keydown', handleKeyDown);

    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [open, onClose]);

  return (
    <AnimatePresence>
      {open && (
        <>
          <motion.button
            type="button"
            aria-label="Close sheet"
            className="glass-sheet-backdrop"
            onClick={onClose}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{
              duration: reducedMotion ? 0 : 0.2,
            }}
          />

          <motion.section
            role="dialog"
            aria-modal="true"
            aria-label={title || 'Sheet'}
            className="glass-bottom-sheet"
            initial={
              reducedMotion
                ? false
                : { opacity: 0, y: 70 }
            }
            animate={{ opacity: 1, y: 0 }}
            exit={
              reducedMotion
                ? { opacity: 0 }
                : { opacity: 0, y: 70 }
            }
            transition={
              reducedMotion
                ? { duration: 0 }
                : {
                    type: 'spring',
                    stiffness: 360,
                    damping: 34,
                  }
            }
          >
            <span className="glass-sheet-grabber" />

            {(title || showCloseButton) && (
              <div className="mb-4 flex items-center justify-between gap-3">
                {title && (
                  <h2 className="text-lg font-semibold text-app-text">
                    {title}
                  </h2>
                )}

                {showCloseButton && (
                  <button
                    type="button"
                    className="glass-control ml-auto h-9 w-9"
                    onClick={onClose}
                    aria-label="Close"
                  >
                    <X size={18} />
                  </button>
                )}
              </div>
            )}

            {children}
          </motion.section>
        </>
      )}
    </AnimatePresence>
  );
}
