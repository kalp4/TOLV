import React from 'react';
import { ArrowRight, X } from 'lucide-react';
import { BrandLogo } from './Controls';

export function AuthScreen({ theme, savedAccounts, loginError, onGoogleLogin, onRemoveSavedAccount }) {
  const isDark = theme?.isDark !== false;

  return (
    <div
      className={`h-full w-full ${theme.bg} custom-scroll select-none relative flex flex-col justify-between overflow-x-hidden px-6 pt-[max(calc(env(safe-area-inset-top,0px)+20px),28px)] pb-[max(calc(env(safe-area-inset-bottom,0px)+18px),24px)]`}
    >
      {/* Subtle ambient glow behind the mark */}
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 overflow-hidden z-0 flex items-center justify-center"
      >
        <div
          className="w-[340px] h-[340px] rounded-full blur-[110px] -translate-y-24"
          style={{
            background: 'var(--v-accent, #F4F4F0)',
            opacity: isDark ? 0.08 : 0.09
          }}
        />
      </div>

      {/* Top spacer to keep content optically centered */}
      <div className="shrink-0 h-4" aria-hidden="true" />

      {/* Centered Nordic hero + sign-in stack */}
      <main className="relative z-10 w-full max-w-[356px] mx-auto my-auto py-6 flex flex-col items-center">
        <div className="flex flex-col items-center text-center">
          <div className="mb-6">
            <BrandLogo className="w-[74px] h-[74px]" />
          </div>

          <h1
            className={`text-[34px] font-display font-bold uppercase tracking-[0.14em] pl-[0.14em] leading-none ${theme.textPrimary}`}
          >
            TOLV
          </h1>
          <p className={`mt-3 text-[11px] font-semibold uppercase tracking-[0.18em] ${theme.textSecondary}`}>
            Personal Expense Tracking
          </p>
        </div>

        {loginError && (
          <p
            role="alert"
            className={`w-full mt-8 px-4 py-3 rounded-2xl text-[11px] font-semibold uppercase tracking-[0.06em] text-center leading-relaxed ${theme.warningBanner}`}
          >
            {loginError}
          </p>
        )}

        <div className="w-full mt-16 space-y-3">
          {savedAccounts.length > 0 && (
            <div className="space-y-2">
              <p
                className={`text-[10px] font-semibold uppercase tracking-[0.16em] px-1 ${theme.textMuted}`}
              >
                CONTINUE AS
              </p>
              <div className="space-y-2">
                {savedAccounts.map((profile) => (
                  <div
                    key={profile.email}
                    className="group w-full p-2.5 pr-2 rounded-2xl flex items-center justify-between gap-2 border transition-colors"
                    style={{
                      backgroundColor: 'var(--v-surface)',
                      borderColor: 'var(--v-subtle-border)'
                    }}
                  >
                    <button
                      type="button"
                      onClick={() => onGoogleLogin(profile.email)}
                      className="flex flex-1 items-center gap-3 min-w-0 text-left cursor-pointer active:scale-[0.99] transition-transform"
                    >
                      {profile.avatar ? (
                        <img
                          src={profile.avatar}
                          alt={profile.name}
                          className="w-9 h-9 rounded-full object-cover shrink-0 border"
                          style={{ borderColor: 'var(--v-subtle-border)' }}
                          referrerPolicy="no-referrer"
                        />
                      ) : (
                        <div
                          className={`w-9 h-9 rounded-full font-display font-bold text-xs flex items-center justify-center shrink-0 border ${theme.textPrimary}`}
                          style={{
                            backgroundColor: 'var(--v-elevated)',
                            borderColor: 'var(--v-subtle-border)'
                          }}
                        >
                          {String(profile.name || profile.email || 'U').charAt(0).toUpperCase()}
                        </div>
                      )}
                      <div className="min-w-0 flex-1 text-left">
                        <p className={`text-[12px] font-semibold uppercase tracking-[0.04em] truncate ${theme.textPrimary}`}>
                          {profile.name}
                        </p>
                        <p className={`text-[11px] truncate ${theme.textMuted}`}>{profile.email}</p>
                      </div>
                      <ArrowRight
                        className={`w-3.5 h-3.5 shrink-0 opacity-40 group-hover:opacity-80 group-hover:translate-x-0.5 transition-all ${theme.textSecondary}`}
                        aria-hidden="true"
                      />
                    </button>
                    <button
                      type="button"
                      aria-label={`Remove ${profile.email} from saved accounts`}
                      onClick={(e) => onRemoveSavedAccount(profile.email, e)}
                      className={`w-7 h-7 flex items-center justify-center rounded-xl shrink-0 opacity-60 hover:opacity-100 transition-opacity ${theme.textMuted} ${theme.expenseHoverText}`}
                      title="Remove saved account"
                    >
                      <X className="w-3.5 h-3.5" aria-hidden="true" />
                    </button>
                  </div>
                ))}
              </div>

              <div className="flex items-center gap-3 pt-3 pb-1">
                <div className="h-px flex-1" style={{ backgroundColor: 'var(--v-subtle-border)' }} />
                <span className={`text-[10px] font-semibold uppercase tracking-[0.16em] ${theme.textMuted}`}>OR</span>
                <div className="h-px flex-1" style={{ backgroundColor: 'var(--v-subtle-border)' }} />
              </div>
            </div>
          )}

          <button
            type="button"
            onClick={() => onGoogleLogin('')}
            className={`w-full h-[52px] px-5 rounded-2xl font-display font-bold text-[12px] uppercase tracking-[0.12em] flex items-center justify-center gap-3 cursor-pointer transition-all active:scale-[0.985] ${
              isDark
                ? 'bg-[#F8FAFC] text-[#0B0F19] hover:bg-white shadow-[0_10px_28px_-10px_rgba(0,0,0,0.65)]'
                : 'bg-[#111827] text-[#F8FAFC] hover:bg-[#1F2937] shadow-[0_10px_24px_-10px_rgba(17,24,39,0.4)]'
            }`}
          >
            <svg className="w-[18px] h-[18px] shrink-0" viewBox="0 0 24 24" aria-hidden="true">
              <path
                fill="#4285F4"
                d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17z"
              />
              <path
                fill="#34A853"
                d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.11-6.72-4.96H1.29v3.14C3.26 21.3 7.31 24 12 24z"
              />
              <path
                fill="#FBBC05"
                d="M5.28 14.24c-.24-.72-.38-1.49-.38-2.24s.14-1.52.38-2.24V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.99-3.14z"
              />
              <path
                fill="#EA4335"
                d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.99 3.14c.95-2.85 3.6-4.96 6.72-4.96z"
              />
            </svg>
            <span>{savedAccounts.length > 0 ? 'USE ANOTHER GOOGLE ACCOUNT' : 'CONTINUE WITH GOOGLE'}</span>
          </button>
        </div>
      </main>

      {/* Quiet bottom footer */}
      <footer className="relative z-10 w-full max-w-[356px] mx-auto pt-4 text-center">
        <p className={`text-[10px] font-semibold uppercase tracking-[0.12em] ${theme.textMuted}`}>
          PRIVATE BY DEFAULT ·{' '}
          <a
            href="/privacy.html"
            className={`hover:underline transition-colors ${theme.textSecondary}`}
          >
            PRIVACY
          </a>
          {' · '}
          <a
            href="mailto:kalppatel132008@gmail.com"
            className={`hover:underline transition-colors ${theme.textSecondary}`}
          >
            SUPPORT
          </a>
        </p>
      </footer>
    </div>
  );
}