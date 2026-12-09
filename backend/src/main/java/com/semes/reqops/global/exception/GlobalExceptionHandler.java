package com.semes.reqops.global.exception;

import jakarta.persistence.OptimisticLockException;
import lombok.extern.slf4j.Slf4j;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.http.converter.HttpMessageNotReadableException;
import org.springframework.orm.ObjectOptimisticLockingFailureException;
import org.springframework.web.HttpRequestMethodNotSupportedException;
import org.springframework.web.bind.MethodArgumentNotValidException;
import org.springframework.web.bind.MissingServletRequestParameterException;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.RestControllerAdvice;
import org.springframework.web.method.annotation.MethodArgumentTypeMismatchException;
import org.springframework.web.multipart.MaxUploadSizeExceededException;
import org.springframework.web.servlet.resource.NoResourceFoundException;

import java.util.Map;
import java.util.NoSuchElementException;
import java.util.UUID;
import java.util.stream.Collectors;

@Slf4j
@RestControllerAdvice
public class GlobalExceptionHandler {

    @ExceptionHandler(ApiErrors.DuplicateEmpNo.class)
    public ResponseEntity<Map<String, String>> handleDuplicate(ApiErrors.DuplicateEmpNo e) {
        return ResponseEntity.status(HttpStatus.CONFLICT).body(Map.of("message", e.getMessage()));
    }

    @ExceptionHandler(ApiErrors.InvalidLogin.class)
    public ResponseEntity<Map<String, String>> handleInvalidLogin(ApiErrors.InvalidLogin e) {
        return ResponseEntity.status(HttpStatus.UNAUTHORIZED).body(Map.of("message", e.getMessage()));
    }

    @ExceptionHandler(ApiErrors.ProjectNotFound.class)
    public ResponseEntity<Map<String, String>> handleProjectNotFound(ApiErrors.ProjectNotFound e) {
        return ResponseEntity.status(HttpStatus.NOT_FOUND).body(Map.of("message", e.getMessage()));
    }

    @ExceptionHandler({ApiErrors.NotProjectOwner.class, ApiErrors.NotProjectMember.class, ApiErrors.Forbidden.class})
    public ResponseEntity<Map<String, String>> handleForbidden(RuntimeException e) {
        return ResponseEntity.status(HttpStatus.FORBIDDEN).body(Map.of("message", e.getMessage()));
    }

    @ExceptionHandler(ApiErrors.InvalidProjectToken.class)
    public ResponseEntity<Map<String, String>> handleInvalidToken(ApiErrors.InvalidProjectToken e) {
        return ResponseEntity.status(HttpStatus.BAD_REQUEST).body(Map.of("message", e.getMessage()));
    }

    @ExceptionHandler(ApiErrors.RequirementNotFound.class)
    public ResponseEntity<Map<String, String>> handleRequirementNotFound(ApiErrors.RequirementNotFound e) {
        return ResponseEntity.status(HttpStatus.NOT_FOUND).body(Map.of("message", e.getMessage()));
    }

    @ExceptionHandler(ApiErrors.DuplicateReqKey.class)
    public ResponseEntity<Map<String, String>> handleDuplicateReqKey(ApiErrors.DuplicateReqKey e) {
        return ResponseEntity.status(HttpStatus.CONFLICT).body(Map.of("message", e.getMessage()));
    }

    @ExceptionHandler(ApiErrors.ConsensusRequired.class)
    public ResponseEntity<Map<String, String>> handleConsensusRequired(ApiErrors.ConsensusRequired e) {
        return ResponseEntity.status(HttpStatus.CONFLICT).body(Map.of("message", e.getMessage()));
    }

    @ExceptionHandler(ApiErrors.VersionNotFound.class)
    public ResponseEntity<Map<String, String>> handleVersionNotFound(ApiErrors.VersionNotFound e) {
        return ResponseEntity.status(HttpStatus.NOT_FOUND).body(Map.of("message", e.getMessage()));
    }

    @ExceptionHandler(ApiErrors.InvalidAgreedDate.class)
    public ResponseEntity<Map<String, String>> handleInvalidAgreedDate(ApiErrors.InvalidAgreedDate e) {
        return ResponseEntity.status(HttpStatus.BAD_REQUEST).body(Map.of("message", e.getMessage()));
    }

