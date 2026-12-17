'use client';

import { ReactNode, useEffect, useId, useRef } from 'react';

interface ModalProps {
  title: string;
  children: ReactNode;
  onClose: () => void;
}

export default function Modal({ title, children, onClose }: ModalProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  // Only explicit close controls dismiss a partially completed form.
  return (
    <dialog ref={ref} aria-labelledby={titleId} onCancel={e => e.preventDefault()} className="cf-dialog">
      <div className="sticky z-10 top-0 flex items-center justify-between px-4 py-2 border-b border-gray-700 bg-gray-900">
        <h3 id={titleId} className="font-semibold">{title}</h3>
        <button type="button" aria-label="Close" onClick={onClose} className="shrink-0 w-11 text-xl text-gray-300">×</button>
      </div>
      {children}
    </dialog>
  );
}
