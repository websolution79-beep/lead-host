"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ChevronDown,
  CheckCircle2,
  Mail,
  Power,
  RefreshCw,
  Save,
  Search,
  Send,
  ShieldCheck,
  Users,
  XCircle,
} from "lucide-react";
import { createPublicSupabaseClient } from "@/lib/supabase/client";
import type {
  TransactionalEmailTemplate,
  TransactionalEmailTemplateId,
} from "@/lib/config/transactional-email-settings";
import {
  isConfigurableRecipientTemplate,
  type TransactionalEmailRecipientConfig,
} from "@/lib/config/transactional-email-recipients";

type EmailLog = {
  id: string;
  recipient_email: string;
  event_type: string;
  subject: string;
  status: string;
  error_message: string | null;
  sent_at: string | null;
  created_at: string;
};

type EmailTemplatesResponse = {
  templates: TransactionalEmailTemplate[];
  logs: EmailLog[];
  logsReady: boolean;
  storageReady: boolean;
  error?: string;
};

type RecipientRole = {
  id: string;
  name: string;
  is_active: boolean;
};

type RecipientMember = {
  id: string;
  roleId: string;
  roleName: string;
  status: "invited" | "active" | "suspended";
  profileStatus: "active" | "suspended";
  email: string;
  firstName: string | null;
  lastName: string | null;
};

type EmailRecipientsResponse = {
  configs: TransactionalEmailRecipientConfig[];
  roles: RecipientRole[];
  members: RecipientMember[];
  configuredAdminEmails: string[];
  canManageRecipients: boolean;
  error?: string;
};

const templateGroups: { label: string; ids: TransactionalEmailTemplateId[] }[] = [
  { label: "Account Property Manager", ids: ["pm.welcome", "pm.verified", "pm.account_deactivated"] },
  { label: "Acquisizione proprietari", ids: ["admin.owner_request_pending", "owner.completion_requested"] },
  { label: "Lead e Marketplace", ids: ["lead.new_available", "lead.gold_available", "lead.digest", "lead.purchased", "lead.booking_call_purchased", "admin.lead_purchased"] },
  { label: "Wallet", ids: ["wallet.top_up"] },
  { label: "Team e compensi", ids: ["team.marketplace_promotion_earned", "team.booking_call_requested"] },
  { label: "Abbonamento Marketplace", ids: [
    "marketplace.activated", "admin.marketplace_activated",
    "marketplace.payment_received", "admin.marketplace_payment_received",
    "marketplace.payment_action_required", "admin.marketplace_payment_action_required",
    "marketplace.payment_failed", "admin.marketplace_payment_failed",
    "marketplace.cancellation_scheduled", "admin.marketplace_cancellation_scheduled",
  ] },
  { label: "Lead Host PRIME", ids: [
    "prime.subscription_activated", "admin.prime_subscription_activated",
    "prime.subscription_renewed", "admin.prime_subscription_renewed",
    "prime.lead_assigned",
  ] },
  { label: "Modulo Marketing", ids: ["addon.marketing_activated", "admin.addon_marketing_activated"] },
  { label: "Assistenza", ids: ["admin.support_request_pending", "admin.support_request_reply", "support.reply"] },
];

function getTemplateAudience(id: TransactionalEmailTemplateId) {
  if (id.startsWith("team.")) return { label: "Membro interessato", className: "bg-amber-50 text-amber-800" };
  if (id.startsWith("admin.")) return { label: "Team / Admin", className: "bg-amber-50 text-amber-800" };
  if (id.startsWith("owner.")) return { label: "Proprietari", className: "bg-sky-50 text-sky-800" };
  return { label: "Iscritti PM", className: "bg-emerald-50 text-emerald-800" };
}

