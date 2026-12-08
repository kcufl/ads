# AI Dev Story (가제) — 기술 구현 설계서 (TDD: Technical Design Document) v3.9

* **문서 유형:** TDD (Technical Design Document) — 전체 아키텍처, 사무실 실시간 진행·결재 오버레이 상태 동기화, 순차 실행 큐(FIFO) 및 병렬 모드 예약 스키마, 부분 수정 루프(`Request Revision`), 자동 Rebase 후보 재구성, 경량 코드맵(`repo-map.json`), `sprite-gen` 및 Unity CLI 녹화 명세
* **문서 버전:** v3.9 (v3.8 + **실구현 아키텍처 동기화**: Node 24 내장 `node:sqlite` + 마이그레이션 `0001~0004`, `PATCH/DELETE /api/workspaces/:id`, `POST .../cancel`·`clone`, `BACKEND_DEV → FRONTEND_DEV` 실행 우선순위 & `Project Rule` 프롬프트 주입, 빈 사무실 + 동일 크기 픽셀아트 스프라이트 책상, `codex --skip-git-repo-check`·`CLI_NOT_FOUND`·`agy` 경로 폴백, 원클릭 실행 스크립트)
* **연관 문서:** [AI Dev Story 게임 기획서 (GDD) v3.9.md](<AI Dev Story 게임 기획서 (GDD) v3.9.md>) 

---

## 1. 전체 시스템 아키텍처 (Office Live HUD + Sequential Queue + Dynamic AOP + Flow Tracker)

```text
+------------------------------------------------------------------------+
|  [Frontend: AI Dev Office Dashboard] (PC 브라우저 / 모바일 반응형)      |
|  ├── TopHud: 워크스페이스 스위처, [+ 직원 등록], [사무실 꾸미기], [이력] |
|  ├── OfficeSceneView:                                                  |
|  │    ├── 사무실 벽면 전광판 (진행률 %, 경과 시간 타이머, 완료 배너)    |
|  │    ├── 활성 직원 책상 오버레이 (역할별 실시간 작업 말풍선 & 진행상태)|
|  │    └── PM(PD) 책상 결재 오버레이 ([기획 결재] / [최종 승인·수정] 버튼)|
|  ├── OrderFlowTracker: 노드별 상태·소요시간·시도횟수 시각화 & 클릭 상세  |
|  └── BottomConsole:                                                    |
|       ├── 동적 직군 카드 그리드 & 최종 처리 결과 리포트(Result Summary) |
|       └── 통합 실시간 로그 타임라인 & [Order] (칩 토글 + 병렬[개발전])  |
+------------------------------------------------------------------------+
                 ▲                                      │
                 │ WebSocket + 세션 쿠키/Origin 검사(§10)
                 │ + 인증된 HTTP API (/api/roles, /api/workspaces/**)
                 ▼
+------------------------------------------------------------------------+
|  [Local Bridge Daemon] (Node.js + TypeScript)                          |
|  1. Role Catalog & Recommender (표준 직군 정의 및 효율 에이전트 추천)  |
|  2. Security & Workspace Registry (SQLite `bridge.db` 영속화)          |
|  3. Sequential Order Queue & AOP Engine (FIFO + 부분수정루프)      |
|     ├─ heavyJobSemaphore (전역 무거운 작업 슬롯, §11)              |
|     └─ HoldScheduler (결재 만료 → ON_HOLD, 리마인더, §11)         |
|  4. RepoMap Indexer & History Recorder (`repo-map.json`, SQLite 이력)  |
|  5. Git Isolation & Auto-Rebase Manager (`ai/order-{id}` worktree)     |
|  6. Agent & Tool Runners:                                              |
|     ├── AdapterRegistry (Codex / Claude / Antigravity / Grok / Custom) |
|     ├── GrokSpriteAdapter (원화 생성 + `aldegad/sprite-gen` CLI)       |
|     └── RecorderAdapter (Codex가 Unity 빌드·실행·녹화, 브릿지는 검증)  |
+------------------------------------------------------------------------+
```

### 기술 스택 및 외부 CLI 의존성
| 계층 | 기술 스택 / 도구 | 역할 |
| :--- | :--- | :--- |
| **Frontend** | React 19, TypeScript, Tailwind CSS, Zustand | 대시보드 UI, 사무실 벽면 HUD·PM 결재 버튼 오버레이, 직군 추천 모달, 꾸미기, 플로우 트래커 |
| **Database** | SQLite 3 (Node 24 내장 `node:sqlite` `DatabaseSync`, WAL 모드, 마이그레이션 `0001~0004`) | 프로젝트·사무실·직원·오더·플로우 노드·결재·산출물·대화 메타 영속화 (§7.1). `dist/db/migrations` 자동 복사 |
| **Bridge Server** | Node.js (TS), `ws`, `chokidar`, `simple-git` | 직군 카탈로그/추천 API, 순차 오더 큐, `executionPlan` AOP 엔진, `repo-map.json` 캐싱, `/artifacts` |
| **Sprite Pipeline** | Python 3.11+ (`.venv`), `aldegad/sprite-gen`, `ffmpeg` | 베이스 이미지 → 상태별 행 생성 → 투명 알파 추출 → 아틀라스/루프 GIF 생성 |
| **Game Engine Runner** | Unity Editor CLI (`-batchmode`), `ffmpeg`/`ffprobe` | `RECORDER`(Codex)가 Unity 빌드·Player 실행·녹화를 수행하고, 브릿지는 `ffprobe`로 MP4·`result.json`을 검증 |

---

## 2. 디렉터리, 직군 카탈로그 및 공유 핸드오프 구조

### ① Monorepo 구조
```text
ai-dev-story/
├── packages/shared-types/src/
│   ├── index.ts                              # 사무실 레이아웃, 책상 실시간 상태, PM 결재 상태, 플로우, 리포트 타입
│   └── roleCatalog.ts                        # 표준 개발 직군 정의, 추천 에이전트, defaultTracks 매핑
├── apps/
│   ├── bridge/
│   │   ├── bridge.config.json                # 전역 경로(Unity 에디터, sprite-gen venv, 데이터 루트)
│   │   └── src/
│   │       ├── index.ts                      # HTTP REST(직군/사무실/직원/이력/리포트/수정요청) + WS + `/artifacts`
│   │       ├── workspace/
│   │       │   ├── officeStore.ts            # SQLite 기반 사무실 레이아웃·직원·벤치 교체 (트랜잭션)
│   │       │   └── repoMapIndexer.ts         # Unity/코드 프로젝트 경량 구조 맵(repo-map.json) 자동 생성기
│   │       ├── db/
│   │       │   ├── database.ts               # better-sqlite3 연결, WAL, PRAGMA foreign_keys=ON, 단일 작성자
│   │       │   ├── migrations/               # 0001_init.sql 등 순차 마이그레이션
│   │       │   └── repositories/             # workspaceRepo, staffRepo, orderRepo, nodeRepo, artifactRepo, commandRepo
│   │       ├── orchestrator/
│   │       │   ├── orderQueue.ts             # 워크스페이스별 FIFO 순차 실행 큐 (동시 실행 1건 제한)
│   │       │   ├── planBuilder.ts            # 트랙 기본값 + 오더별 칩 ON/OFF + 부분 수정 타겟 노드 재구성기
│   │       │   ├── aopEngine.ts              # executionPlan 순차 상태 전이 및 노드 타이밍 기록 엔진
│   │       │   ├── historyStore.ts           # 이력 조회(SQLite) 및 summary.json 리포트 생성기
│   │       │   └── roleRouter.ts             # 직군별 활성 직원 조회 및 역할·repo-map 프롬프트 조립기
│   │       ├── runners/
│   │       │   ├── spriteGenRunner.ts        # `aldegad/sprite-gen` CLI 파이프라인 실행기
│   │       │   └── recordingVerifier.ts      # RECORDER 산출물(MP4·result.json) ffprobe 검증 (녹화는 직접 수행하지 않음)
│   │       ├── adapters/launchSpecs.ts       # 엔진별 CLI 실행 규격(§9), ptyRunner.ts(Antigravity용 PTY 실행기)
│   │       ├── adapters/
│   │       │   ├── adapterRegistry.ts        # 에이전트 종류(codex/antigravity/grok/custom)별 어댑터 팩토리
│   │       │   ├── codexAdapter.ts
│   │       │   ├── claudeAdapter.ts          # claude-code 엔진
│   │       │   ├── grokAdapter.ts
│   │       │   └── antiAdapter.ts
│   │       └── git/
│   │           ├── gitGuard.ts               # 오더별 worktree 격리, 자동 Rebase 후보 재구성, 머지/롤백
│   │           └── artifactCleaner.ts        # 완료/반려된 오래된 프레임·영상 정리기
│   └── web/
│       └── src/components/
│           ├── IsometricStaffDesk.tsx        # 원본 시안 추출 동일 크기(250:220) 픽셀아트 책상·캐릭터 + 말풍선·상태 배지
│           ├── OfficeSceneView.tsx           # 빈 사무실 배경(empty-office.jpg) + isolate 레이어 격리 + 동적 책상·+직원 추가(z-30)·PM 결재 오버레이
│           ├── PmDeskApprovalPopover.tsx     # PM 책상 좌표 위에 뜨는 결재 대기 알림 및 즉시 결재/검토 버튼
│           ├── OfficeDecorateModal.tsx       # 사무실 테마·가구/소품 배치 및 커스텀 배경 업로드 편집기
│           ├── StaffManageModal.tsx          # [+ 직원 등록] 직군 선택 → 추천 에이전트 & 기본 트랙 설정 모달
│           ├── OrderCreateModal.tsx          # 트랙 선택 + 파이프라인 칩 토글 + [병렬 모드: 개발 전] 안내 모달
│           ├── OrderFlowTracker.tsx          # 노드별 상태·소요시간·시도횟수 시각화 & 노드 클릭 상세 인스펙터
│           ├── OrderHistoryDrawer.tsx        # 과거/진행 오더 이력 목록, 대기열 순번, 재시도 및 복제 실행 패널
│           ├── OrderResultSummaryCard.tsx    # 완료/검수 오더의 코드 변경·미디어·승인·수정 이력 통합 리포트 카드
│           ├── AgentRoleGrid.tsx             # 활성 직군별 카드 & 미디어 뷰어 (미참여 직군 비활성 표시)
│           ├── ProjectSidebar.tsx            # 좌측 프로젝트 목록 + 환경 점검 요약 (시안 좌측)
│           ├── ChatPanel.tsx                 # 우측 PM 대화 패널 + 최근 업무일지 (시안 우측)
│           ├── CommandBar.tsx                # 하단 Task 진행·Action·저장/오더/디버그/메뉴
│           ├── i18n/ko.json, en.json         # 문자열 리소스 (MVP는 ko)
│           └── ReviewArtifactModal.tsx       # PM 결재 모달 ([Approve & Merge] / [Request Revision] / [Reject])
└── unity-template/Assets/Editor/             # 대상 Unity 프로젝트에 설치할 에디터 헬퍼 스크립트
    ├── AIStudioBuildRunner.cs                # 검수용 Player 빌드 진입점
    └── AIStudioSpriteImporter.cs             # 픽셀 아트 & manifest 자동 슬라이서
# unity-template/Assets/Review/AIStudioCapture.cs — Player 시나리오 및 프레임 녹화
```

