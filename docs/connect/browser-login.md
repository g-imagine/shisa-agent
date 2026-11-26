# 개인 계정으로 브라우저 로그인

## ChatGPT 계정(Codex)

설치 마법사의 「뇌 고르기」에서 「Codex · ChatGPT」를 고르고 「Continue with ChatGPT」를 누릅니다. 기본 브라우저에서 사용할 개인 ChatGPT 계정으로 로그인하고 연결을 승인한 뒤 앱으로 돌아옵니다. CLI 설치나 API 키 복사는 필요 없습니다.

이 연결은 대화·브리핑용입니다. 코드 수정 실행기와 MCP 연결에는 기존 Claude Code·Codex CLI가 필요합니다. 기존 CLI 로그인 경로도 그대로 사용할 수 있습니다.

현재 [공식 구현 예제](https://developers.openai.com/cookbook/articles/sign-in-with-chatgpt)는 ChatGPT 구독 사용을 이용 자격이 있는 **Plus·Pro** 계정 대상으로 안내합니다. Free 계정의 AI 이용을 지원한다는 뜻이 아닙니다. 브라우저 로그인·승인, 승인 코드 교환, 실제 모델 사용 자격은 각각 별도 단계입니다.

- 공식 Sign in with ChatGPT의 로컬 오픈소스 앱용 OAuth + PKCE를 사용합니다. 첫 등록 때 발급받은 앱 ID는 같은 계정의 재로그인에 재사용합니다.
- 콜백은 `127.0.0.1`의 임시 포트에서 받습니다. 인증 시도마다 state·nonce·PKCE 값을 새로 만들고 ID 토큰의 서명·발급자·대상·만료·nonce를 검증합니다.
- 인증 정보는 `~/.cy-agent/oauth/chatgpt.json`에 저장합니다. `CY_AGENT_HOME`을 지정했다면 그 폴더 아래입니다. 디렉터리는 `0700`, 파일은 `0600`이며 렌더러·설정 응답·로그로 토큰을 보내지 않습니다.
- 만료된 토큰을 갱신하고 회전한 refresh token도 함께 저장합니다. 동시 요청은 파일 잠금으로 갱신을 직렬화합니다.
- 브라우저 승인이 끝나면 발급받은 공개 client ID를 `oauth/chatgpt-registration.json`에 먼저 저장합니다. 코드 교환이 실패해도 다음 로그인에서 같은 등록을 사용하며, 일회용 승인 코드를 재사용하지 않습니다.
- 모델은 로그인한 계정의 목록에서 고르고, Responses API를 `store: false`, `stream: true`로 호출합니다. 정상 완료 이벤트가 없으면 답변을 성공으로 처리하지 않습니다.
- 모델 탭이나 설정의 「연결 해제」는 앱의 인증 파일을 삭제합니다. 웹사이트의 로그인과 다른 도구의 인증 파일에는 영향을 주지 않습니다.

공식 기능은 미리보기입니다. 계정의 이용 권한·한도와 서버가 제공하는 모델을 따릅니다. 로그인 후에도 권한이 없거나 한도를 사용했다면 요청이 거절될 수 있습니다.

오류에는 안전한 코드와 HTTP 상태를 표시하고, 앱 진단 로그에는 실패 단계와 요청 ID만 남깁니다. `invalid_grant`는 승인 코드 교환·갱신이 거절됐다는 뜻이며, 그것만으로 요금제 제한을 확정하지 않습니다. 서버가 `subscription_sharing_user_not_eligible`를 반환하면 이용 자격 오류로 구분합니다. 인증 코드·PKCE verifier·토큰·원본 서버 오류 본문은 출력하지 않습니다.

## Claude 개인 구독

개인 Claude Pro·Max 계정을 외부 앱에서 로그인시키는 공개 OAuth 앱 등록 경로는 현재 확인된 공식 문서에 없습니다. Agent SDK 문서는 사전 승인 없이 제3자 제품에 claude.ai 로그인·사용 한도를 제공하지 않도록 안내합니다. 이 앱은 공개된 Claude Code client ID를 가져와 자체 로그인 앱처럼 사용하지 않습니다.

Claude Platform OAuth는 조직의 사용 비용을 연결하는 Linked billing용이며, 조직별 앱 등록과 인증 백엔드가 필요합니다. 개인 구독 연결을 대신하지 않습니다. 앱의 「Claude」 안내에서 이 제한을 확인하거나, CLI 없이 사용할 수 있는 「Claude API 키로 연결」로 이동할 수 있습니다. API 이용료는 개인 Claude 구독과 별개입니다.

## 참고한 공식 문서

- [ChatGPT 계정 등록과 로그인](https://developers.openai.com/siwc/token-sharing-open-source/sign-in)
- [ChatGPT 모델 목록과 Responses API](https://developers.openai.com/siwc/token-sharing-open-source/models-and-inference)
- [ChatGPT 미리보기 제한](https://developers.openai.com/siwc/token-sharing-open-source/preview-limitations)
- [Claude Agent SDK 인증 제한](https://platform.claude.com/docs/en/agent-sdk/overview)
- [Claude Platform OAuth](https://platform.claude.com/docs/en/manage-claude/oauth-apps/overview)
