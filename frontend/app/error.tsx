"use client";

import { useEffect } from "react";
import Link from "next/link";

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error("ReqOps UI runtime error:", error);
  }, [error]);

  return (
    <div
      style={{
        minHeight: "100vh",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        background: "#f5f7fb",
        padding: 24,
        fontFamily: "inherit",
      }}
    >
      <div
        style={{
          maxWidth: 520,
          width: "100%",
          background: "#ffffff",
          border: "1px solid #e2e8f0",
          borderRadius: 16,
          padding: "28px 30px",
          boxShadow: "0 8px 24px rgba(15, 23, 42, 0.06)",
        }}
      >
        <div
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: 6,
            padding: "4px 10px",
            borderRadius: 999,
            background: "#fef2f2",
            border: "1px solid #fecaca",
            color: "#b91c1c",
            fontSize: 12,
            fontWeight: 700,
            marginBottom: 12,
          }}
        >
          화면 오류 감지
        </div>
        <h1 style={{ margin: "0 0 8px", fontSize: 20, fontWeight: 800, color: "#0f172a" }}>
          화면을 표시하는 중 일시적인 오류가 발생했습니다.
        </h1>
        <p style={{ margin: "0 0 18px", fontSize: 13.5, lineHeight: 1.65, color: "#475569" }}>
          입력하던 내용은 임시저장되어 있을 수 있습니다. 아래 버튼으로 화면을 복구하거나 프로젝트 목록으로 이동해주세요.
        </p>
        {error?.message && (
          <pre
            style={{
              margin: "0 0 18px",
              padding: "10px 12px",
              borderRadius: 8,
              background: "#f8fafc",
              border: "1px solid #e2e8f0",
              fontSize: 12,
              color: "#64748b",
              whiteSpace: "pre-wrap",
              wordBreak: "break-word",
            }}
          >
            {error.message}
          </pre>
        )}
        <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
          <button
            type="button"
            onClick={() => reset()}
            style={{
              padding: "9px 16px",
              borderRadius: 9,
              border: "1px solid #0052cc",
              background: "#0052cc",
              color: "#ffffff",
              fontWeight: 700,
              fontSize: 13,
              cursor: "pointer",
            }}
          >
            화면 다시 불러오기
          </button>
          <Link
            href="/dashboard"
            style={{
              padding: "9px 16px",
              borderRadius: 9,
              border: "1px solid #cbd5e1",
              background: "#ffffff",
              color: "#0f172a",
              fontWeight: 700,
              fontSize: 13,
              textDecoration: "none",
            }}
          >
            프로젝트 목록으로 이동
          </Link>
        </div>
      </div>
    </div>
  );
}
