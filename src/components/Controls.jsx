import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Globe, Minus, Plus, Search, X } from 'lucide-react';
import {
  ICON_CATALOG,
  ICON_GROUPS,
  LEGACY_EMOJI_TO_ICON_ID,
  getContrastInkColor,
  isKnownIconValue,
  normalizeLegacyEmoji,
  resolveIconKey
} from '../constants';
import { computeSplitShareFromPreset } from '../analytics';
import { CURRENCIES, formatCurrencyAmount, getCurrencyMeta, normalizeCurrencyCode, searchCurrencies } from '../currencies';
import { playQuickChip, playTabSwitch } from '../sounds';
import { AppIcon, CurrencyBadge } from './AppIcon';

export function BrandLogo({ className = 'w-16 h-16' }) {
  return (
    <svg
      viewBox="70 50 375 415"
      className={`${className} shrink-0 select-none`}
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
    >
      <rect x="108" y="224" width="316" height="220" rx="44" fill="#0B0F19" />
      <rect x="164" y="144" width="56" height="116" rx="14" fill="#38BDF8" stroke="#0B0F19" strokeWidth="10" />
      <rect x="236" y="106" width="56" height="154" rx="14" fill="#34D399" stroke="#0B0F19" strokeWidth="10" />
      <rect x="308" y="68" width="56" height="192" rx="14" fill="#C4F042" stroke="#0B0F19" strokeWidth="10" />
      <rect x="96" y="212" width="316" height="216" rx="44" fill="#DCE5F2" stroke="#0B0F19" strokeWidth="11" />
      <rect x="324" y="290" width="102" height="64" rx="32" fill="#1B2336" stroke="#0B0F19" strokeWidth="10" />
      <circle cx="358" cy="322" r="13" fill="#C4F042" stroke="#0B0F19" strokeWidth="7" />
    </svg>
  );
}

export function NavIcon({ id, active, isDark = true, lensColor = '' }) {
  const sizeClass = 'w-[21px] h-[21px]';

  if (id === 'pad') {
    const r = active ? '2.4' : '1.9';
    return (
      <svg className={sizeClass} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
        {[4.5, 10, 15.5].flatMap((cy) =>
          [6.5, 12, 17.5].map((cx) => <circle key={`${cx}-${cy}`} cx={cx} cy={cy} r={r} />)
        )}
        <circle cx="12" cy="20.5" r={r} />
      </svg>
    );
  }

  if (id === 'wallets') {
    return (
      <svg
        className={sizeClass}
        fill={active ? 'currentColor' : 'none'}
        viewBox="0 0 24 24"
        stroke="currentColor"
        strokeWidth={active ? '1.6' : '2.2'}
        aria-hidden="true"
      >
        <rect x="2.5" y="4.5" width="19" height="15" rx="3.5" />
        <path
          strokeLinecap="round"
          stroke={active ? (lensColor || `var(--v-lens-bg, ${isDark ? '#C8FF2E' : '#007A3D'})`) : 'currentColor'}
          strokeWidth="2.2"
          d="M2.5 9.5h19M6.5 14.5h4"
        />
      </svg>
    );
  }

  if (id === 'analytics') {
    return (
      <svg
        className={sizeClass}
        fill={active ? 'currentColor' : 'none'}
        viewBox="0 0 24 24"
        stroke="currentColor"
        strokeWidth="2.2"
        aria-hidden="true"
      >
        <rect x="3.5" y="12" width="4.2" height="8.5" rx="1.8" />
        <rect x="9.9" y="7.5" width="4.2" height="13" rx="1.8" />
        <rect x="16.3" y="3.5" width="4.2" height="17" rx="1.8" />
      </svg>
    );
  }

  return (
    <svg
      className={sizeClass}
      fill="none"
      viewBox="0 0 24 24"
      stroke="currentColor"
      strokeWidth={active ? '2.4' : '2.1'}
      aria-hidden="true"
    >
      <path
        strokeLinecap="round"
        strokeLinejoin="round"
        d="M10.343 3.94c.09-.542.56-.94 1.11-.94h1.093c.55 0 1.02.398 1.11.94l.149.894c.07.424.384.764.78.93.398.164.855.142 1.205-.108l.737-.527a1.125 1.125 0 0 1 1.45.12l.773.774c.39.389.44 1.002.12 1.45l-.527.737c-.25.35-.272.806-.107 1.204.165.397.505.71.93.78l.893.15c.543.09.94.559.94 1.109v1.094c0 .55-.397 1.02-.94 1.11l-.894.149c-.424.07-.764.383-.929.78-.165.398-.143.854.107 1.204l.527.738c.32.447.269 1.06-.12 1.45l-.774.773a1.125 1.125 0 0 1-1.449.12l-.738-.527c-.35-.25-.806-.272-1.203-.107-.398.165-.71.505-.781.929l-.149.894c-.09.542-.56.94-1.11.94h-1.094c-.55 0-1.019-.398-1.11-.94l-.148-.894c-.071-.424-.384-.764-.781-.93-.398-.164-.854-.142-1.204.108l-.738.527c-.447.32-1.06.269-1.45-.12l-.773-.774a1.125 1.125 0 0 1-.12-1.45l.527-.737c.25-.35.272-.806.108-1.204-.165-.397-.506-.71-.93-.78l-.894-.15c-.542-.09-.94-.56-.94-1.109v-1.094c0-.55.398-1.02.94-1.11l.894-.149c.424-.07.765-.383.93-.78.165-.398.143-.854-.108-1.204l-.526-.738a1.125 1.125 0 0 1 .12-1.45l.773-.773a1.125 1.125 0 0 1 1.45-.12l.737.527c.35.25.807.272 1.204.107.397-.165.71-.505.78-.929l.15-.894Z"
      />
      <circle cx="12" cy="12" r="3" stroke="currentColor" strokeWidth="2.2" />
    </svg>
  );
}

