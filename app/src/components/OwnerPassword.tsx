"use client";
import { useEffect, useState, type FormEvent } from "react";
import { invoke } from "../lib/invoke";
import { useLock } from "./Lock";
import { useRole } from "./Team";
import { useToast } from "./Toasts";

const MIN = 8;

function PasswordField({ label, value, onChange, autoFocus, current }: { label: string; value: string; onChange: (v: string) => void; autoFocus?: boolean; current?: boolean }) {
  return (
    <label className="field">
      <span className="field-label">{label}</span>
      <input type="password" autoComplete={current ? "off" : "new-password"} autoFocus={autoFocus} value={value} onChange={(e) => onChange(e.target.value)} />
    </label>
  );
}

/** Creates, changes or removes the owner's password. */
function PasswordForm({ remove, onDone, onCancel }: { remove?: boolean; onDone: () => void; onCancel: () => void }) {
  const { view, reload } = useLock();
  const toast = useToast();
  // Fixed when the form opens: a refresh must not add or take away a field.
  const [has] = useState(!!view?.hasPassword);
  const [current, setCurrent] = useState("");
  const [password, setPassword] = useState("");
  const [repeat, setRepeat] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    if (!remove && [...password].length < MIN) return setError(`Use pelo menos ${MIN} caracteres.`);
    if (!remove && password !== repeat) return setError("As duas senhas estão diferentes. Digite de novo.");
    setBusy(true);
    setError(null);
    try {
      await invoke("set_owner_password", { current: has ? current : null, password: remove ? null : password });
      await reload();
      toast("ok", remove ? "Senha removida." : has ? "Senha trocada." : "Senha criada.");
      onDone();
    } catch (err) {
      setError(String(err));
      setBusy(false);
    }
  };
  return (
    <form className="password-form" onSubmit={submit}>
      {has && <PasswordField label="Senha atual" value={current} onChange={setCurrent} autoFocus current />}
      {!remove && (
        <>
          <PasswordField label={`${has ? "Nova senha" : "Senha"} (pelo menos ${MIN} caracteres)`} value={password} onChange={setPassword} autoFocus={!has} />
          <PasswordField label="Repita a senha" value={repeat} onChange={setRepeat} />
        </>
      )}
      {error && <p className="error" role="alert">{error}</p>}
      <div className="actions start">
        <button type="submit" className="btn btn-primary" disabled={busy || (has && !current) || (!remove && (!password || !repeat))}>
          {busy ? "Salvando…" : remove ? "Remover senha" : has ? "Trocar senha" : "Criar senha"}
        </button>
        <button type="button" className="btn" onClick={onCancel}>Cancelar</button>
      </div>
    </form>
  );
}

/** Preferences: the password that protects the team's computers. Only the central sets it. */
export function OwnerPassword({ onPasteInvite }: { onPasteInvite: () => void }) {
  const role = useRole();
  if (role === "personal") return null;
  return (
    <section className="password-pref" aria-labelledby="password-title">
      {role === "hub" ? <TeamPassword /> : <ThisComputer onPasteInvite={onPasteInvite} />}
    </section>
  );
}

function TeamPassword() {
  const { view } = useLock();
  const [form, setForm] = useState<"set" | "remove" | null>(null);
  if (!view) return null;
  const has = view.hasPassword;
  return (
    <>
      <strong id="password-title">Senha dos computadores do time</strong>
      <p className="muted small">
        {has ? "Quem usa um computador do time precisa desta senha para mudar ou fechar o TwinFolders." : "Sem senha, quem usa um computador do time pode mudar ou fechar o TwinFolders."}
      </p>
      <p className="muted small">A senha vai junto nos novos convites. Os computadores que já estão no time continuam com a que têm: para trocar, gere um convite novo, sem marcar pastas, e cole-o em cada um.</p>
      <p className="muted small">Guarde bem a senha: o TwinFolders não consegue recuperar uma senha esquecida.</p>
      {form ? (
        <PasswordForm key={form} remove={form === "remove"} onDone={() => setForm(null)} onCancel={() => setForm(null)} />
      ) : (
        <div className="actions start">
          <button type="button" className="btn" onClick={() => setForm("set")}>{has ? "Trocar senha" : "Criar senha"}</button>
          {has && <button type="button" className="btn" onClick={() => setForm("remove")}>Remover senha</button>}
        </div>
      )}
    </>
  );
}

function ThisComputer({ onPasteInvite }: { onPasteInvite: () => void }) {
  const { view, locked, guard, reload } = useLock();
  const toast = useToast();
  // The Windows prompt answers outside the app: look until it is done.
  const [prompted, setPrompted] = useState(false);
  const watching = prompted && !view?.byAdmin;
  useEffect(() => {
    if (!watching) return;
    const t = setInterval(reload, 3000);
    return () => clearInterval(t);
  }, [watching, reload]);
  if (!view) return null;
  const protect = async () => {
    try {
      await invoke("protect_computer");
      setPrompted(true);
      await reload();
    } catch (e) {
      toast("error", `Não foi possível reforçar a proteção: ${e}`);
    }
  };
  return (
    <>
      <strong id="password-title">Senha da central</strong>
      <p className="muted small">
        {!view.hasPassword
          ? "Este computador está sem senha: quem o usa pode mudar ou fechar o TwinFolders."
          : locked
            ? "Este computador está protegido: mudar ou fechar o TwinFolders pede a senha."
            : "Este computador tem senha e está desbloqueado por enquanto."}
      </p>
      {watching && <p className="small" role="status">Responda ao pedido do Windows para concluir a proteção.</p>}
      {view.byAdmin ? (
        // An invite cannot change it any more, so none is offered.
        <p className="small">
          O administrador do Windows também protege este computador. Para trocar a senha, ele precisa antes rodar <code>protect-windows.ps1 -Undo</code>.
        </p>
      ) : (
        <>
          <p className="muted small">Para criar ou trocar a senha deste computador, cole aqui um convite novo da central.</p>
          <div className="actions start">
            <button type="button" className="btn" onClick={() => guard(onPasteInvite)}>Colar convite novo</button>
            {view.canProtect && <button type="button" className="btn" onClick={() => guard(protect)}>Reforçar com o administrador do Windows</button>}
          </div>
        </>
      )}
    </>
  );
}

/** Central, before an invite: without a password the team's computers are open. */
export function NoPasswordNotice({ onCreated }: { onCreated: () => void }) {
  const role = useRole();
  const { view } = useLock();
  const [creating, setCreating] = useState(false);
  if (role !== "hub" || !view || view.hasPassword) return null;
  return (
    <div className="notice notice-wait no-password">
      <strong>Falta criar a senha dos computadores do time</strong>
      <p>Sem ela, quem receber o convite pode mudar ou fechar o TwinFolders no próprio computador. A senha vai junto no convite, e o TwinFolders não consegue recuperá-la se for esquecida.</p>
      {creating ? (
        <PasswordForm onDone={onCreated} onCancel={() => setCreating(false)} />
      ) : (
        <button type="button" className="btn" onClick={() => setCreating(true)}>Criar senha agora</button>
      )}
    </div>
  );
}
