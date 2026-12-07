
import {
  forwardRef,
  type HTMLAttributes,
} from 'react';

import { cx } from './cx';

import '../../styles/liquid-glass.css';

export type GlassIntensity =
  | 'subtle'
  | 'regular'
  | 'prominent';

export interface GlassSurfaceProps
  extends HTMLAttributes<HTMLDivElement> {
  intensity?: GlassIntensity;
  floating?: boolean;
  interactive?: boolean;
}

export const GlassSurface = forwardRef<
  HTMLDivElement,
  GlassSurfaceProps
>(function GlassSurface(
  {
    intensity = 'regular',
    floating = false,
    interactive = false,
    className,
    children,
    ...props
  },
  ref,
) {
  return (
    <div
      ref={ref}
      className={cx(
        'glass-surface',
        `glass-surface--${intensity}`,
        floating && 'glass-surface--floating',
        interactive && 'glass-pressable',
        className,
      )}
      {...props}
    >
      {children}
    </div>
  );
});

GlassSurface.displayName = 'GlassSurface';
