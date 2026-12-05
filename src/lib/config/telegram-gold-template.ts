import type { SupabaseClient } from "@supabase/supabase-js";

const key = "telegram.gold_template";
export const goldTelegramVariables = ["title", "location", "property_type", "reference"] as const;
export const defaultGoldTelegramTemplate = [
  "NUOVO LEAD GOLD SU LEAD HOST", "", "{{title}}", "{{location}} · {{property_type}}", "Rif. {{reference}}", "",
  "Trattativa privata. Foto e/o video disponibili.", "Apri il Marketplace per contattarci in privato.",
].join("\n");

export async function fetchGoldTelegramTemplate(db: SupabaseClient) {
  const { data, error } = await db.from("settings").select("value").eq("key", key).maybeSingle();
  if (error) throw error;
  return typeof data?.value === "string" && data.value.trim() ? data.value : defaultGoldTelegramTemplate;
}

export async function saveGoldTelegramTemplate(db: SupabaseClient, actor: string, value: string) {
  const { error } = await db.from("settings").upsert({ key, value, updated_by: actor }, { onConflict: "key" });
  if (error) throw error;
}

export function renderGoldTelegramTemplate(template: string, values: Record<typeof goldTelegramVariables[number], string>) {
  return template.replace(/\{\{([a-z_]+)\}\}/g, (_match, variable: string) =>
    goldTelegramVariables.includes(variable as typeof goldTelegramVariables[number]) ? values[variable as keyof typeof values] : "");
}
