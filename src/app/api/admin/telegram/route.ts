import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import type { SupabaseClient } from "@supabase/supabase-js";
import { fetchGoldTelegramTemplate, saveGoldTelegramTemplate } from "@/lib/config/telegram-gold-template";
import { goldMarketplaceEnabled } from "@/lib/domain/gold-marketplace-server";
import { AdminApiError, adminApiErrorResponse, requireSuperAdmin } from "@/lib/admin/auth";
import {
  fetchTelegramChannelSettings,
  saveTelegramChannelSettings,
  telegramTemplateVariables,
} from "@/lib/config/telegram-settings";
import {
  getTelegramEnvironmentStatus,
  sendTelegramTestMessage,
  TelegramServiceError,
  verifyTelegramConnection,
} from "@/lib/telegram/service";

const patchSchema = z.object({
  enabled: z.boolean(),
  messageTemplate: z.string().trim().min(20).max(3500),
});
const goldPatchSchema = z.object({ goldTemplate: z.string().trim().min(20).max(3500) }).strict();

const actionSchema = z.object({
  action: z.enum(["check_connection", "send_test"]),
});

type TelegramLog = {
  id: string;
  event_type: string;
  channel_id: string;
  provider_message_id: string | null;
  status: string;
  error_message: string | null;
  sent_at: string | null;
  created_at: string;
};

export async function GET(request: NextRequest) {
  try {
    const { supabase } = await requireSuperAdmin(request);
    const [{ settings, storageReady }, logsResult] = await Promise.all([
      fetchTelegramChannelSettings(supabase),
      (supabase.from("telegram_delivery_logs" as never) as unknown as {
        select: (columns: string) => {
          order: (
            column: string,
            options: { ascending: boolean },
          ) => {
            limit: (count: number) => Promise<{
              data: TelegramLog[] | null;
              error: { code?: string; message?: string } | null;
            }>;
          };
        };
      })
        .select(
          "id,event_type,channel_id,provider_message_id,status,error_message,sent_at,created_at",
        )
        .order("created_at", { ascending: false })
        .limit(30),
    ]);

    return NextResponse.json({
      settings,
      environment: getTelegramEnvironmentStatus(),
      logs: logsResult.error ? [] : logsResult.data ?? [],
      logsReady: !logsResult.error,
      storageReady,
      variables: telegramTemplateVariables,
      ...(goldMarketplaceEnabled() ? { goldTemplate: await fetchGoldTelegramTemplate(supabase as unknown as SupabaseClient).catch(() => null) } : {}),
    });
  } catch (error) {
    return adminApiErrorResponse(error);
  }
}

export async function PATCH(request: NextRequest) {
  try {
    const { supabase, profile } = await requireSuperAdmin(request);
    const body = await request.json();
    const gold = goldPatchSchema.safeParse(body);
    if (body && typeof body === "object" && "goldTemplate" in body) {
      if (!goldMarketplaceEnabled()) throw new AdminApiError(404, "Template GOLD non disponibile.");
      if (!gold.success) throw new AdminApiError(400, "Il template GOLD deve contenere da 20 a 3500 caratteri.");
      await saveGoldTelegramTemplate(supabase as unknown as SupabaseClient, profile.id, gold.data.goldTemplate);
      return NextResponse.json({ ok: true, goldTemplate: gold.data.goldTemplate });
    }
    const settings = patchSchema.parse(body);

    await saveTelegramChannelSettings({
      supabase,
      profileId: profile.id,
      settings,
    });

    return NextResponse.json({ ok: true, settings });
  } catch (error) {
    return adminApiErrorResponse(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    await requireSuperAdmin(request);
    const payload = actionSchema.parse(await request.json());

    if (payload.action === "check_connection") {
      const connection = await verifyTelegramConnection();

      return NextResponse.json({ ok: true, connection });
    }

    const connection = await verifyTelegramConnection();

    if (!connection.canPost) {
      return NextResponse.json(
        { error: "Il bot non ha il permesso di pubblicare messaggi nel canale." },
        { status: 422 },
      );
    }

    const message = await sendTelegramTestMessage();

    return NextResponse.json({
      ok: true,
      connection,
      messageId: message.message_id,
    });
  } catch (error) {
    if (error instanceof TelegramServiceError) {
      return NextResponse.json({ error: error.message }, { status: 502 });
    }

    return adminApiErrorResponse(error);
  }
}
