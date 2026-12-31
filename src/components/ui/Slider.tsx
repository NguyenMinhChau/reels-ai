import React from 'react';
import * as SliderPrimitive from '@radix-ui/react-slider';
import { cn } from '@/lib/utils';

interface SliderProps {
  value: number;
  min?: number;
  max?: number;
  step?: number;
  onValueChange: (val: number) => void;
  onValueCommit?: (val: number) => void;
  className?: string;
  ariaLabel?: string;
  disabled?: boolean;
}

export const Slider: React.FC<SliderProps> = ({
  value,
  min = 0,
  max = 100,
  step = 1,
  onValueChange,
  onValueCommit,
  className,
  ariaLabel,
  disabled = false
}) => {
  return (
    <SliderPrimitive.Root
      aria-label={ariaLabel}
      value={[value]}
      min={min}
      max={max}
      step={step}
      disabled={disabled}
      onValueChange={(vals) => onValueChange(vals[0] ?? min)}
      onValueCommit={onValueCommit ? (vals) => onValueCommit(vals[0] ?? min) : undefined}
      className={cn(
        'relative flex items-center select-none touch-none w-full h-5 cursor-pointer',
        disabled && 'opacity-50 pointer-events-none',
        className
      )}
    >
      <SliderPrimitive.Track className="relative grow rounded-full h-1.5 bg-zinc-200 dark:bg-white/15 overflow-hidden">
        <SliderPrimitive.Range className="absolute h-full rounded-full bg-gradient-to-r from-indigo-500 to-orange-500" />
      </SliderPrimitive.Track>
      <SliderPrimitive.Thumb className="block w-3.5 h-3.5 rounded-full bg-white border-2 border-indigo-600 shadow-md transition-transform hover:scale-125 focus:outline-none focus:ring-2 focus:ring-indigo-500/40" />
    </SliderPrimitive.Root>
  );
};