export function SegmentedControl({
  theme,
  options,
  value,
  onChange,
  ariaLabel,
  variant = 'fluid',
  soundMode = 'tab',
  className = ''
}) {
  const activeIndex = Math.max(0, options.findIndex((item) => item.id === value));
  const triggerChange = (nextValue) => {
    if (value !== nextValue) {
      if (soundMode === 'chip') playQuickChip();
      else if (soundMode === 'tab') playTabSwitch();
    }
    onChange(nextValue);
  };

  if (variant === 'compact') {
    return (
      <div className={`flex p-1 rounded-full shrink-0 ${theme.segmentedBg} ${className}`}>
        {options.map((opt) => {
          const isSelected = value === opt.id;
          return (
            <button
              key={String(opt.id)}
              type="button"
              aria-label={opt.ariaLabel}
              aria-pressed={isSelected}
              onClick={() => triggerChange(opt.id)}
              className={`px-2.5 py-1 rounded-full text-[11px] font-display font-bold inline-flex items-center justify-center gap-1 transition-all duration-200 ${
                isSelected ? `${theme.segmentedThumb} ${theme.segmentedTextActive}` : theme.textSecondary
              }`}
            >
              {opt.label}
            </button>
          );
        })}
      </div>
    );
  }

  return (
    <div
      role="tablist"
      aria-label={ariaLabel}
      style={{ gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))` }}
      className={`relative grid p-1 rounded-full ${theme.segmentedBg} ${className}`}
    >
      <div
        aria-hidden="true"
        className={`absolute top-1 bottom-1 left-1 rounded-full transition-transform duration-300 spring-ease ${theme.segmentedThumb}`}
        style={{
          width: `calc(${100 / options.length}% - ${8 / options.length}px)`,
          transform: `translate3d(${activeIndex * 100}%, 0, 0)`
        }}
      />
      {options.map((opt) => {
        const isSelected = value === opt.id;
        return (
          <button
            key={String(opt.id)}
            type="button"
            role="tab"
            aria-label={opt.ariaLabel}
            aria-selected={isSelected}
            onClick={() => triggerChange(opt.id)}
            className={`relative z-10 py-1.5 px-1 text-xs font-display rounded-full inline-flex items-center justify-center gap-1.5 whitespace-nowrap truncate transition-colors duration-200 ${
              isSelected ? theme.segmentedTextActive : `${theme.textSecondary} font-semibold`
            }`}
          >
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}

export function SelectionChip({ theme, active, accentColor, onClick, className = '', children }) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      style={
        active && accentColor
          ? { backgroundColor: accentColor, color: getContrastInkColor(accentColor, theme.isDark) }
          : undefined
      }
      className={`px-3 py-1.5 rounded-full text-xs font-display font-bold flex items-center gap-1.5 shrink-0 transition-all duration-150 tactile-press ${
        active ? (accentColor ? theme.pillSelectedBorder : theme.pillActive) : theme.pillIdle
      } ${className}`}
    >
      {children}
    </button>
  );
}

export function ProgressBar({ theme, percentage, fillColor, heightClass = 'h-3' }) {
  const resolvedClass =
    fillColor ||
    (percentage >= 100 ? theme.expenseBar : percentage >= 80 ? theme.transferBar : theme.incomeBar);

  return (
    <div className={`w-full ${heightClass} rounded-full overflow-hidden p-0.5 ${theme.trackBg}`}>
      <div
        className={`h-full rounded-full transition-all duration-500 spring-ease ${fillColor ? '' : resolvedClass}`}
        style={{
          width: `${percentage > 0 ? Math.min(100, Math.max(6, percentage)) : 0}%`,
          ...(fillColor ? { backgroundColor: fillColor } : {})
        }}
      />
    </div>
  );
}

export function EmptyState({ theme, icon, title, subtitle }) {
  return (
    <div className={`p-6 rounded-3xl flex flex-col items-center text-center space-y-2 ${theme.card}`}>
      <span
        className={`w-12 h-12 rounded-2xl flex items-center justify-center text-2xl ${theme.accentBadge} ${theme.iconBadge}`}
        aria-hidden="true"
      >
        {typeof icon === 'string' ? (
          <AppIcon icon={icon} className="w-6 h-6" emojiClassName="text-2xl leading-none" />
        ) : (
          icon
        )}
      </span>
      <p className={`text-sm font-display font-bold ${theme.textPrimary}`}>{title}</p>
      <p className={`text-xs font-medium max-w-[240px] leading-relaxed ${theme.textMuted}`}>
        {subtitle}
      </p>
    </div>
  );
}

export function ColorSwatchPicker({ theme, label = 'Accent Color', colors, value, onChange }) {
  const isCustomHex = !colors.some((hex) => hex.toLowerCase() === String(value || '').toLowerCase());

  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between">
        <label className={`text-[11px] font-display font-bold uppercase tracking-wide ${theme.textMuted}`}>
          {label}
        </label>
        <span className={`text-[11px] font-mono font-bold uppercase ${theme.textMuted}`}>{value}</span>
      </div>
      <div className="flex items-center gap-2 overflow-x-auto no-scrollbar -mx-1.5 px-1.5 py-1.5">
        {colors.map((hex) => {
          const selected = String(value || '').toLowerCase() === hex.toLowerCase();
          return (
            <button
              type="button"
              key={hex}
              aria-label={`Select color ${hex}`}
              aria-pressed={selected}
              onClick={() => {
                playQuickChip();
                onChange(hex);
              }}
              style={{ backgroundColor: hex }}
              className={`w-8 h-8 rounded-full border-2 shrink-0 transition-transform tactile-press ${theme.badgeBorder} ${
                selected ? `scale-110 ring-2 ring-offset-1 ${theme.swatchRing}` : 'opacity-85 hover:opacity-100'
              }`}
            />
          );
        })}
        <label
          title="Custom hex color"
          className={`relative w-8 h-8 rounded-full border-2 shrink-0 flex items-center justify-center cursor-pointer tactile-press ${
            theme.badgeBorder
          } ${isCustomHex ? `scale-110 ring-2 ring-offset-1 ${theme.swatchRing}` : ''}`}
          style={{
            background: isCustomHex
              ? value
              : 'conic-gradient(from 0deg, #FF5470, #FFB800, #22D38A, #38BDF8, #A78BFA, #FF5470)'
          }}
        >
          <span
            className={`w-3.5 h-3.5 rounded-full border text-[10px] font-bold flex items-center justify-center bg-[#FFFFFF] text-[#111318] ${theme.badgeBorder}`}
            aria-hidden="true"
          >
            +
          </span>
          <input
            type="color"
            aria-label="Custom hex color"
            value={value || colors[0]}
            onChange={(e) => onChange(e.target.value)}
            className="sr-only"
          />
        </label>
      </div>
    </div>
  );
}

export function IconPicker({ selectedIcon, onSelectIcon, theme, defaultGroup = 'All' }) {
  const [activeGroup, setActiveGroup] = useState(defaultGroup);
  const [searchQuery, setSearchQuery] = useState('');

  const resolvedSelectedKey = resolveIconKey(selectedIcon, '');
  const customInputValue = selectedIcon && !isKnownIconValue(selectedIcon) ? selectedIcon : '';

  const filteredIcons = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    const emojiMappedKey = LEGACY_EMOJI_TO_ICON_ID[normalizeLegacyEmoji(searchQuery)];
    return ICON_CATALOG.filter((entry) => {
      if (activeGroup !== 'All' && entry.group !== activeGroup && !query) return false;
      if (!query) return true;
      return (
        (entry.label || '').toLowerCase().includes(query) ||
        entry.tags.includes(query) ||
        entry.group.toLowerCase().includes(query) ||
        entry.icon.includes(query) ||
        (emojiMappedKey && entry.icon === emojiMappedKey)
      );
    });
  }, [activeGroup, searchQuery]);

  const handleCustomEmoji = (event) => {
    const raw = event.target.value.trim();
    if (!raw) return;
    if (typeof Intl !== 'undefined' && Intl.Segmenter) {
      const segments = Array.from(new Intl.Segmenter('en', { granularity: 'grapheme' }).segment(raw));
      if (segments.length > 0) {
        onSelectIcon(segments[segments.length - 1].segment);
        return;
      }
    }
    const characters = Array.from(raw);
    if (characters.length > 0) onSelectIcon(characters[characters.length - 1]);
  };

  return (
    <div className="space-y-2.5">
      <div className="flex items-center justify-between gap-2">
        <label className={`min-w-0 truncate text-[11px] font-display font-bold uppercase tracking-wide ${theme.textMuted}`}>
          Icon ({ICON_CATALOG.length}+ or custom emoji)
        </label>
        <div className="flex items-center gap-1.5 shrink-0">
          <span className={`text-[11px] font-semibold ${theme.textSecondary}`}>Custom:</span>
          <input
            type="text"
            value={customInputValue}
            onChange={handleCustomEmoji}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.preventDefault();
            }}
            placeholder="☺"
            aria-label="Custom emoji"
            className={`w-12 h-10 text-center rounded-2xl text-[16px] font-bold focus:outline-none ${theme.input}`}
          />
        </div>
      </div>

      <div className="space-y-2">
        <div className={`flex items-center gap-2 px-3.5 py-2 rounded-full ${theme.input}`}>
          <Search className="w-4 h-4 opacity-60 shrink-0" aria-hidden="true" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.preventDefault();
            }}
            placeholder="Search icons (coffee, fuel, gym)..."
            aria-label="Search icons"
            className="min-w-0 flex-1 bg-transparent text-[16px] leading-snug font-medium focus:outline-none"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery('')}
              aria-label="Clear icon search"
              className={`p-1 rounded-full shrink-0 inline-flex items-center justify-center ${theme.textMuted}`}
            >
              <X className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          )}
        </div>

        <div className="flex gap-1.5 overflow-x-auto no-scrollbar -mx-1 px-1 pb-2 pt-0.5">
          {ICON_GROUPS.map((group) => {
            const active = activeGroup === group && !searchQuery;
            return (
              <SelectionChip
                key={group}
                theme={theme}
                active={active}
                onClick={() => {
                  playQuickChip();
                  setSearchQuery('');
                  setActiveGroup(group);
                }}
              >
                {group}
              </SelectionChip>
            );
          })}
        </div>
      </div>

      <div className={`grid grid-cols-7 gap-1.5 max-h-36 overflow-y-auto custom-scroll p-2 rounded-3xl ${theme.cardSubtle}`}>
        {filteredIcons.length === 0 ? (
          <div className={`col-span-7 py-4 text-center text-xs font-display ${theme.textMuted}`}>
            No matches. Enter any emoji in the custom field above.
          </div>
        ) : (
          filteredIcons.map((item, index) => {
            const selected = resolvedSelectedKey === item.icon;
            return (
              <button
                key={`${item.icon}-${index}`}
                type="button"
                aria-label={`Select ${item.label || item.icon} icon`}
                title={item.label || item.icon}
                aria-pressed={selected}
                onClick={() => {
                  playQuickChip();
                  onSelectIcon(item.icon);
                }}
                className={`h-10 rounded-2xl flex items-center justify-center transition-colors tactile-press ${
                  selected ? theme.pillActive : 'hover:bg-current/10'
                }`}
              >
                <AppIcon icon={item.icon} className="w-[18px] h-[18px]" />
              </button>
            );
          })
        )}
      </div>
    </div>
  );
}

