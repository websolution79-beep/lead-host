"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { ChevronDown } from "lucide-react";
import { createPublicSupabaseClient } from "@/lib/supabase/client";
import type { GoldOffer } from "@/lib/domain/gold-marketplace-server";
import type { GoldStatus } from "@/lib/domain/gold-leads";

function useGoldApi() {
  const auth = useMemo(() => createPublicSupabaseClient().auth, []);
  return useMemo(() => async (query: string, body?: object, method = "PATCH") => {
    const { data } = await auth.getSession();
    if (!data.session) throw new Error("Accedi di nuovo per gestire i Lead GOLD.");
    const response = await fetch("/api/admin/marketplace-gold" + query, {
      cache: "no-store", method: body ? method : "GET",
      headers: { Authorization: `Bearer ${data.session.access_token}`, ...(body ? { "Content-Type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error ?? "Operazione GOLD non riuscita.");
    return result;
  }, [auth]);
}

export function AdminGoldContact({ memberId }: { memberId: string }) {
  const api = useGoldApi();
  const [number, setNumber] = useState("");
  const [feedback, setFeedback] = useState("");
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let active = true;
    api("?memberId=" + memberId).then(result => { if (active) { setNumber(result.number); setReady(true); } })
      .catch(error => { if (active) setFeedback(error.message); });
    return () => { active = false; };
  }, [api, memberId]);
  return <section className="my-4 grid gap-2 border-y border-slate-200 py-3">
    <label className="grid gap-1 text-sm font-semibold">WhatsApp professionale · Lead GOLD
      <input type="tel" className="form-input" placeholder="+39 333 123 4567" value={number} maxLength={40} disabled={!ready || busy}
        onChange={event => setNumber(event.target.value)} />
    </label>
    <div><button type="button" className="btn btn-secondary" disabled={!ready || busy || !number.trim()} onClick={async () => {
      setBusy(true); setFeedback("");
      try { await api("", { action: "contact", memberId, number }); setFeedback("Numero WhatsApp salvato."); }
      catch (error) { setFeedback((error as Error).message); }
      finally { setBusy(false); }
    }}>Salva numero WhatsApp</button></div>
    {feedback && <p role="status" className="text-sm">{feedback}</p>}
  </section>;
}

export function AdminGoldOffer({ ownerRequestId, initialTitle = "", initialDescription = "", onSaved, collapsible = false }: {
  ownerRequestId: string; initialTitle?: string; initialDescription?: string; onSaved?: () => void; collapsible?: boolean;
}) {
  const router = useRouter();
  const api = useGoldApi();
  const [offer, setOffer] = useState<GoldOffer | null>(null);
  const [referents, setReferents] = useState<{ id: string; name: string }[]>([]);
  const [title, setTitle] = useState(initialTitle);
  const [description, setDescription] = useState(initialDescription);
  const [memberId, setMemberId] = useState("");
  const [status, setStatus] = useState<GoldStatus>("available");
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [error, setError] = useState("");
  const [hasOpened, setHasOpened] = useState(false);
  useEffect(() => {
    if (collapsible && !hasOpened) return;
    let active = true;
    api("?ownerRequestId=" + ownerRequestId).then(result => {
      if (!active) return;
      const current = result.offer as GoldOffer | null;
      setOffer(current); setReferents(result.referents);
      setTitle(current?.title ?? initialTitle); setDescription(current?.public_description ?? initialDescription);
      setMemberId(current?.member_id ?? result.suggestedId ?? ""); setStatus(current?.status ?? "available"); setReady(true);
    }).catch(error => { if (active) setError(error.message); });
    return () => { active = false; };
  }, [api, ownerRequestId, initialTitle, initialDescription, collapsible, hasOpened]);
  const titleLabel = "Lead GOLD · Trattativa privata";
  const panelClass = "my-4 rounded-lg border border-amber-400 bg-amber-50/40";
  const fields = <>
    <fieldset className="grid gap-3" disabled={!ready || busy}>
      <label className="grid gap-1 text-sm font-semibold">Titolo pubblico<input className="form-input" value={title} maxLength={180} onChange={e => setTitle(e.target.value)} /></label>
      <label className="grid gap-1 text-sm font-semibold">Descrizione pubblica
        <textarea className="form-input min-h-24" value={description} maxLength={2000}
          placeholder="Descrivi l'immobile senza inserire recapiti o indirizzo preciso." onChange={e => setDescription(e.target.value)} />
      </label>
      <label className="grid gap-1 text-sm font-semibold">Referente WhatsApp<select className="form-input" value={memberId} onChange={e => setMemberId(e.target.value)}>
        <option value="">Seleziona un referente</option>
        {offer && !referents.some(item => item.id === offer.member_id) && <option value={offer.member_id} disabled>Referente non disponibile</option>}
        {referents.map(item => <option value={item.id} key={item.id}>{item.name}</option>)}
      </select></label>
      {offer && <label className="grid gap-1 text-sm font-semibold">Stato<select className="form-input" value={status} onChange={e => setStatus(e.target.value as GoldStatus)}>
        <option value="available">Disponibile</option><option value="assigned">Assegnato</option><option value="withdrawn">Ritirato</option>
      </select></label>}
      {!referents.length && ready && <p className="text-sm text-amber-900">Configura un numero WhatsApp professionale in Team.</p>}
    </fieldset>
    <div className="flex flex-wrap gap-2">
      <button type="button" className="btn btn-primary" disabled={!ready || busy || title.trim().length < 2 || description.trim().length < 3 || !memberId}
        onClick={async () => {
          if (!offer && !window.confirm("Pubblicare il Lead GOLD senza inviare notifiche?")) return;
          setBusy(true); setFeedback(""); setError("");
          try {
            const result = await api("", { action: "offer", ownerRequestId, memberId, title, description, status });
            setOffer(result.offer); setFeedback(offer ? "Lead GOLD aggiornato." : "Lead GOLD pubblicato. Nessuna notifica inviata.");
            if (onSaved) onSaved();
            else router.refresh();
          } catch (error) { setError((error as Error).message); }
          finally { setBusy(false); }
        }}>{offer ? "Salva Lead GOLD" : "Pubblica Lead GOLD"}</button>
      {offer?.status === "available" && <button type="button" className="btn btn-secondary" disabled={busy} onClick={async () => {
        if (!window.confirm("Inviare ora il Lead GOLD al canale Telegram?")) return;
        setBusy(true); setFeedback(""); setError("");
        try { await api("", { ownerRequestId }, "POST"); setFeedback("Lead GOLD inviato su Telegram."); }
        catch (error) { setError((error as Error).message); }
        finally { setBusy(false); }
      }}>Invia a Telegram</button>}
    </div>
    {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
    {feedback && <p role="status" className="text-sm text-emerald-800">{feedback}</p>}
  </>;

  if (!collapsible) return <section className={`${panelClass} grid gap-3 p-4`}>
    <h3 className="font-bold text-amber-950">{titleLabel}</h3>
    {fields}
  </section>;

  return <details className={`${panelClass} group`} onToggle={event => {
    if (event.currentTarget.open) setHasOpened(true);
  }}>
    <summary className="flex min-h-12 cursor-pointer list-none items-center justify-between gap-3 rounded-lg px-4 py-3 font-bold text-amber-950 focus-visible:outline-2 focus-visible:outline-amber-700 [&::-webkit-details-marker]:hidden">
      {titleLabel}
      <ChevronDown size={18} aria-hidden="true" className="shrink-0 group-open:rotate-180" />
    </summary>
    {hasOpened && <div className="grid gap-3 px-4 pb-4">{fields}</div>}
  </details>;
}
