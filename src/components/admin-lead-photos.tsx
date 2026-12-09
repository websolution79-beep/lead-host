"use client";

import { useCallback, useEffect, useRef, useState, type ChangeEvent } from "react";
import { Camera, ChevronDown, Download, ImageIcon, Plus, X } from "lucide-react";
import { LEAD_PHOTO_LONG_EDGE, MAX_LEAD_PHOTO_BYTES, MAX_LEAD_PHOTOS, type LeadPhoto } from "@/lib/admin/lead-photos";

type Props = {
  ownerRequestId: string;
  canUpload: boolean;
  getAccessToken: () => Promise<string | null>;
};

export function AdminLeadPhotos({ ownerRequestId, canUpload, getAccessToken }: Props) {
  const [opened, setOpened] = useState(false);
  const [photos, setPhotos] = useState<LeadPhoto[] | null>(null);
  const [listError, setListError] = useState("");
  const [uploadError, setUploadError] = useState("");
  const [uploading, setUploading] = useState(false);
  const [reload, setReload] = useState(0);
  const [view, setView] = useState<{ index: number; url?: string; error?: string } | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const mediaUrl = useRef<string | null>(null);
  const mediaRequest = useRef<AbortController | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const endpoint = `/api/admin/leads/${ownerRequestId}/photos`;

  const request = useCallback(async (suffix = "", init?: RequestInit) => {
    const token = await getAccessToken();
    if (!token) throw new Error("Sessione non disponibile. Accedi di nuovo e riprova.");
    const headers = new Headers(init?.headers);
    headers.set("Authorization", `Bearer ${token}`);
    const response = await fetch(endpoint + suffix, { ...init, headers, cache: "no-store" });
    if (!response.ok) {
      const body = await response.json().catch(() => null);
      throw new Error(body?.error ?? "Foto non disponibile. Riprova.");
    }
    return response;
  }, [endpoint, getAccessToken]);

  useEffect(() => {
    if (!opened) return;
    const controller = new AbortController();
    void request("", { signal: controller.signal }).then(async response => {
      const result = await response.json() as { photos: LeadPhoto[] };
      if (!controller.signal.aborted) {
        setListError("");
        setPhotos(result.photos);
      }
    }).catch(error => {
      if (!controller.signal.aborted) setListError(error.message);
    });
    return () => controller.abort();
  }, [opened, reload, request]);

  const releaseMedia = useCallback(() => {
    mediaRequest.current?.abort();
    mediaRequest.current = null;
    if (mediaUrl.current) URL.revokeObjectURL(mediaUrl.current);
    mediaUrl.current = null;
  }, []);

  useEffect(() => releaseMedia, [releaseMedia]);

  async function upload(event: ChangeEvent<HTMLInputElement>) {
    const selected = Array.from(event.target.files ?? []);
    event.target.value = "";
    if (!photos || uploading || !selected.length) return;
    if (selected.length > MAX_LEAD_PHOTOS - photos.length) {
      setUploadError(`Puoi aggiungere ancora ${MAX_LEAD_PHOTOS - photos.length} foto.`);
      return;
    }
    setUploading(true);
    setUploadError("");
    const failed: string[] = [];
    try {
      for (const file of selected) {
        try {
          const image = await optimizePhoto(file);
          const response = await request("", { method: "POST", headers: { "Content-Type": "image/webp" }, body: image });
          const { photo } = await response.json() as { photo: LeadPhoto };
          setPhotos(current => current ? [...current, photo] : current);
        } catch (error) {
          failed.push(`${file.name}: ${error instanceof Error ? error.message : "Caricamento non riuscito."}`);
        }
      }
    } finally {
      setUploading(false);
      if (failed.length) setUploadError(failed.join("\n"));
      setReload(value => value + 1);
    }
  }

  async function enlarge(photo: LeadPhoto, index: number) {
    releaseMedia();
    const controller = new AbortController();
    mediaRequest.current = controller;
    setView({ index });
    dialog.current?.showModal();
    try {
      const result = await request(`?photo=${photo.id}`, { signal: controller.signal });
      const image = await result.blob();
      if (controller.signal.aborted) return;
      mediaUrl.current = URL.createObjectURL(image);
      setView({ index, url: mediaUrl.current });
    } catch (error) {
      if (!controller.signal.aborted) setView({ index, error: (error as Error).message });
    }
  }

  return (
    <details className="group mt-5 rounded-lg border border-emerald-300 bg-emerald-50/65"
      onToggle={event => { if (event.currentTarget.open) setOpened(true); }}>
      <summary className="flex min-h-12 cursor-pointer list-none items-center gap-2 rounded-lg px-4 py-3 font-bold text-emerald-950 focus-visible:outline-2 focus-visible:outline-emerald-700 [&::-webkit-details-marker]:hidden">
        <Camera size={19} aria-hidden="true" />
        <span className="flex-1 text-sm">FOTO IMMOBILE</span>
        {photos && <span className="text-xs">{photos.length} / {MAX_LEAD_PHOTOS}</span>}
        <ChevronDown size={18} className="shrink-0 group-open:rotate-180" aria-hidden="true" />
      </summary>
      {opened && <div className="grid gap-3 border-t border-emerald-200 px-4 py-3">
        {listError ? <div className="flex flex-wrap items-center gap-3" role="status">
          <p className="text-sm text-red-700">{listError}</p>
          <button type="button" className="btn btn-secondary" onClick={() => { setListError(""); setReload(value => value + 1); }}>Riprova</button>
        </div> : !photos ? <p role="status" className="text-sm text-muted">Caricamento foto...</p> : null}
        {photos?.length ? <ul className="grid grid-cols-3 gap-2 sm:grid-cols-5 lg:grid-cols-8">
          {photos.map((photo, index) => (
            <li key={photo.id}>
              <button type="button" title={`Ingrandisci foto ${index + 1}`} aria-label={`Ingrandisci foto ${index + 1}`}
                onClick={() => void enlarge(photo, index + 1)}
                className="grid aspect-square w-full place-items-center overflow-hidden rounded-md border border-emerald-200 bg-white focus-visible:outline-2 focus-visible:outline-emerald-700">
                {photo.thumbnail
                  // eslint-disable-next-line @next/next/no-img-element -- Local data URL, never passed through the public Next image optimizer.
                  ? <img src={photo.thumbnail} alt="" className="h-full w-full object-cover" />
                  : <ImageIcon size={20} className="text-emerald-800" aria-hidden="true" />}
              </button>
            </li>
          ))}
        </ul> : photos && <p className="text-sm text-muted">Nessuna foto allegata.</p>}
        {canUpload && photos && <div>
          <input ref={picker} type="file" accept="image/*" multiple className="hidden" onChange={event => void upload(event)} />
          <button className="btn btn-primary" type="button" disabled={uploading || photos.length >= MAX_LEAD_PHOTOS}
            onClick={() => picker.current?.click()}><Plus size={16} aria-hidden="true" />{uploading ? "Caricamento..." : "Aggiungi foto"}</button>
        </div>}
        {uploadError && <p role="alert" className="whitespace-pre-line break-words text-sm text-red-700">{uploadError}</p>}
      </div>}
      <dialog ref={dialog} aria-labelledby="lead-photo-viewer-title"
        className="m-auto max-h-[92dvh] w-[calc(100%-1rem)] max-w-4xl overflow-auto rounded-lg bg-white p-3 text-ink shadow-xl backdrop:bg-black/70 sm:p-5"
        onClose={() => { releaseMedia(); setView(null); }}>
        <div className="flex items-center justify-between gap-2">
          <h3 id="lead-photo-viewer-title" className="font-bold">Foto immobile {view?.index}</h3>
          <div className="flex items-center gap-1">
            {view?.url && <a className="icon-button min-h-10 px-2" href={view.url} download={`foto-immobile-${view.index}.webp`}
              aria-label="Scarica foto" title="Scarica foto"><Download size={19} aria-hidden="true" /></a>}
            <button type="button" className="icon-button min-h-10 px-2" onClick={() => dialog.current?.close()}
              aria-label="Chiudi foto" title="Chiudi foto"><X size={20} aria-hidden="true" /></button>
          </div>
        </div>
        <div className="mt-3 grid min-h-32 place-items-center rounded-md bg-slate-50 p-2">
          {view?.url
            // eslint-disable-next-line @next/next/no-img-element -- Ephemeral authenticated image, not available to the Next image optimizer.
            ? <img src={view.url} alt={`Foto immobile ${view.index}`} className="max-h-[72dvh] max-w-full object-contain" />
            : <p role="status" className="text-sm text-muted">{view?.error ?? "Caricamento foto..."}</p>}
        </div>
      </dialog>
    </details>
  );
}

async function optimizePhoto(file: File) {
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new Error("Formato non supportato. Prova con una foto JPEG, PNG o WebP.");
  }
  try {
    const scale = Math.min(1, LEAD_PHOTO_LONG_EDGE / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Il browser non riesce a preparare la foto.");
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    for (const quality of [0.86, 0.72, 0.56]) {
      const image = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, "image/webp", quality));
      if (image?.type === "image/webp" && image.size <= MAX_LEAD_PHOTO_BYTES) return image;
    }
    throw new Error("Non è stato possibile ottimizzare la foto entro 2 MB.");
  } finally {
    bitmap.close();
  }
}
