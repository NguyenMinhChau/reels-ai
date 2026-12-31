import React from 'react';
import { AlertCircle, CheckCircle2, Info, TriangleAlert, X } from 'lucide-react';
import { useStudioStore } from '@/store/useStudioStore';
import { cn } from '@/lib/utils';

export const ToastContainer: React.FC = () => {
  const toasts = useStudioStore((s) => s.toasts);
  const dismissToast = useStudioStore((s) => s.dismissToast);

  if (toasts.length === 0) return null;

  return (
    <div
      aria-live="polite"
      className="fixed bottom-20 lg:bottom-5 right-3 left-3 sm:left-auto sm:right-5 sm:w-96 z-[70] flex flex-col gap-2 pointer-events-none"
    >
      {toasts.map((t) => {
        const icon =
          t.type === 'success' ? (
            <CheckCircle2 className="w-4 h-4 text-emerald-500 shrink-0" />
          ) : t.type === 'error' ? (
            <AlertCircle className="w-4 h-4 text-rose-500 shrink-0" />
          ) : t.type === 'warning' ? (
            <TriangleAlert className="w-4 h-4 text-amber-500 shrink-0" />
          ) : (
            <Info className="w-4 h-4 text-indigo-500 shrink-0" />
          );

        return (
          <div
            key={t.id}
            className={cn(
              'animate-toast-in pointer-events-auto flex items-center justify-between gap-2.5 px-3.5 py-2.5 rounded-2xl shadow-xl border text-xs font-medium',
              'bg-white/95 dark:bg-[#141419]/95 text-zinc-900 dark:text-zinc-50 border-zinc-200 dark:border-white/12'
            )}
          >
            <div className="flex items-center gap-2.5 min-w-0">
              {icon}
              <span className="leading-snug break-words">{t.message}</span>
            </div>
            <div className="flex items-center gap-1 shrink-0">
              {t.actionLabel && t.onAction && (
                <button
                  type="button"
                  onClick={() => {
                    t.onAction?.();
                    dismissToast(t.id);
                  }}
                  className="px-2 py-1 rounded-lg bg-indigo-500/15 text-indigo-600 dark:text-indigo-300 font-bold hover:bg-indigo-500/25 cursor-pointer"
                >
                  {t.actionLabel}
                </button>
              )}
              <button
                type="button"
                aria-label="Đóng thông báo"
                onClick={() => dismissToast(t.id)}
                className="p-1 rounded-lg text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        );
      })}
    </div>
  );
};