### ② 프로젝트별 사무실·직원 데이터, 코드맵, 이력 인덱스 및 오더 핸드오프 폴더
```text
{bridge-data}/
├── bridge.db                     # SQLite 본 DB (+ bridge.db-wal, -shm). 스키마는 §7.1
├── office-assets/                # 사용자가 업로드한 커스텀 사무실 배경/가구 PNG 보관소
└── {workspaceId}/
    ├── repo-map.json             # 대상 프로젝트의 스크립트·프리팹·씬·생성 스프라이트 경량 구조 인덱스
    └── orders/
        └── ORD-20261208-01/
            ├── 00_order.json         # PM 원본 지시, 트랙, executionPlan 스냅샷 (DB 장애 대비 감사 사본)
            ├── 01_plan_codex.md      # [PLANNER] 기획서 및 캐릭터 모션 상태 명세
            ├── 02_design_grok/       # [DESIGNER + sprite-gen] 디자인 산출물 디렉터리
            │   ├── base.png
            │   ├── run/
            │   ├── sprite-sheet-alpha.png
            │   ├── manifest.json
            │   └── previews/{state}.gif
            ├── 03_dev_antigravity/   # [DEVELOPER + Unity CLI] 개발 및 검증 산출물 디렉터리
            │   ├── result.json
            │   ├── unity_player.log
            │   ├── frames/
            │   └── play_capture.mp4
            ├── 04_extra_roles/       # [QA_TESTER / SOUND_AUDIO / LEVEL_BALANCE / CUSTOM] 산출물
            │   └── {roleId}_{staffId}.md
            └── summary.json          # 오더 완료/검수 시 생성되는 최종 처리 결과 리포트 (DB에도 요약 저장)
# 실시간 상태·노드 메트릭·이력 인덱스는 파일이 아닌 SQLite(orders, order_nodes)가 단일 진실 원천
```

---

## 3. 개발 직군 카탈로그, 사무실 실시간 오버레이 및 결재 상태 스키마

### ① 표준 직군 카탈로그 및 추천 규칙 (`packages/shared-types/src/roleCatalog.ts`)
```typescript
export type ProjectType = "UNITY_GAME" | "WEB_APP" | "MONOREPO_FULLSTACK" | "GENERAL_APP";
export type RepoLayout = "SINGLE" | "MONOREPO";

export interface MonorepoPackageInfo {
  name: string;
  path: string; // repo root 기준 상대 경로 (예: "apps/web", "apps/api", "packages/shared-types")
  role: "frontend" | "backend" | "shared" | "other";
  scripts: string[];
}

export interface ProjectTypeProfile {
  type: ProjectType;
  label: string;
  category: "GAME" | "GENERAL";
  requiresUnity: boolean;
  requiresGraphicsSession: boolean;
  recommendedRoles: BuiltInRoleId[];
  defaultAllowedPathsByRole: Partial<Record<BuiltInRoleId, string[]>>;
  verificationKind: "UNITY_CAPTURE" | "WEB_TEST" | "TEST_REPORT";
}

export type BuiltInRoleId =
  | "PLANNER"
  | "DEVELOPER"
  | "BACKEND_DEV"
  | "FRONTEND_DEV"
  | "DESIGNER"
  | "QA_TESTER"
  | "SOUND_AUDIO"
  | "LEVEL_BALANCE"
  | "RECORDER";

// 사용자 정의 직군은 roleId = "CUSTOM" + staff.customRoleName/stageHook 으로 표현 (ROLE_CATALOG 배열에는 템플릿 항목만 포함)
export type RoleId = BuiltInRoleId | "CUSTOM";

// 오더 상태 (GDD 표시명: 대기중/진행중/결재대기/수정재작업/완료/실패/반려/취소)
export type OrderStatus =
  | "QUEUED" | "PLANNING" | "PLAN_REVIEW" | "PRODUCING" | "INTEGRATING" | "VERIFYING"
  | "REVIEW_READY" | "REVISING" | "MERGING" | "ON_HOLD"
  | "DONE" | "REJECTED" | "FAILED" | "CANCELLING" | "CANCELLED";

export type NodeStatus = "PENDING" | "RUNNING" | "WAITING_PM" | "DONE" | "REVISING" | "FAILED" | "SKIPPED";

export interface OrderFlowNode {
  nodeId: string; orderId: string; seq: number;
  roleId: RoleId; staffId?: string; engine?: AgentEngineType;
  stageHook: PipelineStageHook | "PM_GATE" | "RECORD" | "MERGE";
  status: NodeStatus; attempt: number;
  startedAt?: string; finishedAt?: string; durationMs?: number;
  errorCode?: string; included: boolean;
}

export interface RevisionRequestPayload {
  commandId: string; expectedRevision: number;
  targetNodeId: string;   // 이 노드 + 후속 PRODUCE/INTEGRATING 노드 + VERIFYING 재실행, 앞선 노드는 재사용
  feedback: string;
}

export interface OrderResultSummary {
  orderId: string; track: OrderTrackType; finalStatus: OrderStatus;
  checklist: { text: string; done: boolean }[];
  filesChanged: number; linesAdded: number; linesRemoved: number;
  candidateSha?: string; mergedSha?: string;
  artifacts: { artifactId: string; kind: string; availability: "AVAILABLE" | "EXPIRED" }[];
  revisions: { attempt: number; feedback: string; at: string }[];
}

export type OrderTrackType = "FULL" | "DEV" | "ASSET_DESIGN" | "DIRECT";

export type PipelineStageHook =
  | "PRE_PLAN"      // 기획 전 데이터/밸런스 초안
  | "PLAN"          // 메인 기획 명세 작성
  | "PRODUCE"       // 코드·아트·사운드 순차 생산 (차후 병렬 옵션 지원 예정)
  | "POST_PRODUCE"  // 생산 직후 밸런스/에셋 1차 점검
  | "VERIFY"        // Unity 빌드 및 플레이 녹화
  | "POST_VERIFY";  // 녹화 영상·로그 기반 QA/코드 리뷰 검수

export type AgentEngineType = "codex-cli" | "antigravity" | "grok-build" | "claude-code" | "custom-cli";

export interface RoleCatalogDefinition {
  roleId: BuiltInRoleId;
  defaultTitle: string;
  description: string;
  defaultStageHook: PipelineStageHook;
  defaultTracks: OrderTrackType[]; // 직원 등록 시 자동 편입될 기본 트랙 목록
  allowedStageHooks?: PipelineStageHook[]; // 사용자가 stageHook을 바꿀 수 있는 범위 (예: LEVEL_BALANCE는 PRE_PLAN/POST_PRODUCE)
  recommendedEngine: AgentEngineType;
  alternativeEngines: AgentEngineType[];
  recommendationReason: string;
  defaultResponsibilityTemplate: string;
  defaultAllowedPaths?: string[];
  badgeColor: string;
}

export const ROLE_CATALOG: RoleCatalogDefinition[] = [
  {
    roleId: "PLANNER",
    defaultTitle: "기획자",
    description: "기능 명세서(PRD), 캐릭터 상태(idle/walk/attack) 정의 및 작업 분해",
    defaultStageHook: "PLAN",
    defaultTracks: ["FULL", "DEV"],
    recommendedEngine: "codex-cli",
    alternativeEngines: ["claude-code", "antigravity"],
    recommendationReason: "구조화된 마크다운 기획서 작성과 명확한 태스크 분해에 가장 효율적입니다.",
    defaultResponsibilityTemplate: "기능 요구사항을 분석해 명확한 구현 스펙과 에셋 상태 목록을 작성합니다. 소스 코드는 직접 수정하지 않습니다.",
    badgeColor: "#3B82F6"
  },
  {
    roleId: "DEVELOPER",
    defaultTitle: "개발자",
    description: "Unity C#/코드 구현, 스프라이트 임포트 및 컴파일 확인 (플레이 녹화는 RECORDER 담당)",
    defaultStageHook: "PRODUCE",
    defaultTracks: ["FULL", "DEV", "ASSET_DESIGN"],
    recommendedEngine: "antigravity",
    alternativeEngines: ["codex-cli", "claude-code"],
    recommendationReason: "로컬 프로젝트 탐색, 멀티파일 코드 수정 및 Unity CLI 빌드·검증 연계에 최적화되어 있습니다.",
    defaultResponsibilityTemplate: "기획서와 디자인 산출물을 바탕으로 게임 로직을 구현하고 Unity 컴파일 확인까지 수행합니다. 플레이 녹화는 수행하지 않습니다.",
    defaultAllowedPaths: ["Assets/Scripts/**", "Assets/Prefabs/**", "Assets/Scenes/**"],
    badgeColor: "#10B981"
  },
  {
    roleId: "DESIGNER",
    defaultTitle: "디자이너 (아트)",
    description: "캐릭터 원화 및 sprite-gen CLI 기반 투명 알파 스프라이트 아틀라스·GIF 생성",
    defaultStageHook: "PRODUCE",
    defaultTracks: ["FULL", "ASSET_DESIGN"],
    recommendedEngine: "grok-build",
    alternativeEngines: ["codex-cli"],
    recommendationReason: "비주얼 콘셉트 도출과 sprite-gen 아틀라스/모션 루프 생성 파이프라인에 가장 적합합니다.",
    defaultResponsibilityTemplate: "캐릭터 외형 원화를 생성하고 sprite-gen 파이프라인을 통해 스프라이트 시트와 상태별 루프 GIF를 제작합니다.",
    defaultAllowedPaths: ["Assets/Sprites/**"],
    badgeColor: "#F59E0B"
  },
  {
    roleId: "QA_TESTER",
    defaultTitle: "QA / 테스터",
    description: "엣지 케이스 도출, Unity 실행 로그 및 플레이 녹화 영상 결함 검수 리포트 작성",
    defaultStageHook: "POST_VERIFY",
    defaultTracks: ["FULL", "DEV"],
    recommendedEngine: "antigravity",
    alternativeEngines: ["codex-cli", "claude-code"],
    recommendationReason: "Unity 실행 로그와 코드 변경점을 대조하여 버그와 누락 케이스를 찾아내는 데 유리합니다.",
    defaultResponsibilityTemplate: "Unity 실행 로그와 수정된 코드 내역을 분석해 잠재적 버그와 예외 케이스 검수 리포트를 작성합니다.",
    badgeColor: "#8B5CF6"
  },
  {
    roleId: "SOUND_AUDIO",
    defaultTitle: "사운드 / 오디오",
    description: "BGM·효과음(SFX) 연출 명세, 오디오 에셋 생성 및 Unity 오디오 이벤트 매핑",
    defaultStageHook: "PRODUCE",
    defaultTracks: ["FULL", "ASSET_DESIGN"],
    recommendedEngine: "grok-build",
    alternativeEngines: ["codex-cli"],
    recommendationReason: "장면 분위기에 맞는 사운드 연출 기획과 미디어 에셋 생성 작업에 효율적입니다.",
    defaultResponsibilityTemplate: "씬과 액션에 필요한 BGM/SFX 명세를 정의하고 오디오 리소스 및 적용 가이드를 작성합니다.",
    defaultAllowedPaths: ["Assets/Audio/**"],
    badgeColor: "#EC4899"
  },
  {
    roleId: "RECORDER",
    defaultTitle: "녹화 / 검증 캡처",
    description: "후보 커밋의 Unity 빌드, Standalone Player 실행, 플레이 녹화(MP4)와 result.json 생성",
    defaultStageHook: "VERIFY",
    defaultTracks: ["FULL", "DEV", "ASSET_DESIGN"],
    recommendedEngine: "codex-cli",
    alternativeEngines: ["claude-code", "antigravity"],
    recommendationReason: "빌드·실행·녹화 자동화 스크립트를 작성하고 실행하는 작업에 적합합니다. (Codex가 녹화까지 수행)",
    defaultResponsibilityTemplate: "지정된 후보 커밋에서 Unity Standalone Player를 빌드·실행하고 고정 시나리오를 녹화해 MP4와 result.json을 지정 폴더에 저장합니다. 게임 코드는 수정하지 않습니다.",
    defaultAllowedPaths: ["Assets/Review/**", "{orderDir}/03_record/**"],
    badgeColor: "#F97316"
  },
  {
    roleId: "LEVEL_BALANCE",
    defaultTitle: "레벨 / 밸런스",
    description: "스테이지 배치, 캐릭터 스탯·전투 수치 테이블(JSON/CSV) 설계 및 밸런스 검증",
    defaultStageHook: "PRE_PLAN",
    allowedStageHooks: ["PRE_PLAN", "POST_PRODUCE"],
    defaultTracks: ["FULL"],
    recommendedEngine: "codex-cli",
    alternativeEngines: ["claude-code", "antigravity"],
    recommendationReason: "정형화된 수치 데이터(JSON/CSV) 설계와 밸런스 수식 검증에 뛰어난 성능을 보입니다.",
    defaultResponsibilityTemplate: "게임 난이도와 캐릭터/아이템 수치 테이블을 설계하고 JSON 데이터 스펙을 정의합니다.",
    defaultAllowedPaths: ["Assets/Data/**"],
    badgeColor: "#14B8A6"
  }
];
```