export function AdminEmailTemplatesConsole() {
  const supabase = useMemo(() => createPublicSupabaseClient(), []);
  const [templates, setTemplates] = useState<TransactionalEmailTemplate[]>([]);
  const [selectedId, setSelectedId] = useState<string>("");
  const [logs, setLogs] = useState<EmailLog[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [storageReady, setStorageReady] = useState(true);
  const [logsReady, setLogsReady] = useState(true);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [recipientConfigs, setRecipientConfigs] = useState<
    TransactionalEmailRecipientConfig[]
  >([]);
  const [recipientRoles, setRecipientRoles] = useState<RecipientRole[]>([]);
  const [recipientMembers, setRecipientMembers] = useState<RecipientMember[]>([]);
  const [configuredAdminEmails, setConfiguredAdminEmails] = useState<string[]>([]);
  const [canManageRecipients, setCanManageRecipients] = useState(false);
  const [recipientSaving, setRecipientSaving] = useState(false);
  const [templateSearch, setTemplateSearch] = useState("");
  const [openGroup, setOpenGroup] = useState<string | null>(templateGroups[0].label);

  const selectedTemplate =
    templates.find((template) => template.id === selectedId) ?? templates[0] ?? null;
  const selectedRecipientConfig = selectedTemplate
    ? recipientConfigs.find((config) => config.templateId === selectedTemplate.id) ?? null
    : null;
  const groupedTemplates = useMemo(() => {
    const query = templateSearch.trim().toLocaleLowerCase("it");
    const assignedIds = new Set(templateGroups.flatMap((group) => group.ids));
    const groups = [
      ...templateGroups,
      { label: "Altre email", ids: templates.filter((template) => !assignedIds.has(template.id)).map((template) => template.id) },
    ];

    return groups.map((group) => ({
      label: group.label,
      items: group.ids
        .map((id) => templates.find((template) => template.id === id))
        .filter((template): template is TransactionalEmailTemplate => Boolean(template))
        .filter((template) => !query || `${template.label} ${template.description} ${group.label} ${getTemplateAudience(template.id).label}`.toLocaleLowerCase("it").includes(query)),
    })).filter((group) => group.items.length > 0);
  }, [templates, templateSearch]);

  const getAccessToken = useCallback(async () => {
    const { data } = await supabase.auth.getSession();

    return data.session?.access_token ?? null;
  }, [supabase]);

  const loadTemplates = useCallback(async () => {
    const token = await getAccessToken();
    setLoading(true);
    setError("");
    setSuccess("");

    if (!token) {
      setError("Sessione admin non trovata.");
      setLoading(false);
      return;
    }

    const [response, recipientsResponse] = await Promise.all([
      fetch("/api/admin/email-templates", {
        headers: { Authorization: `Bearer ${token}` },
        cache: "no-store",
      }),
      fetch("/api/admin/email-recipients", {
        headers: { Authorization: `Bearer ${token}` },
        cache: "no-store",
      }),
    ]);
    const payload = (await response.json()) as EmailTemplatesResponse;
    const recipientsPayload =
      (await recipientsResponse.json()) as EmailRecipientsResponse;

    if (!response.ok) {
      setError(payload.error ?? "Non riesco a caricare i template email.");
      setLoading(false);
      return;
    }

    setTemplates(payload.templates);
    setSelectedId((current) => current || payload.templates.find((template) => template.id === "pm.welcome")?.id || payload.templates[0]?.id || "");
    setLogs(payload.logs);
    setStorageReady(payload.storageReady);
    setLogsReady(payload.logsReady);
    if (recipientsResponse.ok) {
      setRecipientConfigs(recipientsPayload.configs);
      setRecipientRoles(recipientsPayload.roles);
      setRecipientMembers(recipientsPayload.members);
      setConfiguredAdminEmails(recipientsPayload.configuredAdminEmails);
      setCanManageRecipients(recipientsPayload.canManageRecipients);
    } else {
      setError(
        recipientsPayload.error ??
          "Non riesco a caricare la configurazione dei destinatari.",
      );
    }
    setLoading(false);
  }, [getAccessToken]);

  useEffect(() => {
    const timeoutId = window.setTimeout(() => void loadTemplates(), 0);

    return () => window.clearTimeout(timeoutId);
  }, [loadTemplates]);

  function updateSelectedTemplate(update: Partial<TransactionalEmailTemplate>) {
    if (!selectedTemplate) return;

    setTemplates((current) =>
      current.map((template) =>
        template.id === selectedTemplate.id ? { ...template, ...update } : template,
      ),
    );
  }

  async function saveTemplates() {
    const token = await getAccessToken();
    setSaving(true);
    setError("");
    setSuccess("");

    if (!token) {
      setError("Sessione admin non trovata.");
      setSaving(false);
      return;
    }

    const response = await fetch("/api/admin/email-templates", {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ templates }),
    });
    const payload = (await response.json()) as EmailTemplatesResponse;

    if (!response.ok) {
      setError(payload.error ?? "Non sono riuscito a salvare i template.");
      setSaving(false);
      return;
    }

    setTemplates(payload.templates);
    setSuccess("Template email salvati.");
    setSaving(false);
  }

  async function sendTestEmail() {
    if (!selectedTemplate) return;

    const token = await getAccessToken();
    setTesting(true);
    setError("");
    setSuccess("");

    if (!token) {
      setError("Sessione admin non trovata.");
      setTesting(false);
      return;
    }

    const response = await fetch("/api/admin/email-templates", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ templateId: selectedTemplate.id }),
    });
    const payload = (await response.json()) as { error?: string; result?: { status: string } };

    if (!response.ok) {
      setError(payload.error ?? "Invio test non riuscito.");
      setTesting(false);
      return;
    }

    setSuccess(`Email test elaborata: ${payload.result?.status ?? "ok"}.`);
    setTesting(false);
    void loadTemplates();
  }

  function updateSelectedRecipientConfig(
    update: Partial<TransactionalEmailRecipientConfig>,
  ) {
    if (!selectedRecipientConfig) return;

    setRecipientConfigs((current) =>
      current.map((config) =>
        config.templateId === selectedRecipientConfig.templateId
          ? { ...config, ...update }
          : config,
      ),
    );
  }

  async function saveRecipients() {
    const token = await getAccessToken();
    setRecipientSaving(true);
    setError("");
    setSuccess("");

    if (!token) {
      setError("Sessione admin non trovata.");
      setRecipientSaving(false);
      return;
    }

    const response = await fetch("/api/admin/email-recipients", {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ configs: recipientConfigs }),
    });
    const payload = (await response.json()) as EmailRecipientsResponse;

    if (!response.ok) {
      setError(payload.error ?? "Non sono riuscito a salvare i destinatari.");
    } else {
      setRecipientConfigs(payload.configs);
      setSuccess("Destinatari email aggiornati.");
    }

    setRecipientSaving(false);
  }

  return (
    <div className="grid gap-6">
      <section className="card p-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <p className="section-kicker">Email</p>
            <h2 className="mt-2 text-2xl font-semibold text-ink">
              Email transazionali
            </h2>
            <p className="mt-2 max-w-3xl text-sm leading-6 text-muted">
              Gestisci testi, pulsanti e stato di invio delle email applicative
              inviate tramite Resend. La conferma account Supabase Auth resta nel
              dashboard Supabase.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              className="btn btn-secondary"
              type="button"
              disabled={loading}
              onClick={() => void loadTemplates()}
            >
              <RefreshCw size={17} />
              Aggiorna
            </button>
            <button
              className="btn btn-primary"
              type="button"
              disabled={saving || loading}
              onClick={saveTemplates}
            >
              <Save size={17} />
              {saving ? "Salvataggio..." : "Salva template"}
            </button>
          </div>
        </div>

        {!storageReady ? (
          <StatusBox tone="warning" text="La tabella settings non è disponibile: sto usando i template di fallback." />
        ) : null}
        {!logsReady ? (
          <StatusBox tone="warning" text="Lo storico email non è ancora disponibile." />
        ) : null}
        {error ? <StatusBox tone="error" text={error} /> : null}
        {success ? <StatusBox tone="success" text={success} /> : null}
      </section>

      {loading ? (
        <section className="card p-8 text-center text-muted">Carico template email...</section>
      ) : (
        <div className="grid gap-6 xl:grid-cols-[360px_1fr]">
          <section className="card overflow-hidden">
            <div className="border-b border-slate-200 p-5">
              <p className="section-kicker">Template</p>
              <h2 className="mt-2 text-xl font-semibold text-ink">Flussi email</h2>
              <label className="mt-4 flex items-center gap-2 rounded-md border border-slate-300 bg-white px-3 focus-within:border-green focus-within:ring-2 focus-within:ring-green/15">
                <Search size={18} className="shrink-0 text-muted" aria-hidden="true" />
                <input
                  type="search"
                  value={templateSearch}
                  onChange={(event) => setTemplateSearch(event.target.value)}
                  placeholder="Cerca un'email"
                  aria-label="Cerca un template email"
                  className="min-w-0 w-full bg-transparent py-2.5 text-sm text-ink outline-none"
                />
              </label>
            </div>
            <div className="divide-y divide-slate-200">
              {groupedTemplates.map((group) => {
                const expanded = Boolean(templateSearch.trim()) || openGroup === group.label;
                return <div key={group.label}>
                  <button
                    type="button"
                    aria-expanded={expanded}
                    disabled={Boolean(templateSearch.trim())}
                    onClick={() => setOpenGroup(expanded && !templateSearch.trim() ? null : group.label)}
                    className="flex w-full items-center justify-between gap-3 bg-slate-50 px-4 py-3 text-left font-semibold text-ink hover:bg-slate-100"
                  >
                    <span>{group.label} <span className="ml-1 text-sm font-normal text-muted">({group.items.length})</span></span>
                    <ChevronDown size={18} className={`shrink-0 transition-transform ${expanded ? "rotate-180" : ""}`} aria-hidden="true" />
                  </button>
                  {expanded ? <div className="divide-y divide-slate-100">{group.items.map((template) => {
                    const audience = getTemplateAudience(template.id);
                    return (
                <button
                  key={template.id}
                  aria-current={selectedTemplate?.id === template.id ? "true" : undefined}
                  className={`grid w-full gap-2 p-4 text-left transition ${
                    selectedTemplate?.id === template.id
                      ? "bg-green/8"
                      : "bg-white hover:bg-slate-50"
                  }`}
                  type="button"
                  onClick={() => setSelectedId(template.id)}
                >
                  <div className="flex items-center justify-between gap-3">
                    <span className="font-semibold text-ink">{template.label}</span>
                    <StatusPill enabled={template.enabled} />
                  </div>
                  <span className={`w-fit rounded px-2 py-0.5 text-xs font-semibold ${audience.className}`}>
                    {audience.label}
                  </span>
                  <span className="text-xs leading-5 text-muted">
                    {template.description}
                  </span>
                </button>
                    );
                  })}</div> : null}
                </div>;
              })}
              {groupedTemplates.length === 0 ? <p className="p-5 text-sm text-muted">Nessun template trovato.</p> : null}
            </div>
          </section>

          {selectedTemplate ? (
            <TemplateEditor
              template={selectedTemplate}
              testing={testing}
              onChange={updateSelectedTemplate}
              onTest={sendTestEmail}
              recipientConfig={selectedRecipientConfig}
              recipientRoles={recipientRoles}
              recipientMembers={recipientMembers}
              configuredAdminEmails={configuredAdminEmails}
              canManageRecipients={canManageRecipients}
              recipientSaving={recipientSaving}
              onRecipientChange={updateSelectedRecipientConfig}
              onSaveRecipients={saveRecipients}
            />
          ) : null}
        </div>
      )}

      <section className="card overflow-hidden">
        <div className="border-b border-slate-200 p-5">
          <p className="section-kicker">Storico</p>
          <h2 className="mt-2 text-xl font-semibold text-ink">Ultimi invii</h2>
        </div>
        {logs.length > 0 ? (
          <div className="divide-y divide-slate-100">
            {logs.map((log) => (
              <div key={log.id} className="grid gap-3 p-4 lg:grid-cols-[1fr_160px]">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <LogStatus status={log.status} />
                    <span className="text-xs font-semibold uppercase tracking-[0.12em] text-muted">
                      {log.event_type}
                    </span>
                  </div>
                  <p className="mt-2 truncate font-semibold text-ink">{log.subject}</p>
                  <p className="mt-1 break-all text-sm text-muted">{log.recipient_email}</p>
                  {log.error_message ? (
                    <p className="mt-2 text-sm font-semibold text-red-700">
                      {log.error_message}
                    </p>
                  ) : null}
                </div>
                <p className="text-sm text-muted lg:text-right">
                  {formatDate(log.sent_at ?? log.created_at)}
                </p>
              </div>
            ))}
          </div>
        ) : (
          <div className="p-8 text-center">
            <Mail className="mx-auto text-slate-400" size={34} />
            <p className="mt-3 font-semibold text-ink">Nessun invio registrato</p>
            <p className="mt-2 text-sm leading-6 text-muted">
              Qui vedrai email inviate, fallite o saltate.
            </p>
          </div>
        )}
      </section>
    </div>
  );
}

