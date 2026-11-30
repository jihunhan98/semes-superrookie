import { NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type IssueRequest = {
  baseUrl?: string;
  authType?: "pat" | "basic";
  token?: string;
  username?: string;
  password?: string;
  projectKey?: string;
  issueTypeId?: string;
  summary?: string;
  description?: string;
  issueKey?: string;
  parentKey?: string;
};

function buildAuthHeader(body: IssueRequest): string | null {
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

async function safeJson(res: Response): Promise<Record<string, unknown> | null> {
  const text = await res.text();
  if (!text) return null;
  try {
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    return { raw: text.slice(0, 500) };
  }
}

function formatJiraError(status: number, body: Record<string, unknown> | null): string {
  const msgs: string[] = [];
  if (Array.isArray(body?.errorMessages)) {
    for (const m of body.errorMessages) {
      if (typeof m === "string" && m.trim()) msgs.push(m.trim());
    }
  }
  if (body?.errors && typeof body.errors === "object") {
    for (const [field, msg] of Object.entries(body.errors as Record<string, unknown>)) {
      msgs.push(`${field}: ${String(msg)}`);
    }
  }
  if (msgs.length) return `Jira 거부 (HTTP ${status}) — ${msgs.join(" / ")}`;
  return `Jira 요청 실패 (HTTP ${status})`;
}

export async function POST(req: Request) {
  let body: IssueRequest;
  try {
    body = (await req.json()) as IssueRequest;
  } catch {
    return NextResponse.json({ ok: false, error: "요청 형식이 올바르지 않습니다." }, { status: 400 });
  }

  const baseUrl = normalizeBaseUrl(body.baseUrl);
  if (!baseUrl) {
    return NextResponse.json({ ok: false, error: "올바른 사내 Jira 주소를 입력해 주세요." }, { status: 400 });
  }

  const authHeader = buildAuthHeader(body);
  if (!authHeader) {
    return NextResponse.json({ ok: false, error: "Jira 인증 정보(PAT 또는 아이디/비밀번호)를 입력해 주세요." }, { status: 400 });
  }

  const summary = String(body.summary || "").trim();
  const description = String(body.description || "");
  if (!summary) {
    return NextResponse.json({ ok: false, error: "이슈 제목(Summary)을 입력해 주세요." }, { status: 400 });
  }

  const headers = {
    Authorization: authHeader,
    "Content-Type": "application/json",
    Accept: "application/json"
  };

  try {
    // Mode 1: Update existing issue (overwrite summary & description without duplicating!)
    const existingKey = String(body.issueKey || "").trim();
    if (existingKey) {
      const putRes = await fetch(`${baseUrl}/rest/api/2/issue/${encodeURIComponent(existingKey)}`, {
        method: "PUT",
        headers,
        redirect: "manual",
        body: JSON.stringify({ fields: { summary, description } }),
        signal: AbortSignal.timeout(20000)
      });

      if (!putRes.ok && putRes.status !== 204) {
        const errBody = await safeJson(putRes);
        return NextResponse.json(
          { ok: false, error: formatJiraError(putRes.status, errBody), detail: errBody },
          { status: putRes.status >= 400 && putRes.status < 500 ? putRes.status : 502 }
        );
      }

      return NextResponse.json({
        ok: true,
        action: "updated",
        key: existingKey,
        browseUrl: `${baseUrl}/browse/${existingKey}`
      });
    }

    // Mode 2: Create new issue (or Sub-task when parentKey is supplied)
    const projectKey = String(body.projectKey || "").trim();
    const issueTypeId = String(body.issueTypeId || "").trim();
    if (!projectKey || !issueTypeId) {
      return NextResponse.json(
        { ok: false, error: "먼저 [연결 테스트]를 눌러 프로젝트와 이슈 유형을 선택해 주세요." },
        { status: 400 }
      );
    }

    const fields: Record<string, unknown> = {
      project: { key: projectKey },
      issuetype: { id: issueTypeId },
      summary,
      description
    };

    const parentKey = String(body.parentKey || "").trim();
    if (parentKey) {
      fields.parent = { key: parentKey };
    }

    const postRes = await fetch(`${baseUrl}/rest/api/2/issue`, {
      method: "POST",
      headers,
      redirect: "manual",
      body: JSON.stringify({ fields }),
      signal: AbortSignal.timeout(25000)
    });

    const data = await safeJson(postRes);
    if (postRes.status !== 201) {
      return NextResponse.json(
        { ok: false, error: formatJiraError(postRes.status, data), detail: data },
        { status: postRes.status >= 400 && postRes.status < 500 ? postRes.status : 502 }
      );
    }

    const key = String(data?.key || "");
    return NextResponse.json({
      ok: true,
      action: parentKey ? "subtask_created" : "created",
      key,
      id: String(data?.id || ""),
      browseUrl: `${baseUrl}/browse/${key}`
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return NextResponse.json(
      { ok: false, error: `Jira API 호출 중 오류가 발생했습니다: ${message}` },
      { status: 502 }
    );
  }
}