### ② 사무실 실시간 전광판, 직원 책상 작업 말풍선 및 PM 결재 오버레이 스키마 (`shared-types`)
```typescript
export type ExecutionMode = "SEQUENTIAL" | "PARALLEL";

export interface ExecutionModeOptionMeta {
  mode: ExecutionMode;
  label: string;
  available: boolean;
  statusBadge?: string; // PARALLEL의 경우 "개발 전 · 차후 업데이트 예정"
}

export const EXECUTION_MODE_OPTIONS: ExecutionModeOptionMeta[] = [
  { mode: "SEQUENTIAL", label: "순차 실행 (기본)", available: true },
  {
    mode: "PARALLEL",
    label: "병렬 실행",
    available: false,
    statusBadge: "개발 전 · 차후 업데이트 예정"
  }
];

// 사무실 배경 화면(OfficeSceneView)에 실시간 바인딩되는 라이브 상태 모델
export interface OfficeLiveOverlayState {
  workspaceId: string;
  activeOrder?: {
    orderId: string;
    title: string;
    track: OrderTrackType;
    status: OrderStatus;
    progressPercent: number;    // 0 ~ 100 (사무실 벽면 전광판 게이지용)
    startedAt: string;          // ISO8601 (프론트엔드에서 실시간 경과 시간 타이머 계산)
    finishedAt?: string;
    completedBannerVisible: boolean; // DONE 도달 시 사무실 벽면에 완료 배너 표시
  };
  queuedOrderCount: number;     // 대기열 건수 표시
  deskLiveStatus: Record<string, {
    staffId: string;
    roleTitle: string;
    workState: "IDLE" | "WORKING" | "DONE_STEP" | "WAITING_PM" | "ERROR";
    currentTaskBubble: string;  // 책상 위 한 줄 말풍선 (예: "sprite-gen walk 행 생성 중...")
    stepStartedAt?: string;     // 현재 단계 경과 시간 계산용
  }>;
  pmApprovalGate?: {
    gateType: "PLAN_REVIEW" | "REVIEW_READY"; // OrderStatus와 동일 명칭
    orderId: string;
    attemptId: string;
    expectedRevision: number;   // 명령 전송 시 낙관적 락 값으로 사용
    commandIdSeed: string;
    title: string;
    summaryText: string;
    candidateSha?: string;
    revisionTargetNodes: { nodeId: string; label: string }[]; // [수정 요청] 선택용 노드 목록
    reminder?: boolean;         // 30분마다 true로 전송되어 알림 재표시
    onHold?: boolean;           // ON_HOLD 상태면 [재개] 버튼 표시
  };
  failure?: {                   // FAILED 시 전광판·PM 책상 버튼용 (GDD §7 ②)
    orderId: string; nodeId: string; errorCode: string; oneLine: string; retryable: boolean;
  };
}
```

### ③ 사무실 화면 내 실시간 동기화 및 PM 결재 처리 흐름
1. **역할별 실시간 작업 내용 & 경과 시간 전파:**
   * `aopEngine.ts`가 특정 직군 노드를 실행하면 해당 직원의 `deskLiveStatus[staffId]`에 역할에 맞는 구체적 진행 문구(예: `PLANNER` → `"기능 스펙 및 태스크 분해 중"`, `DESIGNER` → `"sprite-gen 아틀라스 추출 중"`, `DEVELOPER` → `"코드 구현 및 Unity 녹화 중"`)와 `stepStartedAt`을 기록해 WebSocket(`OFFICE_LIVE_UPDATED`)으로 전송합니다.
   * 상단 `OfficeSceneView`의 벽면 전광판에는 `progressPercent`와 `startedAt` 기반 실시간 경과 타이머가 표시되고, 오더가 `DONE`으로 끝나면 `completedBannerVisible: true`로 전환되어 완료 상태와 총 소요 시간을 사무실 배경 위에 표시합니다.
2. **PM 책상 위 결재 버튼 오버레이 (`PmDeskApprovalPopover.tsx`):**
   * 오더가 `PLAN_REVIEW` 또는 `REVIEW_READY` 상태가 되면 `pmApprovalGate` 페이로드가 채워지고, 사무실 화면 내 **`slot-pm` 좌표 위에 결재 알림 카드와 즉시 처리 버튼**이 렌더링됩니다.
   * PM 책상 버튼 클릭 시 기존 WebSocket 오더 명령(`APPROVE_PLAN`, `APPROVE_MERGE`, `REQUEST_REVISION`, `REJECT_ORDER`)을 그대로 호출하므로 하단 버튼 및 리뷰 모달과 100% 동일한 안전장치가 적용됩니다.