function TemplateEditor({
  template,
  testing,
  onChange,
  onTest,
  recipientConfig,
  recipientRoles,
  recipientMembers,
  configuredAdminEmails,
  canManageRecipients,
  recipientSaving,
  onRecipientChange,
  onSaveRecipients,
}: {
  template: TransactionalEmailTemplate;
  testing: boolean;
  onChange: (update: Partial<TransactionalEmailTemplate>) => void;
  onTest: () => void;
  recipientConfig: TransactionalEmailRecipientConfig | null;
  recipientRoles: RecipientRole[];
  recipientMembers: RecipientMember[];
  configuredAdminEmails: string[];
  canManageRecipients: boolean;
  recipientSaving: boolean;
  onRecipientChange: (update: Partial<TransactionalEmailRecipientConfig>) => void;
  onSaveRecipients: () => void;
}) {
  return (
    <section className="card p-5">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <p className="section-kicker">Editor</p>
          <h2 className="mt-2 text-2xl font-semibold text-ink">{template.label}</h2>
          <p className="mt-2 max-w-2xl text-sm leading-6 text-muted">
            {template.description}
          </p>
        </div>
        <button
          className={`inline-flex min-h-10 items-center gap-2 rounded-lg border px-4 text-sm font-semibold ${
            template.enabled
              ? "border-green/20 bg-green/10 text-green"
              : "border-slate-200 bg-slate-50 text-slate-500"
          }`}
          type="button"
          onClick={() => onChange({ enabled: !template.enabled })}
        >
          <Power size={16} />
          {template.enabled ? "Attiva" : "Disattiva"}
        </button>
      </div>

      <div className="mt-5 rounded-xl bg-slate-50 p-4 text-sm leading-6 text-muted">
        Variabili disponibili:{" "}
        {template.variables.map((variable) => (
          <code
            key={variable}
            className="mr-1 rounded bg-white px-1.5 py-1 font-semibold text-ink"
          >
            {`{{${variable}}}`}
          </code>
        ))}
      </div>

      {isConfigurableRecipientTemplate(template.id) && recipientConfig ? (
        <RecipientSettings
          config={recipientConfig}
          roles={recipientRoles}
          members={recipientMembers}
          configuredAdminEmails={configuredAdminEmails}
          canManage={canManageRecipients}
          saving={recipientSaving}
          onChange={onRecipientChange}
          onSave={onSaveRecipients}
        />
      ) : null}

      <div className="mt-6 grid gap-4">
        <TextField
          label="Oggetto"
          value={template.subject}
          onChange={(value) => onChange({ subject: value })}
        />
        <TextField
          label="Anteprima"
          value={template.preview}
          onChange={(value) => onChange({ preview: value })}
        />
        <TextField
          label="Titolo"
          value={template.title}
          onChange={(value) => onChange({ title: value })}
        />
        <TextArea
          label="Testo principale"
          value={template.body}
          onChange={(value) => onChange({ body: value })}
        />
        <TextArea
          label="Testo extra"
          value={template.extra}
          onChange={(value) => onChange({ extra: value })}
        />
        <div className="grid gap-4 lg:grid-cols-[0.45fr_0.55fr]">
          <TextField
            label="Testo pulsante"
            value={template.ctaLabel}
            onChange={(value) => onChange({ ctaLabel: value })}
          />
          <TextField
            label="URL pulsante"
            value={template.ctaUrl}
            onChange={(value) => onChange({ ctaUrl: value })}
          />
        </div>
        <button
          className="btn btn-secondary w-fit"
          type="button"
          disabled={testing}
          onClick={onTest}
        >
          <Send size={17} />
          {testing ? "Invio test..." : "Invia test a me"}
        </button>
      </div>
    </section>
  );
}

