import type { OfficeLiveOverlayState, StaffRecord, WorkspaceRecord } from "@ads/shared-types";
import ko from "../i18n/ko.json";
import { IsometricStaffDesk } from "./IsometricStaffDesk";

interface Props {
  workspace: WorkspaceRecord | undefined;
  activeStaff: StaffRecord[];
  live: OfficeLiveOverlayState | null;
  elapsedText: string;
  onAddStaff: () => void;
  onApprovePlan: () => void;
  onApproveMerge: () => void;
  onOpenRevision: () => void;
  onReject: () => void;
  onResumeHold: () => void;
  onOpenReviewModal: () => void;
}

// 빈 바닥 사무실(empty-office.jpg) 위 동적 책상 배치 좌표 (모두 동일한 19% 크기, 겹치지 않게 간격 확보)
const DYNAMIC_DESK_SLOTS: { left: number; top: number }[] = [
  { left: 32, top: 58 }, // 1석
  { left: 60, top: 50 }, // 2석
  { left: 77, top: 66 }, // 3석
  { left: 45, top: 72 }, // 4석
  { left: 24, top: 74 }, // 5석
  { left: 66, top: 80 }, // 6석
  { left: 48, top: 84 }, // 7석
  { left: 82, top: 80 }  // 8석
];

function getThemeFilter(themeId?: string): string {
  switch (themeId) {
    case "cyberpunk-lab":
      return "hue-rotate(195deg) saturate(1.25) brightness(0.86) contrast(1.08)";
    case "modern-startup":
      return "saturate(0.82) brightness(1.05)";
    case "cozy-attic":
      return "sepia(0.24) saturate(1.1) brightness(0.95)";
    default:
      return "none";
  }
}