---

## 4. [디자이너] Grok Build + `aldegad/sprite-gen` 파이프라인 설계 (`spriteGenRunner.ts`)

1. **원화 확보 (`base.png`):** 기획서(`01_plan_codex.md`)의 캐릭터 외형 묘사를 바탕으로 Grok 이미지 생성(또는 기존 참조 이미지)으로 `02_design_grok/base.png`를 준비합니다.
2. **초기화 (`prepare`):**
   ```bash
   sprite-gen prepare \
     --out-dir {orderDir}/02_design_grok/run \
     --character-id {charId} \
     --base-image {orderDir}/02_design_grok/base.png
   ```
3. **상태별 행 생성 (`gen-set`):**
   ```bash
   sprite-gen gen-set \
     --run-dir {orderDir}/02_design_grok/run \
     --provider codex
   ```
4. **크로마키 제거 및 프레임 추출 (`extract`):**
   ```bash
   sprite-gen extract --run-dir {orderDir}/02_design_grok/run
   ```
5. **런타임 아틀라스 및 QA GIF 베이크 (`compose-atlas`):**
   ```bash
   sprite-gen compose-atlas --run-dir {orderDir}/02_design_grok/run
   ```
   * **산출물 복사 및 리턴:** 생성된 `sprite-sheet-alpha.png`, `manifest.json`, 상태별 QA GIF를 `02_design_grok/`에 저장합니다. 실제 행 생성 제공자(`provider`)와 도구 버전, 담당 직원 ID(`staffId`)를 오더 메타데이터에 기록합니다. QA GIF는 추출된 프레임을 manifest의 순서와 FPS로 인코딩하여 `previews/{state}.gif`에 저장합니다. 활성 개발자가 검증된 PNG와 manifest를 오더 worktree의 `Assets/Sprites/Generated/{charId}/`에 적용합니다.

---

## 5. Unity 빌드·녹화·임포트

### 5.1 오더 작업, 자동 Rebase 및 병합 후보

1. 브릿지는 오더 시작 시 대상 브랜치의 커밋 `baseSha`를 저장하고 `ai/order-{id}` worktree를 만듭니다. 에이전트의 파일 쓰기와 Unity 빌드는 오더별 격리 경로에서 수행합니다. 사용자가 열어 둔 Unity 에디터는 그대로 사용할 수 있습니다.
2. 코드와 프로젝트 에셋 및 Unity `.meta`를 커밋하고 `workSha`를 기록합니다. 대상 브랜치 최신 커밋 위로 작업 커밋을 **`git rebase` 우선 적용**하여 선형 히스토리의 병합 후보 `candidateSha`를 준비합니다. 리베이스 충돌 시 자동 중단 후 PM에게 충돌 해결 또는 재시도를 안내합니다.
3. 후보 커밋 `candidateSha`를 별도의 깨끗한 worktree에 체크아웃해 검증합니다. 영상·로그·검증 상태를 `candidateSha`와 시도 ID에 연결합니다. 프로젝트 잠금이 있으면 해당 경로의 작업을 기다리거나 새 격리 경로에서 재시도합니다.
4. 승인은 `orderId`, `attemptId`, `candidateSha`, 검증 시점의 대상 브랜치 SHA에 연결합니다. 병합 단계에서 브랜치 잠금을 잡고 대상 SHA와 후보 SHA를 재확인한 뒤, 검증한 후보로 fast-forward 방식의 갱신을 수행합니다. 만약 검수 도중 대상 브랜치가 이동했다면 **자동 Rebase 후 검증(`VERIFYING`) 단계만 재실행**해 새 후보 SHA를 생성하고 재승인을 요청합니다.
5. **경로 강제:** 직원의 `allowedPaths` 밖 변경은 오더 종료 전 `git diff --name-only` 사후 검사로 탐지해 해당 노드를 `FAILED(PATH_VIOLATION)` 처리하고 커밋에서 제외합니다.
6. 브릿지가 관리하는 브랜치·worktree만 정리합니다. 사용자 로컬 브랜치의 체크아웃과 미커밋 파일은 작업 범위 밖입니다. 이미 병합한 변경의 되돌리기는 별도 revert 오더로 처리합니다. 열린 에디터 IPC는 후속 선택 사항으로 두며 편의용 미리보기에만 사용합니다.

### 5.2 스프라이트 임포트

- Unity 버전은 대상 프로젝트의 `ProjectSettings/ProjectVersion.txt`로 고정하고, 호환되는 2D Sprite 패키지 버전을 프로젝트 잠금 파일에 기록합니다. Unity 6의 프레임 슬라이싱에는 `ISpriteEditorDataProvider`를 사용합니다.
- `Sprite`, `Multiple`, `Point`, 무압축, mipmap 끔을 적용합니다. PPU와 피벗은 워크스페이스 프로필에서 지정합니다.
- manifest 어댑터는 고정한 `sprite-gen` 버전의 필드를 상태, 프레임 순서, 사각형, FPS, 루프 여부로 정규화합니다. 입력 원점이 좌상단이면 Unity의 좌하단 기준으로 `unityY = atlasHeight - sourceY - height`를 적용합니다. 범위 밖 사각형, 중복 이름, 누락 상태와 잘못된 FPS는 임포트 전에 실패 처리합니다.
- 브릿지는 PNG와 manifest가 모두 준비된 뒤 임포트를 요청합니다. manifest 변경도 재임포트를 유발하며, 내용 해시로 중복 처리를 막습니다. 프레임 이름과 sprite ID는 동일한 상태·프레임에 재사용합니다. 개발 단계에서 클립·Animator·프리팹을 갱신하고 대상 씬에서 적용을 확인합니다.

### 5.3 플레이 녹화 (RECORDER = Codex 수행, 브릿지는 검증)

1. **수행 주체:** `VERIFY` 단계는 `RECORDER` 직원(기본 `codex-cli`)이 수행합니다. 브릿지는 후보 커밋을 깨끗한 worktree에 체크아웃하고 프롬프트(후보 SHA, 검수 씬, 시나리오, 출력 경로, 아래 `result.json` 스키마)를 전달합니다.
2. **Codex가 하는 일:** ① Unity 배치 모드로 검수용 Standalone Player를 빌드 ② 그래픽이 활성화된 Player를 실행해 고정 시나리오 재생(기본 10초, 20FPS, 1280×720) ③ 프레임 또는 화면을 녹화해 H.264/yuv420p MP4로 인코딩 ④ `{orderDir}/03_record/`에 `play_capture.mp4`, `result.json`, `unity_build.log`, `unity_player.log`를 저장합니다. 사용자의 열린 에디터는 건드리지 않습니다.
3. **브릿지의 검증(`recordingVerifier.ts`):** `ffprobe`로 코덱·길이(±1초)·해상도·프레임 수를 확인하고, `result.json`의 `candidateSha`가 현재 후보와 같은지, `status`가 `OK`인지, 로그 파일이 존재하는지 검사합니다. 검증 성공 시에만 결과 경로에 게시하고 아티팩트로 등록합니다.
4. **실패 처리:** `result.json`의 `errorCode`를 그대로 사용합니다(`BUILD_FAILED`, `SCENE_LOAD_FAILED`, `CAPTURE_TIMEOUT`, `ENCODE_FAILED`). 파일이 없거나 형식이 맞지 않으면 `CAPTURE_INVALID`, 디스크 상한 초과는 `DISK_LIMIT`입니다. 실패 결과는 시도별 경로에 진단용으로만 남깁니다.
5. **샌드박스:** Unity Player 실행과 `Library` 캐시 접근 때문에 RECORDER만 `--sandbox danger-full-access`로 실행합니다(§9). 대신 ① 로컬 신뢰 PC 한정, ② 작업 디렉터리는 오더 worktree, ③ 종료 후 `git diff --name-only`로 `allowedPaths` 밖 변경 검사, ④ 프로세스 트리 타임아웃 종료를 적용합니다. 플랫폼이 허용하면 `workspace-write`와 `--add-dir`로 필요한 폴더만 열어 위험을 줄입니다.
6. **`result.json` 스키마**
```json
{ "status": "OK|FAILED", "errorCode": null, "candidateSha": "a1b2c3d",
  "unityVersion": "6000.0.x", "scene": "Assets/Scenes/Review.unity",
  "video": { "path": "play_capture.mp4", "durationSec": 10, "fps": 20, "width": 1280, "height": 720 },
  "logs": { "build": "unity_build.log", "player": "unity_player.log" },
  "startedAt": "ISO8601", "finishedAt": "ISO8601" }
```
7. **Unity `Library` 캐시:** 워크스페이스마다 기준 `Library` 캐시를 두고 새 worktree에 복사해 첫 임포트 시간을 줄입니다. 캐시가 손상되면 재생성합니다.
---

### 5.4 프로젝트 종류별 검증(`VERIFY`) 분기 (v3.7 신규)

| `projectType` | `VERIFY` 단계 수행 내용 | 브릿지 검증 기준 |
| :--- | :--- | :--- |
| **`UNITY_GAME`** | `RECORDER`(Codex)가 Unity 빌드 → Standalone Player 10초 녹화 → `play_capture.mp4` + `result.json` 생성 | `recordingVerifier.ts`가 `ffprobe` + `candidateSha` + 로그 검사 |
| **`WEB_APP`** | `RECORDER` 또는 `DEVELOPER`가 `typecheck`·`build`·단위/E2E 테스트(선택적 브라우저 스크린샷) 실행 후 `result.json`·`test_output.log` 생성 | `result.json`의 `status==="OK"`, `candidateSha` 일치, 테스트 로그 존재 확인 (MP4·Unity 불필요) |
| **`GENERAL_APP`** | 빌드·린트·자동 테스트 실행 후 `result.json`·`test_output.log` 생성 | `result.json`의 `status==="OK"`, `candidateSha` 일치, 테스트 로그 존재 확인 (MP4·Unity 불필요) |