    @ExceptionHandler(ApiErrors.RequirementNotConfirmed.class)
    public ResponseEntity<Map<String, String>> handleRequirementNotConfirmed(ApiErrors.RequirementNotConfirmed e) {
        return ResponseEntity.status(HttpStatus.CONFLICT).body(Map.of("message", e.getMessage()));
    }

    @ExceptionHandler(ApiErrors.DevIssueNotFound.class)
    public ResponseEntity<Map<String, String>> handleDevIssueNotFound(ApiErrors.DevIssueNotFound e) {
        return ResponseEntity.status(HttpStatus.NOT_FOUND).body(Map.of("message", e.getMessage()));
    }

    @ExceptionHandler(ApiErrors.ArtifactTypeNotFound.class)
    public ResponseEntity<Map<String, String>> handleArtifactTypeNotFound(ApiErrors.ArtifactTypeNotFound e) {
        return ResponseEntity.status(HttpStatus.NOT_FOUND).body(Map.of("message", e.getMessage()));
    }

    @ExceptionHandler(ApiErrors.DevelopmentIssueNotFound.class)
    public ResponseEntity<Map<String, String>> handleDevelopmentIssueNotFound(ApiErrors.DevelopmentIssueNotFound e) {
        return ResponseEntity.status(HttpStatus.NOT_FOUND).body(Map.of("message", e.getMessage()));
    }

    @ExceptionHandler({ApiErrors.IssueNotFixed.class, ApiErrors.Conflict.class})
    public ResponseEntity<Map<String, String>> handleConflict(RuntimeException e) {
        return ResponseEntity.status(HttpStatus.CONFLICT).body(Map.of("message", e.getMessage()));
    }

    @ExceptionHandler({ApiErrors.InvalidScenarioType.class, ApiErrors.BadRequest.class, IllegalArgumentException.class})
    public ResponseEntity<Map<String, String>> handleBadRequest(RuntimeException e) {
        return ResponseEntity.status(HttpStatus.BAD_REQUEST).body(Map.of("message", e.getMessage()));
    }

    @ExceptionHandler(ApiErrors.PayloadTooLarge.class)
    public ResponseEntity<Map<String, String>> handleTooLarge(ApiErrors.PayloadTooLarge e) {
        return ResponseEntity.status(HttpStatus.PAYLOAD_TOO_LARGE).body(Map.of("message", e.getMessage()));
    }

    @ExceptionHandler(ApiErrors.UnsupportedMedia.class)
    public ResponseEntity<Map<String, String>> handleUnsupported(ApiErrors.UnsupportedMedia e) {
        return ResponseEntity.status(HttpStatus.UNSUPPORTED_MEDIA_TYPE).body(Map.of("message", e.getMessage()));
    }

    @ExceptionHandler(MethodArgumentNotValidException.class)
    public ResponseEntity<Map<String, String>> handleValidation(MethodArgumentNotValidException e) {
        String fields = e.getBindingResult().getFieldErrors().stream()
                .map(err -> err.getField() + ": " + (err.getDefaultMessage() == null ? "입력값 확인 필요" : err.getDefaultMessage()))
                .distinct()
                .collect(Collectors.joining(", "));
        String msg = fields.isBlank() ? "입력 항목 형식을 다시 확인해주세요." : "입력 항목을 확인해주세요 (" + fields + ")";
        return ResponseEntity.status(HttpStatus.BAD_REQUEST).body(Map.of("message", msg));
    }

    @ExceptionHandler(MissingServletRequestParameterException.class)
    public ResponseEntity<Map<String, String>> handleMissingParam(MissingServletRequestParameterException e) {
        return ResponseEntity.status(HttpStatus.BAD_REQUEST)
                .body(Map.of("message", "필수 쿼리 파라미터 '" + e.getParameterName() + "'(" + e.getParameterType() + ")이 누락되었습니다."));
    }

