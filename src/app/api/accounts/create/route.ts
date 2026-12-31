import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";

export const runtime = "nodejs";

interface CreateAccountBody {
  full_name?: string;
  email?: string;
  password?: string;
  role?: "owner" | "admin" | "employee";
}

export async function POST(request: Request) {
  try {
    const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const supabaseKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

    if (!supabaseUrl || !supabaseKey) {
      return NextResponse.json(
        { ok: false, error: "Supabase is not configured." },
        { status: 500 }
      );
    }

    const authHeader = request.headers.get("authorization") || "";
    const bearerToken = authHeader.startsWith("Bearer ")
      ? authHeader.slice(7).trim()
      : "";

    if (!bearerToken) {
      return NextResponse.json(
        { ok: false, error: "Authentication required." },
        { status: 401 }
      );
    }

    // Authenticated client scoped strictly to the calling Owner or Admin
    const callerClient = createClient(supabaseUrl, supabaseKey, {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { headers: { Authorization: `Bearer ${bearerToken}` } },
    });

    const { data: userData, error: userError } =
      await callerClient.auth.getUser(bearerToken);
    if (userError || !userData?.user) {
      return NextResponse.json(
        { ok: false, error: "Invalid session." },
        { status: 401 }
      );
    }

    const { data: roleData, error: roleError } =
      await callerClient.rpc("get_my_role");
    const callerRole = roleData as string | null;
    if (roleError || (callerRole !== "owner" && callerRole !== "admin")) {
      return NextResponse.json(
        {
          ok: false,
          error: "Only the Owner or an Administrator can create accounts.",
        },
        { status: 403 }
      );
    }

    let body: CreateAccountBody;
    try {
      body = (await request.json()) as CreateAccountBody;
    } catch {
      return NextResponse.json(
        { ok: false, error: "Invalid JSON payload." },
        { status: 400 }
      );
    }

    const fullName = (body.full_name || "").trim();
    const email = (body.email || "").trim().toLowerCase();
    const password = (body.password || "").trim();
    if (
      body.role !== undefined &&
      body.role !== "owner" &&
      body.role !== "admin" &&
      body.role !== "employee"
    ) {
      return NextResponse.json(
        { ok: false, error: "Role must be owner, admin, or employee." },
        { status: 400 }
      );
    }
    const role: "owner" | "admin" | "employee" = body.role ?? "employee";

    if (!fullName || !email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return NextResponse.json(
        { ok: false, error: "Full name and a valid email are required." },
        { status: 400 }
      );
    }

    if ((role === "owner" || role === "admin") && callerRole !== "owner") {
      return NextResponse.json(
        {
          ok: false,
          error: "Only an Owner can create Owner or Administrator accounts.",
        },
        { status: 403 }
      );
    }

    if (password && password.length < 6) {
      return NextResponse.json(
        { ok: false, error: "Password must be at least 6 characters." },
        { status: 400 }
      );
    }

    // Check if an active employee record already exists with this email to link it
    const { data: matchingEmp } = await callerClient
      .from("employees")
      .select("id")
      .ilike("email", email)
      .eq("is_active", true)
      .maybeSingle();

    const employeeId = (matchingEmp as { id?: string } | null)?.id ?? null;

    // Check if an invite already exists so we can roll back new invites if Auth sign-up fails
    const { data: existingInvite } = await callerClient
      .from("account_invites")
      .select("id")
      .ilike("email", email)
      .maybeSingle();

    // 1. Pre-authorize via account_invites (RLS enforces owner/admin rule)
    const { error: inviteError } = await callerClient
      .from("account_invites")
      .upsert(
        {
          email,
          full_name: fullName,
          role,
          employee_id: employeeId,
          invited_by: userData.user.id,
        },
        { onConflict: "email" }
      );

    if (inviteError) {
      return NextResponse.json(
        { ok: false, error: inviteError.message },
        { status: 400 }
      );
    }

    let mode: "created_active" | "invited_confirmation_needed" | "authorized_invite" =
      "authorized_invite";
    let message = `Authorized ${email} as ${role}. They can now sign in with Google or set a password under Request Access.`;

    // 2. If an initial password was provided, create the Auth user in an isolated non-persisted client
    //    so the calling Owner/Admin session is never disturbed.
    if (password) {
      const isolatedClient = createClient(supabaseUrl, supabaseKey, {
        auth: { persistSession: false, autoRefreshToken: false },
      });

      const { data: signUpData, error: signUpError } =
        await isolatedClient.auth.signUp({
          email,
          password,
          options: { data: { full_name: fullName } },
        });

      if (signUpError) {
        const lower = signUpError.message.toLowerCase();
        if (!lower.includes("already registered")) {
          if (!existingInvite) {
            await callerClient.from("account_invites").delete().eq("email", email);
          }
          return NextResponse.json(
            { ok: false, error: signUpError.message },
            { status: 400 }
          );
        }
        message = `Authorized ${email} as ${role}. That email already has a login and will be active immediately when they sign in.`;
      } else if (signUpData.session?.access_token) {
        const newUserClient = createClient(supabaseUrl, supabaseKey, {
          auth: { persistSession: false, autoRefreshToken: false },
          global: {
            headers: {
              Authorization: `Bearer ${signUpData.session.access_token}`,
            },
          },
        });
        const { error: claimError } = await newUserClient.rpc(
          "claim_invited_profile"
        );
        if (claimError) {
          return NextResponse.json(
            { ok: false, error: claimError.message },
            { status: 400 }
          );
        }
        mode = "created_active";
        message = `Account created and activated for ${fullName} (${email}) as ${role}.`;
      } else {
        mode = "invited_confirmation_needed";
        message = `Account created for ${fullName} (${email}). They just need to confirm the email sent to their inbox to sign in.`;
      }
    }

    await callerClient.from("audit_logs").insert({
      actor_id: userData.user.id,
      actor_email: userData.user.email ?? null,
      action: "create_account",
      target_label: email,
      details: { full_name: fullName, role, mode },
    });

    return NextResponse.json({ ok: true, mode, message });
  } catch (err) {
    return NextResponse.json(
      {
        ok: false,
        error: err instanceof Error ? err.message : "Failed to create account.",
      },
      { status: 500 }
    );
  }
}