export function BottomSheet({
  theme,
  title,
  headerIcon,
  headerIconBg,
  capitalizeTitle = false,
  onClose,
  onSubmit,
  busy,
  children
}) {
  const [entered, setEntered] = useState(false);
  const [closing, setClosing] = useState(false);
  const [dragOffsetY, setDragOffsetY] = useState(0);
  const [isDragging, setIsDragging] = useState(false);
  const isDraggingRef = useRef(false);
  const dragStartYRef = useRef(0);
  const dragOffsetRef = useRef(0);
  const dragStartTimeRef = useRef(0);
  const closeTimerRef = useRef(null);
  const sheetFormRef = useRef(null);
  const previousFocusRef = useRef(null);

  useEffect(() => {
    previousFocusRef.current =
      typeof document !== 'undefined' && document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    const frameId = requestAnimationFrame(() => {
      setEntered(true);
      const container = sheetFormRef.current;
      if (container && typeof document !== 'undefined') {
        const activeInside = document.activeElement && container.contains(document.activeElement);
        if (!activeInside) {
          container.focus({ preventScroll: true });
        }
      }
    });
    return () => {
      cancelAnimationFrame(frameId);
      if (closeTimerRef.current) clearTimeout(closeTimerRef.current);
      const prevEl = previousFocusRef.current;
      if (prevEl && typeof prevEl.focus === 'function' && prevEl.isConnected) {
        prevEl.focus({ preventScroll: true });
      }
    };
  }, []);

  const dismissSheet = useCallback(() => {
    if (closing || busy) return;
    setClosing(true);
    setEntered(false);
    closeTimerRef.current = setTimeout(onClose, 210);
  }, [busy, closing, onClose]);

  useEffect(() => {
    const onKeyDown = (event) => {
      if (event.key === 'Escape') {
        dismissSheet();
        return;
      }
      if (event.key === 'Tab') {
        const container = sheetFormRef.current;
        if (!container) return;
        const focusables = Array.from(
          container.querySelectorAll(
            'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
          )
        ).filter((el) => el.offsetParent !== null || el === document.activeElement);
        if (focusables.length === 0) {
          event.preventDefault();
          container.focus({ preventScroll: true });
          return;
        }
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (event.shiftKey) {
          if (
            document.activeElement === first ||
            document.activeElement === container ||
            !container.contains(document.activeElement)
          ) {
            event.preventDefault();
            last.focus();
          }
        } else if (document.activeElement === last || !container.contains(document.activeElement)) {
          event.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [dismissSheet]);

  const startDrag = (clientY) => {
    dragStartYRef.current = clientY;
    dragOffsetRef.current = 0;
    dragStartTimeRef.current = Date.now();
    isDraggingRef.current = true;
    setIsDragging(true);
  };

  const moveDrag = (clientY) => {
    if (!isDraggingRef.current) return;
    const nextOffset = Math.max(0, clientY - dragStartYRef.current);
    dragOffsetRef.current = nextOffset;
    setDragOffsetY(nextOffset);
  };

  const finishDrag = () => {
    if (!isDraggingRef.current) return;
    isDraggingRef.current = false;
    const finalOffset = dragOffsetRef.current;
    const elapsedMs = Math.max(1, Date.now() - dragStartTimeRef.current);
    const velocity = finalOffset / elapsedMs;
    dragOffsetRef.current = 0;
    setIsDragging(false);

    if (finalOffset > 85 || velocity > 0.55) dismissSheet();
    else setDragOffsetY(0);
  };

  const transform = !entered
    ? 'translate3d(0, 100%, 0)'
    : dragOffsetY > 0
    ? `translate3d(0, ${dragOffsetY}px, 0)`
    : 'translate3d(0, 0, 0)';

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onClick={dismissSheet}
      className={`fixed inset-0 z-50 bg-black/60 backdrop-blur-md flex items-end md:items-center justify-center p-3 md:p-6 transition-opacity duration-200 ${
        entered && !closing ? 'opacity-100' : 'opacity-0'
      }`}
    >
      <form
        ref={sheetFormRef}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
        onSubmit={onSubmit}
        aria-busy={busy}
        className={`w-full max-w-md md:max-w-lg lg:max-w-xl max-h-[88dvh] overflow-y-auto overflow-x-hidden custom-scroll rounded-[28px] p-5 pt-2.5 md:pt-5 pb-[max(env(safe-area-inset-bottom,0px),20px)] md:pb-5 space-y-3.5 outline-none ${theme.sheetBg}`}
        style={{
          transform,
          transition: isDragging ? 'none' : 'transform 250ms cubic-bezier(0.32, 0.72, 0, 1)'
        }}
      >
        <div
          onTouchStart={(e) => startDrag(e.touches[0].clientY)}
          onTouchMove={(e) => moveDrag(e.touches[0].clientY)}
          onTouchEnd={finishDrag}
          onTouchCancel={finishDrag}
          onPointerDown={(e) => {
            if (e.pointerType !== 'touch') {
              e.currentTarget.setPointerCapture(e.pointerId);
              startDrag(e.clientY);
            }
          }}
          onPointerMove={(e) => {
            if (e.pointerType !== 'touch' && isDraggingRef.current) moveDrag(e.clientY);
          }}
          onPointerUp={(e) => {
            if (e.pointerType !== 'touch') finishDrag();
          }}
          className="pt-1 pb-2 -mx-5 px-5 flex justify-center md:hidden cursor-grab active:cursor-grabbing touch-none"
          aria-label="Swipe down to close"
        >
          <div className={`w-12 h-1.5 rounded-full ${theme.sheetHandle}`} />
        </div>

        <fieldset disabled={busy || closing} className="w-full max-w-full min-w-0 m-0 p-0 border-0 space-y-3.5">
          <div className={`flex items-center justify-between gap-2 pb-2.5 border-b border-dashed ${theme.divider}`}>
            <div className="flex items-center gap-2.5 min-w-0">
              {headerIcon && (
                <span
                  className={`w-9 h-9 rounded-2xl flex items-center justify-center text-base shrink-0 ${theme.iconBadge}`}
                  style={{
                    backgroundColor: headerIconBg || theme.accentHex,
                    color: getContrastInkColor(headerIconBg || theme.accentHex, theme.isDark)
                  }}
                >
                  {typeof headerIcon === 'string' ? (
                    <AppIcon icon={headerIcon} className="w-[18px] h-[18px]" emojiClassName="text-base leading-none" />
                  ) : (
                    headerIcon
                  )}
                </span>
              )}
              <h3
                className={`text-base font-display font-bold truncate ${
                  capitalizeTitle ? 'capitalize' : ''
                } ${theme.textPrimary}`}
              >
                {title}
              </h3>
            </div>
            <button
              type="button"
              onClick={dismissSheet}
              aria-label="Close dialog"
              className={`text-xs font-display font-bold px-3 py-1.5 rounded-full shrink-0 tactile-press ${theme.pillIdle}`}
            >
              Close
            </button>
          </div>
          {children}
        </fieldset>
      </form>
    </div>
  );
}

export function SplitSharePicker({
  theme,
  totalAmount,
  currencySymbol,
  currencyCode = null,
  decimals = 2,
  splitState,
  onChange,
  compact = false,
  settledFloor = 0,
  splitPeople = []
}) {
  const amountStep = decimals === 0 ? '1' : decimals === 3 ? '0.001' : '0.01';
  const preview = computeSplitShareFromPreset(totalAmount, splitState, currencyCode);
  const formatVal = (val) =>
    currencyCode
      ? formatCurrencyAmount(val, currencyCode, { signed: false })
      : `${currencySymbol}${Number(val || 0).toLocaleString('en-IN', { maximumFractionDigits: decimals })}`;
  const customDivisor = Math.max(2, Math.min(99, Math.floor(Number(splitState.divisor) || 5)));
  const isCustomN = splitState.mode === 'fraction' && Boolean(splitState.isCustomN);
  const exceedsSettled = settledFloor > 0 && preview.owed < settledFloor;
  const chipSizeClass = compact ? 'px-2 py-1 text-[10.5px] sm:px-2.5 sm:text-[11px]' : 'px-2.5 py-1 text-[11px]';

  const selectPreset = (patch) => {
    playQuickChip();
    onChange({ ...splitState, enabled: true, ...patch });
  };

  const setDivisorCount = (nextN) => {
    const clamped = Math.max(2, Math.min(99, Math.floor(Number(nextN) || 2)));
    onChange({ ...splitState, enabled: true, mode: 'fraction', isCustomN: true, divisor: clamped });
  };

  return (
    <div className="w-full space-y-1.5">
      <div className={`flex flex-wrap items-center gap-1.5 pt-0.5 pb-1 ${compact ? 'justify-center' : 'justify-start'}`}>
        {[2, 3, 4].map((n) => {
          const active = splitState.mode === 'fraction' && !isCustomN && Number(splitState.divisor) === n;
          return (
            <button
              key={n}
              type="button"
              aria-pressed={active}
              onClick={() => selectPreset({ mode: 'fraction', divisor: n, isCustomN: false })}
              className={`${chipSizeClass} rounded-full font-display font-bold tabular-nums shrink-0 tactile-press ${
                active ? theme.pillActive : theme.pillIdle
              }`}
            >
              1/{n}
            </button>
          );
        })}

        <button
          type="button"
          aria-pressed={isCustomN}
          onClick={() =>
            selectPreset({
              mode: 'fraction',
              isCustomN: true,
              divisor: Number(splitState.divisor) >= 5 ? Number(splitState.divisor) : 5
            })
          }
          className={`${chipSizeClass} rounded-full font-display font-bold tabular-nums shrink-0 tactile-press ${
            isCustomN ? theme.pillActive : theme.pillIdle
          }`}
        >
          {isCustomN ? `1/${customDivisor}` : '1/n'}
        </button>

        <button
          type="button"
          aria-pressed={splitState.mode === 'owed'}
          onClick={() => selectPreset({ mode: 'owed', isCustomN: false })}
          className={`${chipSizeClass} rounded-full font-display font-bold shrink-0 tactile-press ${
            splitState.mode === 'owed' ? theme.pillActive : theme.pillIdle
          }`}
        >
          All Owed
        </button>

        <button
          type="button"
          aria-pressed={splitState.mode === 'custom'}
          onClick={() =>
            selectPreset({
              mode: 'custom',
              isCustomN: false,
              customShare:
                splitState.customShare !== ''
                  ? splitState.customShare
                  : totalAmount > 0
                  ? String(preview.myShare)
                  : ''
            })
          }
          className={`${chipSizeClass} rounded-full font-display font-bold shrink-0 tactile-press ${
            splitState.mode === 'custom' ? theme.pillActive : theme.pillIdle
          }`}
        >
          Custom
        </button>
      </div>

      {isCustomN && (
        <div className={`flex items-center justify-between gap-2 px-3 py-1 rounded-full text-[11px] min-w-0 ${theme.notePill}`}>
          <span className={`font-display font-bold truncate ${theme.textSecondary}`}>Split by (n)</span>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              aria-label="Decrease split count"
              onClick={() => {
                playQuickChip();
                setDivisorCount(customDivisor - 1);
              }}
              className={`w-6 h-6 rounded-full text-xs font-display font-bold flex items-center justify-center tactile-press ${theme.pillIdle}`}
            >
              <Minus className="w-3 h-3" aria-hidden="true" />
            </button>
            <input
              type="number"
              inputMode="numeric"
              min="2"
              max="99"
              aria-label="Number of people splitting"
              value={splitState.divisor}
              onChange={(e) => {
                const raw = e.target.value;
                if (raw === '') {
                  onChange({ ...splitState, enabled: true, mode: 'fraction', isCustomN: true, divisor: '' });
                  return;
                }
                const parsed = Math.max(1, Math.min(99, Math.floor(Number(raw) || 2)));
                onChange({ ...splitState, enabled: true, mode: 'fraction', isCustomN: true, divisor: parsed });
              }}
              onBlur={() => {
                if (!splitState.divisor || Number(splitState.divisor) < 2) setDivisorCount(2);
              }}
              className={`w-12 text-center bg-transparent text-[16px] leading-none font-display font-bold tabular-nums focus:outline-none ${theme.textPrimary}`}
            />
            <button
              type="button"
              aria-label="Increase split count"
              onClick={() => {
                playQuickChip();
                setDivisorCount(customDivisor + 1);
              }}
              className={`w-6 h-6 rounded-full text-xs font-display font-bold flex items-center justify-center tactile-press ${theme.pillIdle}`}
            >
              <Plus className="w-3 h-3" aria-hidden="true" />
            </button>
          </div>
        </div>
      )}

      {splitState.mode === 'custom' && (
        <div className={`flex items-center justify-between gap-2 px-3 py-1 rounded-full text-[11px] min-w-0 ${theme.notePill}`}>
          <span className={`font-display font-bold shrink-0 ${theme.textSecondary}`}>
            Your share ({currencySymbol})
          </span>
          <input
            type="number"
            inputMode="decimal"
            step={amountStep}
            min="0"
            placeholder="0"
            aria-label="Your share amount"
            value={splitState.customShare}
            onChange={(e) =>
              onChange({ ...splitState, enabled: true, mode: 'custom', isCustomN: false, customShare: e.target.value })
            }
            className={`min-w-0 w-24 max-w-[45%] text-right bg-transparent text-[16px] leading-none font-display font-bold tabular-nums focus:outline-none ${
              preview.invalid || exceedsSettled ? theme.expenseText : theme.textPrimary
            }`}
          />
        </div>
      )}

      <div className="space-y-1.5">
        <div className={`flex items-center justify-between gap-2 px-3 py-1 rounded-full text-[11px] min-w-0 ${theme.notePill}`}>
          <span className={`font-display font-bold shrink-0 ${theme.textSecondary}`}>With</span>
          <input
            type="text"
            maxLength={32}
            placeholder="Person (e.g. Rahul)"
            aria-label="Split with person"
            value={splitState.splitWith || ''}
            onChange={(e) => onChange({ ...splitState, enabled: true, splitWith: e.target.value })}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.preventDefault();
            }}
            className={`min-w-0 flex-1 text-right bg-transparent text-[16px] md:text-[11.5px] leading-snug font-semibold focus:outline-none ${theme.textPrimary}`}
          />
          {splitState.splitWith && (
            <button
              type="button"
              aria-label="Clear person"
              onClick={() => onChange({ ...splitState, splitWith: '' })}
              className={`p-1 rounded-full shrink-0 inline-flex items-center justify-center ${theme.textMuted}`}
            >
              <X className="w-3 h-3" aria-hidden="true" />
            </button>
          )}
        </div>

        {splitPeople.length > 0 && (
          <div className="flex items-center gap-1.5 overflow-x-auto touch-pan-x no-scrollbar px-0.5 pt-0.5 pb-1.5">
            {splitPeople.slice(0, 6).map((person) => {
              const selected = String(splitState.splitWith || '').trim().toLowerCase() === person.toLowerCase();
              return (
                <button
                  key={person}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => {
                    playQuickChip();
                    onChange({ ...splitState, enabled: true, splitWith: selected ? '' : person });
                  }}
                  className={`px-2.5 py-0.5 rounded-full text-[10.5px] font-display font-bold shrink-0 tactile-press ${
                    selected ? theme.pillActive : theme.pillIdle
                  }`}
                >
                  {person}
                </button>
              );
            })}
          </div>
        )}
      </div>

      {(!compact || exceedsSettled || (splitState.mode === 'custom' && preview.invalid && totalAmount > 0)) && (
        <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 px-1 text-[11px] font-semibold">
          {exceedsSettled ? (
            <span className={theme.expenseText}>
              Owed amount can&apos;t be less than {formatVal(settledFloor)} already settled.
            </span>
          ) : splitState.mode === 'custom' && preview.invalid && totalAmount > 0 ? (
            <span className={theme.expenseText}>
              Enter a share smaller than {formatVal(totalAmount)}.
            </span>
          ) : totalAmount > 0 ? (
            <>
              <span className={theme.textSecondary}>
                Your share:{' '}
                <strong className={`font-display tabular-nums ${theme.textPrimary}`}>
                  {formatVal(preview.myShare)}
                </strong>
              </span>
              <span className={`${theme.transferText} font-display font-bold tabular-nums`}>
                Owed: {formatVal(preview.owed)}
              </span>
            </>
          ) : null}
        </div>
      )}
    </div>
  );
}

