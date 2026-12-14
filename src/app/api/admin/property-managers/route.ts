import { after, NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import type { SupabaseClient } from "@supabase/supabase-js";
import { writeAdminAuditLog } from "@/lib/admin/audit";
import {
  adminApiErrorResponse,
  requireSuperAdmin,
} from "@/lib/admin/auth";
import {
  getManagedPropertiesLabel,
  managedPropertiesOptions,
} from "@/lib/domain/pm-onboarding";
import { buildPagination, readPagination } from "@/lib/api/pagination";
import { runBrevoWorkerSafely } from "@/lib/brevo/worker";
import { readRowsInIdBatches } from "@/lib/supabase/batched-query";
import { fetchPmListPage } from "@/lib/admin/pm-list-page";

const updatePropertyManagerSchema = z.object({
  profileId: z.string().uuid(),
  action: z.enum(["suspend", "reactivate"]),
});

type ProfileRow = {
  id: string;
  auth_user_id: string | null;
  email: string;
  first_name: string | null;
  last_name: string | null;
  phone: string | null;
  avatar_url: string | null;
  status: "active" | "suspended";
  created_at: string;
  updated_at: string;
};

type PropertyManagerProfileRow = {
  id: string;
  profile_id: string;
  company_name: string | null;
  vat_number: string | null;
  website: string | null;
  managed_properties_count: number | null;
  managed_properties_range?: string | null;
  primary_city?: string | null;
  years_experience: number | null;
  business_description: string | null;
  operating_model: string | null;
  verification_status: "not_verified" | "verified" | "suspended";
  created_at: string;
  updated_at: string;
};

type WalletRow = {
  profile_id: string;
  balance_cents: number;
  currency: string;
};

type BillingProfileRow = {
  profile_id: string;
  subject_type: "individual" | "company";
  first_name: string | null;
  last_name: string | null;
  fiscal_code: string | null;
  company_name: string | null;
  vat_number: string | null;
  company_fiscal_code: string | null;
  address_line: string | null;
  postal_code: string | null;
  city: string | null;
  province: string | null;
  country: string;
  sdi_code: string | null;
  pec: string | null;
  invoice_email: string | null;
  updated_at: string;
};

type LeadPurchaseRow = {
  id: string;
  lead_id: string;
  property_manager_id: string;
  amount_cents: number;
  mode: "shared" | "exclusive";
  status: string;
  created_at: string;
};

type WalletTransactionRow = {
  id: string;
  profile_id: string;
  type: "top_up" | "lead_purchase" | "refund" | "adjustment";
  status: "pending" | "completed" | "failed" | "cancelled";
  amount_cents: number;
  balance_after_cents: number | null;
  description: string | null;
  provider: string | null;
  provider_reference: string | null;
  lead_purchase_id: string | null;
  created_at: string;
  completed_at: string | null;
};

type PaymentReferenceRow = {
  id: string;
  provider_payment_id: string | null;
  provider_checkout_session_id: string | null;
};

type ReportRow = {
  property_manager_id: string;
  status: string;
};

type AuthMetadata = {
  first_name?: string;
  last_name?: string;
  phone?: string;
  managed_properties_range?: string;
  primary_city?: string;
};

const managedPropertiesFilterSchema = z.enum([
  "starting_now",
  "one_to_three",
  "four_to_ten",
  "more_than_ten",
  "not_indicated",
]);

export async function GET(request: NextRequest) {
  try {
    const { supabase } = await requireSuperAdmin(request);
    const requestedProfileId = request.nextUrl.searchParams.get("profileId");
    if (requestedProfileId && !z.string().uuid().safeParse(requestedProfileId).success) {
      return NextResponse.json({ error: "Identificativo Property Manager non valido." }, { status: 400 });
    }
    const search = normalizeSearchTerm(request.nextUrl.searchParams.get("search"));
    const managedPropertiesFilter = managedPropertiesFilterSchema
      .optional()
      .catch(undefined)
      .parse(request.nextUrl.searchParams.get("managedProperties") || undefined);

    if (!requestedProfileId) {
      const page = await fetchPmListPage(supabase, request.nextUrl.searchParams, search, managedPropertiesFilter);
      if (page) return NextResponse.json({
        ...page, propertyManagers: await withNdaBadges(supabase, page.propertyManagers),
      }, { headers: { "Cache-Control": "private, max-age=15, stale-while-revalidate=45" } });
    }

    const rolesQuery = supabase
      .from("user_roles")
      .select("profile_id")
      .eq("role", "property_manager");
    // Filter before fetching: an archive-wide role query is capped by PostgREST.
    if (requestedProfileId) rolesQuery.eq("profile_id", requestedProfileId);
    const { data: roleRows, error: rolesError } = await rolesQuery;

    if (rolesError) throw rolesError;

    const allProfileIds = Array.from(
      new Set((roleRows ?? []).map((item) => item.profile_id).filter(Boolean)),
    );

    if (requestedProfileId && !allProfileIds.includes(requestedProfileId)) {
      return NextResponse.json(
        { error: "Property Manager non trovato." },
        { status: 404 },
      );
    }

    if (allProfileIds.length === 0) {
      return NextResponse.json({
        propertyManagers: [],
        pagination: buildPagination(1, 25, 0),
        stats: {
          total: 0,
          active: 0,
          prime: 0,
          suspended: 0,
        },
      });
    }

    if (!requestedProfileId) {
      const pagination = readPagination(request.nextUrl.searchParams);
      const filteredProfileIds = await resolveFilteredPropertyManagerIds({
        supabase,
        allProfileIds,
        search,
        managedPropertiesFilter,
      });
      const [profiles, summaryProfiles, summaryPmProfiles, primeAccounts] =
        await Promise.all([
          readRowsInIdBatches<ProfileRow>(filteredProfileIds, (batch) =>
            supabase
              .from("profiles")
              .select("id,auth_user_id,email,first_name,last_name,phone,avatar_url,status,created_at,updated_at")
              .in("id", batch)),
          readRowsInIdBatches<{ id: string; status: string }>(allProfileIds, (batch) =>
            supabase.from("profiles").select("id,status").in("id", batch)),
          readRowsInIdBatches<{ profile_id: string; verification_status: string }>(
            allProfileIds,
            (batch) => supabase
              .from("property_manager_profiles")
              .select("profile_id,verification_status")
              .in("profile_id", batch),
          ),
          readRowsInIdBatches<{
            profile_id: string;
            status: string;
            prime_expires_at: string | null;
          }>(allProfileIds, (batch) => supabase
            .from("prime_accounts")
            .select("profile_id,status,prime_expires_at")
            .in("profile_id", batch)
            .eq("status", "active")),
        ]);

      const profileStatusById = new Map(
        (summaryProfiles ?? []).map((profile) => [profile.id, profile.status]),
      );
      const verificationStatusById = new Map(
        (summaryPmProfiles ?? []).map((propertyManager) => [
          propertyManager.profile_id,
          propertyManager.verification_status,
        ]),
      );
      const activeProfileIds = new Set(
        allProfileIds.filter(
          (profileId) =>
            profileStatusById.get(profileId) === "active" &&
            verificationStatusById.get(profileId) !== "suspended",
        ),
      );
      const now = Date.now();
      const activePrimeProfileIds = new Set(
        (primeAccounts ?? [])
          .filter(
            (account) =>
              activeProfileIds.has(account.profile_id) &&
              (!account.prime_expires_at ||
                new Date(account.prime_expires_at).getTime() > now),
          )
          .map((account) => account.profile_id),
      );

      const profileRows = profiles
        .sort((left, right) => Date.parse(right.created_at) - Date.parse(left.created_at))
        .slice(pagination.from, pagination.to + 1);
      const pageProfileIds = profileRows.map((profile) => profile.id);
      const [
        { data: pmProfiles, error: pmProfilesError },
        { data: wallets, error: walletsError },
      ] = pageProfileIds.length
        ? await Promise.all([
            supabase
              .from("property_manager_profiles")
              .select("*")
              .in("profile_id", pageProfileIds),
            supabase
              .from("wallets")
              .select("profile_id,balance_cents,currency")
              .in("profile_id", pageProfileIds),
          ])
        : [
            { data: [], error: null },
            { data: [], error: null },
          ];

      if (pmProfilesError) throw pmProfilesError;
      if (walletsError) throw walletsError;

      // The registration flow already stores these values in Auth metadata.
      // Keep a single-page fallback for older PM records until the profile
      // columns are populated, without issuing one Auth request per row.
      const { data: authUsersData, error: authUsersError } =
        await supabase.auth.admin.listUsers({ page: 1, perPage: 1000 });
      const metadataByAuthUserId = new Map(
        (authUsersError ? [] : authUsersData?.users ?? []).map((user) => [
          user.id,
          (user.user_metadata ?? {}) as AuthMetadata,
        ]),
      );

      const pmProfilesByProfileId = new Map(
        ((pmProfiles ?? []) as PropertyManagerProfileRow[]).map((item) => [
          item.profile_id,
          item,
        ]),
      );
      const walletsByProfileId = new Map(
        ((wallets ?? []) as WalletRow[]).map((item) => [
          item.profile_id,
          item,
        ]),
      );
      const propertyManagers = profileRows.map((profile) => {
        const pmProfile = pmProfilesByProfileId.get(profile.id);
        const wallet = walletsByProfileId.get(profile.id);
        const metadata = profile.auth_user_id
          ? metadataByAuthUserId.get(profile.auth_user_id)
          : undefined;
        const managedPropertiesRange =
          pmProfile?.managed_properties_range ??
          metadata?.managed_properties_range ??
          null;
        const primaryCity = pmProfile?.primary_city ?? metadata?.primary_city ?? null;

        return {
          profileId: profile.id,
          email: profile.email,
          firstName: profile.first_name,
          lastName: profile.last_name,
          phone: profile.phone,
          avatarUrl: profile.avatar_url,
          profileStatus: profile.status,
          verificationStatus:
            pmProfile?.verification_status ?? "not_verified",
          managedPropertiesRange,
          managedPropertiesLabel: getManagedPropertiesLabel(
            managedPropertiesRange,
            pmProfile?.managed_properties_count,
          ),
          primaryCity: primaryCity || "Non indicata",
          walletBalanceCents: wallet?.balance_cents ?? 0,
          walletCurrency: wallet?.currency ?? "eur",
          createdAt: profile.created_at,
        };
      });

      return NextResponse.json(
        {
          propertyManagers: await withNdaBadges(supabase, propertyManagers),
            pagination: buildPagination(
              pagination.page,
              pagination.pageSize,
              profiles.length,
            ),
          stats: {
            total: allProfileIds.length,
            active: activeProfileIds.size,
            prime: activePrimeProfileIds.size,
            suspended: Math.max(0, allProfileIds.length - activeProfileIds.size),
          },
        },
        {
          headers: {
            "Cache-Control": "private, max-age=15, stale-while-revalidate=45",
          },
        },
      );
    }

    const profileIds = [requestedProfileId];

    if (profileIds.length === 0) {
      return NextResponse.json({ propertyManagers: [] });
    }

    const [
      { data: profiles, error: profilesError },
      { data: pmProfiles, error: pmProfilesError },
      { data: wallets, error: walletsError },
      { data: billingProfiles, error: billingProfilesError },
    ] = await Promise.all([
      supabase
        .from("profiles")
        .select(
          "id,auth_user_id,email,first_name,last_name,phone,avatar_url,status,created_at,updated_at",
        )
        .in("id", profileIds),
      supabase.from("property_manager_profiles").select("*").in("profile_id", profileIds),
      supabase
        .from("wallets")
        .select("profile_id,balance_cents,currency")
        .in("profile_id", profileIds),
      requestedProfileId
        ? supabase.from("billing_profiles").select("*").in("profile_id", profileIds)
        : Promise.resolve({ data: [], error: null }),
    ]);

    if (profilesError) throw profilesError;
    if (pmProfilesError) throw pmProfilesError;
    if (walletsError) throw walletsError;
    if (billingProfilesError && !isMissingRelationError(billingProfilesError)) {
      throw billingProfilesError;
    }

    if (!profiles?.length) {
      return NextResponse.json({ error: "Property Manager non trovato." }, { status: 404 });
    }
    const authUserId = profiles[0].auth_user_id;
    const authResult = authUserId
      ? await supabase.auth.admin.getUserById(authUserId)
      : null;
    const authUsers = authResult?.data.user ? [authResult.data.user] : [];

    const pmProfilesByProfileId = new Map(
      ((pmProfiles ?? []) as PropertyManagerProfileRow[]).map((item) => [
        item.profile_id,
        item,
      ]),
    );
    const walletsByProfileId = new Map(
      ((wallets ?? []) as WalletRow[]).map((item) => [item.profile_id, item]),
    );

    const billingByProfileId = new Map(
      ((billingProfilesError ? [] : billingProfiles ?? []) as BillingProfileRow[]).map(
        (item) => [item.profile_id, item],
      ),
    );
    const metadataByAuthUserId = new Map(
      authUsers.map((user) => [
        user.id,
        (user.user_metadata ?? {}) as AuthMetadata,
      ]),
    );
    const authUserById = new Map(authUsers.map((user) => [user.id, user]));
    const pmProfileIds = ((pmProfiles ?? []) as PropertyManagerProfileRow[])
      .map((item) => item.id)
      .filter(Boolean);

    const [
      { data: purchases, error: purchasesError },
      { data: reports, error: reportsError },
      { data: walletTransactions, error: walletTransactionsError },
    ] =
      await Promise.all([
        pmProfileIds.length
          ? supabase
              .from("lead_purchases")
              .select("id,lead_id,property_manager_id,amount_cents,mode,status,created_at")
              .in("property_manager_id", pmProfileIds)
          : Promise.resolve({ data: [], error: null }),
        pmProfileIds.length
          ? supabase.from("reports").select("property_manager_id,status").in(
              "property_manager_id",
              pmProfileIds,
            )
          : Promise.resolve({ data: [], error: null }),
        profileIds.length
          ? supabase
              .from("wallet_transactions")
              .select(
                "id,profile_id,type,status,amount_cents,balance_after_cents,description,provider,provider_reference,lead_purchase_id,created_at,completed_at",
              )
              .in("profile_id", profileIds)
              .order("created_at", { ascending: false })
          : Promise.resolve({ data: [], error: null }),
      ]);

    if (purchasesError) throw purchasesError;
    if (reportsError) throw reportsError;
    if (walletTransactionsError) throw walletTransactionsError;

    const purchasesByPmId = groupRowsByPropertyManagerId(
      (purchases ?? []) as LeadPurchaseRow[],
    );
    const reportsByPmId = groupRowsByPropertyManagerId((reports ?? []) as ReportRow[]);
    const walletTransactionsByProfileId = groupRowsByProfileId(
      (walletTransactions ?? []) as WalletTransactionRow[],
    );
    const leadIds = Array.from(
      new Set(((purchases ?? []) as LeadPurchaseRow[]).map((purchase) => purchase.lead_id)),
    );
    const paymentSessionIds = Array.from(
      new Set(
        ((walletTransactions ?? []) as WalletTransactionRow[])
          .map((transaction) => transaction.provider_reference)
          .filter((reference): reference is string => Boolean(reference)),
      ),
    );

    const paymentsTable = supabase.from("payments" as never) as unknown as {
      select: (columns: string) => {
        in: (
          column: string,
          values: string[],
        ) => Promise<{
          data: PaymentReferenceRow[] | null;
          error: { message?: string } | null;
        }>;
      };
    };

    const [leadTitlesResult, paymentReferencesResult] = await Promise.all([
      leadIds.length
        ? supabase.from("leads").select("id,title").in("id", leadIds)
        : Promise.resolve({ data: [], error: null }),
      paymentSessionIds.length
        ? paymentsTable
            .select("id,provider_payment_id,provider_checkout_session_id")
            .in("provider_checkout_session_id", paymentSessionIds)
        : Promise.resolve({ data: [], error: null }),
    ]);

    if (leadTitlesResult.error) throw leadTitlesResult.error;
    if (paymentReferencesResult.error) throw paymentReferencesResult.error;

    const leadTitleById = new Map(
      (leadTitlesResult.data ?? []).map((lead) => [lead.id, lead.title]),
    );
    const paymentByCheckoutSessionId = new Map(
      ((paymentReferencesResult.data ?? []) as PaymentReferenceRow[]).map((payment) => [
        payment.provider_checkout_session_id,
        payment,
      ]),
    );

    const propertyManagers = ((profiles ?? []) as ProfileRow[])
      .map((profile) => {
        const pmProfile = pmProfilesByProfileId.get(profile.id);
        const wallet = walletsByProfileId.get(profile.id);
        const billingProfile = billingByProfileId.get(profile.id);
        const authUser = profile.auth_user_id ? authUserById.get(profile.auth_user_id) : null;
        const metadata = profile.auth_user_id
          ? metadataByAuthUserId.get(profile.auth_user_id)
          : undefined;
        const managedPropertiesRange =
          pmProfile?.managed_properties_range ?? metadata?.managed_properties_range ?? null;
        const primaryCity = pmProfile?.primary_city ?? metadata?.primary_city ?? null;
        const pmPurchases = pmProfile ? purchasesByPmId.get(pmProfile.id) ?? [] : [];
        const completedPurchases = pmPurchases.filter((purchase) =>
          ["paid", "contact_unlocked"].includes(purchase.status),
        );
        const pmReports = pmProfile ? reportsByPmId.get(pmProfile.id) ?? [] : [];
        const openReports = pmReports.filter((report) =>
          ["pending", "reviewing"].includes(report.status),
        );

        return {
          id: pmProfile?.id ?? null,
          profileId: profile.id,
          email: profile.email,
          firstName: profile.first_name,
          lastName: profile.last_name,
          phone: profile.phone,
          avatarUrl: profile.avatar_url,
          profileStatus: profile.status,
          verificationStatus: pmProfile?.verification_status ?? "not_verified",
          managedPropertiesRange,
          managedPropertiesLabel: getManagedPropertiesLabel(
            managedPropertiesRange,
            pmProfile?.managed_properties_count,
          ),
          primaryCity: primaryCity || "Non indicata",
          companyName: pmProfile?.company_name ?? null,
          vatNumber: pmProfile?.vat_number ?? null,
          website: pmProfile?.website ?? null,
          managedPropertiesCount: pmProfile?.managed_properties_count ?? null,
          yearsExperience: pmProfile?.years_experience ?? null,
          businessDescription: pmProfile?.business_description ?? null,
          operatingModel: pmProfile?.operating_model ?? null,
          walletBalanceCents: wallet?.balance_cents ?? 0,
          walletCurrency: wallet?.currency ?? "eur",
          emailConfirmedAt: authUser?.email_confirmed_at ?? null,
          lastSignInAt: authUser?.last_sign_in_at ?? null,
          createdAt: profile.created_at,
          updatedAt: profile.updated_at,
          propertyManagerCreatedAt: pmProfile?.created_at ?? null,
          propertyManagerUpdatedAt: pmProfile?.updated_at ?? null,
          signupData: {
            firstName: metadata?.first_name ?? profile.first_name,
            lastName: metadata?.last_name ?? profile.last_name,
            email: profile.email,
            phone: metadata?.phone ?? profile.phone,
            managedPropertiesRange,
            managedPropertiesLabel: getManagedPropertiesLabel(
              managedPropertiesRange,
              pmProfile?.managed_properties_count,
            ),
            primaryCity: primaryCity || null,
            passwordStatus: "Protetta da Supabase Auth, non visualizzabile.",
          },
          billingProfile: billingProfile
            ? {
                subjectType: billingProfile.subject_type,
                firstName: billingProfile.first_name,
                lastName: billingProfile.last_name,
                fiscalCode: billingProfile.fiscal_code,
                companyName: billingProfile.company_name,
                vatNumber: billingProfile.vat_number,
                companyFiscalCode: billingProfile.company_fiscal_code,
                addressLine: billingProfile.address_line,
                postalCode: billingProfile.postal_code,
                city: billingProfile.city,
                province: billingProfile.province,
                country: billingProfile.country,
                sdiCode: billingProfile.sdi_code,
                pec: billingProfile.pec,
                invoiceEmail: billingProfile.invoice_email,
                updatedAt: billingProfile.updated_at,
              }
            : null,
          walletTransactions: (walletTransactionsByProfileId.get(profile.id) ?? []).map(
            (transaction) => {
              const payment = transaction.provider_reference
                ? paymentByCheckoutSessionId.get(transaction.provider_reference)
                : undefined;

              return {
                id: transaction.id,
                type: transaction.type,
                status: transaction.status,
                amountCents: transaction.amount_cents,
                balanceAfterCents: transaction.balance_after_cents,
                description: transaction.description,
                provider: transaction.provider,
                providerReference: transaction.provider_reference,
                stripePaymentId: payment?.provider_payment_id ?? null,
                stripeCheckoutSessionId:
                  payment?.provider_checkout_session_id ?? transaction.provider_reference,
                leadPurchaseId: transaction.lead_purchase_id,
                createdAt: transaction.created_at,
                completedAt: transaction.completed_at,
              };
            },
          ),
          leadPurchases: (pmProfile ? purchasesByPmId.get(pmProfile.id) ?? [] : []).map(
            (purchase) => ({
              id: purchase.id,
              leadTitle: leadTitleById.get(purchase.lead_id) ?? "Lead acquistato",
              mode: purchase.mode,
              status: purchase.status,
              amountCents: purchase.amount_cents,
              createdAt: purchase.created_at,
            }),
          ),
          stats: {
            purchasesCount: completedPurchases.length,
            exclusivePurchasesCount: completedPurchases.filter(
              (purchase) => purchase.mode === "exclusive",
            ).length,
            sharedPurchasesCount: completedPurchases.filter(
              (purchase) => purchase.mode === "shared",
            ).length,
            totalSpentCents: completedPurchases.reduce(
              (total, purchase) => total + purchase.amount_cents,
              0,
            ),
            reportsCount: pmReports.length,
            openReportsCount: openReports.length,
          },
        };
      })
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));

    return NextResponse.json({ propertyManagers: await withNdaBadges(supabase, propertyManagers) });
  } catch (error) {
    return adminApiErrorResponse(error);
  }
}

