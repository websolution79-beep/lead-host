import { NextResponse, type NextRequest } from "next/server";
import { revalidateTag } from "next/cache";
import { z } from "zod";
import type { SupabaseClient } from "@supabase/supabase-js";
import { writeAdminAuditLog } from "@/lib/admin/audit";
import { adminApiErrorResponse, requireSuperAdmin } from "@/lib/admin/auth";
import { getMissingLeadFields } from "@/lib/owner-requests/completeness";
import {
  checkOwnerRequestDuplicates,
  duplicateCheckToJson,
} from "@/lib/owner-requests/duplicate-check";
import type { Database, Json } from "@/lib/supabase/database.types";
import { MARKETPLACE_LEADS_CACHE_TAG } from "@/lib/cache/tags";
import { detectLeadEditActivity } from "@/lib/lead-operational-activity";
import { fetchAdminLeadRecords } from "@/lib/admin/lead-records";
import { goldMarketplaceEnabled } from "@/lib/domain/gold-marketplace-server";

type RouteContext = {
  params: Promise<{
    ownerRequestId: string;
  }>;
};

const nullableText = (max: number) =>
  z
    .union([z.string().max(max), z.null()])
    .transform((value) => value?.trim() || null)
    .optional();

const nullableEmail = z
  .union([z.string().email().max(160), z.literal(""), z.null()])
  .transform((value) => value?.trim().toLowerCase() || null)
  .optional();

const nullableInteger = (min: number, max: number) =>
  z
    .union([z.number().int().min(min).max(max), z.null()])
    .optional();

const updateSchema = z.object({
  contact: z
    .object({
      firstName: nullableText(80),
      lastName: nullableText(80),
      email: nullableEmail,
      phone: nullableText(30),
      preciseAddress: nullableText(180),
    })
    .optional(),
  property: z
    .object({
      region: nullableText(100),
      province: nullableText(100),
      city: nullableText(160),
      propertyType: nullableText(100),
      bedrooms: nullableInteger(0, 50),
      bathrooms: nullableInteger(0, 50),
      beds: nullableInteger(0, 100),
      areaSqm: nullableInteger(1, 5000),
      currentStatus: z.array(z.string().trim().min(1).max(160)).max(20).optional(),
      requestedServices: z
        .array(z.string().trim().min(1).max(160))
        .max(20)
        .optional(),
      timing: nullableText(120),
      description: nullableText(700),
    })
    .optional(),
  consents: z
    .object({
      privacy: z.boolean().optional(),
      dataSharing: z.boolean().optional(),
      marketing: z.boolean().optional(),
    })
    .optional(),
  qualificationNotes: nullableText(1200),
  marketplace: z
    .object({
      ownerVerified: z.boolean().optional(),
      sublettingAvailable: z.boolean().optional(),
      title: nullableText(140),
      sharedPriceCents: z.number().int().min(100).max(100000).optional(),
      exclusivePriceCents: z.number().int().min(100).max(200000).optional(),
    })
    .optional(),
});

const editableStatuses = new Set([
  "new_from_meta",
  "waiting_for_completion",
  "completed",
  "pending",
  "to_verify",
  "approved",
  "published",
]);

type ServiceClient = SupabaseClient<Database>;

