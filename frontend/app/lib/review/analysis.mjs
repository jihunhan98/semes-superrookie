const warningLabels={
 INVALID_RESPONSE:'AI 응답의 JSON 형식 또는 원문·수정안 검증을 통과하지 못했습니다.',
 INVALID_FINDING:'AI가 반환한 원문 구절 또는 수정안이 입력 본문과 일치하지 않습니다.',
 TIMEOUT:'AI 응답 대기시간을 초과했습니다.',
 BATCH_FAILED:'일부 요구사항의 AI 검토 중 오류가 발생했습니다.',
 SOURCE_TOO_LONG:'일부 원문 구절이 검토 가능한 길이를 초과했습니다.',
 HTTP_400:'사내 LLM 요청이 거부되었습니다(컨텍스트 길이 초과 또는 파라미터 오류). 요구사항을 나누거나 다시 분석을 시도해주세요.',
 HTTP_401:'사내 LLM 인증 키가 유효하지 않습니다. 관리자에게 API 키 설정을 확인해주세요.',
 HTTP_403:'사내 LLM 접근 권한이 없습니다. 관리자에게 권한 설정을 확인해주세요.',
 HTTP_404:'설정된 사내 LLM 모델을 찾을 수 없습니다. 모델 설정을 확인해주세요.',
 HTTP_429:'사내 LLM 요청량이 일시적으로 많습니다. 잠시 후 다시 분석을 실행해주세요.',
 HTTP_500:'사내 LLM 서버 내부 오류가 발생했습니다. 잠시 후 다시 시도해주세요.',
 HTTP_502:'사내 LLM 게이트웨이 응답 오류가 발생했습니다. 잠시 후 다시 시도해주세요.',
 HTTP_503:'사내 LLM 서버가 일시적으로 과부하 또는 점검 중입니다. 잠시 후 다시 시도해주세요.',
 HTTP_504:'사내 LLM 게이트웨이 응답 시간이 초과되었습니다.',
 UNAVAILABLE:'사내 LLM 서버에 연결할 수 없습니다. AI 서버 연결 상태를 확인해주세요.',
 MODEL_DISCOVERY_FAILED:'사내 LLM 모델 목록을 자동으로 확인하지 못했습니다. LLM_API_MODEL 설정을 확인해주세요.',
};
export function analysisNotice(requirement){
 if(!requirement.reviewContext)return '';
 if(requirement.aiEngine==='unavailable')return 'AI 서버 응답을 받거나 해석하지 못했습니다. 입력 내용은 유지됩니다. AI 다시 분석을 실행해주세요.';
 const context=requirement.reviewContext;
 if(!['PARTIAL','FAILED'].includes(context.status))return '';
 const reasons=[...new Set((context.reviewWarnings??[]).map(code=>warningLabels[code]??`AI 검토 중 오류가 발생했습니다 (${code}).`))];
 const counts=context.totalCount>0?` 기존 요구사항 비교 ${context.comparedCount}/${context.totalCount}건 완료.`:'';
 return `${context.status==='PARTIAL'?'AI 분석을 일부만 완료했습니다.':'AI 분석을 완료하지 못했습니다.'}${counts} ${reasons.join(' ')||'응답에 완료된 분석 결과가 없거나 일부 결과가 검증을 통과하지 못했습니다.'} 표시된 제안은 검토할 수 있습니다. 요구사항 확정 전 AI 다시 분석을 실행해주세요.`;
}
