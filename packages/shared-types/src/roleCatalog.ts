export type ProjectType = "UNITY_GAME" | "WEB_APP" | "MONOREPO_FULLSTACK" | "GENERAL_APP";
export type RepoLayout = "SINGLE" | "MONOREPO";

export interface MonorepoPackageInfo {
  name: string;
  path: string;
  role: "frontend" | "backend" | "shared" | "other";
  scripts: string[];
}

export interface ProjectTypeProfile {
  type: ProjectType;
  label: string;
  badge: string;
  category: "GAME" | "GENERAL";
  description: string;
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

export type RoleId = BuiltInRoleId | "CUSTOM";

export type OrderTrackType = "FULL" | "DEV" | "ASSET_DESIGN" | "DIRECT";

export type PipelineStageHook =
  | "PRE_PLAN"
  | "PLAN"
  | "PRODUCE"
  | "POST_PRODUCE"
  | "VERIFY"
  | "POST_VERIFY";

export type AgentEngineType =
  | "codex-cli"
  | "antigravity"
  | "grok-build"
  | "claude-code"
  | "custom-cli";

export interface RoleCatalogDefinition {
  roleId: BuiltInRoleId;
  defaultTitle: string;
  description: string;
  defaultStageHook: PipelineStageHook;
  defaultTracks: OrderTrackType[];
  allowedStageHooks?: PipelineStageHook[];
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
    defaultResponsibilityTemplate:
      "기능 요구사항을 분석해 명확한 구현 스펙과 에셋 상태 목록을 작성합니다. 소스 코드는 직접 수정하지 않습니다.",
    badgeColor: "#3B82F6"
  },
  {
    roleId: "DEVELOPER",
    defaultTitle: "개발자 (풀스택/게임)",
    description: "Unity C#/코드 구현, 프론트·백엔드 통합 구현 및 컴파일 확인 (플레이 녹화는 RECORDER 담당)",
    defaultStageHook: "PRODUCE",
    defaultTracks: ["FULL", "DEV", "ASSET_DESIGN"],
    recommendedEngine: "antigravity",
    alternativeEngines: ["codex-cli", "claude-code"],
    recommendationReason:
      "로컬 프로젝트 탐색, 멀티파일 코드 수정 및 빌드·검증 연계에 최적화되어 있습니다.",
    defaultResponsibilityTemplate:
      "기획서와 디자인 산출물을 바탕으로 로직을 구현하고 빌드·컴파일 확인까지 수행합니다.",
    defaultAllowedPaths: ["Assets/Scripts/**", "Assets/Prefabs/**", "Assets/Scenes/**"],
    badgeColor: "#10B981"
  },
  {
    roleId: "BACKEND_DEV",
    defaultTitle: "백엔드 개발자",
    description: "REST/WS API, DB 스키마·마이그레이션, 공유 타입 및 서버 로직 구현 (모노레포 분업)",
    defaultStageHook: "PRODUCE",
    defaultTracks: ["FULL", "DEV"],
    recommendedEngine: "codex-cli",
    alternativeEngines: ["antigravity", "claude-code"],
    recommendationReason:
      "API 계약, DB 마이그레이션, 비즈니스 로직 및 단위·통합 테스트 작성에 강점이 있습니다.",
    defaultResponsibilityTemplate:
      "백엔드 API, DB 스키마, 공유 타입 및 서버 테스트를 구현합니다. 프론트엔드 UI 파일은 수정하지 않습니다.",
    defaultAllowedPaths: ["apps/api/**", "apps/server/**", "apps/bridge/**", "backend/**", "server/**", "packages/**"],
    badgeColor: "#0EA5E9"
  },
  {
    roleId: "FRONTEND_DEV",
    defaultTitle: "프론트엔드 개발자",
    description: "React/웹 UI 컴포넌트, 상태 관리, API 클라이언트 및 반응형 스타일 구현 (모노레포 분업)",
    defaultStageHook: "PRODUCE",
    defaultTracks: ["FULL", "DEV", "ASSET_DESIGN"],
    recommendedEngine: "antigravity",
    alternativeEngines: ["grok-build", "codex-cli"],
    recommendationReason:
      "UI 컴포넌트 구조 설계, 스타일링 및 백엔드 API 연동 작업에 효율적입니다.",
    defaultResponsibilityTemplate:
      "프론트엔드 화면, 컴포넌트, 상태 관리 및 API 연동을 구현합니다. 백엔드 서버 코드는 수정하지 않습니다.",
    defaultAllowedPaths: ["apps/web/**", "frontend/**", "client/**", "public/**", "src/**"],
    badgeColor: "#6366F1"
  },
  {
    roleId: "DESIGNER",
    defaultTitle: "디자이너 (아트)",
    description: "캐릭터 원화 및 sprite-gen CLI 기반 투명 알파 스프라이트 아틀라스·GIF 생성",
    defaultStageHook: "PRODUCE",
    defaultTracks: ["FULL", "ASSET_DESIGN"],
    recommendedEngine: "grok-build",
    alternativeEngines: ["codex-cli"],
    recommendationReason:
      "비주얼 콘셉트 도출과 sprite-gen 아틀라스/모션 루프 생성 파이프라인에 가장 적합합니다.",
    defaultResponsibilityTemplate:
      "캐릭터 외형 원화를 생성하고 sprite-gen 파이프라인을 통해 스프라이트 시트와 상태별 루프 GIF를 제작합니다.",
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
    recommendationReason:
      "Unity 실행 로그와 코드 변경점을 대조하여 버그와 누락 케이스를 찾아내는 데 유리합니다.",
    defaultResponsibilityTemplate:
      "Unity 실행 로그와 수정된 코드 내역을 분석해 잠재적 버그와 예외 케이스 검수 리포트를 작성합니다.",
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
    recommendationReason:
      "장면 분위기에 맞는 사운드 연출 기획과 미디어 에셋 생성 작업에 효율적입니다.",
    defaultResponsibilityTemplate:
      "씬과 액션에 필요한 BGM/SFX 명세를 정의하고 오디오 리소스 및 적용 가이드를 작성합니다.",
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
    recommendationReason:
      "빌드·실행·녹화 자동화 스크립트를 작성하고 실행하는 작업에 적합합니다. (Codex가 녹화까지 수행)",
    defaultResponsibilityTemplate:
      "지정된 후보 커밋에서 Unity Standalone Player를 빌드·실행하고 고정 시나리오를 녹화해 MP4와 result.json을 지정 폴더에 저장합니다. 게임 코드는 수정하지 않습니다.",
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
    recommendationReason:
      "정형화된 수치 데이터(JSON/CSV) 설계와 밸런스 수식 검증에 뛰어난 성능을 보입니다.",
    defaultResponsibilityTemplate:
      "게임 난이도와 캐릭터/아이템 수치 테이블을 설계하고 JSON 데이터 스펙을 정의합니다.",
    defaultAllowedPaths: ["Assets/Data/**"],
    badgeColor: "#14B8A6"
  }
];

