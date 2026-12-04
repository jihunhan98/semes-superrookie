from __future__ import annotations
import os
from dataclasses import dataclass, field

@dataclass(frozen=True)
class Settings:
    provider: str = field(default_factory=lambda: os.getenv("AI_PROVIDER", "internal").strip().lower())
    internal_base: str = field(default_factory=lambda: os.getenv("LLM_API_BASE", "").strip().rstrip("/"))
    internal_model: str = field(default_factory=lambda: os.getenv("LLM_API_MODEL", "auto").strip())
    internal_key: str = field(default_factory=lambda: os.getenv("LLM_API_KEY", "EMPTY"))
    gemini_key: str = field(default_factory=lambda: os.getenv("GEMINI_API_KEY", ""))
    gemini_model: str = field(default_factory=lambda: os.getenv("GEMINI_MODEL", "gemini-2.5-flash"))
    timeout: float = field(default_factory=lambda: float(os.getenv("LLM_API_TIMEOUT", "90")))
    batch_max_chars: int = field(default_factory=lambda: max(2000, int(os.getenv("LLM_BATCH_MAX_CHARS", "12000"))))
    analyze_budget_seconds: float = field(default_factory=lambda: max(15.0, float(os.getenv("ANALYZE_BUDGET_SECONDS", "110"))))
    provider_max_retries: int = field(default_factory=lambda: max(0, int(os.getenv("LLM_PROVIDER_RETRIES", "2"))))
    max_tokens: int = field(default_factory=lambda: max(0, int(os.getenv("LLM_MAX_TOKENS", "0"))))

    def validate(self) -> None:
        if self.provider not in {"rule", "internal", "gemini"}:
            raise RuntimeError("AI_PROVIDER must be rule, internal, or gemini")
        if self.provider == "internal" and not self.internal_base:
            raise RuntimeError("AI_PROVIDER=internal requires LLM_API_BASE")
        if self.provider == "gemini" and not self.gemini_key:
            raise RuntimeError("AI_PROVIDER=gemini requires GEMINI_API_KEY")
