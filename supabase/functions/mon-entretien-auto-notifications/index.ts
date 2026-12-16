import { withSupabase } from "npm:@supabase/server@^1";
import { isPushServiceEndpoint, sendPushBatch } from "npm:@mmmike/web-push@1.5.0/send";

const VAPID_SUBJECT = "https://courtayd-blip.github.io";
const APP_URL = "https://courtayd-blip.github.io/Mon-entretien-auto/";
const corsHeaders = {
  "Access-Control-Allow-Origin": "https://courtayd-blip.github.io",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function parisNow() {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/Paris", year: "numeric", month: "2-digit",
    day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(new Date());
  const get = (name: string) => parts.find((p) => p.type === name)?.value ?? "";
  return { date: `${get("year")}-${get("month")}-${get("day")}`, hour: get("hour"), minute: get("minute") };
}

function scheduledParisEight(date: string) {
  const [year, month, day] = date.split("-").map(Number);
  if (![year, month, day].every(Number.isFinite)) return null;
  // 08:00 Europe/Paris: CET in winter, CEST in summer.
  const utc = new Date(Date.UTC(year, month - 1, day, 7, 0));
  const local = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/Paris", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(utc);
  const get = (name: string) => local.find((p) => p.type === name)?.value ?? "";
  if (get("year") !== String(year) || get("month") !== String(month).padStart(2, "0") ||
      get("day") !== String(day).padStart(2, "0") || get("hour") !== "08") {
    const summer = new Date(Date.UTC(year, month - 1, day, 6, 0));
    return summer.toISOString();
  }
  return utc.toISOString();
}

const handler = withSupabase({ auth: ["user", "secret"] }, async (req, ctx) => {
  if (req.method !== "POST") return Response.json({ error: "Méthode non autorisée" }, { status: 405 });
  let body: any;
  try { body = await req.json(); } catch { return Response.json({ error: "Requête invalide" }, { status: 400 }); }

  if (ctx.authMode === "user") {
    const userId = ctx.userClaims?.id;
    if (!userId) return Response.json({ error: "Utilisateur non connecté" }, { status: 401 });
    if (body.action === "subscribe") {
      const subscription = body.subscription;
      if (!subscription || typeof subscription.endpoint !== "string" ||
          !isPushServiceEndpoint(subscription.endpoint) ||
          typeof subscription.keys?.p256dh !== "string" || typeof subscription.keys?.auth !== "string") {
        return Response.json({ error: "Abonnement invalide" }, { status: 400 });
      }
      const { error: deleteError } = await ctx.supabase.from("auto_push_subscriptions").delete()
        .eq("user_id", userId).eq("subscription->>endpoint", subscription.endpoint);
      if (deleteError) return Response.json({ error: "Mise à jour de l'abonnement impossible" }, { status: 500 });
      const { error } = await ctx.supabase.from("auto_push_subscriptions").insert({
        user_id: userId, subscription, updated_at: new Date().toISOString(),
      });
      if (error) return Response.json({ error: "Enregistrement impossible" }, { status: 500 });
      return Response.json({ success: true, message: "Notifications activées" });
    }
    if (body.action === "unsubscribe") {
      let query = ctx.supabase.from("auto_push_subscriptions").delete().eq("user_id", userId);
      if (body.endpoint) query = query.eq("subscription->>endpoint", body.endpoint);
      const { error } = await query;
      if (error) return Response.json({ error: "Désactivation impossible" }, { status: 500 });
      return Response.json({ success: true });
    }
    if (body.action === "test") {
      const publicKey = Deno.env.get("VAPID_PUBLIC_KEY");
      const privateKey = Deno.env.get("VAPID_PRIVATE_KEY");
      if (!publicKey || !privateKey) return Response.json({ error: "Clés VAPID manquantes côté serveur" }, { status: 500 });
      const { data: subscriptions, error } = await ctx.supabase.from("auto_push_subscriptions")
        .select("id, subscription").eq("user_id", userId);
      if (error) return Response.json({ error: "Lecture des abonnements impossible" }, { status: 500 });
      if (!subscriptions?.length) return Response.json({ success: false, sent: 0, message: "Aucun appareil enregistré" });
      const result = await sendPushBatch(
        subscriptions.map((row: any) => row.subscription),
        { title: "Mon Entretien Auto · Test", body: "Parfait ! Les notifications de tes rappels auto sont activées.", url: APP_URL, tag: "auto-push-test" },
        { subject: VAPID_SUBJECT, publicKey, privateKey },
        { urgency: "high", ttl: 300, concurrency: 5 },
      );
      return Response.json({ success: result.delivered > 0, sent: result.delivered, failed: result.failed?.length || 0 });
    }
    return Response.json({ error: "Action inconnue" }, { status: 400 });
  }

  if (ctx.authMode !== "secret") return Response.json({ error: "Accès refusé" }, { status: 403 });
  const publicKey = Deno.env.get("VAPID_PUBLIC_KEY");
  const privateKey = Deno.env.get("VAPID_PRIVATE_KEY");
  if (!publicKey || !privateKey) return Response.json({ error: "Clés VAPID manquantes côté serveur" }, { status: 500 });

  const now = parisNow();
  if (Number(now.hour) < 8) {
    return Response.json({ success: true, sent: 0, skipped: 0, message: "En attente de 08:00 Europe/Paris" });
  }
  const { data: backups, error: backupError } = await ctx.supabaseAdmin
    .from("auto_backups").select("user_id, backup_data");
  if (backupError) return Response.json({ error: "Lecture des sauvegardes impossible" }, { status: 500 });

  let sent = 0, failed = 0, skipped = 0, checked = 0;
  for (const backup of backups || []) {
    checked++;
    const vehicles = Array.isArray(backup.backup_data?.vehicles) ? backup.backup_data.vehicles : [];
    const due: Array<{ id: string; title: string; vehicle: string; km: string }> = [];
    for (const vehicle of vehicles) {
      const vehicleName = [vehicle.make, vehicle.model].filter(Boolean).join(" ") || "Véhicule";
      for (const reminder of (Array.isArray(vehicle.reminders) ? vehicle.reminders : [])) {
        if (!reminder?.id || !reminder?.title || reminder.date !== now.date) continue;
        due.push({ id: String(reminder.id), title: String(reminder.title), vehicle: vehicleName, km: reminder.km ? String(reminder.km) : "" });
      }
    }
    for (const item of due) {
      const scheduledFor = scheduledParisEight(now.date);
      if (!scheduledFor) { failed++; continue; }
      const { data: subscriptions, error: readError } = await ctx.supabaseAdmin
        .from("auto_push_subscriptions").select("id, subscription").eq("user_id", backup.user_id);
      if (readError) { failed++; continue; }
      if (!subscriptions?.length) { skipped++; continue; }
      const { error: runError } = await ctx.supabaseAdmin.from("auto_push_runs").insert({
        user_id: backup.user_id, item_id: item.id, scheduled_for: scheduledFor,
      });
      if (runError?.code === "23505") { skipped++; continue; }
      if (runError) { failed++; continue; }

      try {
        const detail = item.km ? ` · ${item.km} km` : "";
        const result = await sendPushBatch(
          subscriptions.map((row: any) => row.subscription),
          { title: "Mon Entretien Auto · Rappel", body: `${item.title} — ${item.vehicle}${detail}`, url: APP_URL, tag: `auto-reminder-${item.id}` },
          { subject: VAPID_SUBJECT, publicKey, privateKey },
          { urgency: "high", ttl: 86400, concurrency: 5 },
        );
        if (result.gone?.length) {
          const goneIds = subscriptions.filter((row: any) => result.gone.includes(row.subscription.endpoint)).map((row: any) => row.id);
          if (goneIds.length) await ctx.supabaseAdmin.from("auto_push_subscriptions").delete().in("id", goneIds);
        }
        if (result.delivered > 0) sent += result.delivered;
        else { await ctx.supabaseAdmin.from("auto_push_runs").delete().eq("user_id", backup.user_id).eq("item_id", item.id).eq("scheduled_for", scheduledFor); failed += result.failed?.length || 1; }
      } catch {
        await ctx.supabaseAdmin.from("auto_push_runs").delete().eq("user_id", backup.user_id).eq("item_id", item.id).eq("scheduled_for", scheduledFor);
        failed++;
      }
    }
  }
  return Response.json({ success: true, sent, failed, skipped, checked });
});

export default {
  fetch: async (req: Request) => {
    if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
    const response = await handler(req);
    const headers = new Headers(response.headers);
    for (const [key, value] of Object.entries(corsHeaders)) headers.set(key, value);
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
  },
};
