
import { motion, useReducedMotion } from 'framer-motion';
import { Folder, Download, Settings } from 'lucide-react';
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
  const reducedMotion = useReducedMotion();

  function selectTab(tab: MobileTab) {
    if (tab === activeTab) return;

    setActiveTab(tab);

    if (
      !reducedMotion &&
      typeof navigator !== 'undefined' &&
      typeof navigator.vibrate === 'function'
    ) {
      navigator.vibrate(8);
    }
  }

  return (
    <nav
      aria-label={i18n.t('settings.color_primary')}
      className={[
        'glass-tab-bar',
        'md:left-[296px]',
        isTelevision
          ? 'tv-primary-nav'
          : isAndroid
            ? 'bottom-[calc(5rem+env(safe-area-inset-bottom,0px))]'
            : 'bottom-5',
      ].join(' ')}
    >
      {tabs.map(({ id, labelKey, icon: Icon }) => {
        const selected = activeTab === id;

        return (
          <button
            key={id}
            type="button"
            onClick={() => selectTab(id)}
            aria-current={selected ? 'page' : undefined}
            aria-pressed={selected}
            aria-label={t(labelKey)}
            data-active={selected}
            className="glass-tab"
          >
            {selected && (
              <motion.span
                layoutId="cloudplus-tab-selection"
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
                        stiffness: 420,
                        damping: 32,
                        mass: 0.8,
                      }
                }
              />
            )}

            <motion.span
              animate={
                reducedMotion
                  ? undefined
                  : { scale: selected ? 1.08 : 1 }
              }
              transition={{
                type: 'spring',
                stiffness: 400,
                damping: 24,
              }}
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