export function OfficeSceneView({
  workspace,
  activeStaff,
  live,
  elapsedText,
  onAddStaff,
  onApprovePlan,
  onApproveMerge,
  onOpenRevision,
  onReject,
  onResumeHold,
  onOpenReviewModal
}: Props) {
  const progress = live?.activeOrder?.progressPercent ?? 0;
  const maxSeats = workspace?.roomCapacity ?? 6;
  const visibleStaff = activeStaff.slice(0, Math.min(maxSeats, DYNAMIC_DESK_SLOTS.length));
  const nextSlot =
    visibleStaff.length < Math.min(maxSeats, DYNAMIC_DESK_SLOTS.length)
      ? DYNAMIC_DESK_SLOTS[visibleStaff.length]
      : null;

  return (
    <div
      className="relative isolate w-full aspect-[16/9] rounded-xl overflow-hidden border-[3px] border-[#1f4463] shadow-[0_4px_0_#16334c] bg-[#1e2d3b] select-none"
      role="img"
      aria-label={`픽셀아트 사무실 장면: 활성 직원 ${activeStaff.length}명과 PM 책상`}
    >
      {/* 직원 책상이 제거된 깨끗한 빈 바닥 픽셀아트 사무실 배경 (PD 책상·소품만 포함) */}
      <img
        src="/office/empty-office.jpg"
        alt="AI Dev Story 빈 사무실 배경"
        className="w-full h-full object-cover"
        style={{ filter: getThemeFilter(workspace?.themeId) }}
        draggable={false}
      />

      {/* 좌상단: 카이로소프트풍 PROJECT 전광판 카드 */}
      <div className="absolute left-3 top-3 w-[250px] sm:w-[290px] bg-white/95 border-2 border-[#23537a] rounded-xl px-3 py-2 shadow-[2px_3px_0_rgba(20,42,61,0.5)] z-30">
        <div className="flex items-center justify-between gap-2 text-xs font-extrabold text-[#19354d]">
          <span className="truncate">
            PROJECT: {workspace?.name ?? "프로젝트 연결 필요"}
          </span>
          <span className="font-mono text-[11px] px-1.5 py-0.5 rounded bg-[#1f2a37] text-[#45d9b8] shrink-0">
            ⏱ {elapsedText}
          </span>
        </div>

        <div className="mt-1.5 flex items-center gap-2">
          <div
            className="kairo-seg-track flex-1 h-3.5"
            role="progressbar"
            aria-valuenow={progress}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-label="오더 진행률"
          >
            <div className="kairo-seg-fill h-full" style={{ width: `${progress}%` }} />
          </div>
          <span className="text-[11px] font-extrabold text-[#1e4b70] w-9 text-right">
            {progress}%
          </span>
        </div>

        <div className="mt-1 flex items-center justify-between text-[11px] text-[#3c5a73] font-semibold">
          <span className="truncate max-w-[180px]">
            {live?.activeOrder
              ? live.activeOrder.completedBannerVisible
                ? live.activeOrder.mergedSha
                  ? `🎉 커밋 ${live.activeOrder.mergedSha.slice(0, 7)} 반영 완료`
                  : `🎉 작업 완료 (커밋 없음)`
                : `${live.activeOrder.orderId} · ${live.activeOrder.title}`
              : activeStaff.length === 0
                ? "직원을 등록해 팀을 꾸려주세요"
                : "대기 중 · 새 오더를 내려주세요"}
          </span>
          <span className="text-[#1d4f7a] font-bold">
            팀 {activeStaff.length}/{maxSeats}명
          </span>
        </div>
      </div>

      {/* 우상단: 스튜디오 뱃지 */}
      <div className="absolute right-3 top-3 bg-[#1d5f94]/95 text-white border-2 border-[#0f3454] rounded-xl px-3 py-1.5 text-xs font-extrabold shadow-[2px_3px_0_rgba(15,52,84,0.6)] z-30">
        {workspace?.projectType === "MONOREPO_FULLSTACK"
          ? `🧩 풀스택${workspace.monorepoPackages?.length ? `(${workspace.monorepoPackages.length})` : ""}`
          : workspace?.projectType === "WEB_APP"
            ? "🖥️ 프론트엔드"
            : workspace?.projectType === "GENERAL_APP"
              ? "⚙️ 백엔드·CLI"
              : "🎮 게임 (Unity)"}{" "}
        · {workspace?.targetBranch ?? "main"}
      </div>

      {/* 완료 축하 배너 */}
      {live?.activeOrder?.completedBannerVisible && (
        <div className="absolute left-1/2 top-16 -translate-x-1/2 bg-gradient-to-b from-[#4ade80] to-[#16a34a] text-white border-2 border-[#0f5132] rounded-xl px-4 py-1.5 text-xs sm:text-sm font-extrabold shadow-[0_4px_0_#0f5132] z-40">
          {live.activeOrder.mergedSha
            ? `🎉 ${ko.orderComplete} (${live.activeOrder.mergedSha.slice(0, 7)} · ${elapsedText})`
            : `🎉 ORDER COMPLETE! (커밋 없음 · 작업 완료 · ${elapsedText})`}
        </div>
      )}

      {/* PM (PD) 책상 — 상단 중앙 캐릭터 위 말풍선 & 결재 팝오버 */}
      <div
        className="absolute z-40 -translate-x-1/2 -translate-y-full"
        style={{ left: "54%", top: "25%" }}
      >
        {live?.pmApprovalGate ? (
          <div
            role="dialog"
            aria-label="PM 결재"
            className="w-[235px] bg-white border-[2.5px] border-[#d97706] rounded-xl p-2.5 text-xs shadow-[3px_4px_0_rgba(120,53,15,0.6)]"
          >
            <div className="font-extrabold text-[#78350f] flex items-center justify-between mb-1">
              <span>
                {live.pmApprovalGate.onHold
                  ? "⏸ 보류됨 (ON_HOLD)"
                  : live.pmApprovalGate.gateType === "PLAN_REVIEW"
                    ? "📋 PD 기획 결재"
                    : "🎬 PD 최종 결재"}
              </span>
              {live.pmApprovalGate.candidateSha && (
                <span className="font-mono text-[10px] bg-amber-100 px-1 rounded">
                  {live.pmApprovalGate.candidateSha.slice(0, 7)}
                </span>
              )}
            </div>
            {live.pmApprovalGate.reminder && (
              <div className="text-[10px] text-amber-700 font-bold mb-1">🔔 결재 대기 중입니다!</div>
            )}
            <div className="flex flex-wrap gap-1">
              {live.pmApprovalGate.onHold ? (
                <button
                  className="px-2 py-1 rounded-lg bg-[#7a6fb5] text-white font-bold text-[11px]"
                  onClick={onResumeHold}
                >
                  ▶ 재개
                </button>
              ) : live.pmApprovalGate.gateType === "PLAN_REVIEW" ? (
                <>
                  <button
                    className="px-2 py-1 rounded-lg bg-[#16a34a] text-white font-bold text-[11px]"
                    onClick={onApprovePlan}
                  >
                    ✅ 승인
                  </button>
                  <button
                    className="px-2 py-1 rounded-lg bg-[#dc2626] text-white font-bold text-[11px]"
                    onClick={onReject}
                  >
                    🚫 반려
                  </button>
                </>
              ) : (
                <>
                  <button
                    className="px-2 py-1 rounded-lg bg-[#2563eb] text-white font-bold text-[11px]"
                    onClick={onOpenReviewModal}
                  >
                    🎬 검수
                  </button>
                  <button
                    className="px-2 py-1 rounded-lg bg-[#16a34a] text-white font-bold text-[11px]"
                    onClick={onApproveMerge}
                  >
                    ✅ 승인·커밋
                  </button>
                  <button
                    className="px-2 py-1 rounded-lg bg-[#7c3aed] text-white font-bold text-[11px]"
                    onClick={onOpenRevision}
                  >
                    ✏️ 수정
                  </button>
                  <button
                    className="px-2 py-1 rounded-lg bg-[#dc2626] text-white font-bold text-[11px]"
                    onClick={onReject}
                  >
                    🚫 반려
                  </button>
                </>
              )}
            </div>
          </div>
        ) : (
          <div className="kairo-bubble px-2.5 py-1 text-[11px] font-bold text-[#1e2d3b] whitespace-nowrap">
            <span className="text-[#1d5f94]">PD:</span>{" "}
            {activeStaff.length === 0
              ? "빈 자리를 눌러 첫 직원을 영입하자!"
              : live?.activeOrder && !live.activeOrder.completedBannerVisible
                ? `${live.activeOrder.status} 진행 중!`
                : "다음 오더를 준비하자!"}
          </div>
        )}
      </div>

      {/* 동적 직원 책상: 등록된 ACTIVE 직원 수만큼만 동일한 크기(19%)로 생성 */}
      {visibleStaff.map((s, idx) => {
        const slot = DYNAMIC_DESK_SLOTS[idx];
        return (
          <div
            key={s.id}
            className="absolute -translate-x-1/2 -translate-y-1/2"
            style={{
              left: `${slot.left}%`,
              top: `${slot.top}%`,
              width: "19%",
              zIndex: 5 + Math.round(slot.top / 4)
            }}
          >
            <IsometricStaffDesk staff={s} index={idx} liveStatus={live?.deskLiveStatus[s.id]} />
          </div>
        );
      })}

      {/* 다음 빈 자리 (+ 직원 추가) 클릭 슬롯 — 항상 직원 책상보다 위(z-30)에 표시되어 가려지지 않음 */}
      {workspace && nextSlot && (
        <button
          type="button"
          onClick={onAddStaff}
          title="클릭하여 새 직원(에이전트) 배치"
          className="absolute -translate-x-1/2 -translate-y-1/2 z-30 px-3 py-2 rounded-xl border-2 border-dashed border-white bg-[#16324a]/75 hover:bg-[#16324a]/95 text-white text-xs font-extrabold shadow-md backdrop-blur-[1px] transition cursor-pointer"
          style={{ left: `${nextSlot.left}%`, top: `${nextSlot.top}%` }}
        >
          + 직원 추가 ({visibleStaff.length + 1}/{maxSeats})
        </button>
      )}
    </div>
  );
}
