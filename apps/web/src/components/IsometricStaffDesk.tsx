import type { DeskLiveStatus, StaffRecord } from "@ads/shared-types";

interface Props {
  staff: StaffRecord;
  index: number;
  liveStatus?: DeskLiveStatus;
}

const ROLE_SPRITE: Record<string, string> = {
  PLANNER: "/office/desk-blue.png",
  DEVELOPER: "/office/desk-green.png",
  BACKEND_DEV: "/office/desk-green.png",
  FRONTEND_DEV: "/office/desk-blue.png",
  DESIGNER: "/office/desk-orange.png",
  RECORDER: "/office/desk-blue.png",
  QA_TESTER: "/office/desk-green.png",
  SOUND_AUDIO: "/office/desk-orange.png",
  LEVEL_BALANCE: "/office/desk-green.png",
  CUSTOM: "/office/desk-orange.png"
};

const FALLBACK_SPRITES = [
  "/office/desk-blue.png",
  "/office/desk-green.png",
  "/office/desk-orange.png"
];

export function IsometricStaffDesk({ staff, index, liveStatus }: Props) {
  const spriteSrc = ROLE_SPRITE[staff.roleId] ?? FALLBACK_SPRITES[index % FALLBACK_SPRITES.length];
  const isWorking = liveStatus?.workState === "WORKING";
  const isDone = liveStatus?.workState === "DONE_STEP";
  const isErr = liveStatus?.workState === "ERROR";

  return (
    <div className="kairo-pop-in relative flex flex-col items-center pointer-events-auto">
      {/* 말풍선 */}
      <div className="-mb-2 z-20 max-w-[185px]">
        <div
          className={`kairo-bubble px-2.5 py-1 text-[10px] leading-tight ${
            isWorking ? "kairo-working-ring border-[#d97706]" : ""
          } ${isErr ? "border-[#dc2626] bg-red-50" : ""}`}
        >
          <div className="font-extrabold text-[#163b5c] truncate">{staff.name}</div>
          <div className="text-[#334e68] truncate">{liveStatus?.currentTaskBubble ?? "대기 중"}</div>
        </div>
      </div>

      {/* 원본 시안에서 추출한 실제 픽셀아트 책상+캐릭터 투명 PNG (동일 비율 통일) */}
      <img
        src={spriteSrc}
        alt={`${staff.name} (${staff.roleId}) 책상`}
        draggable={false}
        className={`w-full aspect-[250/220] object-contain select-none pointer-events-none ${
          isWorking ? "drop-shadow-[0_0_8px_rgba(245,158,11,0.85)]" : ""
        }`}
      />

      {/* 하단 이름표 + 상태 배지 */}
      <div className="-mt-2 z-20 flex items-center gap-1">
        <span className="bg-[#16324a]/92 text-white border border-white/75 rounded-full px-2 py-0.5 text-[10px] font-bold whitespace-nowrap shadow">
          {staff.roleId}
        </span>
        <span
          className={`rounded-full px-1.5 py-0.5 text-[10px] font-extrabold text-white shadow whitespace-nowrap ${
            isWorking
              ? "bg-[#f59e0b]"
              : isDone
                ? "bg-[#16a34a]"
                : isErr
                  ? "bg-[#dc2626]"
                  : "bg-[#64748b]"
          }`}
        >
          {isWorking ? "🔥 작업" : isDone ? "✔ 완료" : isErr ? "❌ 실패" : "대기"}
        </span>
      </div>
    </div>
  );
}
