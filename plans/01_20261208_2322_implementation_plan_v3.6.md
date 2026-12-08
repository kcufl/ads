# 01. AI Dev Story v3.6 구현 계획서 (Implementation Plan)

- **작성 일시:** 2026-12-08 23:22
- **모노레포 루트:** `c:\Users\KJC\ADS\`
- **기준 문서:**
  - [GDD v3.6](GDDTDD/AI%20Dev%20Story%20게임%20기획서%20(GDD)%20v3.6.md)
  - [TDD v3.6](GDDTDD/AI%20Dev%20Story%20기술%20구현%20설계서%20(TDD)%20v3.6.md)
  - UI 시안: [office-dashboard-v3.6.html](GDDTDD/mockups/office-dashboard-v3.6.html)

---

## 1. 현재 PC 환경 점검 결과

| 항목 | 상태 | 비고 |
| :--- | :--- | :--- |
| Node.js / npm / pnpm | ✅ 설치됨 | `pnpm` 워크스페이스 사용 |
| Git | ✅ 설치됨 | worktree / rebase / diff 검사 가능 |
| Python 3.11 | ✅ 설치됨 | `sprite-gen` venv 구성 가능 |
| Unity Editor | ✅ 설치됨 | `2021.3.37f1`, `6000.0.34f1`, `6000.3.2f1`, `6000.3.9f1` (라이선스 보유 전제) |
| Codex CLI (`codex`) | ✅ 설치됨 | `PLANNER`, `RECORDER` 실제 연동 가능 |
| `ffmpeg` / `ffprobe` | ⚠️ 미설치 | 실제 MP4 검증·인코딩 전 설치 필요 (`winget install Gyan.FFmpeg`) |
| `claude` / `agy` / `grok` | ⚠️ 미설치 | 어댑터 계약·규격 구현, 미설치 엔진은 `preflight` 안내 및 `FakeAdapter` 검증 |

---

## 2. 모노레포 디렉터리 구조 (`c:\Users\KJC\ADS\`)

```text
c:\Users\KJC\ADS\
├── plans/                      # 기획·설계 문서 및 단계별 플랜 (01_...)
├── package.json / pnpm-workspace.yaml / tsconfig.base.json / .gitignore
├── packages/
│   └── shared-types/           # v3.6 공통 타입, ROLE_CATALOG(RECORDER 포함), 상태/페이로드 스키마
├── apps/
│   ├── bridge/                 # Node.js + TS + Fastify/HTTP + ws + better-sqlite3 + simple-git
│   │   ├── src/db/             # database.ts(WAL), migrations/0001_init.sql, repositories/
│   │   ├── src/auth/           # 부트스트랩 토큰, 세션 쿠키, Origin/Host/CSRF 검사
│   │   ├── src/system/         # preflight.ts, diskGuard.ts
│   │   ├── src/workspace/      # officeStore.ts, repoMapIndexer.ts
│   │   ├── src/orchestrator/   # orderQueue.ts, planBuilder.ts, aopEngine.ts, holdScheduler.ts, semaphore.ts
│   │   ├── src/adapters/       # adapterRegistry.ts, launchSpecs.ts, codexAdapter.ts, fakeAdapter.ts 등
│   │   ├── src/runners/        # recordingVerifier.ts, spriteGenRunner.ts
│   │   └── src/git/            # gitGuard.ts, artifactCleaner.ts
│   └── web/                    # React 19 + Vite + TypeScript + Tailwind CSS + Zustand
│       └── src/                # 시안 기반 3단 대시보드, 모달, WS 동기화, i18n(ko/en)
└── unity-template/             # 대상 Unity 프로젝트용 Editor/Review 헬퍼 C# 스크립트
```

---

## 3. 단계별 구현 마일스톤

### Milestone 0 — 모노레포 부트스트랩 & `shared-types`
1. `c:\Users\KJC\ADS\`에 `pnpm` 워크스페이스 초기화, TypeScript/Vitest/Vite 설정.
2. `packages/shared-types` 구현: `ROLE_CATALOG`(`RECORDER` 포함), `OrderStatus`(`ON_HOLD` 포함), `NodeStatus`, `OrderFlowNode`, `RevisionRequestPayload`, `OrderResultSummary`, `OfficeLiveOverlayState`, `OfficeLayoutV1`, `RecordingResultJson`, WS 프로토콜 타입.
3. 로컬 `codex exec --help` 실측 확인 후 `launchSpecs.ts` 반영.

### Milestone 1 — Bridge Step 1: SQLite, 인증, Preflight, Workspace/Office/Staff Registry
1. **SQLite (`src/db/`):** `better-sqlite3` (`WAL`, `foreign_keys=ON`, `busy_timeout=5000`), `user_version` 마이그레이션 `0001_init.sql` (TDD §7.1 10개 테이블 + `ux_staff_active_role`), 백업 유틸.
2. **인증 (`src/auth/`):** 기동 시 256비트 부트스트랩 1회용 토큰, `POST /api/session` → `HttpOnly; SameSite=Strict` 쿠키(12h), `Origin`/`Host` 및 `X-CSRF-Token` 검증.
3. **환경 점검 (`GET /api/system/preflight`):** Unity Hub 버전, `git`, `ffmpeg`/`ffprobe`, Python 3.11, 그래픽 세션, 어댑터 `healthCheck`.
4. **레지스트리 API:** `GET /api/roles`, `workspaces`, `repo-map`, `office`, `office/live`, `office/layout`, `office-assets`, `staff` CRUD + 단일 트랜잭션 `ACTIVE`→`BENCH` Swap.

### Milestone 2 — Bridge Step 2 & PoC: 순차 큐, Git 격리, 어댑터, 녹화 검증, PoC Web UI
1. **오케스트레이터:** `planBuilder.ts`, `orderQueue.ts`(FIFO + `status_revision` 낙관적 락 `409` + `commands` 멱등성), `heavyJobSemaphore`(기본 1), `aopEngine.ts`(상태 전이 + `order_events`, 타임아웃, 재시작 복구).
2. **Git 격리 (`gitGuard.ts`):** `ai/order-{id}` worktree, `workSha`, 자동 Rebase(`candidateSha`, `REBASE_CONFLICT`), `allowedPaths` `git diff` 사후 검사(`PATH_VIOLATION`), 병합 시 대상 브랜치 이동 감지.
3. **어댑터 & 녹화 검증:** `AgentAdapter`, `FakeAdapter`, `CodexAdapter`(`codex exec`), `ClaudeAdapter`/`AntiAdapter`/`GrokAdapter`/`CustomAdapter`, `recordingVerifier.ts`(`ffprobe` + `result.json` + SHA 검증).
4. **아티팩트 서빙 & WS 동기화:** `/artifacts/:artifactId`(Range 지원), 디바운스 `OFFICE_LIVE_UPDATED`.
5. **Web UI 1차 (시안 기반 코어):** 세션 로그인, 3단 대시보드 뼈대(프로젝트 사이드바, 사무실 씬·전광판·책상·PM 결재 팝오버, 업무 보드·OrderFlowTracker, 오더 생성/결재 모달, 하단 명령 바).

### Milestone 3 — MVP 완성: 부분 수정 루프, `ON_HOLD`, 실패·복구, 정리·디스크 가드
1. `Request Revision` (`POST .../revise`): worktree 유지, 선택 노드 → 후속 `PRODUCE`/`INTEGRATING` → `VERIFYING` 재실행, `Attempt` 증가.
2. `HoldScheduler`: 1분 주기, 30분 리마인더, 24h `ON_HOLD`, `POST .../resume`, `POST .../retry`.
3. `artifactCleaner.ts` & `diskGuard.ts`: 7일 만료(`EXPIRED`), 50GB/2GB/worktree 3개 상한.

### Milestone 4 — Full Track, Sprite 파이프라인, 꾸미기, PM 대화 패널, i18n/a11y
1. `spriteGenRunner.ts` & `unity-template` C# 스크립트.
2. `OfficeDecorateModal`, `ChatPanel`(`chat_messages`, 읽기 전용 질의 + `[오더로 만들기]`).
3. `i18n/ko.json` + `en.json`, 키보드/ARIA 접근성 마감.

---

## 4. 검증 계획

| 단계 | 검증 방법 |
| :--- | :--- |
| M0 | `pnpm -r typecheck`, `codex exec --help` 플래그 실측 |
| M1 | Vitest + `:memory:` SQLite 단위 테스트 (마이그레이션, Swap 트랜잭션, `layout_json`, 세션/CSRF) |
| M2 | Vitest 계약·통합 테스트 (`FakeAdapter`, FIFO, 낙관적 락 `409`, 멱등성, `PATH_VIOLATION`, `REBASE_CONFLICT`, `recordingVerifier`) + Web 빌드 및 실행 확인 |
| M3 | 재시작 복구, `Request Revision`, `ON_HOLD` 전환/재개 테스트 |
| M4 | Playwright E2E, 접근성·i18n 검사 |
