import React from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import { cn } from '@/lib/utils';

interface ModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  maxWidthClass?: string;
  children: React.ReactNode;
}

export const Modal: React.FC<ModalProps> = ({
  open,
  onOpenChange,
  title,
  description,
  maxWidthClass = 'max-w-lg',
  children
}) => {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="radix-overlay fixed inset-0 z-50 bg-zinc-950/60 backdrop-blur-[3px]" />
        <Dialog.Content
          className={cn(
            'radix-modal fixed z-50 left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2',
            'w-[calc(100vw-1.5rem)] max-h-[88vh] overflow-y-auto',
            'rounded-2xl border border-zinc-200 dark:border-white/12',
            'bg-white dark:bg-[#111115] text-zinc-900 dark:text-zinc-50',
            'shadow-2xl shadow-black/25 p-5 focus:outline-none',
            maxWidthClass
          )}
        >
          <div className="flex items-start justify-between gap-3 pb-3 mb-4 border-b border-zinc-100 dark:border-white/8">
            <div className="min-w-0">
              <Dialog.Title className="text-base font-bold tracking-tight text-zinc-950 dark:text-white">
                {title}
              </Dialog.Title>
              {description && (
                <Dialog.Description className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5">
                  {description}
                </Dialog.Description>
              )}
            </div>
            <Dialog.Close asChild>
              <button
                type="button"
                aria-label="Đóng hộp thoại"
                className="w-8 h-8 rounded-xl inline-flex items-center justify-center text-zinc-500 hover:text-zinc-900 dark:hover:text-white hover:bg-zinc-100 dark:hover:bg-white/10 transition cursor-pointer shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </Dialog.Close>
          </div>
          {children}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
};