export const PROJECT_TYPE_PROFILES: ProjectTypeProfile[] = [
  {
    type: "UNITY_GAME",
    label: "게임 (Unity)",
    badge: "🎮 게임",
    category: "GAME",
    description: "Unity 2D/3D 게임 — sprite-gen 아틀라스 및 Standalone Player MP4 녹화 검증",
    requiresUnity: true,
    requiresGraphicsSession: true,
    recommendedRoles: ["PLANNER", "DEVELOPER", "DESIGNER", "RECORDER", "QA_TESTER", "SOUND_AUDIO", "LEVEL_BALANCE"],
    defaultAllowedPathsByRole: {
      DEVELOPER: ["Assets/Scripts/**", "Assets/Prefabs/**", "Assets/Scenes/**"],
      DESIGNER: ["Assets/Sprites/**"],
      SOUND_AUDIO: ["Assets/Audio/**"],
      LEVEL_BALANCE: ["Assets/Data/**"],
      RECORDER: ["Assets/Review/**", "{orderDir}/03_record/**"]
    },
    verificationKind: "UNITY_CAPTURE"
  },
  {
    type: "WEB_APP",
    label: "프론트엔드 (Web UI)",
    badge: "🖥️ 프론트엔드",
    category: "GENERAL",
    description: "React/Vue/웹 UI 전용 — 백엔드 수정 없이 화면·컴포넌트·클라이언트 상태 중심 (Unity 불필요)",
    requiresUnity: false,
    requiresGraphicsSession: false,
    recommendedRoles: ["PLANNER", "FRONTEND_DEV", "DESIGNER", "RECORDER", "QA_TESTER"],
    defaultAllowedPathsByRole: {
      DEVELOPER: ["src/**", "public/**", "tests/**"],
      FRONTEND_DEV: ["src/**", "app/**", "components/**", "public/**", "tests/**"],
      DESIGNER: ["src/styles/**", "src/components/**", "public/**"],
      RECORDER: ["tests/**", "e2e/**", "{orderDir}/03_record/**"]
    },
    verificationKind: "WEB_TEST"
  },
  {
    type: "MONOREPO_FULLSTACK",
    label: "풀스택 (프론트 + 백엔드)",
    badge: "🧩 풀스택",
    category: "GENERAL",
    description: "프론트엔드·백엔드·공유 패키지 통합 — 백엔드(API/DB) → 프론트(UI 연동) 순차 협업 (Unity 불필요)",
    requiresUnity: false,
    requiresGraphicsSession: false,
    recommendedRoles: ["PLANNER", "BACKEND_DEV", "FRONTEND_DEV", "QA_TESTER", "RECORDER"],
    defaultAllowedPathsByRole: {
      DEVELOPER: ["apps/**", "packages/**", "frontend/**", "backend/**", "src/**", "tests/**"],
      BACKEND_DEV: ["apps/api/**", "apps/server/**", "apps/bridge/**", "backend/**", "server/**", "packages/**"],
      FRONTEND_DEV: ["apps/web/**", "frontend/**", "client/**", "public/**", "src/**"],
      DESIGNER: ["apps/web/src/styles/**", "apps/web/public/**", "frontend/**", "public/**"],
      RECORDER: ["tests/**", "e2e/**", "{orderDir}/03_record/**"]
    },
    verificationKind: "WEB_TEST"
  },
  {
    type: "GENERAL_APP",
    label: "백엔드 / CLI / 일반",
    badge: "⚙️ 백엔드·CLI",
    category: "GENERAL",
    description: "API 서버, CLI 도구, 라이브러리 — UI 없이 빌드·단위 테스트 로그 검증 (Unity 불필요)",
    requiresUnity: false,
    requiresGraphicsSession: false,
    recommendedRoles: ["PLANNER", "BACKEND_DEV", "DEVELOPER", "QA_TESTER", "RECORDER"],
    defaultAllowedPathsByRole: {
      DEVELOPER: ["src/**", "lib/**", "cmd/**", "pkg/**", "tests/**"],
      BACKEND_DEV: ["src/**", "api/**", "server/**", "lib/**", "tests/**"],
      RECORDER: ["tests/**", "{orderDir}/03_record/**"]
    },
    verificationKind: "TEST_REPORT"
  }
];

export function getProjectTypeProfile(type: ProjectType): ProjectTypeProfile {
  return PROJECT_TYPE_PROFILES.find((p) => p.type === type) ?? PROJECT_TYPE_PROFILES[0];
}

export function getRoleDefinition(roleId: BuiltInRoleId): RoleCatalogDefinition | undefined {
  return ROLE_CATALOG.find((r) => r.roleId === roleId);
}