function RecipientSettings({
  config,
  roles,
  members,
  configuredAdminEmails,
  canManage,
  saving,
  onChange,
  onSave,
}: {
  config: TransactionalEmailRecipientConfig;
  roles: RecipientRole[];
  members: RecipientMember[];
  configuredAdminEmails: string[];
  canManage: boolean;
  saving: boolean;
  onChange: (update: Partial<TransactionalEmailRecipientConfig>) => void;
  onSave: () => void;
}) {
  const activeRoles = roles.filter((role) => role.is_active);
  const activeMembers = members.filter(
    (member) => member.status === "active" && member.profileStatus === "active",
  );
  const selectedMemberIds = new Set(config.memberIds);
  const selectedRoleIds = new Set(config.roleIds);
  const resolvedMembers = activeMembers.filter(
    (member) =>
      selectedMemberIds.has(member.id) || selectedRoleIds.has(member.roleId),
  );
  const activeSelections =
    resolvedMembers.length +
    config.additionalEmails.length +
    (config.includeDefaultAdmins ? Math.max(1, configuredAdminEmails.length) : 0);

  function toggleId(field: "roleIds" | "memberIds", id: string) {
    const current = config[field];
    onChange({
      [field]: current.includes(id)
        ? current.filter((item) => item !== id)
        : [...current, id],
    });
  }

  return (
    <section className="-mx-5 mt-6 border-y border-slate-200 bg-slate-50 px-5 py-5">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <div className="flex items-center gap-2 text-green">
            <Users size={18} />
            <p className="text-xs font-bold uppercase">Destinatari interni</p>
          </div>
          <h3 className="mt-2 text-lg font-semibold text-ink">
            Chi riceve una copia di questa email
          </h3>
          <p className="mt-1 max-w-2xl text-sm leading-6 text-muted">
            Il destinatario principale previsto dal flusso resta invariato. Le persone
            selezionate ricevono una copia separata e vengono registrate nello storico.
          </p>
        </div>
        <span className="inline-flex w-fit shrink-0 items-center gap-2 rounded-full bg-white px-3 py-1.5 text-xs font-bold text-slate-600">
          <ShieldCheck size={14} />
          {activeSelections} selezioni attive
        </span>
      </div>

      {!canManage ? (
        <p className="mt-4 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm font-semibold text-amber-800">
          La configurazione dei destinatari puo essere modificata solo dal Super Admin.
        </p>
      ) : null}

      <div className="mt-5 grid gap-5">
        <label className="flex min-h-14 items-start gap-3 rounded-lg border border-slate-200 bg-white p-4">
          <input
            className="mt-1 size-4 accent-emerald-700"
            type="checkbox"
            checked={config.includeDefaultAdmins}
            disabled={!canManage}
            onChange={(event) =>
              onChange({ includeDefaultAdmins: event.target.checked })
            }
          />
          <span className="min-w-0">
            <span className="block text-sm font-bold text-ink">
              Super Admin e indirizzi amministrativi
            </span>
            <span className="mt-1 block break-words text-xs leading-5 text-muted">
              Include tutti i Super Admin attivi
              {configuredAdminEmails.length
                ? ` e ${configuredAdminEmails.join(", ")}`
                : "."}
            </span>
          </span>
        </label>

        <div>
          <p className="text-sm font-bold text-ink">Ruoli Team</p>
          <p className="mt-1 text-xs leading-5 text-muted">
            Tutti i membri attivi dei ruoli selezionati riceveranno la notifica.
          </p>
          <div className="mt-3 grid gap-2 sm:grid-cols-2">
            {activeRoles.map((role) => (
              <label
                className="flex min-h-12 items-center gap-3 rounded-lg border border-slate-200 bg-white px-4 py-3 text-sm font-semibold text-ink"
                key={role.id}
              >
                <input
                  className="size-4 accent-emerald-700"
                  type="checkbox"
                  checked={config.roleIds.includes(role.id)}
                  disabled={!canManage}
                  onChange={() => toggleId("roleIds", role.id)}
                />
                {role.name}
              </label>
            ))}
            {!activeRoles.length ? (
              <p className="text-sm text-muted">Nessun ruolo Team attivo.</p>
            ) : null}
          </div>
        </div>

        <div>
          <p className="text-sm font-bold text-ink">Singoli membri</p>
          <p className="mt-1 text-xs leading-5 text-muted">
            Puoi aggiungere membri specifici anche senza selezionare il loro ruolo.
          </p>
          <div className="mt-3 grid gap-2 sm:grid-cols-2">
            {activeMembers.map((member) => (
              <label
                className="flex min-h-16 items-start gap-3 rounded-lg border border-slate-200 bg-white px-4 py-3"
                key={member.id}
              >
                <input
                  className="mt-1 size-4 shrink-0 accent-emerald-700"
                  type="checkbox"
                  checked={config.memberIds.includes(member.id)}
                  disabled={!canManage}
                  onChange={() => toggleId("memberIds", member.id)}
                />
                <span className="min-w-0">
                  <span className="block truncate text-sm font-bold text-ink">
                    {formatMemberName(member)}
                  </span>
                  <span className="mt-0.5 block break-all text-xs text-muted">
                    {member.email}
                  </span>
                  <span className="mt-1 block text-xs font-semibold text-green">
                    {member.roleName}
                  </span>
                </span>
              </label>
            ))}
            {!activeMembers.length ? (
              <p className="text-sm text-muted">Nessun membro Team attivo.</p>
            ) : null}
          </div>
        </div>

        <label className="grid gap-2 text-sm font-semibold text-ink">
          Altri indirizzi email
          <textarea
            className="min-h-24 rounded-lg border border-slate-200 bg-white p-4 text-sm font-normal outline-none focus:border-green"
            placeholder="Un indirizzo per riga oppure separato da virgola"
            value={config.additionalEmails.join("\n")}
            disabled={!canManage}
            onChange={(event) =>
              onChange({
                additionalEmails: parseEmailList(event.target.value),
              })
            }
          />
          <span className="text-xs font-normal leading-5 text-muted">
            Gli indirizzi duplicati vengono eliminati automaticamente.
          </span>
        </label>

        {canManage ? (
          <button
            className="btn btn-secondary w-full sm:w-fit"
            type="button"
            disabled={saving}
            onClick={onSave}
          >
            <Save size={17} />
            {saving ? "Salvataggio..." : "Salva destinatari"}
          </button>
        ) : null}
      </div>
    </section>
  );
}

