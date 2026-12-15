"use client";

import dynamic from "next/dynamic";
import Link from "next/link";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  BadgeCheck,
  Calculator,
  ChevronRight,
  CheckCircle2,
  Clock3,
  Crown,
  Eye,
  Globe2,
  ListChecks,
  Pencil,
  RotateCcw,
  Search,
  Send,
  ShieldCheck,
  Sparkles,
  ShoppingBag,
  Tag,
  TimerOff,
  XCircle,
} from "lucide-react";
import { createPublicSupabaseClient } from "@/lib/supabase/client";
import { getLeadAccessToken } from "@/lib/auth/lead-access-token";
import { ADMIN_NEW_LEADS_COUNT_EVENT } from "@/components/admin-lead-nav-badge";
import { AdminLeadEditorModal } from "@/components/admin-lead-editor-modal";
import { AdminLeadFinancialEstimateModal } from "@/components/admin-lead-financial-estimate-modal";
import { LeadPresenceBanner } from "@/components/lead-presence-banner";
import { AdminLeadPipelineMove } from "@/components/admin-lead-pipeline-move";
import { AdminLeadVerificationCompensation } from "@/components/admin-lead-verification-compensation";
import { AdminBookingCallTask } from "@/components/admin-booking-call-task";
import { AdminNewLeadsPipeline } from "@/components/admin-new-leads-pipeline";
import { PaginationControls } from "@/components/pagination-controls";
import { MarketplacePromotionControl } from "@/components/marketplace-promotion-control";
import { GoldLeadBadge } from "@/components/gold-lead-contact-panel";
import { useMarketplacePromotions } from "@/components/use-marketplace-promotions";
import { useAppSession } from "@/components/app-session-provider";
import type { AdminLeadRecord } from "@/lib/admin/lead-records";

import type { AdminLeadListRecord } from "@/lib/admin/lead-list-records";
import type { LeadPipelineRecord, LeadPipelineStage } from "@/lib/admin/lead-pipeline-records";
import {
  hasActionableDuplicateWarning,
  hasCompletedLeadPurchase,
  isExpiredAdminLead,
  isVisibleAdminMarketplaceLead,
} from "@/lib/admin/lead-record-filters";
import { hasAdminPermission } from "@/lib/admin/permissions";
import { formatCents } from "@/lib/config/commercial";
import {
  getMissingLeadFields,
  type MissingLeadField,
} from "@/lib/owner-requests/completeness";

const LeadVideoCall = dynamic(() => import("@/components/team-video-calendar").then(m => m.LeadVideoCall));
const AdminGoldOffer = dynamic(() => import("@/components/admin-gold-lead").then(m => m.AdminGoldOffer));
const AdminLeadPhotos = dynamic(() => import("@/components/admin-lead-photos").then(m => m.AdminLeadPhotos));

type AdminLeadsResponse = {
  records: (AdminLeadRecord | AdminLeadListRecord | LeadPipelineRecord)[];
  stages?: LeadPipelineStage[];
  pagination?: { page: number; pageSize: number; total: number; totalPages: number };
  stats: {
    waitingCompletion: number;
    duplicates: number;
    newLeads: number;
    pending: number;
    prime: number;
    published: number;
    sold: number;
    expired: number;
    rejected: number;
  };
};

type FilterState =
  | "all"
  | "completion"
  | "duplicates"
  | "new"
  | "pending"
  | "prime"
  | "published"
  | "sold"
  | "expired"
  | "rejected";

type ApprovalPriceDraft = {
  sharedPriceCents: number;
  exclusivePriceCents: number;
  ownerVerified: boolean;
  sublettingAvailable: boolean;
  pricesCustomized: boolean;
  visibilityMode: "public" | "prime_private";
  primeTargetPropertyManagerId: string | null;
  primeAccessDurationHours: number;
};

type PrimeTarget = {
  propertyManagerId: string;
  profileId: string;
  firstName: string | null;
  lastName: string | null;
  email: string;
  primaryCity: string | null;
  primeStatus: string;
  primeExpiresAt: string | null;
  walletBalanceCents: number;
  walletCurrency: string;
  accountManager: {
    firstName: string | null;
    lastName: string | null;
    email: string;
  } | null;
};