    @ExceptionHandler(MethodArgumentTypeMismatchException.class)
    public ResponseEntity<Map<String, String>> handleTypeMismatch(MethodArgumentTypeMismatchException e) {
        String expected = e.getRequiredType() == null ? "올바른 타입" : e.getRequiredType().getSimpleName();
        return ResponseEntity.status(HttpStatus.BAD_REQUEST)
                .body(Map.of("message", "파라미터 '" + e.getName() + "'의 값('" + e.getValue()
                        + "')이 " + expected + " 형식이 아닙니다. 숫자 ID가 필요한 경로에 문자열 키(예: REQ-01)를 넣지 않았는지 확인해주세요."));
    }

    @ExceptionHandler(HttpRequestMethodNotSupportedException.class)
    public ResponseEntity<Map<String, String>> handleMethodNotSupported(HttpRequestMethodNotSupportedException e) {
        String supported = e.getSupportedHttpMethods() == null ? "" : " 허용 메서드: " + e.getSupportedHttpMethods();
        return ResponseEntity.status(HttpStatus.METHOD_NOT_ALLOWED)
                .body(Map.of("message", "지원하지 않는 HTTP 메서드(" + e.getMethod() + ")입니다." + supported));
    }

    @ExceptionHandler(NoResourceFoundException.class)
    public ResponseEntity<Map<String, String>> handleNoResource(NoResourceFoundException e) {
        return ResponseEntity.status(HttpStatus.NOT_FOUND)
                .body(Map.of("message", "요청하신 API 경로('/" + e.getResourcePath() + "')를 찾을 수 없습니다. REST API 명세서의 URI를 확인해주세요."));
    }

    @ExceptionHandler(NoSuchElementException.class)
    public ResponseEntity<Map<String, String>> handleNoSuchElement(NoSuchElementException e) {
        return ResponseEntity.status(HttpStatus.NOT_FOUND)
                .body(Map.of("message", "요청한 대상을 찾을 수 없습니다."));
    }

    @ExceptionHandler(HttpMessageNotReadableException.class)
    public ResponseEntity<Map<String, String>> handleUnreadable(HttpMessageNotReadableException e) {
        return ResponseEntity.status(HttpStatus.BAD_REQUEST)
                .body(Map.of("message", "요청 JSON 형식이 올바르지 않습니다. 데이터 타입(숫자/문자열/UTF-8 인코딩)을 확인해주세요."));
    }

    @ExceptionHandler(MaxUploadSizeExceededException.class)
    public ResponseEntity<Map<String, String>> handleMaxUpload(MaxUploadSizeExceededException e) {
        return ResponseEntity.status(HttpStatus.PAYLOAD_TOO_LARGE)
                .body(Map.of("message", "첨부 파일 크기가 허용 한도(10MB)를 초과했습니다."));
    }

    @ExceptionHandler({ObjectOptimisticLockingFailureException.class, OptimisticLockException.class})
    public ResponseEntity<Map<String, String>> handleOptimisticLock(Exception e) {
        return ResponseEntity.status(HttpStatus.CONFLICT)
                .body(Map.of("message", "다른 사용자가 먼저 수정했습니다. 페이지를 새로고침한 뒤 다시 시도해주세요."));
    }

    @ExceptionHandler(DataIntegrityViolationException.class)
    public ResponseEntity<Map<String, String>> handleDataIntegrity(DataIntegrityViolationException e) {
        log.warn("Data integrity violation: {}", e.getMostSpecificCause() == null ? e.getMessage() : e.getMostSpecificCause().getMessage());
        return ResponseEntity.status(HttpStatus.CONFLICT)
                .body(Map.of("message", "데이터 저장 제약에 위배되었거나 이미 동일한 항목이 존재합니다. 입력값과 길이를 확인해주세요."));
    }

    @ExceptionHandler(Exception.class)
    public ResponseEntity<Map<String, String>> handleUnexpected(Exception e) {
        String traceId = UUID.randomUUID().toString().substring(0, 8);
        log.error("Unhandled server exception traceId={}", traceId, e);
        return ResponseEntity.status(HttpStatus.INTERNAL_SERVER_ERROR)
                .body(Map.of("message", "일시적인 서버 오류가 발생했습니다. 잠시 후 다시 시도해주세요. (오류 코드: " + traceId + ")"));
    }
}
