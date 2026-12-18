# Agent Desk

사내 Windows PC에서 직원 한 명이 에이전트에게 작업을 맡기고, 단계와 결과를 같은 창에서 보는 데스크톱 앱입니다. 대상은 Windows 10/11 x64뿐입니다. 모델 호출은 앱 안의 루프가 처리하며 Hermes나 opencode 같은 외부 에이전트 런타임은 쓰지 않습니다.

## Stack decision

**선택: Tauri 2 + React + TypeScript (Vite).** Electron은 비교만 하고 쓰지 않습니다.

| 항목 | Tauri 2.12 (WebView2) | Electron |
| --- | --- | --- |
| 설치 용량 | 시스템 웹뷰를 쓰므로 앱 바이너리만 담습니다. Tauri 문서는 최소 앱이 600KB 미만이 될 수 있다고 합니다. Windows 설치기는 기본 `downloadBootstrapper`라 WebView2를 다시 넣지 않아 추가 용량이 0MB입니다. 오프라인 설치기를 넣으면 약 127MB, 고정 런타임은 약 180MB입니다. 2026년 독립 측정에서 Tauri 2.12 NSIS는 약 1.05MB, 디스크 약 3MB였습니다. | Chromium과 Node를 같이 배포합니다. 같은 측정에서 Electron 44 NSIS는 약 106MB, 디스크 약 367MB였고, 다른 측정에서는 `electron.exe`만 약 238MB였습니다. |
| 메모리 | Windows에서는 WebView2도 Chromium 프로세스 모델을 씁니다. 위 측정에서 유휴 private memory는 Tauri 약 108–142MB, Electron 약 103–149MB로 거의 같습니다. 메모리는 이번 선택의 이유가 아닙니다. | 한 창 기준으로 Tauri와 같은 수준입니다. 창을 여러 개 띄우면 Electron은 창마다 렌더러를 더 띄웁니다. 이 앱은 창이 하나입니다. |
| 설치기 / 서명 / 업데이트 | NSIS와 WiX MSI를 공식 번들러가 만들고, updater 플러그인이 minisign 서명(`.sig`)을 검증합니다. Authenticode는 인증서 지문과 `signtool`로 겁니다. | electron-builder가 NSIS/MSI를 만들고 electron-updater가 갱신을 처리합니다. Authenticode 지원은 오래됐고 성숙합니다. |
| Windows 자격 증명 | Rust `keyring` 3.6 `windows-native`가 Win32 Credential API(`CredWrite` / `CredRead`)를 호출합니다. 자격 증명 관리자는 비밀을 DPAPI로 보호합니다. | `keytar` 같은 네이티브 애드온이 필요하고, 키는 Node 메인 프로세스에 있습니다. 빌드가 더 복잡합니다. |
| 보안 모델 | 웹뷰에 Node가 없습니다. 파일, 셸, API 키는 Rust 명령과 capability 허용 목록 뒤에 있습니다. CSP는 웹뷰가 모델 서버로 직접 나가지 못하게 합니다. | `contextIsolation`과 `sandbox`로 잠글 수 있지만, Chromium과 Node가 한 앱에 있어 신뢰 경계가 더 넓고 설정 실수가 나기 쉽습니다. |

출처:

