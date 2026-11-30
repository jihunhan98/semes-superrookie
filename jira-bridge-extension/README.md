# ReqOps ↔ Jira Bridge 확장프로그램 (테스트용)

ReqOps에서 사내 Jira의 **진짜 이슈 만들기 창**을 열고 제목·본문·라벨을 자동으로 채워두는 초경량 Chrome/Edge 확장프로그램입니다.
- **Jira PAT 인증 토큰 불필요** (이미 브라우저에 로그인된 사내 Jira 세션을 그대로 사용)
- **자동 저장하지 않음** — 진짜 Jira 만들기 창에 값만 채워두고, 사용자가 직접 수정 후 진짜 Jira의 `[만들기]` 버튼을 눌러 저장
- 저장 완료 시 생성된 이슈 번호(`SEMES-xxxx`)를 ReqOps 테스트 화면으로 자동 회수

## 10초 설치 방법 (Chrome / Edge 공통)

1. 브라우저 주소창에 `chrome://extensions` (Edge는 `edge://extensions`) 입력
2. 우측 상단 **개발자 모드(Developer mode)** 토글 켜기
3. 좌측 상단 **압축 해제된 확장 프로그램 로드(Load unpacked)** 클릭 → 저장소의 **`jira-bridge-extension`** 폴더 선택
4. ReqOps 시작 화면(`http://localhost:3000/login`)에서 **「Jira 만들기 창 연동 테스트」** 버튼 클릭!