---

## 6. 오더 상태와 복구

| 트랙 | 정상 경로 (`executionPlan`의 `included: true` 단계를 FIFO 큐에서 순차 실행) |
|---|---|
| Full | QUEUED → [PRE_PLAN] → PLANNING → [PLAN_REVIEW] → PRODUCING(순차) → [POST_PRODUCE] → INTEGRATING → VERIFYING → [POST_VERIFY] → REVIEW_READY → MERGING → DONE |
| Dev | QUEUED → [PLANNING → PLAN_REVIEW(`requirePlanApproval` 적용, 기획 칩 ON일 때)] → PRODUCING → VERIFYING → [POST_VERIFY] → REVIEW_READY → MERGING → DONE |
| Asset-Design | QUEUED → PRODUCING(아트 → 사운드 순차) → INTEGRATING → VERIFYING → [POST_VERIFY] → REVIEW_READY → MERGING → DONE |
| Direct | QUEUED → PRODUCING → DONE (저장소 변경 없음). 저장소 변경이 생기면 PRODUCING → VERIFYING → REVIEW_READY → MERGING → DONE (Dev Track 검증·결재와 동일) |

- `PLAN_REVIEW`에서는 검토한 기획 리비전에 대해 PM이 결재합니다(`workspaces.require_plan_approval` 기본 `1`, 오더 단위로 끌 수 있음). 반려 시 `REJECTED`로 전이합니다.
- `VERIFYING`은 후보 커밋의 빌드·시나리오·MP4 검증과 로그 게시가 성공했을 때 `POST_VERIFY`(QA 직군 포함 시) 또는 `REVIEW_READY`로 전이합니다.
- `REVIEW_READY`에서는 **① 승인(`MERGING` → `DONE`)**, **② 부분 수정 요청(`REVISING` → 지정 노드 및 후속 `PRODUCE`·`INTEGRATING` 노드 재실행 → `VERIFYING` → `REVIEW_READY`, 앞선 노드 결과는 재사용)**, **③ 반려(`REJECTED`)** 세 가지 전이를 지원합니다.
- 브릿지는 단일 작성자로 상태를 원자적으로 저장합니다. 상태 리비전, 시도 ID, 작업 프로세스 정보, 플로우 노드 메트릭(`OrderFlowNode[]`), 단계별 산출물과 해시를 기록합니다. 동일 명령 ID의 재전송은 기존 결과를 돌려줍니다.
- 실패 시 `FAILED`에 단계·오류 코드·재시도 가능 여부를 기록합니다. 재시도는 검증된 입력을 재사용하고 새 시도 ID로 실패 단계부터 실행합니다. 자동 재시도는 일시 오류에 한해 단계당 1회로 제한합니다.
- **타임아웃:** 에이전트 단계는 기본 20분(직원별 `timeoutSec`로 조정), 오더 전체는 기본 2시간(결재 대기·`ON_HOLD` 시간 제외)을 넘으면 `FAILED(STEP_TIMEOUT)`로 기록합니다.
- **`ON_HOLD`·실패 전이 규칙:** `ON_HOLD`는 `PLAN_REVIEW`/`REVIEW_READY`에서만 진입하고 `RESUME_ORDER`로 원래 상태에 복귀합니다. 어느 단계에서든 `FAILED`가 되면 실패 노드만 `RETRY_ORDER` 명령으로 새 시도 ID로 다시 실행하며, `PREFLIGHT_FAILED`는 상태가 아니라 오더 시작(`QUEUED` 승격) 거부 사유(오류 코드)입니다. 허용 전이 전체도는 GDD §7 ④를 따릅니다.
- 취소 시 `CANCELLING`을 저장하고 관리 중인 프로세스 종료를 확인한 다음 `CANCELLED`로 전이합니다. 브랜치 갱신이 시작된 경우 먼저 반영 여부를 확인합니다. 재시작 중 활성 작업은 프로세스·산출물·브랜치 기록과 대조하여 복구합니다.

---

## 7. 저장소와 미디어 보관

| 데이터 | 위치와 보관 |
|---|---|
| 코드·Unity 최종 에셋·manifest·.meta | 오더 worktree에서 버전 관리하고 승인 대상 커밋에 포함 |
| 프로젝트·사무실·직원·오더·플로우 노드·결재·산출물 메타 | **SQLite `bridge.db`** (브릿지 데이터 디렉터리, 대상 저장소 외부) 영구 보관 |
| 코드맵(`repo-map.json`), 커스텀 에셋, 오더 원문·기획서·결과 리포트(`summary.json`) | 브릿지 데이터 디렉터리 파일로 계속 보관 (DB에는 경로·해시만 저장) |
| PNG 프리뷰·GIF·MP4·상세 로그·실패 프레임·중간 run | 오더 종료 후 7일 보관. 성공 프레임은 MP4 검증·게시 직후 삭제 |

정리는 브릿지 기동 시와 매일, 그리고 종료 상태 전환 시 수행합니다. 종료 상태는 `DONE`, `REJECTED`, `FAILED`, `CANCELLED`입니다. 현재 작업, 대기열(`QUEUED`), 결재 대기(`PLAN_REVIEW`, `REVIEW_READY`), 수정 재작업(`REVISING`), 보류(`ON_HOLD`) 중인 오더는 제외합니다. 삭제된 미디어는 `summary.json` 및 기록에서 `EXPIRED` 상태로 표시합니다. 빌드 디렉터리와 캐시도 브릿지 관리 경로에 두고 용량 제한을 설정합니다. 기존 프로젝트에 남은 `.ai-office/` 임시 경로는 저장소에서 무시되도록 설정합니다.

---

### 7.1 SQLite 스키마 (`bridge.db`)

- 연결 시 `PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;`를 적용하고, 쓰기는 브릿지 프로세스 단일 작성자가 `BEGIN IMMEDIATE` 트랜잭션으로 수행합니다. 스키마 버전은 `PRAGMA user_version`으로 관리하며 `migrations/NNNN_*.sql`을 기동 시 순차 적용합니다. 상태 전이는 "상태 UPDATE + `order_events` INSERT"를 한 트랜잭션에 묶습니다.
- 시각은 ISO8601 TEXT(UTC), JSON 컬럼은 TEXT(`json_valid` CHECK)로 저장합니다. 일 1회 `VACUUM INTO`로 백업본을 만들어 최근 7개를 유지합니다.

```sql
CREATE TABLE workspaces (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, repo_path TEXT NOT NULL, target_branch TEXT NOT NULL,
  project_type TEXT NOT NULL DEFAULT 'UNITY_GAME' CHECK (project_type IN ('UNITY_GAME','WEB_APP','MONOREPO_FULLSTACK','GENERAL_APP')),
  repo_layout TEXT NOT NULL DEFAULT 'SINGLE' CHECK (repo_layout IN ('SINGLE','MONOREPO')),
  monorepo_packages_json TEXT,
  theme_id TEXT NOT NULL, room_capacity INTEGER NOT NULL CHECK (room_capacity IN (4,6,8)),
  require_plan_approval INTEGER NOT NULL DEFAULT 1, execution_mode TEXT NOT NULL DEFAULT 'SEQUENTIAL',
  hold_after_sec INTEGER NOT NULL DEFAULT 86400, hold_action TEXT NOT NULL DEFAULT 'HOLD' CHECK (hold_action IN ('HOLD','REJECT')),
  created_at TEXT NOT NULL
);
CREATE TABLE office_layout (
  workspace_id TEXT PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
  background_asset_id TEXT, layout_json TEXT NOT NULL CHECK (json_valid(layout_json)), updated_at TEXT NOT NULL
);
CREATE TABLE staff (
  id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name TEXT NOT NULL, role_id TEXT NOT NULL, custom_role_name TEXT, stage_hook TEXT NOT NULL,
  engine TEXT NOT NULL, responsibility TEXT, allowed_paths_json TEXT, enabled_tracks_json TEXT NOT NULL,
  timeout_sec INTEGER NOT NULL DEFAULT 1200, desk_slot TEXT,
  state TEXT NOT NULL CHECK (state IN ('ACTIVE','BENCH'))
);
-- 직군당 ACTIVE 1명 보장 (CUSTOM은 제외)
CREATE UNIQUE INDEX ux_staff_active_role ON staff(workspace_id, role_id)
  WHERE state='ACTIVE' AND role_id <> 'CUSTOM';
CREATE TABLE orders (
  id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  title TEXT NOT NULL, instruction TEXT NOT NULL, track TEXT NOT NULL, status TEXT NOT NULL,
  status_revision INTEGER NOT NULL DEFAULT 0, queue_seq INTEGER, attempt INTEGER NOT NULL DEFAULT 1,
  execution_plan_json TEXT NOT NULL CHECK (json_valid(execution_plan_json)),
  base_sha TEXT, work_sha TEXT, candidate_sha TEXT, merged_sha TEXT, target_sha_at_verify TEXT,
  error_code TEXT, progress_percent INTEGER NOT NULL DEFAULT 0, held_from_status TEXT, awaiting_since TEXT,
  created_at TEXT NOT NULL, started_at TEXT, finished_at TEXT, summary_json TEXT
);
CREATE INDEX ix_orders_ws_status ON orders(workspace_id, status, created_at DESC);
CREATE TABLE order_nodes (
  id TEXT PRIMARY KEY, order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL, role_id TEXT NOT NULL, staff_id TEXT REFERENCES staff(id) ON DELETE SET NULL,
  stage_hook TEXT NOT NULL, status TEXT NOT NULL, attempt INTEGER NOT NULL DEFAULT 1, included INTEGER NOT NULL DEFAULT 1,
  started_at TEXT, finished_at TEXT, duration_ms INTEGER, error_code TEXT,
  UNIQUE(order_id, seq, attempt)
);
CREATE TABLE approvals (
  id TEXT PRIMARY KEY, order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  gate_type TEXT NOT NULL, attempt_id TEXT NOT NULL, candidate_sha TEXT,
  decision TEXT NOT NULL CHECK (decision IN ('APPROVE','REVISE','REJECT')),
  target_node_id TEXT, feedback TEXT, decided_at TEXT NOT NULL
);
CREATE TABLE artifacts (
  id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  attempt_id TEXT NOT NULL, staff_id TEXT, role_id TEXT, kind TEXT NOT NULL, label TEXT,
  path TEXT NOT NULL, sha256 TEXT, availability TEXT NOT NULL DEFAULT 'AVAILABLE', expires_at TEXT
);
CREATE TABLE chat_messages (       -- PM 대화 패널 (읽기 전용 질의, 코드 변경 지시는 오더로 전환)
  id INTEGER PRIMARY KEY AUTOINCREMENT, workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  staff_id TEXT REFERENCES staff(id) ON DELETE SET NULL, role TEXT NOT NULL CHECK (role IN ('PM','AGENT')),
  body TEXT NOT NULL, attachment_artifact_id TEXT, converted_order_id TEXT, created_at TEXT NOT NULL
);
CREATE TABLE commands (            -- 명령 ID 멱등성
  command_id TEXT PRIMARY KEY, order_id TEXT, type TEXT NOT NULL, result_json TEXT, created_at TEXT NOT NULL
);
CREATE TABLE order_events (        -- 감사·로그 타임라인 (상세 로그 본문은 파일)
  id INTEGER PRIMARY KEY AUTOINCREMENT, order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  at TEXT NOT NULL, type TEXT NOT NULL, from_status TEXT, to_status TEXT, message TEXT
);
```