function TextField({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <label className="grid gap-2 text-sm font-semibold text-ink">
      {label}
      <input
        className="min-h-12 rounded-lg border border-ink/12 px-4 outline-none focus:border-green"
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
    </label>
  );
}

function TextArea({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <label className="grid gap-2 text-sm font-semibold text-ink">
      {label}
      <textarea
        className="min-h-28 rounded-lg border border-ink/12 p-4 outline-none focus:border-green"
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
    </label>
  );
}

function StatusPill({ enabled }: { enabled: boolean }) {
  return (
    <span
      className={`rounded-full px-2.5 py-1 text-xs font-semibold ${
        enabled ? "bg-green/10 text-green" : "bg-slate-100 text-slate-500"
      }`}
    >
      {enabled ? "Attiva" : "Disattiva"}
    </span>
  );
}

function LogStatus({ status }: { status: string }) {
  const isSent = status === "sent";
  const isFailed = status === "failed";

  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-semibold ${
        isSent
          ? "bg-green/10 text-green"
          : isFailed
            ? "bg-red-50 text-red-700"
            : "bg-slate-100 text-slate-600"
      }`}
    >
      {isSent ? <CheckCircle2 size={13} /> : isFailed ? <XCircle size={13} /> : null}
      {status}
    </span>
  );
}

function StatusBox({
  tone,
  text,
}: {
  tone: "success" | "error" | "warning";
  text: string;
}) {
  const className =
    tone === "success"
      ? "border-green/20 bg-green/10 text-green"
      : tone === "error"
        ? "border-red-200 bg-red-50 text-red-700"
        : "border-amber-200 bg-amber-50 text-amber-800";

  return (
    <div className={`mt-5 rounded-xl border p-4 text-sm font-semibold ${className}`}>
      {text}
    </div>
  );
}

function formatDate(value: string) {
  return new Intl.DateTimeFormat("it-IT", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(value));
}

function formatMemberName(member: RecipientMember) {
  const name = `${member.firstName ?? ""} ${member.lastName ?? ""}`.trim();

  return name || member.email || "Membro Team";
}

function parseEmailList(value: string) {
  return Array.from(
    new Set(
      value
        .split(/[\n,;]+/)
        .map((email) => email.trim().toLowerCase())
        .filter(Boolean),
    ),
  );
}