export function AdminLeadsConsole({ showVideoCalls = false, showGold = false }: { showVideoCalls?: boolean; showGold?: boolean }) {
  const session = useAppSession();
  const canManageLeads =
    Boolean(session.isSuperAdmin) ||
    hasAdminPermission(session.adminPermissions ?? {}, "leads", "write");
  const canManuallyPublishTelegram =
    Boolean(session.isSuperAdmin) ||
    hasAdminPermission(
      session.adminPermissions ?? {},
      "telegram_manual_publish",
      "write",
    );
  const canPublishToPrime =
    Boolean(session.isSuperAdmin) ||
    (hasAdminPermission(session.adminPermissions ?? {}, "leads", "write") &&
      hasAdminPermission(session.adminPermissions ?? {}, "prime", "write"));
  const supabase = useMemo(() => createPublicSupabaseClient(), []);
  const [records, setRecords] = useState<AdminLeadRecord[]>([]);
  const recordsLoadId = useRef(0);
  const listAbort = useRef<AbortController | null>(null);
  const detailAbort = useRef<AbortController | null>(null);
  const detailLoadId = useRef(0);
  const invalidateList = useCallback(() => {
    recordsLoadId.current++;
    listAbort.current?.abort();
    listAbort.current = null;
  }, []);
  const [detailRecord, setDetailRecord] = useState<(AdminLeadRecord & { hasFinancialEstimate?: boolean; goldConversionReady?: boolean }) | null>(null);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [listPage, setListPage] = useState<{ records: AdminLeadListRecord[]; pagination: NonNullable<AdminLeadsResponse["pagination"]> } | null>(null);
  const [loadedKey, setLoadedKey] = useState("");
  const [pipelineSnapshot, setPipelineSnapshot] = useState<{ records: LeadPipelineRecord[]; stages: LeadPipelineStage[]; updatedAt: number } | null>(null);
  const [pipelineRefreshing, setPipelineRefreshing] = useState(false);
  const [pipelineRefreshError, setPipelineRefreshError] = useState("");
  const pipelineBusy = useRef(false);
  const pipelineHasSnapshot = useRef(false);
  const [stats, setStats] = useState<AdminLeadsResponse["stats"]>({
    waitingCompletion: 0,
    duplicates: 0,
    newLeads: 0,
    pending: 0,
    prime: 0,
    published: 0,
    sold: 0,
    expired: 0,
    rejected: 0,
  });
  const [selectedId, setSelectedIdState] = useState<string | null>(null);
  const [selectedGold, setSelectedGold] = useState<AdminLeadListRecord["gold"]>();
  const setSelectedId = useCallback((id: string | null) => {
    detailLoadId.current++;
    detailAbort.current?.abort();
    setDetailRecord(null);
    setDetailError(null);
    setSelectedIdState(id);
  }, []);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [publishWarningId, setPublishWarningId] = useState<string | null>(null);
  const [manualTelegramRecord, setManualTelegramRecord] =
    useState<AdminLeadRecord | null>(null);
  const [republishRecord, setRepublishRecord] =
    useState<AdminLeadRecord | null>(null);
  const [primeReleaseRecord, setPrimeReleaseRecord] =
    useState<AdminLeadRecord | null>(null);
  const [filter, setFilterState] = useState<FilterState>("new");
  const [query, setQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [page, setPage] = useState(1);
  const setFilter = useCallback((value: FilterState) => {
    setPage(1);
    setFilterState(value);
  }, []);
  const loadFilter = filter === "new" ? null : filter;
  const loadSearch = loadFilter ? debouncedQuery : "";
  const loadPage = loadFilter ? page : 1;
  const requestKey = loadFilter ? JSON.stringify([loadFilter, loadSearch, loadPage]) : "pipeline";
  const [loading, setLoading] = useState(true);
  const [actionLoading, setActionLoading] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [actionReason, setActionReason] = useState("");
  const [approvalDrafts, setApprovalDrafts] = useState<Record<string, ApprovalPriceDraft>>(
    {},
  );
  const [primeTargets, setPrimeTargets] = useState<PrimeTarget[]>([]);
  const [primeTargetsLoaded, setPrimeTargetsLoaded] = useState(false);
  const [primeTargetsLoading, setPrimeTargetsLoading] = useState(false);

  const filteredRecords = loadedKey !== requestKey ? [] : records.filter((record) => {
    if (filter === "completion" && record.requestStatus !== "waiting_for_completion") {
      return false;
    }
    if (filter === "duplicates" && !hasActionableDuplicateWarning(record)) return false;
    if (filter === "new" && !isNewLead(record)) return false;
    if (filter === "pending" && !isPendingLead(record)) return false;
    if (filter === "prime" && record.lead?.visibilityMode !== "prime_private") {
      return false;
    }
    if (filter === "published" && !isVisibleAdminMarketplaceLead(record)) return false;
    if (filter === "sold" && !hasCompletedLeadPurchase(record)) return false;
    if (filter === "expired" && !isExpiredAdminLead(record)) return false;
    if (filter === "rejected" && record.requestStatus !== "not_publishable") return false;

    return matchesPipelineSearch(record, query);
  });
  const pipelineRecords = pipelineSnapshot?.records.filter(record => matchesPipelineSearch(record, query)) ?? [];

  const pageSize = 25;
  const activeListPage = loadedKey === requestKey ? listPage : null;
  const totalPages = activeListPage?.pagination.totalPages ?? Math.max(1, Math.ceil(filteredRecords.length / pageSize));
  const currentPage = Math.min(page, totalPages);
  const paginatedRecords = activeListPage?.records ?? filteredRecords.slice(
    (currentPage - 1) * pageSize,
    currentPage * pageSize,
  );

  const selectedRecord = selectedId
    ? records.find((record) => record.ownerRequestId === selectedId) ?? (detailRecord?.ownerRequestId === selectedId ? detailRecord : null)
    : null;
  const goldConversionReady = detailRecord?.ownerRequestId === selectedId && detailRecord.goldConversionReady === true;
  const editingRecord = editingId
    ? records.find((record) => record.ownerRequestId === editingId) ?? (detailRecord?.ownerRequestId === editingId ? detailRecord : null)
    : null;
  const publishWarningRecord = publishWarningId
    ? records.find((record) => record.ownerRequestId === publishWarningId) ?? (detailRecord?.ownerRequestId === publishWarningId ? detailRecord : null)
    : null;

  const getAccessToken = useCallback(async () => {
    return getLeadAccessToken(supabase, session.userId);
  }, [supabase, session.userId]);

  const promotions = useMarketplacePromotions(
    paginatedRecords.flatMap((record) => record.lead ? [record.lead.id] : []),
    filter === "published" && !loading,
    getAccessToken,
  );
  const promotionsByLead = new Map(promotions.snapshot?.promotions.map((promotion) => [promotion.leadId, promotion]) ?? []);

  const loadRecords = useCallback(async (background = false) => {
    const loadId = ++recordsLoadId.current;
    listAbort.current?.abort();
    const controller = new AbortController();
    listAbort.current = controller;
    if (background) setPipelineRefreshing(true);
    else setLoading(true);
    try {
    const token = await getAccessToken();
    if (loadId !== recordsLoadId.current) return;

    if (!background) setError(null);

    if (!token) {
      throw new Error("Sessione non disponibile. Effettua di nuovo il login.");
    }

    const params = loadFilter ? new URLSearchParams({ filter: loadFilter, search: loadSearch, page: String(loadPage), pageSize: "25" }) : null;
    const response = await fetch(params ? `/api/admin/leads?${params}` : "/api/admin/leads?view=pipeline", {
      headers: {
        Authorization: `Bearer ${token}`,
      },
      cache: "no-store",
      signal: controller.signal,
    });
    const payload = (await response.json()) as Partial<AdminLeadsResponse> & {
      error?: string;
    };
    if (loadId !== recordsLoadId.current) return;

    if (!response.ok) {
      throw new Error(payload.error ?? "Non sono riuscito a caricare i lead.");
    }

    if (!loadFilter) {
      if (!Array.isArray(payload.stages) || !Array.isArray(payload.records)) throw new Error("Risposta pipeline non valida. Riprova.");
      setPipelineSnapshot({ records: payload.records as LeadPipelineRecord[], stages: payload.stages, updatedAt: Date.now() });
      pipelineHasSnapshot.current = true;
      setPipelineRefreshError("");
      setListPage(null);
      setRecords([]);
    } else if (payload.pagination) {
      if (loadPage > payload.pagination.totalPages) {
        setPage(Math.max(1, payload.pagination.totalPages));
        return;
      }
      setListPage({ records: (payload.records ?? []) as AdminLeadListRecord[], pagination: payload.pagination });
      setRecords([]);
    } else {
      setListPage(null);
      setRecords((payload.records ?? []) as AdminLeadRecord[]);
    }
    setLoadedKey(requestKey);
    const nextStats =
      payload.stats ?? {
        waitingCompletion: 0,
        duplicates: 0,
        newLeads: 0,
        pending: 0,
        prime: 0,
        published: 0,
        sold: 0,
        expired: 0,
        rejected: 0,
      };
    setStats(nextStats);
    window.dispatchEvent(
      new CustomEvent(ADMIN_NEW_LEADS_COUNT_EVENT, {
        detail: nextStats.newLeads,
      }),
    );
    setLoading(false);
    } catch (cause) {
      if (loadId !== recordsLoadId.current) return;
      const message = cause instanceof Error ? cause.message : "Non riesco a caricare i lead. Riprova tra poco.";
      if (background || (!loadFilter && pipelineHasSnapshot.current)) setPipelineRefreshError(message);
      else setError(message);
      setLoading(false);
    } finally {
      if (loadId === recordsLoadId.current) {
        setPipelineRefreshing(false);
        listAbort.current = null;
      }
    }
  }, [getAccessToken, loadFilter, loadPage, loadSearch, requestKey]);

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedQuery(query.trim()), 250);
    return () => window.clearTimeout(timer);
  }, [query]);

  useEffect(() => () => {
    detailLoadId.current++;
    detailAbort.current?.abort();
  }, []);

  const loadPrimeTargets = useCallback(async () => {
    if (!canPublishToPrime || primeTargetsLoaded || primeTargetsLoading) return;

    setPrimeTargetsLoading(true);
    try {
      const token = await getAccessToken();
      if (!token) throw new Error("Sessione non disponibile.");
      const response = await fetch("/api/admin/leads/prime-targets", {
        headers: { Authorization: `Bearer ${token}` },
        cache: "no-store",
      });
      const payload = (await response.json().catch(() => ({}))) as {
        targets?: PrimeTarget[];
        error?: string;
      };
      if (!response.ok) {
        throw new Error(payload.error ?? "PM PRIME non disponibili.");
      }
      setPrimeTargets(payload.targets ?? []);
      setPrimeTargetsLoaded(true);
    } catch (targetError) {
      setError(
        targetError instanceof Error
          ? targetError.message
          : "Non riesco a caricare i PM PRIME.",
      );
    } finally {
      setPrimeTargetsLoading(false);
    }
  }, [canPublishToPrime, getAccessToken, primeTargetsLoaded, primeTargetsLoading]);

  useEffect(() => {
    const timeout = window.setTimeout(() => {
      void loadRecords();
    }, 0);

    return () => {
      window.clearTimeout(timeout);
      invalidateList();
    };
  }, [loadRecords, invalidateList]);

  useEffect(() => {
    if (filter !== "new") return;
    const refresh = () => {
      if (!document.hidden && !listAbort.current && pipelineHasSnapshot.current && !pipelineBusy.current && !selectedId && !editingId && !actionLoading) void loadRecords(true);
    };
    const timer = window.setInterval(refresh, 30000);
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [filter, loadRecords, selectedId, editingId, actionLoading]);

  const updatePipelineBusy = useCallback((busy: boolean) => {
    pipelineBusy.current = busy;
    if (busy) {
      invalidateList();
      setPipelineRefreshing(false);
      if (pipelineHasSnapshot.current) setLoading(false);
    }
  }, [invalidateList]);

  const commitPipelineMove = useCallback((ownerRequestId: string, stageId: string) => {
    setPipelineSnapshot(current => current ? { ...current, records: current.records.map(record => record.ownerRequestId === ownerRequestId ? { ...record, reviewPipelineStageId: stageId } : record) } : current);
  }, []);

  async function movePipelineStage(record: AdminLeadRecord, stageId: string) {
    setActionLoading(record.ownerRequestId);
    try {
      const token = await getAccessToken();
      if (!token) throw new Error("Sessione non disponibile. Effettua nuovamente l'accesso.");
      const response = await fetch("/api/admin/leads/pipeline", {
        method: "PATCH", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ action: "move_request", ownerRequestId: record.ownerRequestId, stageId }),
      });
      const payload = await response.json().catch(() => ({})) as { error?: string };
      if (!response.ok) throw new Error(payload.error ?? "Spostamento non riuscito. Riprova.");
      setRecords((current) => current.map((item) => item.ownerRequestId === record.ownerRequestId
        ? { ...item, reviewPipelineStageId: stageId } : item));
      setDetailRecord((current) => current?.ownerRequestId === record.ownerRequestId
        ? { ...current, reviewPipelineStageId: stageId } : current);
      commitPipelineMove(record.ownerRequestId, stageId);
      // The move is complete; a slower list refresh must not keep the action busy.
      const refresh = loadRecords(filter === "new");
      const refreshId = recordsLoadId.current;
      void refresh.catch(() => {
        if (refreshId !== recordsLoadId.current) return;
        setLoading(false);
        setError("Lead spostato. Non riesco ad aggiornare gli altri dati: ricarica la pagina prima di continuare.");
      });
    } finally {
      setActionLoading(null);
    }
  }

  async function approve(record: AdminLeadRecord) {
    const priceDraft = getApprovalDraft(record);

    if (
      priceDraft.visibilityMode === "prime_private" &&
      !priceDraft.primeTargetPropertyManagerId
    ) {
      setError("Seleziona il Property Manager destinatario della Prime Zone.");
      return;
    }

    setActionLoading(record.ownerRequestId);
    setError(null);
    try {
      const token = await getAccessToken();
      if (!token) throw new Error("Sessione non disponibile. Effettua di nuovo il login.");
      const response = await fetch(
        `/api/admin/leads/${record.ownerRequestId}/approve`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            title: record.lead?.title ?? buildDefaultTitle(record),
            sharedPriceCents: priceDraft.sharedPriceCents,
            exclusivePriceCents: priceDraft.exclusivePriceCents,
            ownerVerified: priceDraft.ownerVerified,
            sublettingAvailable: priceDraft.sublettingAvailable,
            visibilityMode: priceDraft.visibilityMode,
            primeTargetPropertyManagerId:
              priceDraft.primeTargetPropertyManagerId,
            primeAccessDurationHours: priceDraft.primeAccessDurationHours,
          }),
        },
      );
      const payload = (await response.json().catch(() => ({}))) as {
        error?: string;
        status?: "published" | "prime_private";
      };

      if (!response.ok) {
        setError(payload.error ?? "Approvazione non completata.");
        return;
      }

      setSelectedId(null);
      setFilter(payload.status === "prime_private" ? "prime" : "published");
      void loadRecords();
    } catch (approvalError) {
      setError(
        approvalError instanceof Error
          ? approvalError.message
          : "Approvazione non completata. Riprova tra poco.",
      );
    } finally {
      setActionLoading(null);
    }
  }

  function requestApproval(record: AdminLeadRecord) {
    const missingFields = getMissingLeadFields(record);

    if (missingFields.length) {
      setPublishWarningId(record.ownerRequestId);
      return;
    }

    void approve(record);
  }

  async function loadDetail(id: string, loadId: number) {
    try {
      const token = await getAccessToken();
      if (loadId !== detailLoadId.current) return;
      if (!token) throw new Error("Sessione non disponibile. Effettua nuovamente l'accesso.");
      const controller = new AbortController();
      detailAbort.current = controller;
      const response = await fetch(`/api/admin/leads/${id}`, {
        headers: { Authorization: `Bearer ${token}` }, cache: "no-store", signal: controller.signal,
      });
      const payload = await response.json() as { record?: AdminLeadRecord; hasFinancialEstimate?: boolean; goldConversionReady?: boolean; error?: string };
      if (loadId !== detailLoadId.current) return;
      if (!response.ok || !payload.record || payload.record.ownerRequestId !== id) throw new Error(payload.error ?? "Non riesco a caricare il dettaglio.");
      setDetailRecord({ ...payload.record, hasFinancialEstimate: payload.hasFinancialEstimate === true, goldConversionReady: payload.goldConversionReady === true });
      initializeApprovalDraft(payload.record);
    } catch (cause) {
      if (loadId !== detailLoadId.current) return;
      setDetailError(cause instanceof Error ? cause.message : "Dettaglio non disponibile.");
    }
  }

  function selectRecord(record: AdminLeadRecord | AdminLeadListRecord | LeadPipelineRecord) {
    const gold = "gold" in record ? record.gold : undefined;
    setSelectedGold(gold);
    setSelectedId(record.ownerRequestId);
    setActionReason("");
    if (!gold && canPublishToPrime && !primeTargetsLoaded) {
      void loadPrimeTargets();
    }
    if (gold) {
      void recordPublishedLeadView(gold.id, "gold");
    } else if (record.lead?.publishedAt) {
      void recordPublishedLeadView(record.lead.id);
    }
    if (!("summaryOnly" in record)) {
      initializeApprovalDraft(record);
    }
    void loadDetail(record.ownerRequestId, detailLoadId.current);
  }

  function initializeApprovalDraft(record: AdminLeadRecord) {
    setApprovalDrafts((current) => ({
      ...current,
      [record.ownerRequestId]: current[record.ownerRequestId] ?? {
        sharedPriceCents: record.pricing.sharedPriceCents,
        exclusivePriceCents: record.pricing.exclusivePriceCents,
        ownerVerified: record.ownerVerified,
        sublettingAvailable: record.sublettingAvailable,
        pricesCustomized: Boolean(record.lead),
        visibilityMode: "public",
        primeTargetPropertyManagerId: null,
        primeAccessDurationHours: record.primeDefaultAccessDurationHours,
      },
    }));
  }

  async function recordPublishedLeadView(leadId: string, kind: "standard" | "gold" = "standard") {
    const token = await getAccessToken();

    if (!token) return;

    await fetch(`/api/marketplace/leads/${leadId}/view${kind === "gold" ? "?kind=gold" : ""}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
      cache: "no-store",
    }).catch(() => null);
  }

  function getApprovalDraft(record: AdminLeadRecord) {
    return (
      approvalDrafts[record.ownerRequestId] ?? {
        sharedPriceCents: record.pricing.sharedPriceCents,
        exclusivePriceCents: record.pricing.exclusivePriceCents,
        ownerVerified: record.ownerVerified,
        sublettingAvailable: record.sublettingAvailable,
        pricesCustomized: Boolean(record.lead),
        visibilityMode: "public",
        primeTargetPropertyManagerId: null,
        primeAccessDurationHours: record.primeDefaultAccessDurationHours,
      }
    );
  }

  function updateApprovalDraft(
    record: AdminLeadRecord,
    update: Partial<ApprovalPriceDraft>,
  ) {
    setApprovalDrafts((current) => ({
      ...current,
      [record.ownerRequestId]: mergeApprovalDraft(
        record,
        current[record.ownerRequestId] ?? getApprovalDraft(record),
        update,
      ),
    }));
  }

  async function reject(record: AdminLeadRecord) {
    const reason = actionReason.trim();

    if (!reason) {
      setError("Inserisci una motivazione prima di scartare il lead.");
      return;
    }

    setActionLoading(record.ownerRequestId);
    setError(null);

    const token = await getAccessToken();
    const response = await fetch(`/api/admin/leads/${record.ownerRequestId}/reject`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ reason }),
    });
    const payload = (await response.json()) as { error?: string };

    if (!response.ok) {
      setError(payload.error ?? "Rifiuto non completato.");
    } else {
      setActionReason("");
      setSelectedId(null);
      await loadRecords();
      setFilter("rejected");
    }

    setActionLoading(null);
  }

  async function moveToStatus(
    record: AdminLeadRecord,
    status: "pending" | "to_verify",
  ) {
    const reason = actionReason.trim();

    if (status === "pending" && reason.length < 3) {
      setError("Inserisci una motivazione prima di spostare il lead in Pending.");
      return;
    }

    setActionLoading(record.ownerRequestId);
    setError(null);

    const token = await getAccessToken();
    const response = await fetch(`/api/admin/leads/${record.ownerRequestId}/status`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ status, reason: reason || undefined }),
    });
    const payload = (await response.json()) as { error?: string };

    if (!response.ok) {
      setError(payload.error ?? "Cambio stato non completato.");
    } else {
      setActionReason("");
      setSelectedId(null);
      await loadRecords();
      setFilter(status === "pending" ? "pending" : "new");
    }

    setActionLoading(null);
  }

  function requestManualTelegram(record: AdminLeadRecord) {
    setError(null);
    setNotice(null);
    setManualTelegramRecord(record);
  }

  async function confirmManualTelegram() {
    const record = manualTelegramRecord;
    if (!record) return;

    setActionLoading(record.ownerRequestId);
    setError(null);
    setNotice(null);
    try {
      const token = await getAccessToken();
      if (!token) throw new Error("Sessione non disponibile. Effettua di nuovo il login.");
      const response = await fetch(
        `/api/admin/leads/${record.ownerRequestId}/telegram`,
        { method: "POST", headers: { Authorization: `Bearer ${token}` } },
      );
      const payload = (await response.json().catch(() => ({}))) as { error?: string };
      if (!response.ok) {
        setError(payload.error ?? "Invio Telegram non riuscito.");
        return;
      }
      setManualTelegramRecord(null);
      setNotice("Annuncio inviato manualmente nel canale Telegram.");
    } catch (telegramError) {
      setError(
        telegramError instanceof Error
          ? telegramError.message
          : "Invio Telegram non riuscito.",
      );
    } finally {
      setActionLoading(null);
    }
  }

  async function confirmRepublish() {
    const record = republishRecord;
    if (!record) return;

    setActionLoading(record.ownerRequestId);
    setError(null);
    setNotice(null);
    try {
      const token = await getAccessToken();
      if (!token) throw new Error("Sessione non disponibile. Effettua di nuovo il login.");
      const response = await fetch(
        `/api/admin/leads/${record.ownerRequestId}/republish`,
        { method: "POST", headers: { Authorization: `Bearer ${token}` } },
      );
      const payload = (await response.json().catch(() => ({}))) as { error?: string };

      if (!response.ok) {
        setError(payload.error ?? "Ripubblicazione non completata.");
        return;
      }

      setRepublishRecord(null);
      setSelectedId(null);
      setFilter("published");
      await loadRecords();
      setNotice(
        "Lead ripubblicato nel Marketplace senza inviare notifiche email o Telegram.",
      );
    } catch (republishError) {
      setError(
        republishError instanceof Error
          ? republishError.message
          : "Ripubblicazione non completata.",
      );
    } finally {
      setActionLoading(null);
    }
  }

  async function confirmPrimeRelease() {
    const record = primeReleaseRecord;
    if (!record) return;

    setActionLoading(record.ownerRequestId);
    setError(null);
    setNotice(null);
    try {
      const token = await getAccessToken();
      if (!token) throw new Error("Sessione non disponibile. Effettua di nuovo il login.");
      const response = await fetch(
        `/api/admin/leads/${record.ownerRequestId}/release-prime`,
        { method: "POST", headers: { Authorization: `Bearer ${token}` } },
      );
      const payload = (await response.json().catch(() => ({}))) as { error?: string };

      if (!response.ok) {
        setError(payload.error ?? "Pubblicazione PRIME non completata.");
        return;
      }

      setPrimeReleaseRecord(null);
      setSelectedId(null);
      setFilter("published");
      await loadRecords();
      setNotice(
        "Lead pubblicato nel Marketplace. Email, notifiche e Telegram sono stati avviati.",
      );
    } catch (releaseError) {
      setError(
        releaseError instanceof Error
          ? releaseError.message
          : "Pubblicazione PRIME non completata.",
      );
    } finally {
      setActionLoading(null);
    }
  }

  return (
    <div className="grid gap-5">
      <div className="admin-kpi-grid">
        <StatCard
          icon={Clock3}
          label="Da completare"
          value={stats.waitingCompletion}
          tone="amber"
        />
        <StatCard
          icon={AlertCircle}
          label="Possibili duplicati"
          value={stats.duplicates}
          tone="red"
        />
        <StatCard icon={ListChecks} label="Nuovi Lead" value={stats.newLeads} tone="green" />
        <StatCard icon={Clock3} label="Pending" value={stats.pending} tone="amber" />
        <StatCard icon={Crown} label="Prime Zone" value={stats.prime} tone="amber" />
        <StatCard
          icon={BadgeCheck}
          label="Pubblicati"
          value={stats.published}
          tone="blue"
        />
        <StatCard
          icon={ShoppingBag}
          label="Con acquisti"
          value={stats.sold}
          tone="slate"
        />
        <StatCard
          icon={TimerOff}
          label="Lead scaduti"
          value={stats.expired}
          tone="amber"
        />
        <StatCard icon={XCircle} label="Scartati" value={stats.rejected} tone="red" />
      </div>

      <div className="card p-4">
        <div className="grid gap-4">
          <div className="min-w-0">
            <p className="section-kicker flex items-center gap-2">
              <ListChecks size={15} />
              Gestione richieste
            </p>
            <h2 className="mt-2 text-xl font-semibold text-ink">
              Lead proprietari da verificare e pubblicare
            </h2>
          </div>
          <div className="grid min-w-0 gap-3 xl:grid-cols-[minmax(0,1fr)_minmax(260px,320px)] xl:items-center">
            <div className="admin-filter-tabs">
              {[
                ["completion", "Da completare"],
                ["duplicates", "Duplicati"],
                ["new", "Nuovi Lead"],
                ["pending", "Pending"],
                ["prime", "Prime Zone"],
                ["published", "Marketplace"],
                ["sold", "Venduti"],
                ["expired", "Scaduti"],
                ["rejected", "Scartati"],
                ["all", "Tutti"],
              ].map(([value, label]) => (
                <button
                  key={value}
                  className={`admin-filter-tab ${
                    filter === value ? "admin-filter-tab-active" : ""
                  }`}
                  type="button"
                  onClick={() => {
                    setFilter(value as FilterState);
                    setPage(1);
                    setSelectedId(null);
                  }}
                >
                  {label}
                </button>
              ))}
            </div>
            <label className="relative block min-w-0">
              <Search
                className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted"
                size={17}
              />
              <input
                className="filter-select min-h-11 pl-10"
                placeholder="Cerca lead, citta o proprietario"
                value={query}
                onChange={(event) => {
                  setQuery(event.target.value);
                  setPage(1);
                  setSelectedId(null);
                }}
              />
            </label>
          </div>
        </div>
      </div>

      {error ? (
        <div className="rounded-lg border border-red-200 bg-red-50 p-4 text-sm font-semibold text-red-700">
          {error}
          <button type="button" className="ml-3 underline" disabled={loading} onClick={() => void loadRecords()}>Riprova</button>
        </div>
      ) : null}

      {notice ? (
        <div className="rounded-lg border border-green/20 bg-mint p-4 text-sm font-semibold text-green">
          {notice}
        </div>
      ) : null}

      <div className="grid gap-5">
        {filter === "new" ? (
          <AdminNewLeadsPipeline
            records={pipelineRecords}
            snapshotStages={pipelineSnapshot?.stages ?? []}
            loading={!pipelineSnapshot && loading}
            refreshing={pipelineRefreshing || loading}
            updatedAt={pipelineSnapshot?.updatedAt ?? null}
            refreshError={pipelineRefreshError}
            canManage={canManageLeads}
            onOpenDetail={selectRecord}
            onChanged={() => loadRecords(Boolean(pipelineSnapshot))}
            onBusyChange={updatePipelineBusy}
            onMoveCommitted={commitPipelineMove}
          />
        ) : (
        <div className="card overflow-hidden">
          {filter === "published" && promotions.readError ? <div className="flex flex-wrap items-center gap-3 border-b border-red-200 p-4 text-sm text-red-700" role="alert">
            <span>{promotions.readError}</span>
            <button type="button" className="min-h-11 font-semibold underline" onClick={promotions.refresh}>Riprova promozioni</button>
          </div> : null}
          <div className="admin-leads-header">
            <span>Richiesta</span>
            <span>Immobile</span>
            <span>Stato</span>
            <span>Disponibilita</span>
            <span>{filter === "published" ? "Promozione" : "Acquisti"}</span>
            <span></span>
          </div>

          {loading || (!error && (loadedKey !== requestKey || (loadFilter && loadSearch !== query.trim()))) ? (
            <div className="p-8 text-center text-muted">Caricamento lead...</div>
          ) : paginatedRecords.length > 0 ? (
            <div className="divide-y divide-slate-200">
              {paginatedRecords.map((record) => {
                const gold = "gold" in record ? record.gold : undefined;
                return (
                <div
                  key={record.ownerRequestId}
                  className={`admin-leads-row ${
                    selectedRecord?.ownerRequestId === record.ownerRequestId
                      ? "bg-mint/35"
                      : "bg-white"
                  }`}
                >
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-ink">
                      {formatOwner(record)}
                    </p>
                    <p className="mt-1 truncate text-xs font-semibold uppercase tracking-[0.08em] text-muted">
                      LH-{record.ownerRequestId.slice(0, 8).toUpperCase()}
                    </p>
                    {hasActionableDuplicateWarning(record) ? (
                      <span className="mt-2 inline-flex w-fit items-center gap-1 rounded-full bg-red-50 px-2 py-1 text-[11px] font-bold text-red-700">
                        <AlertCircle size={12} />
                        Possibile duplicato
                      </span>
                    ) : null}
                  </div>

                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="font-semibold text-ink">
                        {gold?.title ?? record.lead?.title ?? buildDefaultTitle(record)}
                      </p>
                      {gold ? <GoldLeadBadge /> : <LeadTypeBadge ownerVerified={record.ownerVerified} />}
                    </div>
                    <p className="mt-1 truncate text-sm text-muted">
                      {[
                        record.property?.propertyType,
                        record.property?.city,
                        record.property?.province,
                      ]
                        .filter(Boolean)
                        .join(" - ")}
                    </p>
                  </div>
                  {gold ? <span className="w-fit rounded-full bg-amber-50 px-2 py-1 text-xs font-bold text-amber-950">
                    {gold.status === "available" ? "Marketplace" : gold.status === "assigned" ? "Assegnato" : "Ritirato"}
                  </span> : <StatusBadge record={record} />}

                  {gold ? <span className="text-sm font-semibold text-ink">Trattativa privata</span> : <div className="grid gap-1 text-sm">
                    <span className="font-semibold text-ink">
                      {record.lead ? `${record.lead.sharedSlotsAvailable}/2 slot` : "2/2 slot"}
                    </span>
                    <span className="text-xs text-muted">
                      {record.lead?.exclusivePurchaseId
                        ? "Esclusiva venduta"
                        : "Esclusiva libera"}
                    </span>
                  </div>}

                  {gold ? <span className="text-sm text-muted">Contatto WhatsApp</span> : filter === "published" && record.lead ? (
                    <MarketplacePromotionControl
                      leadId={record.lead.id} title={record.lead.title ?? buildDefaultTitle(record)}
                      snapshot={promotions.snapshot} promotion={promotionsByLead.get(record.lead.id)}
                      canWrite={canManageLeads} pending={Boolean(promotions.pending[record.lead.id])}
                      error={promotions.errors[record.lead.id]} now={promotions.now}
                      onChange={(...args) => void promotions.change(...args)}
                    />
                  ) : <div className="grid gap-1 text-sm">
                    <span className="font-semibold text-ink">
                      {record.purchases.length > 0
                        ? `${record.purchases.length} PM`
                        : "Nessuno"}
                    </span>
                    <span className="text-xs text-muted">
                      {record.purchases[0]?.buyerCompany ??
                        record.purchases[0]?.buyerName ??
                      "Non acquistato"}
                    </span>
                  </div>}

                  <button
                    className="inline-flex items-center justify-end gap-1 text-sm font-bold text-green"
                    type="button"
                    onClick={() => selectRecord(record)}
                  >
                    Dettaglio
                    <ChevronRight size={16} />
                  </button>
                </div>
                );
              })}
            </div>
          ) : (
            <div className="p-8 text-center">
              <h2 className="text-xl font-semibold text-ink">Nessun lead trovato</h2>
              <p className="mt-2 text-muted">
                Cambia filtro o cerca un termine diverso.
              </p>
            </div>
          )}
          <PaginationControls
            pagination={{
              page: currentPage,
              pageSize,
              total: activeListPage?.pagination.total ?? filteredRecords.length,
              totalPages,
            }}
            disabled={loading}
            onPageChange={setPage}
          />
        </div>
        )}

      </div>

      {selectedId ? (
        <div
          className="fixed inset-0 z-[80] overflow-y-auto bg-slate-950/35 p-0 sm:p-5 lg:p-8"
          role="dialog"
          aria-modal="true"
          aria-label="Dettaglio lead"
        >
          <div className="min-h-full bg-paper p-4 sm:rounded-xl sm:p-6 lg:mx-auto lg:max-w-6xl lg:p-8">
            {selectedRecord ? <LeadDetailPanel
              key={selectedRecord.ownerRequestId}
              record={selectedRecord}
              getAccessToken={getAccessToken}
              showVideoCalls={showVideoCalls}
              gold={selectedGold}
              hasFinancialEstimate={detailRecord?.ownerRequestId === selectedRecord.ownerRequestId && detailRecord.hasFinancialEstimate === true}
              goldConversionReady={goldConversionReady}
              goldControls={showGold && session.isSuperAdmin && (selectedGold || !selectedRecord.lead || goldConversionReady) ? (
                selectedGold ? <details key={selectedGold.id} className="mt-4 rounded-lg border border-amber-200 p-3">
                  <summary className="cursor-pointer rounded px-2 py-2 text-sm font-bold text-ink">
                    Gestisci Lead GOLD
                  </summary>
                  <AdminGoldOffer ownerRequestId={selectedRecord.ownerRequestId} initialTitle={selectedGold.title}
                    onSaved={() => { setSelectedId(null); void loadRecords(); }} />
                  <Link className="mt-3 inline-flex text-sm font-bold text-green" href={`/admin/marketplace/${selectedGold.id}`}>
                    Apri annuncio
                  </Link>
                </details> : ["to_verify", "pending", "approved"].includes(selectedRecord.requestStatus)
                  ? <AdminGoldOffer key={`gold-draft-${selectedRecord.ownerRequestId}`} ownerRequestId={selectedRecord.ownerRequestId}
                      collapsible initialTitle={goldConversionReady ? selectedRecord.lead?.title ?? buildDefaultTitle(selectedRecord) : buildDefaultTitle(selectedRecord)}
                      initialDescription={goldConversionReady ? selectedRecord.property?.description ?? "" : ""}
                      onSaved={() => { setSelectedId(null); void loadRecords(); }} />
                  : null
              ) : null}
              canManage={canManageLeads}
              canManuallyPublishTelegram={canManuallyPublishTelegram}
              canPublishToPrime={canPublishToPrime}
              primeTargets={primeTargets}
              primeTargetsLoading={primeTargetsLoading}
              actionReason={actionReason}
              onActionReasonChange={setActionReason}
              onApprove={requestApproval}
              onReject={reject}
              onMoveToStatus={moveToStatus}
              onPipelineMove={movePipelineStage}
              onManualTelegram={requestManualTelegram}
              onRepublish={setRepublishRecord}
              onReleasePrime={setPrimeReleaseRecord}
              onEdit={() => setEditingId(selectedRecord.ownerRequestId)}
              onClose={() => setSelectedId(null)}
              approvalDraft={getApprovalDraft(selectedRecord)}
              onApprovalDraftChange={(update) => updateApprovalDraft(selectedRecord, update)}
              actionLoading={actionLoading}
            /> : <div className="grid gap-4 p-6" role="status">
              <p>{detailError ?? "Caricamento dettaglio lead..."}</p>
              <div className="flex gap-3">
                {detailError ? <button className="btn btn-primary" type="button" onClick={() => {
                  setSelectedId(selectedId);
                  void loadDetail(selectedId, detailLoadId.current);
                }}>Riprova</button> : null}
                <button className="btn btn-secondary" type="button" onClick={() => setSelectedId(null)}>Chiudi</button>
              </div>
            </div>}
          </div>
        </div>
      ) : null}

      {editingRecord ? (
        <AdminLeadEditorModal
          record={editingRecord}
          isGold={selectedId === editingRecord.ownerRequestId && Boolean(selectedGold)}
          approvalDraft={getApprovalDraft(editingRecord)}
          onApprovalDraftChange={(update) =>
            updateApprovalDraft(editingRecord, update)
          }
          onClose={() => setEditingId(null)}
          onSaved={async () => {
            const loadId = detailLoadId.current;
            await loadRecords();
            if (selectedId === editingRecord.ownerRequestId && loadId === detailLoadId.current) {
              await loadDetail(selectedId, loadId);
            }
          }}
        />
      ) : null}

      {publishWarningRecord ? (
        <PublishWarningModal
          record={publishWarningRecord}
          onClose={() => setPublishWarningId(null)}
          onEdit={() => {
            setPublishWarningId(null);
            setEditingId(publishWarningRecord.ownerRequestId);
          }}
          onPublish={() => {
            setPublishWarningId(null);
            void approve(publishWarningRecord);
          }}
        />
      ) : null}

      {manualTelegramRecord ? (
        <ManualTelegramConfirmationModal
          record={manualTelegramRecord}
          isSending={actionLoading === manualTelegramRecord.ownerRequestId}
          onCancel={() => setManualTelegramRecord(null)}
          onConfirm={() => void confirmManualTelegram()}
        />
      ) : null}

      {republishRecord ? (
        <RepublishConfirmationModal
          record={republishRecord}
          isPublishing={actionLoading === republishRecord.ownerRequestId}
          onCancel={() => setRepublishRecord(null)}
          onConfirm={() => void confirmRepublish()}
        />
      ) : null}

      {primeReleaseRecord ? (
        <PrimeReleaseConfirmationModal
          record={primeReleaseRecord}
          isPublishing={actionLoading === primeReleaseRecord.ownerRequestId}
          onCancel={() => setPrimeReleaseRecord(null)}
          onConfirm={() => void confirmPrimeRelease()}
        />
      ) : null}
    </div>
  );
}

function LeadDetailPanel({
  record,
  getAccessToken,
  showVideoCalls,
  goldControls,
  goldConversionReady,
  gold,
  hasFinancialEstimate,
  canManage,
  canManuallyPublishTelegram,
  canPublishToPrime,
  primeTargets,
  primeTargetsLoading,
  actionReason,
  onActionReasonChange,
  onApprove,
  onReject,
  onMoveToStatus,
  onPipelineMove,
  onManualTelegram,
  onRepublish,
  onReleasePrime,
  onEdit,
  onClose,
  approvalDraft,
  onApprovalDraftChange,
  actionLoading,
}: {
  record: AdminLeadRecord;
  getAccessToken: () => Promise<string | null>;
  showVideoCalls: boolean;
  goldControls: React.ReactNode;
  goldConversionReady: boolean;
  gold?: AdminLeadListRecord["gold"];
  hasFinancialEstimate: boolean;
  canManage: boolean;
  canManuallyPublishTelegram: boolean;
  canPublishToPrime: boolean;
  primeTargets: PrimeTarget[];
  primeTargetsLoading: boolean;
  actionReason: string;
  onActionReasonChange: (value: string) => void;
  onApprove: (record: AdminLeadRecord) => void;
  onReject: (record: AdminLeadRecord) => void;
  onMoveToStatus: (
    record: AdminLeadRecord,
    status: "pending" | "to_verify",
  ) => void;
  onManualTelegram: (record: AdminLeadRecord) => void;
  onPipelineMove: (record: AdminLeadRecord, stageId: string) => Promise<void>;
  onRepublish: (record: AdminLeadRecord) => void;
  onReleasePrime: (record: AdminLeadRecord) => void;
  onEdit: () => void;
  onClose: () => void;
  approvalDraft: ApprovalPriceDraft;
  onApprovalDraftChange: (update: Partial<ApprovalPriceDraft>) => void;
  actionLoading: string | null;
}) {
  const [estimateOpen, setEstimateOpen] = useState(false);
  const canApprove =
    canManage &&
    !goldConversionReady &&
    !gold &&
    (isNewLead(record) ||
      isPendingLead(record) ||
      record.requestStatus === "approved");
  const isBusy = actionLoading === record.ownerRequestId;
  const canEdit = canManage && canEditRequest(record);
  const missingFields = getMissingLeadFields(record);

  return (
    <aside className="card h-fit p-5">
      {canManage && record.requestStatus === "to_verify" ? <LeadPresenceBanner key={`presence-${record.ownerRequestId}`} ownerRequestId={record.ownerRequestId} /> : null}
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="section-kicker">Dettaglio</p>
          <h2 className="mt-2 text-2xl font-semibold text-ink">
            {gold?.title ?? record.lead?.title ?? buildDefaultTitle(record)}
          </h2>
        </div>
        <div className="flex items-center gap-2">
          {gold ? <GoldLeadBadge /> : <StatusBadge record={record} />}
          <FirstWorkedBadge record={record} />
          {canEdit ? (
            <button
              className="icon-button min-h-9 px-2"
              type="button"
              aria-label="Modifica informazioni"
              title="Modifica informazioni"
              onClick={onEdit}
            >
              <Pencil size={16} />
            </button>
          ) : null}
          <button
            className="icon-button min-h-9 px-2"
            type="button"
            aria-label="Chiudi dettaglio"
            onClick={onClose}
          >
            <XCircle size={16} />
          </button>
        </div>
      </div>

      {showVideoCalls || hasFinancialEstimate ? (
        <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-start" aria-label="Azioni sul lead" role="group">
          {showVideoCalls ? <LeadVideoCall key={`video-call-${record.ownerRequestId}`} leadId={record.ownerRequestId} /> : null}
          {hasFinancialEstimate ? <button className="btn w-full border border-sky-300 bg-sky-50 text-sky-950 hover:border-sky-400 hover:bg-sky-100 sm:w-auto" type="button" onClick={() => setEstimateOpen(true)}>
            <Calculator size={17} aria-hidden="true" /> Apri Stima Immobile
          </button> : null}
          {hasFinancialEstimate && estimateOpen ? <AdminLeadFinancialEstimateModal
            ownerRequestId={record.ownerRequestId}
            leadTitle={gold?.title ?? record.lead?.title ?? buildDefaultTitle(record)}
            location={record.property?.city ?? null}
            internalOnly={Boolean(gold)}
            readOnly
            onClose={() => setEstimateOpen(false)}
          /> : null}
        </div>
      ) : null}
      {goldControls}
      {canManage && record.requestStatus === "to_verify" ? <AdminLeadPipelineMove
        key={`pipeline-move-${record.ownerRequestId}`} currentStageId={record.reviewPipelineStageId} disabled={isBusy}
        onMove={(stageId) => onPipelineMove(record, stageId)} /> : null}
      <div
        className={`mt-4 rounded-lg border p-3 ${
          missingFields.length
            ? "border-amber-200 bg-amber-50"
            : "border-emerald-200 bg-emerald-50"
        }`}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p
            className={`text-sm font-bold ${
              missingFields.length ? "text-amber-900" : "text-emerald-800"
            }`}
          >
            {missingFields.length
              ? `${missingFields.length} informazioni mancanti`
              : "Informazioni complete"}
          </p>
          {canEdit ? (
            <button
              className="inline-flex min-h-9 items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 text-xs font-bold text-slate-800"
              type="button"
              onClick={onEdit}
            >
              <Pencil size={14} />
              Modifica informazioni
            </button>
          ) : null}
        </div>
        {missingFields.length ? (
          <p className="mt-2 text-xs leading-5 text-amber-800">
            {missingFields
              .slice(0, 5)
              .map((field) => field.label)
              .join(", ")}
            {missingFields.length > 5
              ? ` e altre ${missingFields.length - 5}`
              : ""}
            .
          </p>
        ) : null}
      </div>

      <div className="mt-5 grid gap-3 text-sm">
        <InfoRow label="Proprietario" value={formatOwner(record)} />
        <InfoRow label="Email" value={record.contact?.email ?? "Non indicata"} />
        <InfoRow label="Telefono" value={record.contact?.phone ?? "Non indicato"} />
        <InfoRow
          label="Indirizzo"
          value={record.contact?.preciseAddress ?? "Non indicato"}
        />
        <InfoRow
          label="Area"
          value={[
            record.property?.city,
            record.property?.province,
            record.property?.region,
          ]
            .filter(Boolean)
            .join(", ")}
        />
        <InfoRow
          label="Immobile"
          value={`${record.property?.propertyType ?? "Immobile"} - ${
            record.property?.areaSqm ?? 0
          } mq`}
        />
        <InfoRow
          label="Camere / Bagni"
          value={`${record.property?.bedrooms ?? 0} / ${record.property?.bathrooms ?? 0}`}
        />
        <InfoRow label="Tempistica" value={record.property?.timing ?? "Non indicata"} />
        <InfoRow
          label="Tipologia lead"
          value={record.ownerVerified ? "Lead verificato" : "Lead in target"}
        />
        <InfoRow
          label="Consensi"
          value={[
            record.consents.privacy ? "Privacy" : null,
            record.consents.dataSharing ? "Condivisione dati" : null,
            record.consents.marketing ? "Marketing" : null,
          ]
            .filter(Boolean)
            .join(", ")}
        />
      </div>

      <section className="mt-5 border-t border-slate-200 pt-5">
        <p className="text-sm font-bold text-ink">Controllo duplicati</p>
        <DuplicateCheckBox record={record} />
      </section>

      <section className="mt-5 border-t border-slate-200 pt-5">
        <p className="text-sm font-bold text-ink">Servizi richiesti</p>
        <div className="mt-2 flex flex-wrap gap-2">
          {(record.property?.requestedServices ?? []).length > 0 ? (
            (record.property?.requestedServices ?? []).map((service) => (
              <span
                key={service}
                className="rounded-full bg-fog px-3 py-1 text-xs font-semibold text-ink"
              >
                {service}
              </span>
            ))
          ) : (
            <p className="text-sm text-muted">Nessun servizio selezionato.</p>
          )}
        </div>
      </section>

      <section className="mt-5 border-t border-slate-200 pt-5">
        <p className="text-sm font-bold text-ink">Note facoltative proprietario</p>
        <p className="mt-2 whitespace-pre-line rounded-xl border border-slate-200 bg-paper p-3 text-sm leading-6 text-muted">
          {record.property?.description?.trim() || "Nessuna nota facoltativa inserita."}
        </p>
      </section>

      <AdminLeadPhotos key={`property-photos-${record.ownerRequestId}`} ownerRequestId={record.ownerRequestId}
        canUpload={canManage} getAccessToken={getAccessToken} />

      {!gold && <section className="mt-5 border-t border-slate-200 pt-5">
        <p className="text-sm font-bold text-ink">Disponibilita marketplace</p>
        <div className="mt-3 grid grid-cols-2 gap-3">
          <div className="rounded-lg border border-slate-200 bg-paper p-3">
            <p className="text-xs font-bold uppercase tracking-[0.12em] text-muted">
              Slot
            </p>
            <p className="mt-1 text-xl font-bold text-ink">
              {record.lead?.sharedSlotsAvailable ?? 2}/2
            </p>
          </div>
          <div className="rounded-lg border border-slate-200 bg-paper p-3">
            <p className="text-xs font-bold uppercase tracking-[0.12em] text-muted">
              Esclusiva
            </p>
            <p className="mt-1 text-sm font-bold text-ink">
              {record.lead?.exclusivePurchaseId ? "Acquistata" : "Disponibile"}
            </p>
          </div>
        </div>
      </section>}

      {canApprove ? (
        <section className="mt-5 border-t border-slate-200 pt-5">
          {canPublishToPrime ? (
            <PrimePublicationSettings
              draft={approvalDraft}
              targets={primeTargets}
              loading={primeTargetsLoading}
              onChange={onApprovalDraftChange}
            />
          ) : null}
          {record.sublettingFeatureAvailable ? (
            <label className="mb-4 flex items-start gap-3 rounded-lg border border-violet-200 bg-violet-50 p-4">
              <input
                className="mt-0.5 size-4 accent-violet-700"
                type="checkbox"
                checked={approvalDraft.sublettingAvailable}
                onChange={(event) =>
                  onApprovalDraftChange({
                    sublettingAvailable: event.target.checked,
                  })
                }
              />
              <span className="min-w-0">
                <span className="block text-sm font-bold text-violet-900">
                  Disponibile alla sublocazione
                </span>
                <span className="mt-1 block text-xs leading-5 text-violet-800">
                  Seleziona se il proprietario ha dichiarato questa disponibilità
                  durante la verifica telefonica.
                </span>
              </span>
            </label>
          ) : null}
          <label className="mb-4 flex items-start gap-3 rounded-lg border border-blue-200 bg-blue-50 p-4">
            <input
              className="mt-0.5 size-4 accent-blue-600"
              type="checkbox"
              checked={approvalDraft.ownerVerified}
              onChange={(event) =>
                onApprovalDraftChange({ ownerVerified: event.target.checked })
              }
            />
            <span className="min-w-0">
              <span className="block text-sm font-bold text-blue-900">
                Proprietario verificato
              </span>
              <span className="mt-1 block text-xs leading-5 text-blue-800">
                Seleziona solo dopo la verifica telefonica. Il badge sarà visibile nel
                Marketplace.
              </span>
            </span>
          </label>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm font-bold text-ink">Prezzi pubblicazione</p>
            <span className="rounded-full bg-slate-100 px-3 py-1 text-xs font-semibold text-slate-600">
              {approvalDraft.pricesCustomized
                ? "Prezzo personalizzato"
                : approvalDraft.ownerVerified
                  ? record.pricingByType.verified.label
                  : record.pricingByType.inTarget.label}
            </span>
          </div>
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            <PriceInput
              label="Condiviso"
              valueCents={approvalDraft.sharedPriceCents}
              onChange={(value) =>
                onApprovalDraftChange({
                  sharedPriceCents: value,
                  pricesCustomized: true,
                })
              }
            />
            <PriceInput
              label="Esclusivo"
              valueCents={approvalDraft.exclusivePriceCents}
              onChange={(value) =>
                onApprovalDraftChange({
                  exclusivePriceCents: value,
                  pricesCustomized: true,
                })
              }
            />
          </div>
          <p className="mt-2 text-xs leading-5 text-muted">
            La regola geografica prevale sul default della tipologia. Puoi comunque
            personalizzare entrambi i prezzi per questo lead.
          </p>
        </section>
      ) : null}

      {!gold && <section className="mt-5 border-t border-slate-200 pt-5">
        <p className="text-sm font-bold text-ink">Acquisti</p>
        {record.purchases.length > 0 ? (
          <div className="mt-3 grid gap-2">
            {record.purchases.map((purchase) => (
              <div
                key={purchase.id}
                className="rounded-lg border border-slate-200 bg-paper p-3 text-sm"
              >
                <p className="font-semibold text-ink">
                  {purchase.mode === "exclusive" ? "Esclusiva" : "Condiviso"} -{" "}
                  {formatCents(purchase.amountCents)}
                </p>
                <p className="mt-1 text-muted">
                  {purchase.buyerCompany ?? purchase.buyerName ?? "PM non indicato"}
                </p>
                <p className="mt-1 text-xs text-muted">{purchase.buyerEmail}</p>
              </div>
            ))}
          </div>
        ) : (
          <p className="mt-2 text-sm text-muted">Nessun acquisto registrato.</p>
        )}
      </section>}

      {record.lead && record.purchases.length > 0 ? <AdminBookingCallTask key={record.lead.id} leadId={record.lead.id} embedded /> : null}

      <section className="mt-5 border-t border-slate-200 pt-5">
        <p className="text-sm font-bold text-ink">Note interne</p>
        <p className="mt-2 text-sm leading-6 text-muted">
          {record.qualificationNotes ?? "Nessuna nota inserita."}
        </p>
      </section>

      {canManage ? (
        <AdminLeadVerificationCompensation
          ownerRequestId={record.ownerRequestId}
        />
      ) : null}

      {record.statusReason ? (
        <section className="mt-5 border-t border-slate-200 pt-5">
          <p className="text-sm font-bold text-ink">Motivazione stato</p>
          <p className="mt-2 whitespace-pre-line rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm leading-6 text-amber-900">
            {record.statusReason}
          </p>
          {record.statusChangedAt ? (
            <p className="mt-2 text-xs text-muted">
              Aggiornato il {formatDateTime(record.statusChangedAt)}
            </p>
          ) : null}
        </section>
      ) : null}

      <div className="mt-5 grid gap-3">
        {canPublishToPrime && canReleasePrimeLead(record) ? (
          <button
            className="btn btn-primary w-full"
            type="button"
            disabled={isBusy}
            onClick={() => onReleasePrime(record)}
          >
            <Globe2 size={18} />
            {isBusy ? "Pubblicazione..." : "Rendi pubblico ora"}
          </button>
        ) : null}
        {canManuallyPublishTelegram && canSendManualTelegram(record) ? (
          <button
            className="btn w-full border border-sky-200 bg-sky-50 text-sky-800 hover:bg-sky-100"
            type="button"
            disabled={isBusy}
            onClick={() => onManualTelegram(record)}
          >
            <Send size={18} />
            {isBusy ? "Invio Telegram..." : "Invio manuale su Telegram"}
          </button>
        ) : null}
        {canManage && isExpiredAdminLead(record) ? (
          <button
            className="btn btn-primary w-full"
            type="button"
            disabled={isBusy}
            onClick={() => onRepublish(record)}
          >
            <RotateCcw size={18} />
            {isBusy ? "Ripubblicazione..." : "Ripubblica nel Marketplace"}
          </button>
        ) : null}
        {canApprove ? (
          <button
            className="btn btn-primary w-full"
            type="button"
            disabled={isBusy}
            onClick={() => onApprove(record)}
          >
            <CheckCircle2 size={18} />
            {isBusy
              ? "Pubblicazione..."
              : approvalDraft.visibilityMode === "prime_private"
                ? "Approva e assegna in Prime Zone"
                : "Approva e pubblica"}
          </button>
        ) : null}

        {canManage && (isNewLead(record) || isPendingLead(record)) ? (
          <div className="grid gap-2">
            <textarea
              className="min-h-24 rounded-lg border border-slate-200 bg-white p-3 text-sm text-ink outline-none focus:border-green/60 focus:ring-4 focus:ring-green/10"
              placeholder="Motivazione interna per Pending o scarto"
              value={actionReason}
              onChange={(event) => onActionReasonChange(event.target.value)}
            />
            {isNewLead(record) ? (
              <button
                className="btn btn-secondary w-full"
                type="button"
                disabled={isBusy}
                onClick={() => onMoveToStatus(record, "pending")}
              >
                <Clock3 size={18} />
                Sposta in Pending
              </button>
            ) : null}
            {isPendingLead(record) ? (
              <button
                className="btn btn-secondary w-full"
                type="button"
                disabled={isBusy}
                onClick={() => onMoveToStatus(record, "to_verify")}
              >
                <ListChecks size={18} />
                Sposta in Nuovi Lead
              </button>
            ) : null}
            <button
              className="btn btn-secondary w-full"
              type="button"
              disabled={isBusy}
              onClick={() => onReject(record)}
            >
              <XCircle size={18} />
              Scarta lead
            </button>
          </div>
        ) : null}

        {record.requestStatus === "not_publishable" ? (
          <button
            className="btn btn-secondary w-full"
            type="button"
            disabled={isBusy}
            onClick={() => onMoveToStatus(record, "to_verify")}
          >
            <ListChecks size={18} />
            Ripristina in Nuovi Lead
          </button>
        ) : null}
      </div>
    </aside>
  );
}

function PrimePublicationSettings({
  draft,
  targets,
  loading,
  onChange,
}: {
  draft: ApprovalPriceDraft;
  targets: PrimeTarget[];
  loading: boolean;
  onChange: (update: Partial<ApprovalPriceDraft>) => void;
}) {
  const [query, setQuery] = useState("");
  const normalizedQuery = query.trim().toLowerCase();
  const visibleTargets = targets.filter((target) => {
    if (!normalizedQuery) return true;
    return [
      target.firstName,
      target.lastName,
      target.email,
      target.primaryCity,
      target.accountManager?.firstName,
      target.accountManager?.lastName,
      target.accountManager?.email,
    ]
      .filter(Boolean)
      .join(" ")
      .toLowerCase()
      .includes(normalizedQuery);
  });
  const selectedTarget = targets.find(
    (target) =>
      target.propertyManagerId === draft.primeTargetPropertyManagerId,
  );
  return (
    <div className="mb-5 rounded-xl border border-amber-200 bg-amber-50/60 p-4">
      <div className="flex items-start gap-3">
        <span className="rounded-lg bg-amber-100 p-2 text-amber-700">
          <Crown size={19} />
        </span>
        <div>
          <p className="text-sm font-bold text-ink">Visibilita iniziale</p>
          <p className="mt-1 text-xs leading-5 text-muted">
            Il Marketplace mantiene il flusso attuale. Prime Zone riserva il lead
            temporaneamente a un solo PM e non invia comunicazioni pubbliche.
          </p>
        </div>
      </div>

      <div className="mt-4 grid gap-2 sm:grid-cols-2">
        <label
          className={`flex min-h-12 cursor-pointer items-center gap-3 rounded-lg border px-4 text-sm font-bold ${
            draft.visibilityMode === "public"
              ? "border-green bg-white text-green"
              : "border-slate-200 bg-white text-slate-700"
          }`}
        >
          <input
            type="radio"
            name="lead-visibility-mode"
            checked={draft.visibilityMode === "public"}
            onChange={() =>
              onChange({
                visibilityMode: "public",
                primeTargetPropertyManagerId: null,
              })
            }
          />
          Marketplace pubblico
        </label>
        <label
          className={`flex min-h-12 cursor-pointer items-center gap-3 rounded-lg border px-4 text-sm font-bold ${
            draft.visibilityMode === "prime_private"
              ? "border-amber-400 bg-white text-amber-800"
              : "border-slate-200 bg-white text-slate-700"
          }`}
        >
          <input
            type="radio"
            name="lead-visibility-mode"
            checked={draft.visibilityMode === "prime_private"}
            onChange={() => onChange({ visibilityMode: "prime_private" })}
          />
          Prime Zone
        </label>
      </div>

      {draft.visibilityMode === "prime_private" ? (
        <div className="mt-4 grid gap-4 border-t border-amber-200 pt-4">
          <label className="grid gap-2 text-sm font-semibold text-ink">
            Durata accesso esclusivo
            <div className="flex min-h-11 items-center rounded-lg border border-slate-200 bg-white px-3 focus-within:border-amber-400">
              <input
                className="min-h-10 min-w-0 flex-1 bg-transparent outline-none"
                inputMode="numeric"
                min={1}
                max={720}
                value={draft.primeAccessDurationHours}
                onChange={(event) =>
                  onChange({
                    primeAccessDurationHours: Math.min(
                      720,
                      Math.max(
                        1,
                        Number.parseInt(event.target.value, 10) || 1,
                      ),
                    ),
                  })
                }
              />
              <span className="text-sm font-semibold text-muted">ore</span>
            </div>
            <span className="text-xs font-medium text-muted">
              Scadenza: {draft.primeAccessDurationHours} ore dopo la conferma.
            </span>
          </label>

          <div>
            <label className="grid gap-2 text-sm font-semibold text-ink">
              Property Manager PRIME destinatario
              <span className="relative block">
                <Search
                  className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted"
                  size={16}
                />
                <input
                  className="filter-select min-h-11 pl-10"
                  placeholder="Cerca nome, email, citta o Account Manager"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                />
              </span>
            </label>

            {loading ? (
              <p className="mt-3 text-sm text-muted">Carico i PM PRIME attivi...</p>
            ) : visibleTargets.length ? (
              <div className="mt-3 max-h-64 overflow-y-auto rounded-lg border border-slate-200 bg-white p-2">
                {visibleTargets.map((target) => {
                  const active =
                    draft.primeTargetPropertyManagerId ===
                    target.propertyManagerId;
                  return (
                    <button
                      key={target.propertyManagerId}
                      className={`w-full rounded-lg border p-3 text-left transition ${
                        active
                          ? "border-amber-400 bg-amber-50"
                          : "border-transparent hover:bg-slate-50"
                      }`}
                      type="button"
                      onClick={() =>
                        onChange({
                          primeTargetPropertyManagerId:
                            target.propertyManagerId,
                        })
                      }
                    >
                      <span className="block text-sm font-bold text-ink">
                        {formatPrimeTargetName(target)}
                      </span>
                      <span className="mt-1 block text-xs text-muted">
                        {target.email}
                        {target.primaryCity ? ` · ${target.primaryCity}` : ""}
                      </span>
                    </button>
                  );
                })}
              </div>
            ) : (
              <p className="mt-3 rounded-lg border border-amber-200 bg-white p-3 text-sm text-amber-800">
                Nessun Property Manager PRIME attivo corrisponde alla ricerca.
              </p>
            )}
          </div>

          {selectedTarget ? (
            <div className="rounded-lg border border-amber-200 bg-white p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="font-bold text-ink">
                  {formatPrimeTargetName(selectedTarget)}
                </p>
                <span className="rounded-full bg-amber-100 px-3 py-1 text-xs font-bold text-amber-800">
                  PRIME attivo
                </span>
              </div>
              <div className="mt-3 grid gap-2 text-xs text-muted sm:grid-cols-2">
                <span>
                  Scadenza PRIME: {selectedTarget.primeExpiresAt
                    ? formatDateTime(selectedTarget.primeExpiresAt)
                    : "Nessuna scadenza"}
                </span>
                <span>
                  Wallet: {formatCents(selectedTarget.walletBalanceCents)}
                </span>
                <span className="sm:col-span-2">
                  Account Manager: {selectedTarget.accountManager
                    ? formatPrimeManagerName(selectedTarget.accountManager)
                    : "Non assegnato"}
                </span>
              </div>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function formatPrimeTargetName(target: PrimeTarget) {
  return [target.firstName, target.lastName].filter(Boolean).join(" ") || target.email;
}

function formatPrimeManagerName(manager: PrimeTarget["accountManager"]) {
  if (!manager) return "Non assegnato";
  return [manager.firstName, manager.lastName].filter(Boolean).join(" ") || manager.email;
}

function PublishWarningModal({
  record,
  onClose,
  onEdit,
  onPublish,
}: {
  record: AdminLeadRecord;
  onClose: () => void;
  onEdit: () => void;
  onPublish: () => void;
}) {
  const missingFields = getMissingLeadFields(record);
  const groupedFields = groupMissingFields(missingFields);

  useEffect(() => {
    const previousBodyOverflow = document.body.style.overflow;
    const previousHtmlOverflow = document.documentElement.style.overflow;
    document.body.style.overflow = "hidden";
    document.documentElement.style.overflow = "hidden";

    return () => {
      document.body.style.overflow = previousBodyOverflow;
      document.documentElement.style.overflow = previousHtmlOverflow;
    };
  }, []);

  return (
    <div
      className="fixed inset-0 z-[95] flex items-end bg-slate-950/50 sm:items-center sm:justify-center sm:p-5"
      role="dialog"
      aria-modal="true"
      aria-labelledby="publish-warning-title"
    >
      <div className="max-h-[100dvh] w-full overflow-y-auto bg-white shadow-2xl sm:max-w-xl sm:rounded-lg">
        <div className="border-b border-slate-200 px-5 py-5 sm:px-6">
          <div className="flex items-start gap-3">
            <span className="rounded-lg bg-amber-100 p-2 text-amber-700">
              <AlertCircle size={20} />
            </span>
            <div className="min-w-0">
              <p className="section-kicker">Verifica pubblicazione</p>
              <h2
                className="mt-1 text-xl font-semibold text-ink"
                id="publish-warning-title"
              >
                Il lead presenta informazioni mancanti
              </h2>
              <p className="mt-2 text-sm leading-6 text-muted">
                Puoi completarle adesso oppure pubblicare comunque il lead nel
                marketplace.
              </p>
            </div>
          </div>
        </div>

        <div className="grid gap-4 px-5 py-5 sm:px-6">
          {groupedFields.map((group) => (
            <section
              className="rounded-lg border border-slate-200 bg-paper p-4"
              key={group.label}
            >
              <p className="text-xs font-bold uppercase text-slate-500">
                {group.label}
              </p>
              <ul className="mt-2 grid gap-1 text-sm text-ink">
                {group.fields.map((field) => (
                  <li className="flex items-start gap-2" key={field.key}>
                    <span className="mt-2 size-1.5 shrink-0 rounded-full bg-amber-500" />
                    {field.label}
                  </li>
                ))}
              </ul>
            </section>
          ))}

          {!record.contact?.email || !record.contact?.phone ? (
            <p className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm font-semibold leading-6 text-red-700">
              Attenzione: dopo l&apos;acquisto il Property Manager potrebbe non
              trovare tutti i dati necessari per contattare il proprietario.
            </p>
          ) : null}
        </div>

        <div className="flex flex-col-reverse gap-3 border-t border-slate-200 bg-slate-50 px-5 py-4 sm:flex-row sm:justify-end sm:px-6">
          <button className="btn btn-secondary" type="button" onClick={onClose}>
            Annulla
          </button>
          <button
            className="btn btn-secondary"
            type="button"
            onClick={onEdit}
          >
            <Pencil size={17} />
            Modifica informazioni
          </button>
          <button className="btn btn-primary" type="button" onClick={onPublish}>
            <CheckCircle2 size={17} />
            Pubblica comunque
          </button>
        </div>
      </div>
    </div>
  );
}

function ManualTelegramConfirmationModal({
  record,
  isSending,
  onCancel,
  onConfirm,
}: {
  record: AdminLeadRecord;
  isSending: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  useEffect(() => {
    const previousBodyOverflow = document.body.style.overflow;
    const previousHtmlOverflow = document.documentElement.style.overflow;
    document.body.style.overflow = "hidden";
    document.documentElement.style.overflow = "hidden";

    return () => {
      document.body.style.overflow = previousBodyOverflow;
      document.documentElement.style.overflow = previousHtmlOverflow;
    };
  }, []);

  return (
    <div
      className="fixed inset-0 z-[100] flex items-end bg-slate-950/50 sm:items-center sm:justify-center sm:p-5"
      role="dialog"
      aria-modal="true"
      aria-labelledby="telegram-manual-confirmation-title"
    >
      <div className="w-full bg-white shadow-2xl sm:max-w-md sm:rounded-lg">
        <div className="px-5 py-6 sm:px-6">
          <span className="inline-flex rounded-lg bg-sky-100 p-2 text-sky-700">
            <Send size={21} />
          </span>
          <p className="mt-4 section-kicker text-sky-700">Canale Telegram</p>
          <h2
            className="mt-1 text-xl font-semibold text-ink"
            id="telegram-manual-confirmation-title"
          >
            Invia nuovamente l&apos;annuncio?
          </h2>
          <p className="mt-3 text-sm leading-6 text-muted">
            Pubblicherai <strong className="text-ink">{record.lead?.title ?? buildDefaultTitle(record)}</strong>{" "}
            nel canale Telegram con il link al marketplace.
          </p>
        </div>
        <div className="flex flex-col-reverse gap-3 border-t border-slate-200 bg-slate-50 px-5 py-4 sm:flex-row sm:justify-end sm:px-6">
          <button
            className="btn btn-secondary"
            type="button"
            disabled={isSending}
            onClick={onCancel}
          >
            Annulla
          </button>
          <button
            className="btn w-full bg-sky-600 text-white hover:bg-sky-700 sm:w-auto"
            type="button"
            disabled={isSending}
            onClick={onConfirm}
          >
            <Send size={17} />
            {isSending ? "Invio in corso..." : "Invia su Telegram"}
          </button>
        </div>
      </div>
    </div>
  );
}

function RepublishConfirmationModal({
  record,
  isPublishing,
  onCancel,
  onConfirm,
}: {
  record: AdminLeadRecord;
  isPublishing: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  useEffect(() => {
    const previousBodyOverflow = document.body.style.overflow;
    const previousHtmlOverflow = document.documentElement.style.overflow;
    document.body.style.overflow = "hidden";
    document.documentElement.style.overflow = "hidden";

    return () => {
      document.body.style.overflow = previousBodyOverflow;
      document.documentElement.style.overflow = previousHtmlOverflow;
    };
  }, []);

  return (
    <div
      className="fixed inset-0 z-[100] flex items-end bg-slate-950/50 sm:items-center sm:justify-center sm:p-5"
      role="dialog"
      aria-modal="true"
      aria-labelledby="republish-confirmation-title"
    >
      <div className="w-full bg-white shadow-2xl sm:max-w-lg sm:rounded-lg">
        <div className="px-5 py-6 sm:px-6">
          <span className="inline-flex rounded-lg bg-mint p-2 text-green">
            <RotateCcw size={21} />
          </span>
          <p className="mt-4 section-kicker">Lead scaduto</p>
          <h2
            className="mt-1 text-xl font-semibold text-ink"
            id="republish-confirmation-title"
          >
            Ripubblicare l&apos;annuncio?
          </h2>
          <p className="mt-3 text-sm leading-6 text-muted">
            <strong className="text-ink">
              {record.lead?.title ?? buildDefaultTitle(record)}
            </strong>{" "}
            tornera disponibile per un nuovo periodo calcolato dalle Impostazioni.
            Prezzi, note e acquisti gia registrati resteranno invariati.
          </p>
          <p className="mt-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm font-semibold leading-6 text-amber-900">
            Questa ripubblicazione non inviera email ai Property Manager e non
            pubblichera messaggi automatici su Telegram.
          </p>
        </div>
        <div className="flex flex-col-reverse gap-3 border-t border-slate-200 bg-slate-50 px-5 py-4 sm:flex-row sm:justify-end sm:px-6">
          <button
            className="btn btn-secondary"
            type="button"
            disabled={isPublishing}
            onClick={onCancel}
          >
            Annulla
          </button>
          <button
            className="btn btn-primary w-full sm:w-auto"
            type="button"
            disabled={isPublishing}
            onClick={onConfirm}
          >
            <RotateCcw size={17} />
            {isPublishing ? "Ripubblicazione..." : "Conferma ripubblicazione"}
          </button>
        </div>
      </div>
    </div>
  );
}

function PrimeReleaseConfirmationModal({
  record,
  isPublishing,
  onCancel,
  onConfirm,
}: {
  record: AdminLeadRecord;
  isPublishing: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  useEffect(() => {
    const previousBodyOverflow = document.body.style.overflow;
    const previousHtmlOverflow = document.documentElement.style.overflow;
    document.body.style.overflow = "hidden";
    document.documentElement.style.overflow = "hidden";

    return () => {
      document.body.style.overflow = previousBodyOverflow;
      document.documentElement.style.overflow = previousHtmlOverflow;
    };
  }, []);

  return (
    <div
      className="fixed inset-0 z-[100] flex items-end bg-slate-950/50 sm:items-center sm:justify-center sm:p-5"
      role="dialog"
      aria-modal="true"
      aria-labelledby="prime-release-confirmation-title"
    >
      <div className="w-full bg-white shadow-2xl sm:max-w-lg sm:rounded-lg">
        <div className="px-5 py-6 sm:px-6">
          <span className="inline-flex rounded-lg bg-amber-100 p-2 text-amber-700">
            <Globe2 size={21} />
          </span>
          <p className="mt-4 section-kicker text-amber-700">Prime Zone</p>
          <h2
            className="mt-1 text-xl font-semibold text-ink"
            id="prime-release-confirmation-title"
          >
            Rendere pubblico il lead adesso?
          </h2>
          <p className="mt-3 text-sm leading-6 text-muted">
            <strong className="text-ink">
              {record.lead?.title ?? buildDefaultTitle(record)}
            </strong>{" "}
            uscira dalla Prime Zone e sara subito acquistabile nel Marketplace
            pubblico.
          </p>
          <p className="mt-3 rounded-lg border border-green/20 bg-green/10 p-3 text-sm font-semibold leading-6 text-green">
            Verranno avviate tutte le automazioni della nuova pubblicazione:
            notifiche interne, email ai PM e messaggio automatico su Telegram.
          </p>
        </div>
        <div className="flex flex-col-reverse gap-3 border-t border-slate-200 bg-slate-50 px-5 py-4 sm:flex-row sm:justify-end sm:px-6">
          <button
            className="btn btn-secondary"
            type="button"
            disabled={isPublishing}
            onClick={onCancel}
          >
            Annulla
          </button>
          <button
            className="btn btn-primary w-full sm:w-auto"
            type="button"
            disabled={isPublishing}
            onClick={onConfirm}
          >
            <Globe2 size={17} />
            {isPublishing ? "Pubblicazione..." : "Conferma pubblicazione"}
          </button>
        </div>
      </div>
    </div>
  );
}

function StatCard({
  icon: Icon,
  label,
  value,
  tone,
}: {
  icon: typeof Clock3;
  label: string;
  value: number;
  tone: "green" | "blue" | "slate" | "amber" | "red";
}) {
  const tones = {
    green: "bg-mint text-green",
    blue: "bg-blue-100 text-blue-700",
    slate: "bg-slate-100 text-slate-700",
    amber: "bg-amber-100 text-amber-700",
    red: "bg-red-100 text-red-700",
  };

  return (
    <div className="card p-4">
      <div className="flex items-center justify-between gap-3">
        <p className="text-sm font-semibold text-muted">{label}</p>
        <span className={`rounded-lg p-2 ${tones[tone]}`}>
          <Icon size={18} />
        </span>
      </div>
      <p className="mt-4 text-3xl font-semibold text-ink">{value}</p>
    </div>
  );
}

function FirstWorkedBadge({ record }: { record: AdminLeadRecord }) {
  const worker = record.firstWorkedBy;
  if (!worker) return null;

  const firstName = worker.firstName?.trim() ?? "";
  const lastInitial = worker.lastName?.trim().slice(0, 1) ?? "";
  const label = `${firstName}${lastInitial ? ` ${lastInitial}.` : ""}`.trim();
  if (!label) return null;

  const color = worker.badgeColor ?? "#2563EB";
  return (
    <span
      className="max-w-[132px] truncate rounded-full border px-2.5 py-1 text-xs font-bold"
      style={{ borderColor: color, color, backgroundColor: `${color}14` }}
      title={`Prima lavorazione: ${label}`}
    >
      {label}
    </span>
  );
}

function StatusBadge({ record }: { record: AdminLeadRecord | AdminLeadListRecord }) {
  if (record.lead?.visibilityMode === "prime_private") {
    return (
      <span className="inline-flex w-fit items-center gap-1 rounded-full bg-amber-100 px-3 py-1 text-xs font-bold text-amber-800">
        <Crown size={14} />
        Prime Zone
      </span>
    );
  }

  if (record.requestStatus === "waiting_for_completion") {
    return (
      <span className="inline-flex w-fit items-center gap-1 rounded-full bg-amber-100 px-3 py-1 text-xs font-bold text-amber-700">
        <Clock3 size={14} />
        Da completare
      </span>
    );
  }

  if (isNewLead(record)) {
    return (
      <span className="inline-flex w-fit items-center gap-1 rounded-full bg-mint px-3 py-1 text-xs font-bold text-green">
        <ListChecks size={14} />
        Nuovo Lead
      </span>
    );
  }

  if (isPendingLead(record)) {
    return (
      <span className="inline-flex w-fit items-center gap-1 rounded-full bg-amber-100 px-3 py-1 text-xs font-bold text-amber-700">
        <Clock3 size={14} />
        Pending
      </span>
    );
  }

  if (isExpiredAdminLead(record)) {
    return (
      <span className="inline-flex w-fit items-center gap-1 rounded-full bg-amber-100 px-3 py-1 text-xs font-bold text-amber-700">
        <TimerOff size={14} />
        Scaduto
      </span>
    );
  }

  if (record.requestStatus === "published") {
    return (
      <span className="inline-flex w-fit items-center gap-1 rounded-full bg-blue-100 px-3 py-1 text-xs font-bold text-blue-700">
        <ShieldCheck size={14} />
        Marketplace
      </span>
    );
  }

  if (record.requestStatus === "not_publishable") {
    return (
      <span className="inline-flex w-fit items-center gap-1 rounded-full bg-red-100 px-3 py-1 text-xs font-bold text-red-700">
        <AlertCircle size={14} />
        Scartato
      </span>
    );
  }

  return (
    <span className="inline-flex w-fit items-center gap-1 rounded-full bg-slate-100 px-3 py-1 text-xs font-bold text-slate-700">
      <Eye size={14} />
      {record.requestStatus}
    </span>
  );
}

function LeadTypeBadge({ ownerVerified }: { ownerVerified: boolean }) {
  return ownerVerified ? (
    <span className="inline-flex w-fit items-center gap-1 rounded-full bg-blue-50 px-2.5 py-1 text-[11px] font-bold text-blue-700">
      <Sparkles size={13} />
      Premium
    </span>
  ) : (
    <span className="inline-flex w-fit items-center gap-1 rounded-full bg-amber-50 px-2.5 py-1 text-[11px] font-bold text-amber-700">
      <Tag size={13} />
      Standard
    </span>
  );
}

function DuplicateCheckBox({ record }: { record: AdminLeadRecord }) {
  const duplicateCheck = record.duplicateCheck;

  if (duplicateCheck.status === "clear") {
    return (
      <p className="mt-2 rounded-xl border border-green/15 bg-green/5 p-3 text-sm font-semibold text-green">
        Nessun duplicato rilevato.
      </p>
    );
  }

  if (duplicateCheck.status === "unchecked") {
    return (
      <p className="mt-2 rounded-xl border border-slate-200 bg-paper p-3 text-sm text-muted">
        Controllo non disponibile per questa richiesta.
      </p>
    );
  }

  return (
    <div className="mt-2 rounded-xl border border-red-200 bg-red-50 p-3">
      <p className="text-sm font-bold text-red-700">
        {duplicateCheck.status === "duplicate"
          ? "Duplicato probabile"
          : "Possibile duplicato"}{" "}
        ({duplicateCheck.highestScore}%)
      </p>
      <div className="mt-3 grid gap-2">
        {duplicateCheck.matches.map((match) => (
          <div key={match.ownerRequestId} className="rounded-lg bg-white p-3 text-sm">
            <p className="font-semibold text-ink">
              LH-{match.ownerRequestId.slice(0, 8).toUpperCase()} - {match.score}%
            </p>
            <p className="mt-1 text-xs font-semibold uppercase tracking-[0.08em] text-muted">
              Stato: {match.status}
            </p>
            {match.reasons.length ? (
              <ul className="mt-2 grid gap-1 text-xs font-semibold text-red-700">
                {match.reasons.map((reason) => (
                  <li key={reason}>{reason}</li>
                ))}
              </ul>
            ) : null}
          </div>
        ))}
      </div>
    </div>
  );
}

function InfoRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="grid grid-cols-[105px_1fr] gap-3">
      <span className="font-semibold text-muted">{label}</span>
      <span className="min-w-0 break-words text-ink">{value || "Non indicato"}</span>
    </div>
  );
}

function PriceInput({
  label,
  valueCents,
  onChange,
}: {
  label: string;
  valueCents: number;
  onChange: (value: number) => void;
}) {
  return (
    <label className="grid gap-2 text-xs font-bold uppercase tracking-[0.12em] text-muted">
      {label}
      <div className="flex min-h-11 items-center rounded-lg border border-slate-200 bg-white px-3 focus-within:border-green/60">
        <span className="pr-2 text-sm font-semibold text-slate-500">EUR</span>
        <input
          className="min-h-10 w-full bg-transparent text-sm font-semibold text-ink outline-none"
          inputMode="decimal"
          value={valueCents / 100}
          onChange={(event) => onChange(parseEuroCents(event.target.value))}
        />
      </div>
    </label>
  );
}

function parseEuroCents(value: string) {
  const normalized = value.replace(",", ".").replace(/[^\d.]/g, "");
  const amount = Number.parseFloat(normalized);

  return Number.isFinite(amount) ? Math.max(0, Math.round(amount * 100)) : 0;
}

function isNewLead(record: { requestStatus: string }) {
  return record.requestStatus === "to_verify";
}

function matchesPipelineSearch(record: Pick<LeadPipelineRecord, "contact" | "property" | "lead">, query: string) {
  const text = [record.contact?.firstName, record.contact?.lastName, record.contact?.email, record.contact?.phone,
    record.property?.city, record.property?.province, record.property?.region, record.property?.propertyType,
    record.property?.description, record.lead?.title].filter(Boolean).join(" ").toLowerCase();
  return !query.trim() || text.includes(query.trim().toLowerCase());
}

function mergeApprovalDraft(
  record: AdminLeadRecord,
  current: ApprovalPriceDraft,
  update: Partial<ApprovalPriceDraft>,
): ApprovalPriceDraft {
  const typeChanged =
    typeof update.ownerVerified === "boolean" &&
    update.ownerVerified !== current.ownerVerified;
  const priceChanged =
    update.sharedPriceCents !== undefined ||
    update.exclusivePriceCents !== undefined;

  if (typeChanged && !current.pricesCustomized && !priceChanged) {
    const suggestion = update.ownerVerified
      ? record.pricingByType.verified
      : record.pricingByType.inTarget;

    return {
      ...current,
      ownerVerified: Boolean(update.ownerVerified),
      sublettingAvailable:
        update.sublettingAvailable ?? current.sublettingAvailable,
      sharedPriceCents: suggestion.sharedPriceCents,
      exclusivePriceCents: suggestion.exclusivePriceCents,
      pricesCustomized: false,
    };
  }

  return {
    ...current,
    ...update,
    pricesCustomized:
      update.pricesCustomized ?? (current.pricesCustomized || priceChanged),
  };
}

function isPendingLead(record: { requestStatus: string }) {
  return record.requestStatus === "pending";
}

function canSendManualTelegram(record: AdminLeadRecord) {
  return (
    record.requestStatus === "published" &&
    Boolean(record.lead) &&
    ["available", "last_availability"].includes(record.lead?.publicStatus ?? "")
  );
}

function canReleasePrimeLead(record: AdminLeadRecord) {
  return (
    record.lead?.visibilityMode === "prime_private" &&
    record.lead.internalStatus === "available" &&
    record.lead.sharedSlotsSold === 0 &&
    !record.lead.exclusivePurchaseId
  );
}

function canEditRequest(record: AdminLeadRecord) {
  return [
    "new_from_meta",
    "waiting_for_completion",
    "completed",
    "pending",
    "to_verify",
    "approved",
    "published",
  ].includes(record.requestStatus);
}

function formatDateTime(value: string) {
  return new Intl.DateTimeFormat("it-IT", {
    dateStyle: "short",
    timeStyle: "short",
  }).format(new Date(value));
}

function groupMissingFields(fields: MissingLeadField[]) {
  const labels: Record<MissingLeadField["group"], string> = {
    proprietario: "Dati proprietario",
    immobile: "Dati immobile",
    consensi: "Consensi",
  };

  return (Object.keys(labels) as MissingLeadField["group"][])
    .map((group) => ({
      label: labels[group],
      fields: fields.filter((field) => field.group === group),
    }))
    .filter((group) => group.fields.length);
}

function formatOwner(record: AdminLeadRecord | AdminLeadListRecord) {
  const name = `${record.contact?.firstName ?? ""} ${record.contact?.lastName ?? ""}`.trim();

  return name || record.contact?.email || "Proprietario non indicato";
}

function buildDefaultTitle(record: AdminLeadRecord | AdminLeadListRecord) {
  const propertyType = record.property?.propertyType ?? "Immobile";
  const place = record.property?.city ?? record.property?.province ?? record.property?.region;

  return place ? `${propertyType} a ${place}` : propertyType;
}
