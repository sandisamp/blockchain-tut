import { useEffect, useId, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { audio } from '../audio/audio';
import { cardName, RANK_CHARS, rankOf, suitOf } from './cards';
import { chips } from './format';
import { I, SuitIcon } from './icons';
import { onSceneFrame } from './sceneHost';
import { set } from './store';

type BtnProps = ButtonHTMLAttributes<HTMLButtonElement> & { tone?: 'brass' | 'plain' | 'quiet' | 'danger'; busy?: boolean };
export function Btn({ tone = 'plain', busy, className = '', children, onClick, disabled, ...rest }: BtnProps) {
  return (
    <button type="button" {...rest} disabled={disabled || busy} aria-busy={busy || undefined} className={`btn ${tone} ${className}`} onClick={(e) => { audio.play('click'); onClick?.(e); }}>
      {children}{busy && <span className="spin" aria-hidden="true" />}
    </button>
  );
}
export function IconBtn({ label, children, className = '', ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) {
  return <button type="button" className={`icon-btn ${className}`} aria-label={label} title={label} {...rest}>{children}</button>;
}

export const MiniCard = ({ card, dim }: { card: number; dim?: boolean }) => (
  <span className={`mini ${suitOf(card) === 1 || suitOf(card) === 2 ? 'red' : ''} ${dim ? 'dim' : ''}`} role="img" aria-label={cardName(card)}>
    {RANK_CHARS[rankOf(card)]}<SuitIcon suit={suitOf(card)} />
  </span>
);
export const Amount = ({ v, decimals }: { v: string | bigint | undefined | null; decimals?: number }) => <span className="num">{chips(v, decimals)}</span>;

export function Field({ label, hint, error, children }: { label: string; hint?: ReactNode; error?: string | null; children: (id: string, describedBy: string) => ReactNode }) {
  const id = useId();
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {children(id, `${id}-d`)}
      <div id={`${id}-d`} className={error ? 'hint bad' : 'hint'} role={error ? 'alert' : undefined}>{error ?? hint}</div>
    </div>
  );
}
export function Password({ label, value, onChange, hint, error, isNew, autoFocus }: { label: string; value: string; onChange(v: string): void; hint?: string; error?: string | null; isNew?: boolean; autoFocus?: boolean }) {
  const [show, setShow] = useState(false);
  return (
    <Field label={label} hint={hint} error={error}>{(id, d) => (
      <div className="with-button">
        <input id={id} aria-describedby={d} type={show ? 'text' : 'password'} value={value} onChange={(e) => onChange(e.target.value)} autoComplete={isNew ? 'new-password' : 'current-password'} autoFocus={autoFocus} spellCheck={false} />
        <IconBtn label={show ? 'Hide password' : 'Show password'} onClick={() => setShow(!show)}>{show ? <I.eyeOff /> : <I.eye />}</IconBtn>
      </div>
    )}</Field>
  );
}
export function Toggle({ label, checked, onChange }: { label: ReactNode; checked: boolean; onChange(v: boolean): void }) {
  return <label className="toggle"><input type="checkbox" role="switch" checked={checked} onChange={(e) => onChange(e.target.checked)} /><span className="knob" aria-hidden="true" /><span>{label}</span></label>;
}

/** Native modal dialog: focus trap, inert background and Escape come with it. */
export function Modal({ title, children, onClose, wide }: { title: string; children: ReactNode; onClose?: () => void; wide?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  const close = onClose ?? (() => set({ dialog: null }));
  useEffect(() => { const d = ref.current!; if (!d.open) d.showModal(); return () => d.close(); }, []);
  return (
    <dialog ref={ref} className={wide ? 'modal wide' : 'modal'} aria-labelledby={id} onCancel={(e) => { e.preventDefault(); close(); }} onMouseDown={(e) => { if (e.target === ref.current) close(); }}>
      <div className="modal-in">
        <header><h2 id={id}>{title}</h2><IconBtn label="Close" onClick={close}><I.close /></IconBtn></header>
        {children}
      </div>
    </dialog>
  );
}

/** Runs an async submit with busy and error state. */
export function useSubmit(fn: () => Promise<void>): { busy: boolean; error: string | null; run(): void; clear(): void } {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  return {
    busy, error, clear: () => setError(null),
    run: () => {
      if (busy) return;
      setBusy(true); setError(null);
      fn().catch((e: unknown) => { if (alive.current) setError(e instanceof Error ? e.message : 'Something went wrong.'); }).finally(() => { if (alive.current) setBusy(false); });
    },
  };
}
export function useFrame(cb: () => void): void {
  const ref = useRef(cb);
  ref.current = cb;
  useEffect(() => onSceneFrame(() => ref.current()), []);
}
export async function copyText(text: string): Promise<boolean> { try { await navigator.clipboard.writeText(text); return true; } catch { return false; } }
export function CopyBtn({ text, label }: { text: string; label: string }) {
  const [done, setDone] = useState(false);
  return <IconBtn label={done ? 'Copied' : label} onClick={() => void copyText(text).then((ok) => { setDone(ok); setTimeout(() => setDone(false), 1500); })}>{done ? <I.check /> : <I.copy />}</IconBtn>;
}
