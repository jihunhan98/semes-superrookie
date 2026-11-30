import { NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type AuthInput = {
  baseUrl?: string;
  authType?: "pat" | "basic";
  token?: string;
  username?: string;
  password?: string;
  projectKey?: string;
};

function buildAuthHeader(body: AuthInput): string | null {
  if (body.authType === "basic") {
    const user = String(body.username || "").trim();
    const pass = String(body.password || "");
    if (!user || !pass) return null;
    return `Basic ${Buffer.from(`${user}:${pass}`, "utf8").toString("base64")}`;
  }
  const token = String(body.token || "").trim();
  if (!token) return null;
  return `Bearer ${token}`;
}

function normalizeBaseUrl(raw?: string): string | null {
  const s = String(raw || "").trim().replace(/\/+$/, "");
  if (!/^https?:\/\/[^/\s]+/i.test(s)) return null;
  return s;
}

async function safeJson(res: Response): Promise<unknown> {
  const text = await res.text();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return { raw: text.slice(0, 400) };
  }
}

export async function POST(req: Request) {
  let body: AuthInput;
  try {
    body = (await req.json()) as AuthInput;
  } catch {
    return NextResponse.json({ ok: false, error: "요청 형식이 올바르지 않습니다." }, { status: 400 });
  }

  const baseUrl = normalizeBaseUrl(body.baseUrl);
  if (!baseUrl) {
    return NextResponse.json(
      { ok: false, error: "올바른 사내 Jira 주소(http:// 또는 https://)를 입력해 주세요." },
      { status: 400 }
    );
  }

  const authHeader = buildAuthHeader(body);
  if (!authHeader) {
    return NextResponse.json(
      {
        ok: false,
        error:
          body.authType === "basic"
            ? "Jira 아이디와 비밀번호를 모두 입력해 주세요."
            : "Jira Personal Access Token(PAT)을 입력해 주세요."
      },
      { status: 400 }
    );
  }

  const headers = {
    Authorization: authHeader,
    Accept: "application/json"
  };

  try {
    // 1. Verify credentials with /rest/api/2/myself
    const meRes = await fetch(`${baseUrl}/rest/api/2/myself`, {
      method: "GET",
      headers,
      redirect: "manual",
      signal: AbortSignal.timeout(12000)
    });

    if (meRes.status >= 300 && meRes.status < 400) {
      return NextResponse.json(
        {
          ok: false,
          error: `Jira가 리다이렉트(HTTP ${meRes.status})를 반환했습니다. 사내 Jira 주소(https 여부 또는 /jira 경로 포함 여부)를 확인해 주세요.`
        },
        { status: 400 }
      );
    }

    if (meRes.status === 401 || meRes.status === 403) {
      return NextResponse.json(
        {
          ok: false,
          error: `Jira 인증에 실패했습니다 (HTTP ${meRes.status}). PAT 토큰이 유효한지 또는 Basic 인증이 필요한지 확인해 주세요.`
        },
        { status: 401 }
      );
    }

    if (!meRes.ok) {
      const detail = await safeJson(meRes);
      return NextResponse.json(
        {
          ok: false,
          error: `Jira 서버 응답 오류 (HTTP ${meRes.status})`,
          detail
        },
        { status: 502 }
      );
    }

    const me = (await safeJson(meRes)) as { displayName?: string; name?: string; emailAddress?: string } | null;

    // 2. Fetch accessible projects
    const projRes = await fetch(`${baseUrl}/rest/api/2/project`, {
      method: "GET",
      headers,
      redirect: "manual",
      signal: AbortSignal.timeout(12000)
    });

    const rawProjects = projRes.ok ? ((await safeJson(projRes)) as Array<{ id: string; key: string; name: string }>) : [];
    const projects = Array.isArray(rawProjects)
      ? rawProjects.map((p) => ({ id: String(p.id), key: String(p.key), name: String(p.name) }))
      : [];

    // 3. Fetch issue types for requested (or first) project
    const targetProjectKey = String(body.projectKey || projects[0]?.key || "").trim();
    let issueTypes: Array<{ id: string; name: string; subtask: boolean }> = [];

    if (targetProjectKey) {
      const detailRes = await fetch(
        `${baseUrl}/rest/api/2/project/${encodeURIComponent(targetProjectKey)}`,
        {
          method: "GET",
          headers,
          redirect: "manual",
          signal: AbortSignal.timeout(12000)
        }
      );
      if (detailRes.ok) {
        const detail = (await safeJson(detailRes)) as {
          issueTypes?: Array<{ id: string; name: string; subtask?: boolean }>;
        } | null;
        if (Array.isArray(detail?.issueTypes)) {
          issueTypes = detail.issueTypes.map((t) => ({
            id: String(t.id),
            name: String(t.name),
            subtask: Boolean(t.subtask)
          }));
        }
      }
    }

    return NextResponse.json({
      ok: true,
      user: {
        displayName: me?.displayName || me?.name || "Jira 사용자",
        name: me?.name || "",
        email: me?.emailAddress || ""
      },
      projects,
      selectedProjectKey: targetProjectKey,
      issueTypes
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const causeCode =
      err instanceof Error && typeof (err as { cause?: { code?: string } }).cause?.code === "string"
        ? (err as { cause?: { code?: string } }).cause?.code
        : "";
    return NextResponse.json(
      {
        ok: false,
        error: `Jira 서버에 연결하지 못했습니다: ${message}${causeCode ? ` (${causeCode})` : ""}`
      },
      { status: 502 }
    );
  }
}