async function withNdaBadges<T extends { profileId: string }>(
  supabase: Awaited<ReturnType<typeof requireSuperAdmin>>["supabase"], records: T[],
) {
  if (!records.length) return records;
  try {
    const { data, error } = await (supabase as unknown as SupabaseClient).from("pm_attachments")
      .select("profile_id").eq("kind", "nda").in("profile_id", records.map(record => record.profileId))
      .abortSignal(AbortSignal.timeout(2000)).returns<{ profile_id: string }[]>();
    // Keep the existing PM list usable before the additive migration or during an archive failure.
    if (error) return records;
    const received = new Set(data?.map(row => row.profile_id));
    return records.map(record => ({ ...record, ndaReceived: received.has(record.profileId) }));
  } catch {
    return records;
  }
}

function normalizeSearchTerm(value: string | null) {
  return (value ?? "")
    .trim()
    .slice(0, 120)
    .replace(/[(),]/g, " ")
    .replace(/\s+/g, " ");
}

async function resolveFilteredPropertyManagerIds({
  supabase,
  allProfileIds,
  search,
  managedPropertiesFilter,
}: {
  supabase: Awaited<ReturnType<typeof requireSuperAdmin>>["supabase"];
  allProfileIds: string[];
  search: string;
  managedPropertiesFilter:
    | (typeof managedPropertiesOptions)[number]["value"]
    | "not_indicated"
    | undefined;
}) {
  if (!search && !managedPropertiesFilter) return allProfileIds;

  const [profiles, pmProfiles, authUsersResult] = await Promise.all([
    readRowsInIdBatches<{
      id: string;
      auth_user_id: string | null;
      email: string;
      first_name: string | null;
      last_name: string | null;
      phone: string | null;
    }>(allProfileIds, (batch) => supabase
      .from("profiles")
      .select("id,auth_user_id,email,first_name,last_name,phone")
      .in("id", batch)),
    readRowsInIdBatches<{
      profile_id: string;
      managed_properties_range: string | null;
      primary_city: string | null;
    }>(allProfileIds, (batch) => supabase
      .from("property_manager_profiles")
      .select("profile_id,managed_properties_range,primary_city")
      .in("profile_id", batch)),
    supabase.auth.admin.listUsers({ page: 1, perPage: 1000 }),
  ]);

  if (authUsersResult.error) throw authUsersResult.error;

  const pmProfilesByProfileId = new Map(
    pmProfiles.map((profile) => [profile.profile_id, profile]),
  );
  const metadataByAuthUserId = new Map(
    (authUsersResult.data.users ?? []).map((user) => [
      user.id,
      (user.user_metadata ?? {}) as AuthMetadata,
    ]),
  );
  const normalizedSearch = search.toLocaleLowerCase("it-IT");

  return profiles
    .filter((profile) => {
      const pmProfile = pmProfilesByProfileId.get(profile.id);
      const metadata = profile.auth_user_id
        ? metadataByAuthUserId.get(profile.auth_user_id)
        : undefined;
      const effectiveRange =
        pmProfile?.managed_properties_range ??
        metadata?.managed_properties_range ??
        null;
      const effectiveCity =
        pmProfile?.primary_city ?? metadata?.primary_city ?? "";

      const matchesSearch =
        !normalizedSearch ||
        [
          profile.first_name,
          profile.last_name,
          [profile.first_name, profile.last_name].filter(Boolean).join(" "),
          profile.email,
          profile.phone,
          effectiveCity,
        ].some((value) =>
          value?.toLocaleLowerCase("it-IT").includes(normalizedSearch),
        );
      const matchesManagedProperties =
        !managedPropertiesFilter ||
        (managedPropertiesFilter === "not_indicated"
          ? !effectiveRange
          : effectiveRange === managedPropertiesFilter);

      return matchesSearch && matchesManagedProperties;
    })
    .map((profile) => profile.id);
}