export function CurrencySearchPanel({
  theme,
  activeCode = 'INR',
  onSelect,
  autoFocus = true,
  maxHeightClass = 'max-h-56',
  trailingAction = null,
  className = ''
}) {
  const [query, setQuery] = useState('');
  const searchInputRef = useRef(null);
  const filteredList = useMemo(() => searchCurrencies(query), [query]);

  useEffect(() => {
    if (!autoFocus) return undefined;
    const timer = setTimeout(() => searchInputRef.current?.focus(), 60);
    return () => clearTimeout(timer);
  }, [autoFocus]);

  const handlePick = (code) => {
    playQuickChip();
    onSelect?.(code);
    setQuery('');
  };

  return (
    <div className={`p-2.5 rounded-3xl space-y-2 animate-tab ${theme.cardSubtle} ${className}`}>
      <div className="flex items-center gap-1.5">
        <div className={`min-w-0 flex-1 flex items-center gap-2 px-3 py-1.5 rounded-full ${theme.input}`}>
          <Search className="w-3.5 h-3.5 opacity-60 shrink-0" aria-hidden="true" />
          <input
            ref={searchInputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                if (filteredList.length > 0) handlePick(filteredList[0].code);
              }
            }}
            placeholder="Search any currency (Won, Dirham, KRW, BRL)..."
            aria-label="Search all UN currencies"
            className={`min-w-0 flex-1 bg-transparent text-[16px] md:text-xs leading-snug font-semibold focus:outline-none ${theme.textPrimary}`}
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery('')}
              aria-label="Clear currency search"
              className={`p-1 rounded-full shrink-0 inline-flex items-center justify-center ${theme.textMuted}`}
            >
              <X className="w-3 h-3" aria-hidden="true" />
            </button>
          )}
        </div>
        {trailingAction}
      </div>

      <div className={`grid grid-cols-1 sm:grid-cols-2 gap-1.5 ${maxHeightClass} overflow-y-auto custom-scroll pr-0.5`}>
        {filteredList.length === 0 ? (
          <div className={`col-span-1 sm:col-span-2 py-4 text-center text-xs font-display ${theme.textMuted}`}>
            No matching UN currency found
          </div>
        ) : (
          filteredList.map((item) => {
            const selected = activeCode === item.code;
            return (
              <button
                key={item.code}
                type="button"
                aria-pressed={selected}
                onClick={() => handlePick(item.code)}
                className={`px-2.5 py-2 rounded-2xl text-left flex items-center justify-between gap-2 transition-colors tactile-press ${
                  selected ? theme.pillActive : `${theme.card} hover:opacity-90`
                }`}
              >
                <CurrencyBadge
                  code={item.code}
                  symbol={item.symbol}
                  variant="symbol"
                  active={selected}
                  size="md"
                  theme={theme}
                />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11.5px] font-display font-bold tracking-tight shrink-0">
                      {item.code}
                    </span>
                  </div>
                  <p className="text-[10.5px] opacity-75 truncate leading-tight">
                    {item.name}
                  </p>
                </div>
              </button>
            );
          })
        )}
      </div>
    </div>
  );
}

