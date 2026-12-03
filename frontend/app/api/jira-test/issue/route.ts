import { NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type AttachmentPayload = {
  filename: string;
  base64: string;
  mimeType?: string;
};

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
  extraFields?: Record<string, unknown>;
  attachments?: AttachmentPayload[];
  postAttachmentFields?: Record<string, unknown>;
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

async function uploadAttachments(
  baseUrl: string,
  authHeader: string,
  issueKey: string,
  attachments: AttachmentPayload[],
  warnings: string[]
): Promise<string[]> {
  const uploaded: string[] = [];
  for (const att of attachments) {
    if (!att?.filename || !att?.base64) continue;
    try {
      const bytes = Buffer.from(att.base64, "base64");
      const form = new FormData();
      const blob = new Blob([bytes], { type: att.mimeType || "image/png" });
      form.append("file", blob, att.filename);

      const res = await fetch(
        `${baseUrl}/rest/api/2/issue/${encodeURIComponent(issueKey)}/attachments`,
        {
          method: "POST",
          headers: {
            Authorization: authHeader,
            "X-Atlassian-Token": "no-check",
            Accept: "application/json",
          },
          body: form,
          redirect: "manual",
          signal: AbortSignal.timeout(25000),
        }
      );

      if (res.ok) {
        uploaded.push(att.filename);
      } else {
        const errBody = await safeJson(res);
        warnings.push(`첨부 업로드 실패(${att.filename}): ${formatJiraError(res.status, errBody)}`);
      }
    } catch (err) {
      warnings.push(
        `첨부 업로드 오류(${att.filename}): ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }
  return uploaded;
}

async function applyPostAttachmentFields(
  baseUrl: string,
  headers: Record<string, string>,
  issueKey: string,
  baseDescription: string,
  postAttachmentFields: Record<string, unknown>,
  warnings: string[]
) {
  const entries = Object.entries(postAttachmentFields).filter(([, v]) => v !== undefined && v !== null && v !== "");
  if (!entries.length) return;

  const fieldsPayload: Record<string, unknown> = Object.fromEntries(entries);
  const putRes = await fetch(`${baseUrl}/rest/api/2/issue/${encodeURIComponent(issueKey)}`, {
    method: "PUT",
    headers,
    redirect: "manual",
    body: JSON.stringify({ fields: fieldsPayload }),
    signal: AbortSignal.timeout(20000),
  });

  if (putRes.ok || putRes.status === 204) return;

  // If one or more custom fields rejected the PUT, retry valid ones and append rejected embeds to description.
  const errBody = await safeJson(putRes);
  const badKeys = new Set(
    errBody?.errors && typeof errBody.errors === "object"
      ? Object.keys(errBody.errors as Record<string, unknown>)
      : Object.keys(fieldsPayload)
  );
  const kept: Record<string, unknown> = {};
  const fallbackEmbeds: string[] = [];

  for (const [k, v] of entries) {
    if (badKeys.has(k)) {
      if (typeof v === "string" && v.trim()) fallbackEmbeds.push(v.trim());
      warnings.push(`필드 '${k}'에 직접 입력할 수 없어 설명(description) 영역에 이미지를 첨부했습니다.`);
    } else {
      kept[k] = v;
    }
  }

  if (fallbackEmbeds.length) {
    kept.description = [baseDescription, "", "----", ...fallbackEmbeds].filter(Boolean).join("\n");
  }

  if (Object.keys(kept).length) {
    const retryRes = await fetch(`${baseUrl}/rest/api/2/issue/${encodeURIComponent(issueKey)}`, {
      method: "PUT",
      headers,
      redirect: "manual",
      body: JSON.stringify({ fields: kept }),
      signal: AbortSignal.timeout(20000),
    });
    if (!retryRes.ok && retryRes.status !== 204) {
      const retryErr = await safeJson(retryRes);
      warnings.push(`다이어그램 이미지 삽입 반영 실패: ${formatJiraError(retryRes.status, retryErr)}`);
    }
  }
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

  const extraFields =
    body.extraFields && typeof body.extraFields === "object" ? { ...body.extraFields } : {};
  const attachments = Array.isArray(body.attachments) ? body.attachments : [];
  const postAttachmentFields =
    body.postAttachmentFields && typeof body.postAttachmentFields === "object"
      ? { ...body.postAttachmentFields }
      : {};
  const warnings: string[] = [];

  const headers = {
    Authorization: authHeader,
    "Content-Type": "application/json",
    Accept: "application/json",
  };

  try {
    // Mode 1: Update existing issue (overwrite summary, description, and mapped custom fields)
    const existingKey = String(body.issueKey || "").trim();
    if (existingKey) {
      const updateFields: Record<string, unknown> = { ...extraFields, summary, description };
      let putRes = await fetch(`${baseUrl}/rest/api/2/issue/${encodeURIComponent(existingKey)}`, {
        method: "PUT",
        headers,
        redirect: "manual",
        body: JSON.stringify({ fields: updateFields }),
        signal: AbortSignal.timeout(20000),
      });

      if (!putRes.ok && putRes.status !== 204 && Object.keys(extraFields).length > 0) {
        const errBody = await safeJson(putRes);
        const badKeys =
          errBody?.errors && typeof errBody.errors === "object"
            ? Object.keys(errBody.errors as Record<string, unknown>)
            : [];
        const removable = badKeys.filter((k) => k in extraFields);
        if (removable.length > 0) {
          const fallbackChunks: string[] = [];
          for (const k of removable) {
            const val = updateFields[k];
            if (typeof val === "string" && val.trim()) fallbackChunks.push(val.trim());
            delete updateFields[k];
            warnings.push(`필드 '${k}' 수정이 거부되어 제외했습니다.`);
          }
          if (fallbackChunks.length) {
            updateFields.description = [description, "", "----", ...fallbackChunks].filter(Boolean).join("\n");
          }
          putRes = await fetch(`${baseUrl}/rest/api/2/issue/${encodeURIComponent(existingKey)}`, {
            method: "PUT",
            headers,
            redirect: "manual",
            body: JSON.stringify({ fields: updateFields }),
            signal: AbortSignal.timeout(20000),
          });
        } else {
          return NextResponse.json(
            { ok: false, error: formatJiraError(putRes.status, errBody), detail: errBody },
            { status: putRes.status >= 400 && putRes.status < 500 ? putRes.status : 502 }
          );
        }
      }

      if (!putRes.ok && putRes.status !== 204) {
        const errBody = await safeJson(putRes);
        return NextResponse.json(
          { ok: false, error: formatJiraError(putRes.status, errBody), detail: errBody },
          { status: putRes.status >= 400 && putRes.status < 500 ? putRes.status : 502 }
        );
      }

      const uploadedAttachments = await uploadAttachments(baseUrl, authHeader, existingKey, attachments, warnings);
      if (Object.keys(postAttachmentFields).length > 0) {
        await applyPostAttachmentFields(
          baseUrl,
          headers,
          existingKey,
          String(updateFields.description || description),
          postAttachmentFields,
          warnings
        );
      }

      return NextResponse.json({
        ok: true,
        action: "updated",
        key: existingKey,
        browseUrl: `${baseUrl}/browse/${existingKey}`,
        uploadedAttachments,
        warnings,
      });
    }

    // Mode 2: Create new issue (or Sub-task when parentKey is supplied)
    const projectKey = String(body.projectKey || "").trim();
    const issueTypeId = String(body.issueTypeId || "").trim();
    if (!projectKey || !issueTypeId) {
      return NextResponse.json(
        { ok: false, error: "먼저 [프로젝트 설정]에서 Jira 프로젝트와 이슈 유형을 연결해 주세요." },
        { status: 400 }
      );
    }

    const fields: Record<string, unknown> = {
      ...extraFields,
      project: { key: projectKey },
      issuetype: { id: issueTypeId },
      summary,
      description,
    };

    const parentKey = String(body.parentKey || "").trim();
    if (parentKey) {
      fields.parent = { key: parentKey };
    }

    let postRes = await fetch(`${baseUrl}/rest/api/2/issue`, {
      method: "POST",
      headers,
      redirect: "manual",
      body: JSON.stringify({ fields }),
      signal: AbortSignal.timeout(25000),
    });

    let data = await safeJson(postRes);

    // If Jira rejected any optional custom field on Create screen, drop only the rejected extra field(s)
    // and retry so the issue is still created cleanly.
    if (postRes.status !== 201 && Object.keys(extraFields).length > 0) {
      const badKeys =
        data?.errors && typeof data.errors === "object"
          ? Object.keys(data.errors as Record<string, unknown>)
          : [];
      const removable = badKeys.filter((k) => k in extraFields);
      if (removable.length > 0) {
        const fallbackChunks: string[] = [];
        for (const k of removable) {
          const val = fields[k];
          if (typeof val === "string" && val.trim()) fallbackChunks.push(val.trim());
          delete fields[k];
          warnings.push(`Jira 생성 화면에서 필드 '${k}' 입력이 거부되어 설명(description)으로 대체했습니다.`);
        }
        if (fallbackChunks.length) {
          fields.description = [description, "", "----", ...fallbackChunks].filter(Boolean).join("\n");
        }
        postRes = await fetch(`${baseUrl}/rest/api/2/issue`, {
          method: "POST",
          headers,
          redirect: "manual",
          body: JSON.stringify({ fields }),
          signal: AbortSignal.timeout(25000),
        });
        data = await safeJson(postRes);
      }
    }

    if (postRes.status !== 201) {
      return NextResponse.json(
        { ok: false, error: formatJiraError(postRes.status, data), detail: data },
        { status: postRes.status >= 400 && postRes.status < 500 ? postRes.status : 502 }
      );
    }

    const key = String(data?.key || "");
    const uploadedAttachments = await uploadAttachments(baseUrl, authHeader, key, attachments, warnings);

    if (Object.keys(postAttachmentFields).length > 0) {
      await applyPostAttachmentFields(
        baseUrl,
        headers,
        key,
        String(fields.description || description),
        postAttachmentFields,
        warnings
      );
    }

    return NextResponse.json({
      ok: true,
      action: parentKey ? "subtask_created" : "created",
      key,
      id: String(data?.id || ""),
      browseUrl: `${baseUrl}/browse/${key}`,
      uploadedAttachments,
      warnings,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return NextResponse.json(
      { ok: false, error: `Jira API 호출 중 오류가 발생했습니다: ${message}` },
      { status: 502 }
    );
  }
}
