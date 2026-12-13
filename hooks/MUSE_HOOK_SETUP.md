# 메타 뮤즈(Meta Muse) 60초 폴링 훅 세팅 가이드

피클AI는 메타 뮤즈 내부 보안 저장소에 직접 접근할 수 없으므로, 아래 순서대로 메타 뮤즈에서 직접 설정해 주세요.

## 1. 보안 저장소(Secure Credentials Store) 등록
메타 뮤즈 설정 → **Secure Credentials Store**에서 아래 2개 값을 저장하세요. (코드/프롬프트에 키를 직접 적지 마세요.)
- `RELAY_URL`: 배포된 Render 릴레이 서버 주소 (예: `https://your-relay.onrender.com`)
- `RELAY_SHARED_KEY`: Render 환경변수 `SHARED_API_KEY`에 넣은 동일한 공용 키

## 2. 메타 뮤즈에 붙여넣을 세팅 프롬프트

```text
지금부터 내 웹 대시보드(비서실) 릴레이 서버와 채팅 연동을 설정할 거야.
아래 규칙대로 60초 주기 폴링 훅(스케줄 작업)을 등록해 줘.

1. 헬퍼 스크립트:
   https://raw.githubusercontent.com/kbs9501-skh/agent-desk/main/hooks/muse_relay_bridge.py
   위 파일을 Secure VM 작업 폴더에 `muse_relay_bridge.py`로 저장해 줘.

2. 인증 환경변수:
   Secure Credentials Store에 저장된 `RELAY_URL`과 `RELAY_SHARED_KEY`를 환경변수로 주입해서 실행해.
   절대 키 값을 파일·로그·채팅 답변에 출력하지 마.

3. 60초 주기 실행 로직:
   - 먼저 `python3 muse_relay_bridge.py signal` 을 실행해.
   - `has_pending`이 `false`이면 아무 알림도 보내지 말고 조용히 종료해.
   - `has_pending`이 `true`일 때만 `python3 muse_relay_bridge.py pending` 으로 대기 메시지를 가져와.
   - 필요하면 `python3 muse_relay_bridge.py feed` 로 직전 대화 맥락도 확인해.
   - 각 대기 메시지에 대해 한국어로 명확한 답변을 작성한 뒤,
     `python3 muse_relay_bridge.py reply --id "<id>" --text "<답변>"` 으로 전송해.
   - 이미 처리한 id는 중복 처리하지 말고, `429 Too Many Requests`가 뜨면 즉시 폴링을 멈추고 나에게 알려줘.
   - 처리한 건이 있을 때만 어떤 메시지에 답변을 보냈는지 짧게 요약해서 알려줘.
```