function groupRowsByPropertyManagerId<T extends { property_manager_id: string }>(rows: T[]) {
  return rows.reduce((map, row) => {
    const currentRows = map.get(row.property_manager_id) ?? [];
    currentRows.push(row);
    map.set(row.property_manager_id, currentRows);

    return map;
  }, new Map<string, T[]>());
}

function groupRowsByProfileId<T extends { profile_id: string }>(rows: T[]) {
  return rows.reduce((map, row) => {
    const currentRows = map.get(row.profile_id) ?? [];
    currentRows.push(row);
    map.set(row.profile_id, currentRows);
    return map;
  }, new Map<string, T[]>());
}

function isMissingRelationError(error: { code?: string; message?: string }) {
  return (
    error.code === "PGRST205" ||
    error.message?.toLowerCase().includes("could not find the table")
  );
}

export async function PATCH(request: NextRequest) {
  try {
    const { supabase, profile: actor, isSuperAdmin } =
      await requireSuperAdmin(request);
    const payload = updatePropertyManagerSchema.parse(await request.json());

    const { data: profile, error: profileFetchError } = await supabase
      .from("profiles")
      .select("id,email,first_name,last_name,status")
      .eq("id", payload.profileId)
      .single();

    if (profileFetchError) throw profileFetchError;

    const profileStatus = payload.action === "suspend" ? "suspended" : "active";
    const verificationStatus =
      payload.action === "suspend" ? "suspended" : "verified";

    const { error: profileUpdateError } = await supabase
      .from("profiles")
      .update({ status: profileStatus })
      .eq("id", payload.profileId);

    if (profileUpdateError) throw profileUpdateError;

    const fallbackCompanyName =
      [profile.first_name, profile.last_name].filter(Boolean).join(" ").trim() ||
      profile.email;

    const { error: pmUpdateError } = await supabase
      .from("property_manager_profiles")
      .upsert(
        {
          profile_id: payload.profileId,
          company_name: fallbackCompanyName,
          verification_status: verificationStatus,
        },
        { onConflict: "profile_id" },
      );

    if (pmUpdateError) throw pmUpdateError;

    await writeAdminAuditLog({
      supabase,
      request,
      actorProfileId: actor.id,
      isSuperAdmin,
      entityType: "property_manager",
      entityId: payload.profileId,
      action:
        payload.action === "suspend"
          ? "property_manager.suspended"
          : "property_manager.reactivated",
      before: { status: profile.status },
      after: {
        status: profileStatus,
        verification_status: verificationStatus,
      },
    });

    after(() => runBrevoWorkerSafely(10));
    return NextResponse.json({ ok: true });
  } catch (error) {
    return adminApiErrorResponse(error);
  }
}