export function CurrencyPicker({
  theme,
  value = 'INR',
  onChange,
  quickCodes = [],
  showSymbolOnChips = false,
  expanded: controlledExpanded,
  onToggleExpanded = null
}) {
  const [internalExpanded, setInternalExpanded] = useState(false);
  const scrollTrackRef = useRef(null);
  const [scrollState, setScrollState] = useState({ left: false, right: false });

  const isExpanded = typeof controlledExpanded === 'boolean' ? controlledExpanded : internalExpanded;
  const setExpanded = (next) => {
    const resolved = typeof next === 'function' ? next(isExpanded) : next;
    if (onToggleExpanded) onToggleExpanded(resolved);
    if (typeof controlledExpanded !== 'boolean') setInternalExpanded(resolved);
  };

  const activeCode = normalizeCurrencyCode(value, 'INR');

  const quickList = useMemo(() => {
    const seen = new Set();
    const out = [];
    const addCode = (raw) => {
      if (!raw) return;
      const code = normalizeCurrencyCode(raw, activeCode);
      if (seen.has(code)) return;
      seen.add(code);
      out.push(getCurrencyMeta(code));
    };

    for (const c of CURRENCIES) addCode(c.code);
    addCode(activeCode);
    for (const c of quickCodes) addCode(c);
    return out;
  }, [activeCode, quickCodes]);

  const updateScrollState = useCallback(() => {
    const el = scrollTrackRef.current;
    if (!el) return;
    const maxScroll = Math.max(0, el.scrollWidth - el.clientWidth);
    const nextLeft = el.scrollLeft > 4;
    const nextRight = maxScroll > 4 && el.scrollLeft < maxScroll - 4;
    setScrollState((prev) =>
      prev.left === nextLeft && prev.right === nextRight
        ? prev
        : { left: nextLeft, right: nextRight }
    );
  }, []);

  useEffect(() => {
    if (isExpanded) return undefined;
    const el = scrollTrackRef.current;
    if (!el) return undefined;

    const raf =
      typeof requestAnimationFrame === 'function'
        ? requestAnimationFrame(updateScrollState)
        : null;
    if (!raf) {
      const timer = setTimeout(updateScrollState, 0);
      return () => clearTimeout(timer);
    }

    let observer = null;
    if (typeof ResizeObserver === 'function') {
      observer = new ResizeObserver(updateScrollState);
      observer.observe(el);
    }
    window.addEventListener('resize', updateScrollState);

    return () => {
      if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(raf);
      observer?.disconnect();
      window.removeEventListener('resize', updateScrollState);
    };
  }, [isExpanded, quickList, updateScrollState]);

  useEffect(() => {
    if (isExpanded) return;
    const el = scrollTrackRef.current;
    if (!el || el.scrollWidth <= el.clientWidth) return;
    const activeChip = el.querySelector('[aria-pressed="true"]');
    if (activeChip && typeof activeChip.scrollIntoView === 'function') {
      activeChip.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'nearest' });
    }
  }, [activeCode, isExpanded]);

  const scrollTrackBy = (delta) => {
    const el = scrollTrackRef.current;
    if (!el) return;
    playQuickChip();
    el.scrollBy({ left: delta, behavior: 'smooth' });
  };

  const scrollMaskStyle =
    scrollState.left || scrollState.right
      ? {
          maskImage: `linear-gradient(to right, ${
            scrollState.left ? 'transparent 0%, black 14px' : 'black 0%'
          }, ${scrollState.right ? 'black calc(100% - 14px), transparent 100%' : 'black 100%'})`,
          WebkitMaskImage: `linear-gradient(to right, ${
            scrollState.left ? 'transparent 0%, black 14px' : 'black 0%'
          }, ${scrollState.right ? 'black calc(100% - 14px), transparent 100%' : 'black 100%'})`
        }
      : undefined;

  return (
    <div className="space-y-2 w-full max-w-full min-w-0">
      {!isExpanded ? (
        <div className="w-full max-w-full min-w-0 flex items-start gap-1">
          <div className="flex-1 min-w-0 flex items-center gap-1">
            {scrollState.left && (
              <button
                type="button"
                aria-label="Scroll currencies left"
                onClick={() => scrollTrackBy(-140)}
                className={`w-6 h-7 rounded-full flex items-center justify-center shrink-0 mb-1.5 tactile-press ${theme.pillIdle}`}
              >
                <ChevronLeft className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
            )}
            <div
              ref={scrollTrackRef}
              onScroll={updateScrollState}
              style={scrollMaskStyle}
              className="flex-1 min-w-0 flex items-center gap-1 touch-pan-x thin-x-scroll px-0.5 pt-0.5 pb-1.5"
            >
              {quickList.map((item) => (
                <SelectionChip
                  key={item.code}
                  theme={theme}
                  active={activeCode === item.code}
                  className="!px-2 !py-1 !gap-1 !text-[11px]"
                  onClick={() => {
                    playQuickChip();
                    onChange?.(item.code);
                  }}
                >
                  <CurrencyBadge
                    code={item.code}
                    symbol={item.symbol}
                    variant="symbol"
                    active={activeCode === item.code}
                    size={showSymbolOnChips ? 'sm' : 'xs'}
                    theme={theme}
                  />
                  <span>{item.code}</span>
                </SelectionChip>
              ))}
            </div>
            {scrollState.right && (
              <button
                type="button"
                aria-label="Scroll currencies right"
                onClick={() => scrollTrackBy(140)}
                className={`w-6 h-7 rounded-full flex items-center justify-center shrink-0 mb-1.5 tactile-press ${theme.pillIdle}`}
              >
                <ChevronRight className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
            )}
          </div>

          <button
            type="button"
            aria-label="Other currencies"
            title="Other currencies"
            aria-expanded={false}
            onClick={() => {
              playQuickChip();
              setExpanded(true);
            }}
            className={`w-7 h-7 mt-0.5 rounded-full flex items-center justify-center shrink-0 transition-all duration-150 tactile-press ${theme.pillIdle}`}
          >
            <Globe className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          </button>
        </div>
      ) : (
        <CurrencySearchPanel
          theme={theme}
          activeCode={activeCode}
          onSelect={(code) => {
            onChange?.(code);
            setExpanded(false);
          }}
          trailingAction={
            <button
              type="button"
              aria-expanded={true}
              onClick={() => {
                playQuickChip();
                setExpanded(false);
              }}
              className={`px-3 py-1.5 rounded-full text-xs font-display font-bold shrink-0 tactile-press ${theme.pillActive}`}
            >
              Done
            </button>
          }
        />
      )}
    </div>
  );
}

/** Compact circular icon button for opening the printable statement sheet. */
export function StatementDownloadButton({ theme, onClick, className = '' }) {
  return (
    <button
      type="button"
      onClick={() => {
        playQuickChip();
        onClick?.();
      }}
      aria-label="Download statement"
      title="Download statement"
      className={`w-7 h-7 rounded-full flex items-center justify-center shrink-0 border tactile-press ${theme.pillIdle} ${theme.badgeBorder} ${className}`}
    >
      <svg className="w-3.5 h-3.5 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.4" aria-hidden="true">
        <path strokeLinecap="round" strokeLinejoin="round" d="M3 16.5v2.25A2.25 2.25 0 0 0 5.25 21h13.5A2.25 2.25 0 0 0 21 18.75V16.5M16.5 12 12 16.5m0 0L7.5 12m4.5 4.5V3" />
      </svg>
    </button>
  );
}