- **낙관적 락:** 모든 명령은 `UPDATE orders SET status=?, status_revision=status_revision+1 WHERE id=? AND status_revision=? AND status=?`로 적용하고 변경 행 수가 0이면 `409 STALE_REVISION`을 반환합니다. 동일 `command_id`는 `commands.result_json`을 그대로 돌려줍니다(INSERT 충돌 시 기존 결과 반환).
- **Swap/등록 트랜잭션:** 같은 `role_id`의 신규 `ACTIVE` 등록·교체는 한 트랜잭션에서 ① 기존 `ACTIVE`→`BENCH` UPDATE ② 신규 `ACTIVE` INSERT/UPDATE 순서로 수행해 부분 유니크 인덱스 위반을 피하고, 진행·대기 중인 오더에 배정된 직원의 교체는 현재 노드 완료 후 적용합니다.
- **큐:** 워크스페이스별 `queue_seq` 오름차순의 `QUEUED` 오더 중 `RUNNING 계열` 상태가 없을 때만 1건 승격합니다(승격은 단일 트랜잭션).
- **재시작 복구:** 기동 시 `CANCELLING`·`PRODUCING`·`VERIFYING`·`MERGING` 등 활성 상태 오더를 `order_events`와 프로세스·브랜치 기록에 대조해 복구합니다.
- **정리:** 미디어 만료 시 `artifacts.availability='EXPIRED'`로 갱신하고, 오더·노드·승인 행은 영구 보존합니다.

---

## 8. 브릿지와 대시보드 계약 (API & WebSocket)

### ① 보안 및 미디어 서빙
- 로컬 MVP는 루프백에 바인딩하고 UI, HTTP 및 WebSocket을 동일 오리진으로 제공합니다. 세션 인증과 오리진 검사 세부는 §10을 따릅니다. 로그에는 자격 증명을 기록하지 않습니다.
- 브라우저에는 `/artifacts/{artifactId}` 상대 URL을 반환합니다. 서버는 워크스페이스 접근 권한을 검사하고 등록된 ID만 파일로 해석합니다. MP4는 Range 요청을 지원합니다. 모바일 접속을 활성화할 때는 실제 접속 주소와 HTTPS/WSS, 인증된 세션을 함께 구성합니다.

### ② 직군 카탈로그, 사무실, 직원, 순차 큐 및 오더 이력·수정 요청 REST API
| 메서드 & 엔드포인트 | 설명 |
| :--- | :--- |
| `GET /api/system/preflight?projectType=` | 프로젝트 종류(`UNITY_GAME`/`WEB_APP`/`GENERAL_APP`)에 맞춰 환경 점검 (`WEB_APP`·`GENERAL_APP`은 Unity·그래픽 세션 제외) (§11 ③) |
| `POST /api/session` | 부트스트랩 토큰 교환 → 세션 쿠키 발급 (§10) |
| `GET /api/roles` | 표준 개발 직군 카탈로그, 추천 에이전트 매트릭스 및 `defaultTracks` 조회 |
| `GET /api/workspaces` | 등록된 전체 프로젝트(워크스페이스) 목록 조회 |
| `POST /api/workspaces` | 새 프로젝트(`projectType`, `repoLayout`, `roomCapacity`, `themeId`) 생성 및 유형별 `repo-map.json`·모노레포 패키지 인덱싱 |
| `PATCH /api/workspaces/:id` | 프로젝트 정보(이름, 종류, 경로, 대상 브랜치, 좌석 수, 기획 결재 게이트) 수정 및 `repo-map.json` 재스캔 |
| `DELETE /api/workspaces/:id` | 프로젝트 삭제 (진행·대기 중인 오더가 있으면 `409 WORKSPACE_HAS_ACTIVE_ORDER`) |
| `GET /api/workspaces/:id/repo-map` | 대상 프로젝트의 최신 경량 코드맵(`repo-map.json`) 조회 및 수동 재스캔(`POST`) |
| `GET /api/workspaces/:id/office` | 특정 프로젝트의 사무실 레이아웃, 소품, 활성/벤치 직원 목록(`office_layout`, `staff`) 조회 |
| `GET /api/workspaces/:id/office/live` | 현재 `OfficeLiveOverlayState` 스냅샷 조회 (WS 연결·재연결 시 초기 동기화) |
| `PUT /api/workspaces/:id/office/layout` | 사무실 꾸미기 결과(테마 변경, 책상 슬롯·가구/소품 위치 배치) 저장 |
| `POST /api/office-assets` | 사용자 커스텀 사무실 배경/가구 PNG 업로드 및 에셋 ID 발급 |
| `POST /api/workspaces/:id/staff` | 신규 직원 등록 (`defaultTracks` 자동 편입, `ACTIVE` 선택 시 동일 `roleId` 기존 직원은 `BENCH` 전환) |
| `PATCH /api/workspaces/:id/staff/:staffId` | 기존 직원의 역할 지시문, 에이전트 엔진, `enabledTracks`, `stageHook` 또는 `ACTIVE`/`BENCH` 스왑 |
| `DELETE /api/workspaces/:id/staff/:staffId` | 직원 제거 (진행/대기 중인 오더에 배정된 직원은 완료 후 삭제 가능) |
| `POST /api/workspaces/:id/orders/preview-plan` | 선택한 트랙에 따른 순차 파이프라인 단계, 칩 토글 후보 및 `EXECUTION_MODE_OPTIONS` 반환 |
| `GET /api/workspaces/:id/orders` | 오더 이력 및 대기열 목록(`orders` 테이블) 조회 (상태 필터 및 검색 쿼리 지원) |
| `GET /api/workspaces/:id/orders/:orderId/flow` | 특정 오더의 상세 플로우 노드 그래프(`OrderFlowNode[]`) 및 단계별 소요 시간·산출물 조회 |
| `POST /api/workspaces/:id/orders/:orderId/revise` | `REVIEW_READY` 상태에서 특정 직군 노드만 지정해 부분 수정 요청(`RevisionRequestPayload`) 실행 |
| `GET /api/workspaces/:id/orders/:orderId/summary` | 완료/검수 오더의 최종 처리 결과 리포트(`OrderResultSummary`) 조회 |
| `GET /api/workspaces/:id/orders/:orderId/logs` | 오더의 상태 타임라인(`order_events`) 및 단계별 CLI 로그(`.log`/`last_message.md`) tail 조회 (실시간 스트리밍은 WS `LOG_LINE` 이벤트) |
| `GET /api/workspaces/:id/chat?staffId=` | PM 대화 내역 조회 (`chat_messages`) |
| `POST /api/workspaces/:id/chat` | PM 질문·지시 전송(이미지 첨부 가능). 읽기 전용 호출이며 저장소를 수정하지 않음. WS `CHAT_MESSAGE` 이벤트로 응답 스트리밍 |
| `POST /api/workspaces/:id/chat/:messageId/to-order` | 대화 지시를 오더로 전환 (`converted_order_id` 기록) |
| `POST /api/workspaces/:id/orders/:orderId/resume` | `ON_HOLD` 오더 재개 (`RESUME_ORDER`) |
| `POST /api/workspaces/:id/orders/:orderId/retry` | `FAILED` 오더의 실패 단계부터 재시도 (`RETRY_ORDER`) |
| `POST /api/workspaces/:id/orders/:orderId/cancel` | 진행·대기·결재대기·보류 오더 즉시 취소 (`CANCEL_ORDER`, 실행 중 프로세스 트리 종료 후 다음 큐 승격) |
| `POST /api/workspaces/:id/orders/:orderId/clone` | 기존 오더 설정을 복사해 새 오더 생성 (`CLONE_ORDER`) |

