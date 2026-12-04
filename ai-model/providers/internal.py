from __future__ import annotations
import json
import logging
import re
import threading
import time
import urllib.error
import urllib.request
from .base import Provider, ProviderError

log = logging.getLogger("ai-model.internal")


def _sanitize_error_snippet(raw_message: object) -> str:
    if not isinstance(raw_message, str):
        return ""
    cleaned = re.sub(r"\s+", " ", raw_message).strip()
    # Strip anything that looks like an auth token or long secret
    cleaned = re.sub(r"(?i)(bearer\s+|sk-|api[_-]?key[=:\s]+)\S+", r"\1[REDACTED]", cleaned)
    return cleaned[:160]


def http_error(error, stage):
    # Preserve the upstream status, parameter name, and sanitized short reason.
    parameter = None
    detail = ""
    try:
        raw_bytes = error.read(4096)
        text = raw_bytes.decode("utf-8", errors="replace")
        body = json.loads(text)
        err_obj = body.get("error", {}) if isinstance(body, dict) else {}
        if isinstance(err_obj, dict):
            value = err_obj.get("param")
            if isinstance(value, str) and re.fullmatch(r"[A-Za-z0-9_.\[\]-]{1,80}", value):
                parameter = value
            detail = _sanitize_error_snippet(err_obj.get("message") or body.get("message") or body.get("detail"))
        elif isinstance(body, dict):
            detail = _sanitize_error_snippet(body.get("message") or body.get("detail"))
    except Exception:
        pass
    msg = f"internal provider request failed (HTTP {error.code})" + (f": {detail}" if detail else "")
    return ProviderError(
        f"HTTP_{error.code}",
        error.code in (408, 429) or error.code >= 500,
        msg,
        stage=stage,
        upstream_status=error.code,
        parameter=parameter,
    )


def _extract_choice_content(body: object) -> str:
    if not isinstance(body, dict):
        raise ValueError("non-dict model response")
    choices = body.get("choices")
    if not isinstance(choices, list) or not choices or not isinstance(choices[0], dict):
        raise ValueError("missing choices in model response")
    message = choices[0].get("message")
    if isinstance(message, dict):
        content = message.get("content")
        if isinstance(content, str) and content.strip():
            return content
        # Some internal reasoning models put output in reasoning_content when content is empty.
        reasoning = message.get("reasoning_content")
        if isinstance(reasoning, str) and reasoning.strip():
            fenced = re.findall(r"```(?:json)?\s*(\{[\s\S]*?\}|\[[\s\S]*?\])\s*```", reasoning, flags=re.I)
            if fenced:
                return fenced[-1]
            return reasoning
    text = choices[0].get("text")
    if isinstance(text, str) and text.strip():
        return text
    raise ValueError("empty model response")


class InternalProvider(Provider):
    name = "internal"

    def __init__(
        self,
        base: str,
        model: str,
        key: str,
        timeout: float,
        *,
        max_retries: int = 2,
        max_tokens: int = 0,
        sleep_fn=time.sleep,
    ):
        self.base, self.model, self.key, self.timeout = base, model, key, timeout
        self.max_retries = max(0, int(max_retries))
        self.max_tokens = max(0, int(max_tokens))
        self._sleep = sleep_fn
        self._resolved_model = None
        self._model_lock = threading.Lock()

    def invalidate_model_cache(self) -> None:
        if self.model == "auto":
            with self._model_lock:
                self._resolved_model = None

    def resolve_model(self):
        if self.model != "auto":
            return self.model
        with self._model_lock:
            if self._resolved_model:
                return self._resolved_model
            req = urllib.request.Request(
                f"{self.base}/models",
                headers={"Authorization": f"Bearer {self.key}"},
            )
            try:
                with urllib.request.urlopen(req, timeout=min(self.timeout, 15.0)) as res:
                    data = json.loads(res.read().decode("utf-8", errors="replace")).get("data", [])
                model = data[0]["id"]
                if not isinstance(model, str) or not model.strip():
                    raise ValueError("empty model")
                self._resolved_model = model
                return model
            except urllib.error.HTTPError as error:
                raise http_error(error, "model_discovery") from error
            except (TimeoutError, urllib.error.URLError) as error:
                timeout = isinstance(error, TimeoutError) or isinstance(getattr(error, "reason", None), TimeoutError)
                raise ProviderError(
                    "TIMEOUT" if timeout else "UNAVAILABLE",
                    True,
                    "model discovery unavailable",
                    stage="model_discovery",
                ) from error
            except Exception as error:
                raise ProviderError(
                    "MODEL_DISCOVERY_FAILED",
                    False,
                    "model discovery returned no valid model",
                    stage="model_discovery",
                ) from error

    def _generate_once(self, system: str, user: str) -> str:
        model = self.resolve_model()
        payload = {
            "model": model,
            "messages": [
                {"role": "system", "content": system},
                {"role": "user", "content": user},
            ],
            "temperature": 0,
        }
        if self.max_tokens > 0:
            payload["max_tokens"] = self.max_tokens
        req = urllib.request.Request(
            f"{self.base}/chat/completions",
            data=json.dumps(payload).encode("utf-8"),
            headers={
                "Content-Type": "application/json",
                "Authorization": f"Bearer {self.key}",
            },
        )
        try:
            with urllib.request.urlopen(req, timeout=self.timeout) as res:
                body = json.loads(res.read().decode("utf-8", errors="replace"))
            return _extract_choice_content(body)
        except urllib.error.HTTPError as error:
            raise http_error(error, "generation") from error
        except (TimeoutError, urllib.error.URLError) as error:
            timeout = isinstance(error, TimeoutError) or isinstance(getattr(error, "reason", None), TimeoutError)
            raise ProviderError(
                "TIMEOUT" if timeout else "UNAVAILABLE",
                True,
                "internal provider timed out" if timeout else "internal provider unavailable",
            ) from error
        except Exception as error:
            raise ProviderError(
                "INVALID_RESPONSE",
                False,
                f"internal provider returned an invalid response: {type(error).__name__}",
            ) from error

    def generate(self, system: str, user: str) -> str:
        model_refreshed = False
        for attempt in range(self.max_retries + 1):
            try:
                return self._generate_once(system, user)
            except ProviderError as error:
                # If an auto-discovered model was swapped on the internal LLM gateway, refresh cache once.
                if (
                    not model_refreshed
                    and self.model == "auto"
                    and error.stage == "generation"
                    and (error.upstream_status == 404 or (error.upstream_status == 400 and error.parameter == "model"))
                ):
                    model_refreshed = True
                    log.warning("Internal model %s rejected (%s); invalidating model cache and retrying", self._resolved_model, error.code)
                    self.invalidate_model_cache()
                    continue
                if not error.retryable or attempt >= self.max_retries:
                    raise
                delay = 1.0 if attempt == 0 else 3.0
                log.warning(
                    "Internal provider transient failure stage=%s code=%s upstreamStatus=%s attempt=%s/%s; retrying in %.1fs",
                    error.stage,
                    error.code,
                    error.upstream_status,
                    attempt + 1,
                    self.max_retries + 1,
                    delay,
                )
                self._sleep(delay)
        raise ProviderError("UNAVAILABLE", True, "internal provider unavailable")
