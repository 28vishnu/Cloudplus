
import { motion, useReducedMotion } from 'framer-motion';
import { Download, Folder, Settings } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import i18n from '../../i18n';

import '../../styles/liquid-glass.css';

type MobileTab = 'files' | 'downloads' | 'settings';

interface BottomNavBarProps {
  activeTab: MobileTab;
  setActiveTab: (tab: MobileTab) => void;
  isAndroid?: boolean;
  isTelevision?: boolean;
}

const tabs = [
  {
    id: 'files',
    labelKey: 'common.files',
    icon: Folder,
  },
  {
    id: 'downloads',
    labelKey: 'common.transfers',
    icon: Download,
  },
  {
    id: 'settings',
    labelKey: 'common.settings',
    icon: Settings,
  },
] as const;

export function BottomNavBar({
  activeTab,
  setActiveTab,
  isAndroid = false,
  isTelevision = false,
}: BottomNavBarProps) {
  const { t } = useTranslation();
  const prefersReducedMotion = useReducedMotion();

  const handleSelect = (tab: MobileTab) => {
    if (tab === activeTab) return;

    setActiveTab(tab);

    if (
      typeof navigator !== 'undefined' &&
      typeof navigator.vibrate === 'function' &&
      !prefersReducedMotion
    ) {
      navigator.vibrate(8);
    }
  };

  return (
    <nav
      aria-label={i18n.t('settings.color_primary')}
      className={[
        'glass-tab-bar',
        'md:left-[296px]',
        isTelevision
          ? 'tv-primary-nav'
          : isAndroid
            ? 'bottom-[calc(1rem+env(safe-area-inset-bottom,0px))]'
            : 'bottom-5',
      ].join(' ')}
    >
      {tabs.map(({ id, labelKey, icon: Icon }) => {
        const isActive = activeTab === id;

        return (
          <button
            key={id}
            type="button"
            onClick={() => handleSelect(id)}
            aria-current={isActive ? 'page' : undefined}
            aria-label={t(labelKey)}
            aria-pressed={isActive}
            data-active={isActive}
            className="glass-tab"
          >
            {isActive && (
              <motion.span
                layoutId="cloudplus-tab-selection"
                className="glass-selection-pill"
                style={{
                  inset: 0,
                  zIndex: -1,
                }}
                transition={
                  prefersReducedMotion
                    ? { duration: 0 }
                    : {
                        type: 'spring',
                        stiffness: 420,
                        damping: 32,
                        mass: 0.8,
                      }
                }
              />
            )}

            <motion.span
              animate={
                prefersReducedMotion
                  ? undefined
                  : {
                      scale: isActive ? 1.08 : 1,
                    }
              }
              transition={{
                type: 'spring',
                stiffness: 400,
                damping: 24,
              }}
              className="flex items-center justify-center"
            >
              <Icon
                className="h-[22px] w-[22px]"
                strokeWidth={1.8}
                aria-hidden="true"
              />
            </motion.span>

            <span>{t(labelKey)}</span>
          </button>
        );
      })}
    </nav>
  );
}
