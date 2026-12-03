import { NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type FieldsRequest = {
  baseUrl?: string;
  authType?: "pat" | "basic";
  token?: string;
  username?: string;
  password?: string;
  projectKey?: string;
  issueTypeId?: string;
  issueKey?: string;
};

export type JiraFieldMetaResponse = {
  id: string;
  name: string;
  required: boolean;
  custom: boolean;
  schemaType: string;
  allowedValues?: Array<{ id?: string; name?: string; value?: string }>;
};

function buildAuthHeader(body: FieldsRequest): string | null {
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
    return null;
  }
}

function normalizeFieldEntry(id: string, raw: Record<string, unknown>): JiraFieldMetaResponse {
  const schema = (raw.schema && typeof raw.schema === "object" ? raw.schema : {}) as Record<string, unknown>;
  const fieldId = String(raw.fieldId || raw.key || id || "").trim();
  const name = String(raw.name || fieldId).trim();
  const allowedRaw = Array.isArray(raw.allowedValues) ? raw.allowedValues : undefined;
  const allowedValues = allowedRaw
    ? allowedRaw
        .filter((v): v is Record<string, unknown> => Boolean(v && typeof v === "object"))
        .slice(0, 60)
        .map((v) => ({
          id: v.id != null ? String(v.id) : undefined,
          name: typeof v.name === "string" ? v.name : undefined,
          value: typeof v.value === "string" ? v.value : undefined,
        }))
    : undefined;

  return {
    id: fieldId,
    name,
    required: Boolean(raw.required),
    custom: fieldId.startsWith("customfield_") || Boolean(schema.custom),
    schemaType: String(schema.type || "string"),
    allowedValues,
  };
}

export async function POST(req: Request) {
  let body: FieldsRequest;
  try {
    body = (await req.json()) as FieldsRequest;
  } catch {
    return NextResponse.json({ ok: false, error: "요청 형식이 올바르지 않습니다." }, { status: 400 });
  }

  const baseUrl = normalizeBaseUrl(body.baseUrl);
  const authHeader = buildAuthHeader(body);
  const projectKey = String(body.projectKey || "").trim();
  const issueTypeId = String(body.issueTypeId || "").trim();
  const issueKey = String(body.issueKey || "").trim();

  if (!baseUrl || !authHeader || !projectKey || !issueTypeId) {
    return NextResponse.json(
      { ok: false, error: "Jira 연결 정보, 프로젝트 키, 이슈 유형 ID가 필요합니다." },
      { status: 400 }
    );
  }

  const headers = {
    Authorization: authHeader,
    Accept: "application/json",
  };

  const fieldMap = new Map<string, JiraFieldMetaResponse>();

  try {
    // 1. Jira Server/DC 8.4+ & 9.x paginated createmeta endpoint
    let loadedCreateMeta = false;
    try {
      const resV9 = await fetch(
        `${baseUrl}/rest/api/2/issue/createmeta/${encodeURIComponent(projectKey)}/issuetypes/${encodeURIComponent(issueTypeId)}?maxResults=200`,
        { method: "GET", headers, redirect: "manual", signal: AbortSignal.timeout(12000) }
      );
      if (resV9.ok) {
        const data = (await safeJson(resV9)) as { values?: Array<Record<string, unknown>> } | null;
        if (Array.isArray(data?.values) && data.values.length > 0) {
          for (const raw of data.values) {
            const meta = normalizeFieldEntry(String(raw.fieldId || raw.key || ""), raw);
            if (meta.id) fieldMap.set(meta.id, meta);
          }
          loadedCreateMeta = true;
        }
      }
    } catch {
      // Fallback below
    }

    // 2. Classic Jira 7.x / 8.x createmeta endpoint
    if (!loadedCreateMeta) {
      try {
        const resClassic = await fetch(
          `${baseUrl}/rest/api/2/issue/createmeta?projectKeys=${encodeURIComponent(projectKey)}&issuetypeIds=${encodeURIComponent(issueTypeId)}&expand=projects.issuetypes.fields`,
          { method: "GET", headers, redirect: "manual", signal: AbortSignal.timeout(12000) }
        );
        if (resClassic.ok) {
          const data = (await safeJson(resClassic)) as {
            projects?: Array<{ issuetypes?: Array<{ fields?: Record<string, Record<string, unknown>> }> }>;
          } | null;
          const fieldsObj = data?.projects?.[0]?.issuetypes?.[0]?.fields;
          if (fieldsObj && typeof fieldsObj === "object") {
            for (const [id, raw] of Object.entries(fieldsObj)) {
              const meta = normalizeFieldEntry(id, raw);
              if (meta.id) fieldMap.set(meta.id, meta);
            }
            loadedCreateMeta = true;
          }
        }
      } catch {
        // Continue to editmeta / global field fallback
      }
    }

    // 3. If editing an existing issue, merge editmeta (captures edit-screen-only custom fields)
    if (issueKey) {
      try {
        const editRes = await fetch(
          `${baseUrl}/rest/api/2/issue/${encodeURIComponent(issueKey)}/editmeta`,
          { method: "GET", headers, redirect: "manual", signal: AbortSignal.timeout(12000) }
        );
        if (editRes.ok) {
          const data = (await safeJson(editRes)) as { fields?: Record<string, Record<string, unknown>> } | null;
          if (data?.fields && typeof data.fields === "object") {
            for (const [id, raw] of Object.entries(data.fields)) {
              const meta = normalizeFieldEntry(id, raw);
              if (meta.id && !fieldMap.has(meta.id)) {
                fieldMap.set(meta.id, meta);
              }
            }
          }
        }
      } catch {
        // Ignore editmeta failures
      }
    }

    // 4. If createmeta returned nothing (older/restricted permissions), fallback to global /rest/api/2/field
    if (fieldMap.size === 0) {
      try {
        const allRes = await fetch(`${baseUrl}/rest/api/2/field`, {
          method: "GET",
          headers,
          redirect: "manual",
          signal: AbortSignal.timeout(12000),
        });
        if (allRes.ok) {
          const allFields = (await safeJson(allRes)) as Array<Record<string, unknown>> | null;
          if (Array.isArray(allFields)) {
            for (const raw of allFields) {
              const id = String(raw.id || "");
              if (!id) continue;
              const meta = normalizeFieldEntry(id, raw);
              fieldMap.set(meta.id, meta);
            }
          }
        }
      } catch {
        // Ignore
      }
    }

    return NextResponse.json({
      ok: true,
      source: loadedCreateMeta ? "createmeta" : "fallback",
      fields: Array.from(fieldMap.values()),
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return NextResponse.json(
      { ok: false, error: `Jira 필드 목록 조회 실패: ${message}`, fields: [] },
      { status: 502 }
    );
  }
}