export async function GET(request: NextRequest, context: RouteContext) {
  try {
    const { supabase, isSuperAdmin } = await requireSuperAdmin(request);
    const { ownerRequestId } = await context.params;
    if (!z.string().uuid().safeParse(ownerRequestId).success) {
      return NextResponse.json({ error: "Identificativo lead non valido." }, { status: 400 });
    }
    const [[record], hasFinancialEstimate] = await Promise.all([
      fetchAdminLeadRecords(supabase, [ownerRequestId]),
      hasSavedFinancialEstimate(supabase, ownerRequestId).catch(() => false),
    ]);
    if (!record) return NextResponse.json({ error: "Lead non trovato." }, { status: 404 });
    const goldConversionReady = Boolean(
      isSuperAdmin && goldMarketplaceEnabled() &&
      record.lead?.internalStatus === "cancelled" &&
      ["to_verify", "pending", "approved"].includes(record.requestStatus) &&
      await canConvertWithdrawnLeadToGold(supabase, ownerRequestId).catch(() => false),
    );
    return NextResponse.json({ record, hasFinancialEstimate, goldConversionReady }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return adminApiErrorResponse(error);
  }
}

async function canConvertWithdrawnLeadToGold(supabase: ServiceClient, ownerRequestId: string) {
  const { data, error } = await (supabase as unknown as SupabaseClient)
    .rpc("can_convert_withdrawn_marketplace_lead_to_gold", { p_owner_request_id: ownerRequestId })
    .abortSignal(AbortSignal.timeout(2000));
  return !error && data === true;
}

async function hasSavedFinancialEstimate(supabase: ServiceClient, ownerRequestId: string) {
  const { data, error } = await supabase
    .from("marketplace_financial_estimates")
    .select("id")
    .eq("owner_request_id", ownerRequestId)
    .abortSignal(AbortSignal.timeout(2000))
    .limit(1)
    .maybeSingle();
  return !error && Boolean(data);
}

export async function PATCH(request: NextRequest, context: RouteContext) {
  try {
    const { ownerRequestId } = await context.params;
    const payload = updateSchema.safeParse(await request.json().catch(() => null));

    if (!payload.success) {
      return NextResponse.json(
        {
          error: "Dati lead non validi.",
          fields: payload.error.issues.map((issue) => ({
            field: issue.path.join("."),
            message: issue.message,
          })),
        },
        { status: 422 },
      );
    }

    const { supabase, profile, isSuperAdmin } =
      await requireSuperAdmin(request);
    const [requestResult, contactResult, propertyResult, leadResult] = await Promise.all([
      fetchEditableOwnerRequest(supabase, ownerRequestId),
      supabase
        .from("owner_contacts")
        .select("id,first_name,last_name,email,phone,precise_address")
        .eq("owner_request_id", ownerRequestId)
        .maybeSingle(),
      supabase
        .from("properties")
        .select(
          "id,region,province,city,property_type,bedrooms,bathrooms,beds,approximate_area_sqm,current_status,requested_services,timing,description",
        )
        .eq("owner_request_id", ownerRequestId)
        .maybeSingle(),
      supabase
        .from("leads")
        .select("id,title,shared_price_cents,exclusive_price_cents,published_at")
        .eq("owner_request_id", ownerRequestId)
        .maybeSingle(),
    ]);

    if (requestResult.error) throw requestResult.error;
    if (contactResult.error) throw contactResult.error;
    if (propertyResult.error) throw propertyResult.error;
    if (leadResult.error) throw leadResult.error;
    if (!requestResult.data) {
      return NextResponse.json({ error: "Richiesta non trovata." }, { status: 404 });
    }

    if (
      payload.data.marketplace?.sublettingAvailable &&
      !requestResult.sublettingColumnAvailable
    ) {
      return NextResponse.json(
        {
          error:
            "Database non ancora aggiornato per la disponibilità alla sublocazione. Applica la migration e riprova.",
        },
        { status: 409 },
      );
    }

    if (!editableStatuses.has(requestResult.data.status)) {
      return NextResponse.json(
        { error: "Questo lead non può essere modificato nello stato attuale." },
        { status: 409 },
      );
    }

    const activityKind = detectLeadEditActivity({ request: requestResult.data, contact: contactResult.data, property: propertyResult.data, lead: leadResult.data }, payload.data);

    const nextContact = {
      firstName:
        payload.data.contact?.firstName !== undefined
          ? payload.data.contact.firstName
          : contactResult.data?.first_name ?? null,
      lastName:
        payload.data.contact?.lastName !== undefined
          ? payload.data.contact.lastName
          : contactResult.data?.last_name ?? null,
      email:
        payload.data.contact?.email !== undefined
          ? payload.data.contact.email
          : contactResult.data?.email ?? null,
      phone:
        payload.data.contact?.phone !== undefined
          ? payload.data.contact.phone
          : contactResult.data?.phone ?? null,
      preciseAddress:
        payload.data.contact?.preciseAddress !== undefined
          ? payload.data.contact.preciseAddress
          : contactResult.data?.precise_address ?? null,
    };
    const nextProperty = {
      region:
        payload.data.property?.region !== undefined
          ? payload.data.property.region
          : propertyResult.data?.region ?? null,
      province:
        payload.data.property?.province !== undefined
          ? payload.data.property.province
          : propertyResult.data?.province ?? null,
      city:
        payload.data.property?.city !== undefined
          ? payload.data.property.city
          : propertyResult.data?.city ?? null,
      propertyType:
        payload.data.property?.propertyType !== undefined
          ? payload.data.property.propertyType
          : propertyResult.data?.property_type ?? null,
      bedrooms:
        payload.data.property?.bedrooms !== undefined
          ? payload.data.property.bedrooms
          : propertyResult.data?.bedrooms ?? null,
      bathrooms:
        payload.data.property?.bathrooms !== undefined
          ? payload.data.property.bathrooms
          : propertyResult.data?.bathrooms ?? null,
      beds:
        payload.data.property?.beds !== undefined
          ? payload.data.property.beds
          : propertyResult.data?.beds ?? null,
      areaSqm:
        payload.data.property?.areaSqm !== undefined
          ? payload.data.property.areaSqm
          : propertyResult.data?.approximate_area_sqm ?? null,
      currentStatus:
        payload.data.property?.currentStatus ??
        propertyResult.data?.current_status ??
        [],
      requestedServices:
        payload.data.property?.requestedServices ??
        propertyResult.data?.requested_services ??
        [],
      timing:
        payload.data.property?.timing !== undefined
          ? payload.data.property.timing
          : propertyResult.data?.timing ?? null,
      description:
        payload.data.property?.description !== undefined
          ? payload.data.property.description
          : propertyResult.data?.description ?? null,
    };
    const now = new Date().toISOString();
    const nextConsents = {
      privacy:
        payload.data.consents?.privacy ??
        Boolean(requestResult.data.privacy_consent_at),
      dataSharing:
        payload.data.consents?.dataSharing ??
        Boolean(requestResult.data.data_sharing_consent_at),
      marketing:
        payload.data.consents?.marketing ??
        Boolean(requestResult.data.marketing_consent_at),
    };
    const duplicateCheck = await checkOwnerRequestDuplicates({
      supabase,
      currentOwnerRequestId: ownerRequestId,
      input: {
        contact: nextContact,
        property: nextProperty,
      },
    });
    const missingFields = getMissingLeadFields({
      contact: nextContact,
      property: nextProperty,
      consents: nextConsents,
    });

    const contactWrite = contactResult.data
      ? supabase
          .from("owner_contacts")
          .update({
            first_name: nextContact.firstName,
            last_name: nextContact.lastName,
            email: nextContact.email,
            phone: nextContact.phone,
            precise_address: nextContact.preciseAddress,
          })
          .eq("id", contactResult.data.id)
      : supabase.from("owner_contacts").insert({
          owner_request_id: ownerRequestId,
          first_name: nextContact.firstName,
          last_name: nextContact.lastName,
          email: nextContact.email,
          phone: nextContact.phone,
          precise_address: nextContact.preciseAddress,
        });
    const propertyWrite = propertyResult.data
      ? supabase
          .from("properties")
          .update({
            region: nextProperty.region,
            province: nextProperty.province,
            city: nextProperty.city,
            property_type: nextProperty.propertyType,
            bedrooms: nextProperty.bedrooms,
            bathrooms: nextProperty.bathrooms,
            beds: nextProperty.beds,
            approximate_area_sqm: nextProperty.areaSqm,
            current_status: nextProperty.currentStatus.length
              ? nextProperty.currentStatus
              : null,
            requested_services: nextProperty.requestedServices,
            timing: nextProperty.timing,
            description: nextProperty.description,
          })
          .eq("id", propertyResult.data.id)
      : supabase.from("properties").insert({
          owner_request_id: ownerRequestId,
          region: nextProperty.region,
          province: nextProperty.province,
          city: nextProperty.city,
          property_type: nextProperty.propertyType,
          bedrooms: nextProperty.bedrooms,
          bathrooms: nextProperty.bathrooms,
          beds: nextProperty.beds,
          approximate_area_sqm: nextProperty.areaSqm,
          current_status: nextProperty.currentStatus.length
            ? nextProperty.currentStatus
            : null,
          requested_services: nextProperty.requestedServices,
          timing: nextProperty.timing,
          description: nextProperty.description,
        });
    const requestWrite = supabase
      .from("owner_requests")
      .update({
        privacy_consent_at: nextConsents.privacy
          ? requestResult.data.privacy_consent_at ?? now
          : null,
        data_sharing_consent_at: nextConsents.dataSharing
          ? requestResult.data.data_sharing_consent_at ?? now
          : null,
        marketing_consent_at: nextConsents.marketing
          ? requestResult.data.marketing_consent_at ?? now
          : null,
        qualification_notes:
          payload.data.qualificationNotes !== undefined
            ? payload.data.qualificationNotes
            : requestResult.data.qualification_notes,
        owner_verified:
          payload.data.marketplace?.ownerVerified ??
          requestResult.data.owner_verified,
        ...(requestResult.sublettingColumnAvailable
          ? {
              subletting_available:
                payload.data.marketplace?.sublettingAvailable ??
                requestResult.data.subletting_available,
            }
          : {}),
        normalized_payload: mergeNormalizedPayload(
          requestResult.data.normalized_payload,
          nextContact,
          nextProperty,
        ),
        duplicate_check: duplicateCheckToJson(duplicateCheck),
      })
      .eq("id", ownerRequestId);

    const leadWrite = leadResult.data && payload.data.marketplace
      ? supabase
          .from("leads")
          .update({
            title:
              payload.data.marketplace.title ?? leadResult.data.title,
            shared_price_cents:
              payload.data.marketplace.sharedPriceCents ??
              leadResult.data.shared_price_cents,
            exclusive_price_cents:
              payload.data.marketplace.exclusivePriceCents ??
              leadResult.data.exclusive_price_cents,
          })
          .eq("id", leadResult.data.id)
      : null;

    const [contactWriteResult, propertyWriteResult, requestWriteResult, leadWriteResult] =
      await Promise.all([
        contactWrite,
        propertyWrite,
        requestWrite,
        leadWrite ?? Promise.resolve({ error: null }),
      ]);

    const writeError =
      contactWriteResult.error ||
      propertyWriteResult.error ||
      requestWriteResult.error;

    const finalWriteError = writeError || leadWriteResult.error;

    if (finalWriteError) throw finalWriteError;

    let activityWarning: string | undefined;
    if (activityKind) {
      try {
        const activity = await supabase.rpc("record_owner_request_operational_activity", {
          p_owner_request_id: ownerRequestId,
          p_actor_profile_id: profile.id,
          p_kind: activityKind,
        });
        if (activity.error) throw activity.error;
      } catch (error) {
        console.error("Lead saved but operational activity not recorded:", error instanceof Error ? error.message : "database unavailable");
        activityWarning = "Informazioni salvate, ma la data dell'ultima attivita non e stata aggiornata. Contatta l'amministratore.";
      }
    }

    await writeAdminAuditLog({
      supabase,
      request,
      actorProfileId: profile.id,
      isSuperAdmin,
      entityType: "owner_request",
      entityId: ownerRequestId,
      action: "lead.information_updated",
      before: {
        status: requestResult.data.status,
        qualification_notes: requestResult.data.qualification_notes,
        owner_verified: requestResult.data.owner_verified,
        subletting_available: requestResult.data.subletting_available,
        lead_title: leadResult.data?.title ?? null,
        shared_price_cents: leadResult.data?.shared_price_cents ?? null,
        exclusive_price_cents: leadResult.data?.exclusive_price_cents ?? null,
      },
      after: {
        status: requestResult.data.status,
        qualification_notes:
          payload.data.qualificationNotes !== undefined
            ? payload.data.qualificationNotes
            : requestResult.data.qualification_notes,
        owner_verified:
          payload.data.marketplace?.ownerVerified ??
          requestResult.data.owner_verified,
        subletting_available:
          payload.data.marketplace?.sublettingAvailable ??
          requestResult.data.subletting_available,
        lead_title:
          payload.data.marketplace?.title ?? leadResult.data?.title ?? null,
        shared_price_cents:
          payload.data.marketplace?.sharedPriceCents ??
          leadResult.data?.shared_price_cents ??
          null,
        exclusive_price_cents:
          payload.data.marketplace?.exclusivePriceCents ??
          leadResult.data?.exclusive_price_cents ??
          null,
        missing_fields: missingFields.map((field) => field.key),
      },
    });

    if (leadResult.data?.published_at && payload.data.marketplace) {
      revalidateTag(MARKETPLACE_LEADS_CACHE_TAG, "max");
    }

    return NextResponse.json({
      ok: true,
      missingFields,
      duplicateCheck,
      activityWarning,
    });
  } catch (error) {
    return adminApiErrorResponse(error);
  }
}

async function fetchEditableOwnerRequest(
  supabase: ServiceClient,
  ownerRequestId: string,
) {
  const result = await supabase
    .from("owner_requests")
    .select(
      "id,status,privacy_consent_at,data_sharing_consent_at,marketing_consent_at,normalized_payload,qualification_notes,owner_verified,subletting_available",
    )
    .eq("id", ownerRequestId)
    .maybeSingle();

  if (!result.error || !isMissingSublettingColumnError(result.error)) {
    return { ...result, sublettingColumnAvailable: true };
  }

  const fallback = await supabase
    .from("owner_requests")
    .select(
      "id,status,privacy_consent_at,data_sharing_consent_at,marketing_consent_at,normalized_payload,qualification_notes,owner_verified",
    )
    .eq("id", ownerRequestId)
    .maybeSingle();

  return {
    ...fallback,
    data: fallback.data
      ? { ...fallback.data, subletting_available: false }
      : null,
    sublettingColumnAvailable: false,
  };
}

function isMissingSublettingColumnError(error: { code?: string; message?: string }) {
  return (
    error.code === "42703" ||
    error.code === "PGRST204" ||
    Boolean(error.message?.includes("subletting_available"))
  );
}

function mergeNormalizedPayload(
  current: Json,
  contact: {
    firstName: string | null;
    lastName: string | null;
    email: string | null;
    phone: string | null;
    preciseAddress: string | null;
  },
  property: {
    region: string | null;
    province: string | null;
    city: string | null;
    propertyType: string | null;
    bedrooms: number | null;
    bathrooms: number | null;
    beds: number | null;
    areaSqm: number | null;
    currentStatus: string[];
    requestedServices: string[];
    timing: string | null;
    description: string | null;
  },
): Json {
  const base =
    current && typeof current === "object" && !Array.isArray(current)
      ? current
      : {};

  return JSON.parse(
    JSON.stringify({
      ...base,
      contact: {
        first_name: contact.firstName,
        last_name: contact.lastName,
        email: contact.email,
        phone: contact.phone,
        precise_address: contact.preciseAddress,
      },
      property: {
        region: property.region,
        province: property.province,
        city: property.city,
        property_type: property.propertyType,
        bedrooms: property.bedrooms,
        bathrooms: property.bathrooms,
        beds: property.beds,
        approximate_area_sqm: property.areaSqm,
        current_status: property.currentStatus,
        requested_services: property.requestedServices,
        timing: property.timing,
        description: property.description,
      },
    }),
  ) as Json;
}