### ③ 오더 WebSocket 프로토콜 및 아티팩트 규격
- 오더 명령은 생성·승인·부분수정요청(`REQUEST_REVISION`)·반려·재시도·취소·복제(`CLONE_ORDER`)를 지원하고, 명령 ID와 예상 상태 리비전을 받습니다.
- 클라이언트는 WS 연결·재연결 시 `GET /api/workspaces/:id/office/live` 스냅샷(SQLite 기준)을 먼저 받고, 이후 `OFFICE_LIVE_UPDATED` 이벤트를 적용합니다.
- 브릿지는 상태가 바뀔 때마다 `OFFICE_LIVE_UPDATED` (`OfficeLiveOverlayState`) 이벤트를 브로드캐스트하여, **사무실 벽면 전광판(진행률·경과 시간·완료 배너), 각 직원 책상의 실시간 작업 말풍선, PM 책상 위 결재 버튼 오버레이**가 지연 없이 동기화되도록 합니다.
- 미디어는 `SPRITE_ATLAS`, `SPRITE_GIF`, `UNITY_VIDEO_MP4`, `UNITY_LOG`, `ROLE_REPORT_MD`입니다. 공통 필드는 `artifactId`, `workspaceId`, `orderId`, `attemptId`, `staffId`, `roleId`, `kind`, `label`, `url`, `availability`입니다.

---

## 9. 에이전트 어댑터 계약 (v3.4 신규)

```typescript
export interface AgentTask {
  taskId: string; orderId: string; nodeId: string; attemptId: string;
  roleId: RoleId; staffId: string; promptFile: string;   // 브릿지가 조립한 프롬프트(역할+repo-map+이전 노드 산출물+수정 피드백)
  workDir: string;            // ai/order-{id} worktree
  allowedPaths: string[];
  timeoutSec: number;
  env: Record<string, string>; // 화이트리스트 환경변수만 전달
}
export interface AgentResult {
  status: "OK" | "FAILED" | "TIMEOUT" | "CANCELLED";
  errorCode?: string; retryable: boolean;
  outputFiles: string[];      // worktree 기준 상대 경로 (산출물)
  summaryLine: string;        // 책상 말풍선·로그용 한 줄 요약
  logPath: string;
}
export interface AgentAdapter {
  engine: AgentEngineType;
  healthCheck(): Promise<{ ok: boolean; version?: string; message?: string }>;
  run(task: AgentTask, onProgress: (line: string) => void, signal: AbortSignal): Promise<AgentResult>;
}
```

- **호출 방식:** 모든 엔진을 비대화(headless) 모드로 `spawn(shell:false, args[])`로 실행합니다. Windows 명령줄 길이 제한과 쉘 주입을 피하려고 **프롬프트는 파일/표준입력으로 전달**하고, 종료는 `taskkill /T /F`로 프로세스 트리째 수행합니다. 종료 코드 0, 예상 산출물 존재, (RECORDER는) `result.json` 검증을 모두 만족해야 `OK`입니다. 표준 출력의 JSON 이벤트는 엔진별 파서가 한 줄 요약으로 바꿔 `onProgress`에 전달하며, 자격 증명 패턴은 마스킹합니다.

**엔진별 CLI 실행 규격 (`launchSpecs.ts`)** — 공개 문서 기준이며 CLI 버전에 따라 달라질 수 있어 `healthCheck`가 `--help`로 필수 플래그 존재를 확인하고 없으면 `CLI_INCOMPATIBLE`로 막습니다.

| 엔진 | 실행 예시 (작업 디렉터리 = `{workDir}`) | 프롬프트 전달 | 진행/결과 파싱 | 권한·샌드박스 |
| :--- | :--- | :--- | :--- | :--- |
| `codex-cli` | `codex exec --cd {workDir} --skip-git-repo-check --sandbox workspace-write --json --output-last-message {outDir}/last_message.md -` | 표준입력(`-`) | stdout JSONL 이벤트, 최종 응답 파일, 실패 시 마지막 stderr 요약 | 기본 `workspace-write`, 비-Git 폴더 지원(`--skip-git-repo-check`). RECORDER만 `danger-full-access` |
| `claude-code` | `claude -p --output-format stream-json --verbose --allowedTools "Read,Edit,Write,Glob,Grep,Bash(git *)" --permission-mode dontAsk` | 표준입력 | stream-json 이벤트(assistant/tool_use/result) | 허용 도구 화이트리스트 외 자동 거부 |
| `antigravity` | `agy -p "{shortPrompt}" --output-format stream-json --mode auto --sandbox` | 짧은 인자(`Read {promptFile} and perform the task`) | stream-json 이벤트 | `--sandbox` 사용. 사전 1회 로그인 필수. **비-TTY에서 멈춤 사례가 있어 PTY(`ptyRunner.ts`)로 실행**하고 타임아웃을 건다 |
| `grok-build` | `grok --cwd {workDir} --prompt-file {promptFile} --output-format streaming-json --max-turns {N} --always-approve` | `--prompt-file` | streaming-json 이벤트 | `--always-approve`는 오더 worktree 한정 + 사후 경로 검사 필수 |
| `custom-cli` | `bridge.config.json`의 `command`·`args` 템플릿(`{promptFile}`, `{workDir}`, `{outDir}`) | 템플릿 지정 | 줄 단위 원문 | 사용자 책임, `allowedPaths` 사후 검사 동일 적용 |

- **프롬프트 파일(`{promptFile}`):** 프로젝트 종류별 협업 규칙(`Project Rule`: 풀스택은 API·공유 타입 우선, 프론트 전용은 백엔드 수정 금지 등), 역할 지시문, 허용 경로, `targetPackages`, `repo-map.json` 요약, 수정 요청 피드백을 포함합니다.
- **PRODUCE 단계 실행 순서:** `planBuilder.ts`가 `DESIGNER → SOUND_AUDIO → BACKEND_DEV → DEVELOPER → FRONTEND_DEV` 순서를 보장해, 풀스택 프로젝트에서 백엔드 API/공유 타입이 프론트엔드보다 먼저 구현되도록 합니다.
- **미설치 CLI & Windows 경로 폴백 (v3.9):** `spawn` `error` 이벤트(`ENOENT`)를 즉시 잡아 `CLI_NOT_FOUND`를 반환해 무한 대기를 방지합니다. `resolveWindowsExecutable()`은 `where.exe` 실패 시 `agy`의 Windows 기본 설치 경로(`%LOCALAPPDATA%\agy\bin\agy.exe`, `%USERPROFILE%\.gemini\bin\agy.exe`)를 자동 폴백 탐색합니다.
- **원클릭 실행 스크립트:** 루트에 `start.cmd`(실제 CLI), `start-fake.cmd`(Fake 체험), `start.ps1`(자동 빌드 + 1회용 `#token=` URL 브라우저 자동 오픈)을 제공합니다.
- **에이전트 기대 산출물:** 각 노드는 `{orderDir}/{NN}_{role}_{engine}/`에 저장하고, 브릿지는 파일 존재·크기·해시를 검사합니다.
- **환경변수:** 화이트리스트(`PATH`, `HOME`/`USERPROFILE`, 엔진별 로그인 경로)만 전달합니다.
- **강제:** `timeoutSec` 초과 시 `AbortSignal`로 프로세스 트리를 종료하고 `TIMEOUT`을 반환합니다. 종료 후 `git diff --name-only`로 `allowedPaths` 밖 변경을 검사하고 위반 시 `PATH_VIOLATION`입니다.
- `adapterRegistry`는 기동 시 각 어댑터의 `healthCheck`를 수행해 환경 점검 화면(GDD §7 ③)에 결과를 제공합니다.

---

## 10. 인증·보안 세부 (v3.4 신규)

- **세션 부트스트랩:** 브릿지 기동 시 256비트 랜덤 토큰을 생성해 콘솔에 `http://127.0.0.1:{port}/#token=...` 형태로 1회 출력합니다. 프론트는 이를 `POST /api/session`으로 교환해 `HttpOnly; SameSite=Strict` 세션 쿠키를 받고, 토큰은 1회용이며 세션은 기본 12시간 후 만료됩니다.
- **검사:** 모든 REST·WS 연결에 세션 쿠키와 `Origin`·`Host` 헤더를 검사하고 불일치 시 403으로 끊습니다. 변경 요청에는 CSRF 헤더(`X-CSRF-Token`)를 요구합니다.
- **비밀 관리:** 에이전트 API 키는 각 CLI의 자체 로그인을 사용하고 브릿지 DB·로그에 저장하지 않습니다. `bridge.config.json`에 키를 두는 경우 OS 자격 증명 저장소(Windows Credential Manager 등)를 사용합니다.
- **원격 접속(Phase 4):** HTTPS/WSS와 별도 인증 절차가 준비되기 전에는 루프백 외 바인딩을 제공하지 않습니다.

---

## 11. 동시성·결재 만료·실행 환경 (v3.4 신규)

### ① 전역 실행 슬롯
- 워크스페이스별 FIFO 큐는 유지하되, `VERIFYING`/Unity 빌드·녹화와 `sprite-gen` 같은 무거운 작업은 `heavyJobSemaphore`(기본 1, `bridge.config.json`의 `globalHeavyJobLimit`)를 획득해야 시작합니다. 획득 전에는 노드 상태를 `PENDING(WAITING_RESOURCE)`로 표시합니다. 세마포어는 프로세스 메모리에 두고 재시작 시 활성 작업 기록으로 재구성합니다.

