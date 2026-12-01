import { createHash, randomBytes } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { getServerSessionProfile } from "@/lib/auth/server-session";
import { assertVideoCallsEnabled, videoDb, videoPilotFor } from "@/lib/video-calls/server";
import { callbackPath, videoGoogleCalendar, googleBusy, googleConfig, googleScopes, googleEmailScope, googleSubject, oauthToken, open, seal } from "@/lib/video-calls/google";

const cookie = "leadhost_video_google";
type State = { nonce: string; verifier: string; profileId: string; exp: number };

export async function GET(request: NextRequest, { params }: { params: Promise<{ action: string }> }) {
  const { action } = await params;
  try { assertVideoCallsEnabled(); } catch { return new NextResponse(null, { status: 404 }); }
  const session = await getServerSessionProfile();
  if (!session || session.teamAccess?.status !== "active" || session.teamAccess.mustChangePassword) {
    return new NextResponse(null, { status: 403 });
  }
  try { assertVideoCallsEnabled(session.profile.email); } catch { return new NextResponse(null, { status: 404 }); }
  const pilot = videoPilotFor(session.profile.email);
  if (pilot && session.profile.email.toLowerCase() !== pilot.member) return new NextResponse(null, { status: 403 });
  const memberId = session.teamAccess.memberId;
  const settings = new URL("/admin/videochiamate", request.url);
  try {
    const config = googleConfig();
    if (request.nextUrl.origin !== config.origin) return new NextResponse(null, { status: 400 });
    if (action === "connect") {
      const state: State = {
        nonce: randomBytes(24).toString("base64url"), verifier: randomBytes(32).toString("base64url"),
        profileId: session.profile.id, exp: Date.now() + 600_000,
      };
      const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
      url.search = new URLSearchParams({
        client_id: config.id, redirect_uri: config.redirect, response_type: "code",
        scope: [...googleScopes, ...(pilot ? [googleEmailScope] : [])].join(" "), access_type: "offline", prompt: "consent select_account", state: state.nonce,
        code_challenge_method: "S256", code_challenge: createHash("sha256").update(state.verifier).digest("base64url"),
      }).toString();
      const response = NextResponse.redirect(url);
      response.cookies.set(cookie, seal(JSON.stringify(state), "video-oauth"), {
        httpOnly: true, secure: request.nextUrl.protocol === "https:", sameSite: "lax", maxAge: 600, path: callbackPath,
      });
      return response;
    }
    if (action !== "callback") return new NextResponse(null, { status: 404 });
    const encoded = request.cookies.get(cookie)?.value;
    const code = request.nextUrl.searchParams.get("code");
    if (!encoded || !code) throw new Error("OAuth non completato.");
    const state = JSON.parse(open(encoded, "video-oauth")) as State;
    if (state.exp < Date.now() || state.profileId !== session.profile.id || state.nonce !== request.nextUrl.searchParams.get("state")) throw new Error("OAuth non valido.");
    const token = await oauthToken({ grant_type: "authorization_code", code, code_verifier: state.verifier, redirect_uri: config.redirect });
    if (!token.refresh_token || !googleScopes.slice(1).every(scope => token.scope?.split(" ").includes(scope))) throw new Error("Permessi Google mancanti.");
    const { sub, email, email_verified } = await googleSubject(token.access_token);
    if (!sub) throw new Error("Account Google non verificabile.");
    if (pilot && (!email_verified || email?.toLowerCase() !== pilot.member)) {
      settings.searchParams.set("google", "pilot-account");
      const response = NextResponse.redirect(settings);
      response.cookies.set(cookie, "", { path: callbackPath, maxAge: 0 });
      return response;
    }
    const db = videoDb();
    const existing = await db.from("team_video_hosts").select("google_subject,google_calendar_id").eq("member_id", memberId).maybeSingle();
    const duplicate = await db.from("team_video_hosts").select("member_id").eq("google_subject", sub).neq("member_id", memberId).maybeSingle();
    if (existing.error || duplicate.error || duplicate.data || (existing.data?.google_subject && existing.data.google_subject !== sub)) {
      settings.searchParams.set("google", "account");
    } else {
      const now = new Date();
      await googleBusy(token.access_token, now.toISOString(), new Date(now.getTime() + 60_000).toISOString());
      const calendar = await videoGoogleCalendar(token.access_token, existing.data?.google_calendar_id);
      const result = await db.from("team_video_hosts").upsert({
        member_id: memberId, google_subject: sub, google_calendar_id: calendar,
        google_refresh_secret: seal(token.refresh_token, memberId),
      });
      if (result.error) throw result.error;
      settings.searchParams.set("google", "connected");
    }
  } catch {
    settings.searchParams.set("google", "error");
  }
  const response = NextResponse.redirect(settings);
  response.cookies.set(cookie, "", { path: callbackPath, maxAge: 0 });
  return response;
}

export async function POST(request: NextRequest, { params }: { params: Promise<{ action: string }> }) {
  try { assertVideoCallsEnabled(); } catch { return new NextResponse(null, { status: 404 }); }
  if ((await params).action !== "disconnect" || request.headers.get("origin") !== request.nextUrl.origin ||
      request.headers.get("x-leadhost-video") !== "1") return new NextResponse(null, { status: 403 });
  const user = await getServerSessionProfile();
  if (!user || user.teamAccess?.status !== "active" || user.teamAccess.mustChangePassword) return new NextResponse(null, { status: 403 });
  try { assertVideoCallsEnabled(user.profile.email); } catch { return new NextResponse(null, { status: 404 }); }
  const db = videoDb();
  const memberId = user.teamAccess.memberId;
  const current = await db.from("team_video_hosts").select("google_refresh_secret").eq("member_id", memberId).maybeSingle();
  if (current.error) return new NextResponse(null, { status: 503 });
  const secret = current.data?.google_refresh_secret;
  if (!secret) return new NextResponse(null, { status: 204 });
  const saved = await db.from("team_video_hosts").update({ google_refresh_secret: null }).eq("member_id", memberId).eq("google_refresh_secret", secret);
  if (saved.error) return new NextResponse(null, { status: 503 });
  return new NextResponse(null, { status: 204 });
}