- Tauri, [What is Tauri?](https://v2.tauri.app/start/) (최소 앱 600KB 미만, 시스템 웹뷰)
- Tauri, [Windows Installer](https://v2.tauri.app/distribute/windows-installer/) (WebView2 설치 방식별 용량. Windows 10 2018-04 이후와 Windows 11에는 런타임이 OS에 포함)
- Tauri, [Updater](https://v2.tauri.app/plugin/updater/), [Windows Code Signing](https://v2.tauri.app/distribute/sign/windows/)
- 독립 측정: [dawloom, Tauri vs Electron vs WPF](https://dawloom.com/blog/tauri-vs-electron-vs-wpf-benchmark/) (2026, 설치 용량과 유휴 메모리), [Lleg, empty window memory](https://lleg.dev/posts/electron-vs-tauri-empty-window-memory/) (2026, 디스크는 Tauri가 작고 메모리는 동률)

Electron도 MSI/NSIS, Authenticode, 자동 업데이트를 만들 수 있습니다. 이 앱은 설치 파일이 작고, API 키와 도구가 Rust 프로세스에 있으며, Credential Manager로 바로 들어가고, 공식 updater가 있다는 이유로 Tauri를 골랐습니다.

구현 버전: Tauri 2.12.7, updater 플러그인 2.14.1, `keyring` 3.6.3, React 19, Vite 6, TypeScript. Rust MSRV는 Tauri 2.12 기준 1.95이며 CI는 stable을 씁니다.

## 앱이 하는 일

- 설정: OpenAI 호환 베이스 URL, 모델 목록과 선택, 작업 폴더, 최대 단계(1–16), 업데이트 주소.
- API 키: Windows 자격 증명 관리자에만 저장합니다. 설정 JSON, 세션 DB, 로그에 키를 쓰지 않습니다. 화면은 키를 다시 보여 주지 않고, 비어 있는 입력은 기존 키를 유지합니다.
- 세션: 만들고, 전환하고, 삭제합니다. 메시지와 진행 단계는 `%APPDATA%\com.agentdesk.desktop\sessions.db`에 있습니다.
- 에이전트 루프: 스트리밍 chat completions. 도구 호출이 없거나 최대 단계에 도달하면 멈춥니다.
- 도구: `read_file`, `write_file`, `list_dir`, `run_shell`(PowerShell). `write_file`와 `run_shell`은 항상 확인 창에 정확한 경로 또는 명령을 보여 줍니다. 작업 폴더 밖의 읽기와 목록, 알 수 없는 도구도 확인이 필요합니다. 거부하면 도구 결과는 `denied by user`입니다.
- 진행 패널: 응답 생성, 도구 호출, 승인 대기, 결과, 오류.
- 네트워크: 설정된 모델 엔드포인트와 업데이트 엔드포인트만 호출합니다. 분석, 크래시 리포트, 외부 글꼴 요청은 없습니다.

모델 요청은 `Authorization: Bearer`로 `{베이스 URL}/chat/completions`에 보냅니다. TLS는 Windows 인증서 저장소(SChannel)를 trust하므로 사내 루트 인증서가 동작합니다. 모델 주소만 http를 허용하고, 업데이트 주소는 https만 허용합니다.

## 개발

Windows에서:

```powershell
npm ci
npm run tauri dev
```

로직 테스트는 OS와 무관합니다.

```bash
npm test
npm run typecheck
npm run lint
cargo test --manifest-path src-tauri/Cargo.toml --workspace
```

`cargo test` 전에 `npm run build`로 `dist/`를 만들어야 합니다. Tauri가 프론트 경로를 확인합니다.

설치기만 만들 때(서명 없음, updater `.sig` 없음):

```powershell
npm run tauri build -- --bundles msi,nsis
```

기본 설정 `bundle.createUpdaterArtifacts`는 `false`입니다. 개인키가 없어도 MSI와 NSIS가 나옵니다.

## 자동 업데이트

플레이스홀더 엔드포인트:

`https://updates.example.invalid/agent-desk/{{target}}/{{arch}}/{{current_version}}`

`.invalid`은 예약 TLD라 실서버로 가지 않습니다. 설정 화면에서 https 주소로 바꿀 수 있고, 앱은 그 주소를 런타임에 updater에 넘깁니다. 서버는 Tauri updater 규약을 따릅니다. 갱신이 없으면 `204`, 있으면 `200`과 `version`, `url`, `signature` JSON입니다. 정적 JSON이라면 `platforms["windows-x86_64"]`에 `url`과 `signature`가 있어야 합니다. 서명은 빌드가 만든 `.sig` 파일 내용입니다.

`plugins.updater.pubkey`에 들어 있는 공개키는 형식용 자리표시자입니다. 쌍이 되는 개인키는 생성 직후 삭제했고 저장소와 CI 어디에도 없습니다. 배포 전에 아래 순서로 바꿉니다.

```powershell
npm run tauri signer generate -- -w $env:USERPROFILE\.tauri\agent-desk.key
```

1. 출력된 공개키로 `src-tauri/tauri.conf.json`의 `plugins.updater.pubkey`를 교체합니다.
2. 개인키 문자열만 GitHub secret `TAURI_SIGNING_PRIVATE_KEY`에 넣습니다. 암호가 있으면 `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`도 넣습니다.
3. 개인키 파일은 저장소에 커밋하지 않습니다.

공개키와 secret의 개인키가 다르면 설치기는 서명돼도 앱이 업데이트를 거절합니다.

## 서명: 무엇이 서명되고 무엇이 아닌가

CI(`scripts/ci-build.ps1`)는 secret이 있을 때만 서명합니다. secret 값은 로그에 찍지 않습니다.

| Secret | 결과 |
| --- | --- |
| 없음 | 서명되지 않은 MSI와 NSIS `.exe`. updater `.sig` 없음. |
| `WINDOWS_CERTIFICATE` + `WINDOWS_CERTIFICATE_PASSWORD` | Authenticode. PFX(base64 또는 `certutil -encode` 형식)를 러너 인증서 저장소에 넣고 지문으로 `signtool` 서명. 타임스탬프는 `http://timestamp.digicert.com`. updater `.sig`는 다음 키가 있을 때만. |
| `TAURI_SIGNING_PRIVATE_KEY` (+ 선택적 password) | `createUpdaterArtifacts=true`. MSI/NSIS용 minisign `.sig` 생성. 공개키는 위 설정의 pubkey와 같아야 합니다. |
| 둘 다 | Authenticode 설치기 + updater `.sig`. |

`WINDOWS_CERTIFICATE`만 있고 암호가 없으면 빌드는 실패합니다. 인증서 파일은 빌드 후 러너 임시 폴더에서 지웁니다.

이 저장소의 CI에는 그 secret이 없으므로 현재 아티팩트는 서명되지 않습니다. 서명되지 않은 앱은 SmartScreen 경고가 날 수 있고, Windows 11 Smart App Control이 켜져 있으면 실행이 막힐 수 있습니다.

## 텔레메트리

앱은 사용 통계를 보내지 않습니다. 웹뷰 CSP는 모델 서버를 포함하지 않고, 모델 호출과 업데이트 확인은 Rust가 합니다. 설치기가 WebView2가 없는 PC에서 Microsoft 부트스트래퍼를 받는 것(기본 `downloadBootstrapper`, 추가 용량 0MB)만 예외입니다. Windows 11과 갱신된 Windows 10에는 런타임이 이미 있습니다. 완전 오프라인이 필요하면 `webviewInstallMode`를 `offlineInstaller`로 바꾸면 되고, 설치기가 약 127MB 커집니다.

## 테스트

CI(`windows-latest`)가 타입체크, lint, 단위 테스트, Rust 테스트, MSI와 NSIS 빌드 후 아티팩트 업로드까지 합니다.

단위 테스트가 고정하는 것:

- 위험한 도구는 승인 전에는 실행되지 않고, 거부는 `denied by user`입니다. 승인된 셸은 모델이 낸 명령 문자열 그대로입니다.
- 모의 모델로 루프가 도구 없이 종료하고, 최대 단계에서 멈추고, 오류 단계를 남깁니다.
- 설정 JSON과 설정 파일에 API 키가 들어가지 않습니다. 키가 들어 있는 파일을 읽으면 그 필드를 지우고 다시 씁니다. 키 값은 반환하지 않습니다.

CI가 실행하지 않는 것: 실제 창에서 클릭하는 흐름, 실제 모델 스트림, 자격 증명 관리자 왕복, 서명된 빌드, 살아있는 업데이트 서버.

## 알려진 제한

- 확인 창은 앱 UI입니다. 백엔드는 `user_confirmed`가 없으면 위험한 도구를 거부하지만, 웹뷰가 그 플래그를 직접 넘기면 네이티브 대화상자처럼 막을 수는 없습니다.
- 경로 검사는 `.`과 `..`만 접습니다. 심볼릭 링크는 경계가 아닙니다.
- `run_shell`은 `powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass`로 돌고, UTF-8 출력 설정 다음에 승인된 명령을 붙입니다. 확인 창에 보이는 문자열은 모델이 요청한 명령입니다.
- 스트리밍 도중 중지는 다음 단계 경계에서 멈춥니다.
- 기본 작업 폴더는 앱 데이터 안의 `workspace`입니다. 설정에서 바꿉니다.