### ② 결재 대기 만료(`ON_HOLD`)
- `PLAN_REVIEW`/`REVIEW_READY` 진입 시 `awaiting_since`를 기록합니다. 스케줄러(1분 주기)가 경과가 `workspaces.hold_after_sec`를 넘으면 `held_from_status`에 현재 상태를 보관하고 `ON_HOLD`로 전이합니다(내부 명령, `hold_action='REJECT'`이면 `REJECTED`).
- `ON_HOLD`는 실행 슬롯을 점유하지 않아 큐가 다음 오더로 진행되며 worktree·후보 커밋은 정리 대상에서 제외합니다. `RESUME_ORDER` 명령 시 `held_from_status`로 복귀하며 대상 브랜치가 이동했으면 §5.1의 자동 Rebase → `VERIFYING`을 다시 수행합니다. `OFFICE_LIVE_UPDATED`의 `pmApprovalGate`는 30분마다 `reminder: true`를 실어 알림을 다시 표시합니다.

### ③ Unity 환경 점검
- `GET /api/system/preflight?projectType=`가 프로젝트 종류에 따라 점검 항목을 분기합니다.
  - **`UNITY_GAME`:** `ProjectVersion.txt`의 Unity 설치 여부·버전, 배치 모드 실행 가능 여부(Unity 라이선스 보유 전제), `git`·`ffmpeg`·Python venv, 그래픽 세션, 어댑터 `healthCheck`를 모두 점검합니다.
  - **`WEB_APP` / `GENERAL_APP`:** Unity Editor·그래픽 세션·`ffprobe`는 필수 점검에서 제외하고 `git`, Node.js/Python 런타임, 어댑터 `healthCheck`만 점검합니다. 실패 항목이 있으면 해당 직군의 오더 시작을 `PREFLIGHT_FAILED`로 막습니다.

---

## 12. 데이터 스키마 보충 (v3.4 신규)

### ① `office_layout.layout_json`
```typescript
export interface OfficeLayoutV1 {
  version: 1;
  theme: { themeId: string; backgroundAssetId?: string };
  canvas: { width: 1920; height: 1080 };            // 기준 좌표계(px), 화면에 맞게 스케일
  slots: { slotId: string; kind: "PM" | "STAFF"; x: number; y: number; rotation: 0|90|180|270; staffId?: string }[]; // slot-pm 필수 1개
  props: { propId: string; kind: string; assetId?: string; x: number; y: number; rotation: 0|90|180|270; z: number }[];
  wallBoard: { x: number; y: number; width: number; height: number };
}
```
- 좌표는 `0 ≤ x ≤ width`, `0 ≤ y ≤ height`로 검증하고, `slots` 개수는 `room_capacity + PM 1`을 넘을 수 없습니다. 커스텀 에셋은 PNG/WebP, 5MB 이하, 최대 4096×4096으로 제한합니다.

### ② `repo-map.json`
```json
{ "version": 1, "generatedAt": "ISO8601", "baseSha": "...",
  "scripts": [{ "path": "Assets/Scripts/Player.cs", "types": ["Player"], "hash": "..." }],
  "prefabs": [{ "path": "...", "hash": "..." }], "scenes": [{ "path": "...", "hash": "..." }],
  "generatedSprites": [{ "charId": "...", "atlas": "...", "manifest": "..." }] }
```
- 갱신 시점: 워크스페이스 생성 시, 오더 시작 시(`baseSha` 변경 시만 재스캔), 병합 완료 후, 수동 `POST` 재스캔. 해시 기반 증분 갱신으로 큰 프로젝트의 스캔 시간을 줄입니다.
- **유형별 스캔 규칙(v3.7) & 모노레포 자동 탐지(v3.8):**
  - `UNITY_GAME`은 `Assets/` 하위의 `.cs`·`.prefab`·`.unity`·생성 스프라이트를 인덱싱합니다.
  - `WEB_APP`·`GENERAL_APP`은 저장소 루트의 `.ts`/`.tsx`/`.js`/`.jsx`/`.py`/`.go`/`.rs`/`.cs` 소스를 인덱싱하며, `pnpm-workspace.yaml` / `package.json(workspaces)` / `turbo.json` / `apps/*`·`packages/*` 디렉터리가 존재하면 `repoLayout = "MONOREPO"`와 하위 패키지 목록(`monorepo.packages[]`: `frontend`/`backend`/`shared`)을 자동 추출해 `workspaces.monorepo_packages_json`과 `repo-map.json`에 저장합니다.
  - 모노레포 오더 생성 시 `ExecutionPlan.targetPackages`를 지정하면 프롬프트 조립기(`assemblePrompt`)에 대상 패키지 목록과 해당 패키지의 스크립트를 주입합니다.

### ③ 이벤트·통신 보존
- `OFFICE_LIVE_UPDATED`는 초당 최대 4회로 디바운스하고 상태 전이는 즉시 전송합니다. `order_events`는 종료 오더를 90일 후 요약 행만 남기고 삭제합니다(오더·노드·승인 행은 영구).

---

## 13. 테스트 전략 (v3.4 신규)

| 레벨 | 대상 | 방법 |
| :--- | :--- | :--- |
| 단위 | `planBuilder`, 상태 전이, 낙관적 락, Swap 트랜잭션, manifest 좌표 변환 | Vitest + 임시 SQLite(`:memory:`) |
| 계약 | 어댑터 인터페이스 | 가짜(Fake) CLI 스크립트로 성공/실패/타임아웃/경로 위반 재현 |
| 통합 | 큐→플랜→어댑터→Git 후보→결재→병합 | 샘플 Unity 프로젝트 + Fake 에이전트 |
| 복구 | 강제 종료 후 재시작, `ON_HOLD` 재개, 대상 브랜치 이동 | 자동화 시나리오 |
| E2E | 대시보드 오더→PM 결재→병합 | Playwright |
| 접근성·i18n | 키보드 조작, ARIA(progressbar·live region), reduced-motion, 문자열 리소스 누락 | Playwright + axe-core, i18n 누락 검사기 |
| 녹화 검증 | `recordingVerifier` (정상/코덱 오류/길이 불일치/SHA 불일치/result.json 누락) | 픽스처 MP4 + Vitest |
| CLI 규격 | 엔진별 `healthCheck`의 `--help` 플래그 검사 | Fake CLI + 실제 CLI 수동 점검 |

PoC 합격 기준은 GDD §9 ①의 정량 지표(10회 연속, 완료율 90%, 15분 이내)를 따릅니다.

---

## 14. 구현 단계 및 검증 기준 (지속 고도화 계획)

1. **Step 1 — SQLite·인증·Role Catalog·Workspace & Office Registry 구축.** 세션 인증(§10), `GET /api/system/preflight`(§11 ③), `bridge.db` 스키마·마이그레이션, 표준 직군 카탈로그(`GET /api/roles`, 에이전트 추천 및 `defaultTracks` 자동 매핑), SQLite 기반 사무실·직원 저장소, `repo-map.json` 인덱서, 직원 등록/벤치 스왑(`POST/PATCH/DELETE /staff`), 사무실 꾸미기(`PUT /office/layout`) API 및 UI를 구현합니다.
2. **Step 2 — 순차 오더 큐 & Dev Track PoC (축소 범위).** 에이전트 어댑터 계약(§9), 전역 실행 슬롯(§11 ①), SQLite 기반 FIFO 큐(`orderQueue.ts`), 활성 기획자·개발자 연결, 오더 격리 및 자동 Rebase 후보 생성, Player 빌드, 10초 MP4·로그 반환, 하단 결재 모달을 통한 승인 병합을 연결합니다.
   * **Step 2b (MVP 이관, UI는 `mockups/office-dashboard-v3.6.html` 시안 기준):** 사무실 벽면 전광판·PM 책상 결재 오버레이, `ON_HOLD`/리마인더(§11 ②), 실패 오버레이, `OrderFlowTracker`, `summary.json` 결과 리포트, 부분 수정 요청(`Request Revision`), 이력 드로어를 추가합니다.
3. **Step 3 — 실패·복구 및 리베이스 검증.** 컴파일 실패, 씬 로딩 실패, 녹화 타임아웃, 대상 브랜치 이동 시 자동 Rebase, 중복 승인, 브릿지 재시작을 재현해 플로우 노드에 원인이 표시되고 올바른 후보만 병합되는지 확인합니다.
4. **Step 4 — Full Track & 동적 파이프라인 칩 토글 검증.** 활성 디자이너 직원으로 스프라이트 한 종의 idle·walk·attack을 생성하고, 추가 등록한 QA/사운드 직원이 `[Order]` 모달의 칩 토글(ON/OFF)에 따라 플로우 그래프에서 순차 실행되거나 생략(`SKIPPED`)되는지 확인합니다. (`병렬 실행` 옵션은 UI에 `[개발 전]` 배지로 표기 확인)
5. **Step 5 — MVP 통합 및 차후 확장 준비.** PM 대화 패널(`chat_messages`), 다국어 리소스 분리, 접근성 검증(키보드·ARIA), 디스크 상한(GDD §7 ⑧), Asset-Design과 Direct Track, 사무실 테마/가구 꾸미기 오버레이, 실시간 로그, 보관 기간 정책을 적용합니다. 이후 버전(`v3.6+`)에서 병렬 실행 모드 활성화, 모바일 원격 접속, 4대 스탯 집계, PixiJS 2D 오피스 렌더링을 순차적으로 확장합니다.

## 15. 구현 참조

- [Unity Editor 배치 모드와 명령줄 인수](https://docs.unity3d.com/kr/current/Manual/EditorCommandLineArguments.html)
- [Unity 배치 모드와 코루틴 호환성](https://docs.unity.cn/Documentation/Manual/CLIBatchmodeCoroutines.html)
- [Unity 6 스프라이트 메타데이터 API](https://docs.unity3d.com/kr/6000.0/ScriptReference/TextureImporter-spritesheet.html)
- [sprite-gen 공식 문서](https://github.com/aldegad/sprite-gen)