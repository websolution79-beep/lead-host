"use client";

import { useState, type FormEvent } from "react";
import { Download, ExternalLink, FileUp, LoaderCircle, Paperclip, Trash2 } from "lucide-react";
import { MAX_PM_ATTACHMENTS, MAX_PM_ATTACHMENT_BYTES, PM_ATTACHMENT_LABELS, type PmAttachment, type PmAttachmentKind } from "@/lib/admin/pm-attachments";

export function AdminPmAttachments({ profileId, canWrite, canRemove, getAccessToken, onNdaChange }: {
  profileId: string;
  canWrite: boolean;
  canRemove: boolean;
  getAccessToken: () => Promise<string | undefined>;
  onNdaChange: (received: boolean) => void;
}) {
  const [attachments, setAttachments] = useState<PmAttachment[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [kind, setKind] = useState<PmAttachmentKind>("nda");
  const [removeId, setRemoveId] = useState<string | null>(null);
  const endpoint = `/api/admin/property-managers/${profileId}/attachments`;

  async function send(url: string, init?: RequestInit) {
    const token = await getAccessToken();
    if (!token) throw new Error("Sessione non disponibile. Accedi di nuovo.");
    const response = await fetch(url, { ...init, headers: { Authorization: `Bearer ${token}` }, cache: "no-store" });
    if (!response.ok) {
      const payload = await response.json().catch(() => null);
      throw new Error(payload?.error ?? (response.status === 413 ? "Il file non può superare 4 MB." : "Operazione non riuscita."));
    }
    return response;
  }

  async function load() {
    setLoading(true);
    setError("");
    try {
      const { attachments: next } = await (await send(endpoint)).json() as { attachments: PmAttachment[] };
      setAttachments(next);
      onNdaChange(next.some(file => file.kind === "nda"));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Allegati non disponibili.");
    } finally {
      setLoading(false);
    }
  }

  async function upload(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const body = new FormData(form);
    const file = body.get("file");
    if (!(file instanceof File) || !file.size || file.size > MAX_PM_ATTACHMENT_BYTES) {
      setError("Seleziona un file non superiore a 4 MB.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      await send(endpoint, { method: "POST", body });
      form.reset();
      await load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Caricamento non riuscito.");
    } finally {
      setBusy(false);
    }
  }

  async function remove(id: string) {
    setBusy(true);
    setError("");
    try {
      await send(`${endpoint}?attachment=${id}`, { method: "DELETE" });
      setRemoveId(null);
      await load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Rimozione non riuscita.");
    } finally {
      setBusy(false);
    }
  }

  async function openFile(file: PmAttachment, download: boolean) {
    const tab = download ? null : window.open("about:blank", "_blank");
    if (!download && !tab) {
      setError("Il browser ha bloccato la nuova scheda. Puoi scaricare il file.");
      return;
    }
    if (tab) tab.opener = null;
    setBusy(true);
    setError("");
    try {
      const response = await send(`${endpoint}?attachment=${file.id}${download ? "&download=1" : ""}`);
      const url = URL.createObjectURL(await response.blob());
      if (tab && !tab.closed) tab.location.replace(url);
      if (download) {
        const anchor = document.createElement("a");
        anchor.href = url;
        anchor.download = file.fileName;
        anchor.click();
      }
      window.setTimeout(() => URL.revokeObjectURL(url), 120000);
    } catch (cause) {
      tab?.close();
      setError(cause instanceof Error ? cause.message : "File non disponibile.");
    } finally {
      setBusy(false);
    }
  }

  return <details className="rounded-lg border border-slate-200 bg-white p-5"
    onToggle={event => { if (event.currentTarget.open && !attachments && !loading) void load(); }}>
    <summary className="cursor-pointer text-lg font-semibold text-ink">
      <Paperclip className="mr-2 inline text-green" size={18} aria-hidden="true" />Allegati
      {attachments ? <span className="ml-2 text-sm font-medium text-muted">{attachments.length}/{MAX_PM_ATTACHMENTS}</span> : null}
    </summary>
    <div className="mt-4 grid gap-4">
      {loading ? <p role="status" className="flex items-center gap-2 text-sm text-muted"><LoaderCircle size={16} className="animate-spin" />Caricamento allegati...</p> : null}
      {error ? <p role="alert" className="text-sm font-semibold text-red-700">{error}</p> : null}
      {!loading && !attachments && error ? <button className="btn btn-secondary justify-self-start" onClick={() => void load()} type="button">Riprova</button> : null}
      {attachments?.length === 0 && !loading ? <p className="text-sm text-muted">Nessun allegato.</p> : null}
      {attachments?.length ? <ul className="divide-y divide-slate-200">
        {attachments.map(file => <li key={file.id} className="grid gap-2 py-3">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0 flex-1">
              <p className="break-words font-semibold text-ink">{file.title}</p>
              <p className="break-words text-xs text-muted">{PM_ATTACHMENT_LABELS[file.kind]} · {file.fileName}</p>
              <p className="text-xs text-muted">{new Date(file.createdAt).toLocaleDateString("it-IT", { timeZone: "Europe/Rome" })}{file.uploadedBy ? ` · ${file.uploadedBy}` : ""}</p>
            </div>
            <div className="flex gap-1">
              <button className="icon-button" disabled={busy} type="button" aria-label="Apri allegato" title="Apri allegato" onClick={() => void openFile(file, false)}><ExternalLink size={16} /></button>
              <button className="icon-button" disabled={busy} type="button" aria-label="Scarica allegato" title="Scarica allegato" onClick={() => void openFile(file, true)}><Download size={16} /></button>
              {canRemove ? <button className="icon-button text-red-700" disabled={busy} type="button" aria-label="Rimuovi allegato" title="Rimuovi allegato" onClick={() => setRemoveId(file.id)}><Trash2 size={16} /></button> : null}
            </div>
          </div>
          {removeId === file.id && canRemove ? <div className="flex flex-wrap items-center gap-3 text-sm text-red-700">
            Rimuovere questo allegato?
            <button type="button" className="font-semibold underline" disabled={busy} onClick={() => void remove(file.id)}>Conferma rimozione</button>
            <button type="button" className="font-semibold underline" disabled={busy} onClick={() => setRemoveId(null)}>Annulla</button>
          </div> : null}
        </li>)}
      </ul> : null}
      {canWrite && attachments && attachments.length < MAX_PM_ATTACHMENTS ? <form onSubmit={upload} className="grid gap-3 border-t border-slate-200 pt-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="grid gap-1 text-sm font-semibold text-ink">Tipo
            <select className="form-input min-w-0" name="kind" value={kind} onChange={event => setKind(event.target.value as PmAttachmentKind)} disabled={busy}>
              <option value="nda">Accordo di riservatezza</option>
              <option value="other">Altro</option>
            </select>
          </label>
          <label className="grid gap-1 text-sm font-semibold text-ink">Titolo facoltativo
            <input className="form-input min-w-0" name="title" maxLength={100} disabled={busy} />
          </label>
        </div>
        <label className="grid gap-1 text-sm font-semibold text-ink">File (PDF, JPEG o PNG, max 4 MB)
          <input className="form-input w-full min-w-0" name="file" type="file" accept=".pdf,.jpeg,.jpg,.png" required disabled={busy} />
        </label>
        <button className="btn btn-secondary justify-self-start" type="submit" disabled={busy || loading}><FileUp size={16} />Carica allegato</button>
      </form> : null}
    </div>
  </details>;
}
