// First run, import and unlock.
import { useState } from 'react';
import { cryptoAvailable } from '../wallet/vault';
import { decodeRecoveryKey } from '../wallet/codec';
import { createAccount, importAccount, isOwnerEmail, unlock, validName } from './game';
import { Btn, Field, Password, Toggle, useSubmit } from './common';
import { Mark, Wordmark } from './icons';
import { set, useStore } from './store';

const MIN = 8;

export function Gate() {
  const session = useStore((s) => s.session);
  const [importing, setImporting] = useState(false);
  return (
    <main className="gate">
      <div className="gate-brand"><Mark size={64} /><h1><Wordmark /></h1></div>
      {!cryptoAvailable()
        ? <div className="notice bad" role="alert">Your account key can only be stored safely over https:// or on localhost. Open this page from one of those.</div>
        : session === 'locked' ? <Unlock /> : importing ? <Import back={() => setImporting(false)} /> : <Create toImport={() => setImporting(true)} />}
    </main>
  );
}

const Stay = ({ v, on }: { v: boolean; on(v: boolean): void }) => <Toggle label="Stay unlocked in this tab" checked={v} onChange={on} />;

function Create({ toImport }: { toImport(): void }) {
  const [name, setName] = useState(''); const [pw, setPw] = useState(''); const [stay, setStay] = useState(false);
  const [email, setEmail] = useState(''); const [code, setCode] = useState('');
  const taken = useStore((x) => !!x.status?.owner);
  useStore((x) => x.status?.ownerEmailHash); // the email can be typed before the node answers
  const owner = isOwnerEmail(email);
  const s = useSubmit(() => createAccount(name, pw, stay, owner ? { email, code } : null));
  return (
    <form className="gate-form" onSubmit={(e) => { e.preventDefault(); s.run(); }}>
      <Field label="Player name" hint="3 to 16 letters, digits or underscores" error={name && !/^\w*$/.test(name) ? 'Letters, digits and underscores only' : null}>
        {(id, d) => <input id={id} aria-describedby={d} value={name} onChange={(e) => setName(e.target.value)} maxLength={16} autoComplete="username" spellCheck={false} autoFocus />}
      </Field>
      <Password label="Password" value={pw} onChange={setPw} hint={`At least ${MIN} characters. Locks your key in this browser.`} isNew />
      <Field label="Email (optional)" hint="Only the game owner needs this. It stays in your browser." error={owner && taken ? 'The owner account already exists. Use its recovery key instead.' : null}>
        {(id, d) => <input id={id} aria-describedby={d} type="email" value={email} onChange={(e) => { setEmail(e.target.value); s.clear(); }} autoComplete="email" spellCheck={false} />}
      </Field>
      {owner && !taken && <OwnerCode value={code} onChange={(v) => { setCode(v); s.clear(); }} />}
      <Stay v={stay} on={setStay} />
      {s.error && <p className="error" role="alert">{s.error}</p>}
      <Btn tone="brass" type="submit" className="big" busy={s.busy} disabled={!validName(name) || pw.length < MIN || (owner && (taken || !code.trim()))}>Create account</Btn>
      <Btn tone="quiet" onClick={toImport}>I have a recovery key</Btn>
    </form>
  );
}

export const OwnerCode = ({ value, onChange }: { value: string; onChange(v: string): void }) => (
  <Field label="Owner setup code" hint="In the file owner.code, in the node's data folder">
    {(id, d) => <input id={id} aria-describedby={d} className="mono" value={value} onChange={(e) => onChange(e.target.value)} maxLength={40} autoComplete="off" spellCheck={false} />}
  </Field>
);

function Import({ back }: { back(): void }) {
  const [key, setKey] = useState(''); const [pw, setPw] = useState(''); const [stay, setStay] = useState(false);
  let bad: string | null = null;
  try { if (key.trim()) decodeRecoveryKey(key); } catch (e) { bad = (e as Error).message; }
  const s = useSubmit(() => importAccount(decodeRecoveryKey(key), pw, stay));
  return (
    <form className="gate-form" onSubmit={(e) => { e.preventDefault(); s.run(); }}>
      <Field label="Recovery key" hint="72 characters" error={bad}>
        {(id, d) => <textarea id={id} aria-describedby={d} aria-invalid={!!bad} rows={3} value={key} onChange={(e) => setKey(e.target.value)} spellCheck={false} autoComplete="off" autoFocus className="mono" />}
      </Field>
      <Password label="New password" value={pw} onChange={setPw} hint={`At least ${MIN} characters. Locks your key in this browser.`} isNew />
      <Stay v={stay} on={setStay} />
      {s.error && <p className="error" role="alert">{s.error}</p>}
      <Btn tone="brass" type="submit" className="big" busy={s.busy} disabled={!key.trim() || !!bad || pw.length < MIN}>Import account</Btn>
      <Btn tone="quiet" onClick={back}>Create a new account instead</Btn>
    </form>
  );
}

function Unlock() {
  const vault = useStore((s) => s.vault)!;
  const [pw, setPw] = useState(''); const [stay, setStay] = useState(false);
  const s = useSubmit(() => unlock(pw, stay));
  return (
    <form className="gate-form" onSubmit={(e) => { e.preventDefault(); s.run(); }}>
      <p className="gate-hello">{vault.name || 'Welcome back'}</p>
      <input type="text" className="sr" value={vault.name} readOnly autoComplete="username" tabIndex={-1} aria-hidden="true" />
      <Password label="Password" value={pw} onChange={(v) => { setPw(v); s.clear(); }} error={s.error} autoFocus />
      <Stay v={stay} on={setStay} />
      <Btn tone="brass" type="submit" className="big" busy={s.busy} disabled={!pw}>Unlock</Btn>
      <Btn tone="quiet" onClick={() => set({ dialog: { kind: 'forget' } })}>Use a different account</Btn>
    </form>
  );
}
