"use client";

import { useLayoutEffect, useRef } from "react";

export default function AutoTextarea({
  value,
  onChange,
  className,
  placeholder,
  disabled,
  minHeight = 54,
}: {
  value: string;
  onChange: (next: string) => void;
  className?: string;
  placeholder?: string;
  disabled?: boolean;
  minHeight?: number;
}) {
  const ref = useRef<HTMLTextAreaElement | null>(null);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.max(el.scrollHeight, minHeight)}px`;
  }, [value, minHeight]);

  return (
    <textarea
      ref={ref}
      className={className}
      value={value}
      placeholder={placeholder}
      disabled={disabled}
      rows={1}
      onChange={(e) => onChange(e.target.value)}
    />
  );
}
