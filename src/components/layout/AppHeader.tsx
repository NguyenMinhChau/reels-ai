import React from 'react';
import {
  CalendarClock,
  Clapperboard,
  KeyRound,
  Mic,
  Moon,
  Sparkles,
  Sun,
  TrendingUp,
  Video,
  Volume2
} from 'lucide-react';
import { useStudioStore } from '@/store/useStudioStore';
import type { WorkspaceTab } from '@/types/studio';
import { cn } from '@/lib/utils';

const NAV_ITEMS: Array<{ id: WorkspaceTab; label: string; mobileLabel: string; icon: React.ComponentType<{ className?: string }> }> = [
  { id: 'studio', label: 'Studio AI', mobileLabel: 'Studio', icon: Clapperboard },
  { id: 'voice', label: 'VoiceStudio', mobileLabel: 'Giọng', icon: Volume2 },
  { id: 'seo', label: 'OpenSEO', mobileLabel: 'SEO', icon: TrendingUp },
  { id: 'cap', label: 'Cap Quay', mobileLabel: 'Quay', icon: Video },
  { id: 'planner', label: 'Lịch & Brand', mobileLabel: 'Series', icon: CalendarClock }
];

export const AppHeader: React.FC = () => {
  const activeTab = useStudioStore((s) => s.activeTab);
  const theme = useStudioStore((s) => s.theme);
  const busyTask = useStudioStore((s) => s.busyTask);
  const capabilities = useStudioStore((s) => s.capabilities);
  const geminiKey = useStudioStore((s) => s.geminiKey);
  const openaiKey = useStudioStore((s) => s.openaiKey);
  const plannerCount = useStudioStore((s) => s.plannerItems.length);
  const isBusy = Boolean(busyTask);

  const setActiveTab = useStudioStore((s) => s.setActiveTab);
  const toggleTheme = useStudioStore((s) => s.toggleTheme);
  const setSettingsOpen = useStudioStore((s) => s.setSettingsOpen);
  const setWhisprOpen = useStudioStore((s) => s.setWhisprOpen);

  const aiReady = Boolean(
    capabilities.geminiConfigured ||
      capabilities.openaiConfigured ||
      geminiKey.trim() ||
      openaiKey.trim()
  );

  return (
    <>
      <header className="sticky top-0 z-40 border-b border-zinc-200/80 dark:border-white/10 bg-white/90 dark:bg-[#09090b]/90 md:backdrop-blur-md">
        <div className="max-w-[1440px] mx-auto px-3 sm:px-6 h-14 flex items-center justify-between gap-2">
          {/* Brand Logo */}
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-indigo-600 via-violet-600 to-orange-500 p-0.5 shadow-sm shrink-0">
              <div className="w-full h-full rounded-[10px] overflow-hidden bg-zinc-950 flex items-center justify-center">
                <Sparkles className="w-4 h-4 text-white" />
              </div>
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <span className="font-extrabold text-sm sm:text-base tracking-tight text-zinc-950 dark:text-white truncate">
                  ReelFlow
                </span>
                <span className="hidden sm:inline-flex px-1.5 py-0.5 rounded-md bg-indigo-500/12 text-indigo-600 dark:text-indigo-300 font-mono text-[10px] font-bold">
                  STUDIO
                </span>
              </div>
              <p className="hidden md:block text-[11px] text-zinc-500 dark:text-zinc-400 truncate">
                AI Video • VoiceStudio • OpenSEO • Cap • Whispr
              </p>
            </div>
          </div>

          {/* Desktop Capsule Nav */}
          <nav
            aria-label="Điều hướng chính"
            className="hidden lg:flex items-center gap-1 p-1 rounded-2xl bg-zinc-100/90 dark:bg-white/6 border border-zinc-200/70 dark:border-white/8"
          >
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  disabled={isBusy}
                  onClick={() => setActiveTab(item.id)}
                  className={cn(
                    'h-8 px-3 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 transition-all duration-150 cursor-pointer active:scale-[0.97] disabled:opacity-50 disabled:pointer-events-none',
                    active
                      ? 'bg-white dark:bg-zinc-800 text-zinc-950 dark:text-white shadow-sm'
                      : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100'
                  )}
                >
                  <Icon className={cn('w-3.5 h-3.5', active && 'text-indigo-500 dark:text-indigo-400')} />
                  <span>{item.label}</span>
                  {item.id === 'planner' && plannerCount > 0 && (
                    <span className="px-1.5 py-0.2 rounded-full bg-indigo-500/15 text-indigo-600 dark:text-indigo-300 font-mono text-[10px]">
                      {plannerCount}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>

          {/* Right Quick Actions */}
          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            <button
              type="button"
              disabled={isBusy}
              onClick={() => setWhisprOpen(true)}
              title="OpenWhispr — Nói thành kịch bản (Alt+V)"
              className="h-8 px-2.5 sm:px-3 rounded-xl bg-gradient-to-r from-orange-500 to-amber-500 text-white text-xs font-bold inline-flex items-center gap-1.5 shadow-sm shadow-orange-500/25 hover:brightness-110 active:scale-[0.97] transition cursor-pointer disabled:opacity-50 disabled:pointer-events-none"
            >
              <Mic className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Whispr</span>
            </button>

            <button
              type="button"
              disabled={isBusy}
              onClick={() => setSettingsOpen(true)}
              className={cn(
                'h-8 px-2.5 rounded-xl border text-xs font-semibold inline-flex items-center gap-1.5 transition cursor-pointer active:scale-[0.97] disabled:opacity-50 disabled:pointer-events-none',
                aiReady
                  ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                  : 'border-zinc-200 dark:border-white/12 bg-white dark:bg-zinc-900 text-zinc-700 dark:text-zinc-300 hover:border-indigo-400'
              )}
            >
              <span className={cn('w-2 h-2 rounded-full', aiReady ? 'bg-emerald-500' : 'bg-amber-500')} />
              <KeyRound className="w-3.5 h-3.5 sm:hidden" />
              <span className="hidden sm:inline">{aiReady ? 'AI Env OK' : 'Trạng thái AI'}</span>
            </button>

            <button
              type="button"
              onClick={toggleTheme}
              aria-label="Đổi giao diện Sáng / Tối"
              className="w-8 h-8 rounded-xl border border-zinc-200 dark:border-white/12 bg-white dark:bg-zinc-900 inline-flex items-center justify-center text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800 transition active:scale-[0.95] cursor-pointer"
            >
              {theme === 'dark' ? <Sun className="w-4 h-4 text-amber-400" /> : <Moon className="w-4 h-4" />}
            </button>
          </div>
        </div>
      </header>

      {/* Mobile Bottom Tab Bar */}
      <nav
        aria-label="Điều hướng mobile"
        className="lg:hidden fixed bottom-0 left-0 right-0 z-40 border-t border-zinc-200 dark:border-white/10 bg-white/95 dark:bg-[#09090b]/95 px-1.5 py-1.5 flex items-center justify-between gap-1"
        style={{ paddingBottom: 'max(0.375rem, env(safe-area-inset-bottom))' }}
      >
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const active = activeTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              disabled={isBusy}
              onClick={() => setActiveTab(item.id)}
              className={cn(
                'flex-1 min-w-0 flex flex-col items-center justify-center gap-0.5 px-1 py-1 rounded-xl text-[10px] font-semibold transition cursor-pointer disabled:opacity-50 disabled:pointer-events-none',
                active
                  ? 'text-indigo-600 dark:text-indigo-400 bg-indigo-500/10'
                  : 'text-zinc-500 dark:text-zinc-400'
              )}
            >
              <Icon className="w-4 h-4 shrink-0" />
              <span className="leading-tight whitespace-nowrap">{item.mobileLabel}</span>
            </button>
          );
        })}
      </nav>
    </>
  );
};
