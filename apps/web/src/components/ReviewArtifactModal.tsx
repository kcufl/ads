import type { ArtifactRecord, OrderRecord, ProjectType } from "@ads/shared-types";

interface Props {
  order: OrderRecord;
  projectType?: ProjectType;
  artifacts: ArtifactRecord[];
  onClose: () => void;
  onApproveMerge: () => void;
  onOpenRevision: () => void;
  onReject: () => void;
}

export function ReviewArtifactModal({
  order,
  projectType = "UNITY_GAME",
  artifacts,
  onClose,
  onApproveMerge,
  onOpenRevision,
  onReject
}: Props) {
  const mp4 = artifacts.find((a) => a.kind === "UNITY_VIDEO_MP4" && a.availability === "AVAILABLE");
  const isGame = projectType === "UNITY_GAME";

  return (
    <div className="fixed inset-0 bg-black/45 flex items-center justify-center p-4 z-50" role="dialog" aria-label="최종 검수 및 결재">
      <div className="bg-[#fffaf4] border border-[#e4d3bf] rounded-2xl p-5 max-w-2xl w-full max-h-[90vh] overflow-auto">
        <div className="flex justify-between items-center mb-3">
          <h3 className="font-bold text-base">🎬 최종 검수 리포트 — {order.id}</h3>
          <button className="px-2.5 py-1 rounded-lg border text-xs bg-white" onClick={onClose}>
            닫기
          </button>
        </div>

        <div className="text-xs bg-white border border-[#e4d3bf] rounded-xl p-3 mb-3 space-y-1">
          <div>
            <b>제목:</b> {order.title} ({order.track} · Attempt #{order.attempt})
          </div>
          <div>
            <b>후보 SHA:</b> {order.candidateSha ?? "없음"} {order.mergedSha ? `→ 병합 ${order.mergedSha}` : ""}
          </div>
          <div>
            <b>지시문:</b> {order.instruction}
          </div>
        </div>

        <div className="mb-3">
          {isGame ? (
            <>
              <div className="text-xs font-bold mb-1">Unity 플레이 녹화 영상</div>
              {mp4 ? (
                <video controls className="w-full rounded-xl border border-[#e4d3bf] bg-black" src={mp4.url} />
              ) : (
                <div className="text-xs bg-amber-50 border border-amber-300 rounded-xl p-3 text-amber-800">
                  ⚠ 등록된 녹화 영상이 없거나 만료되었습니다.
                </div>
              )}
            </>
          ) : (
            <div className="text-xs bg-[#e8f7ee] border border-[#8fd3aa] rounded-xl p-3 text-[#14532d]">
              ✅{" "}
              {projectType === "MONOREPO_FULLSTACK"
                ? "풀스택 (프론트 + 백엔드) 프로젝트"
                : projectType === "WEB_APP"
                  ? "프론트엔드 (Web UI) 프로젝트"
                  : "백엔드 / CLI / 일반 프로젝트"}{" "}
              검증 모드 — 아래 단계별 산출물·테스트 로그와 후보 커밋을 확인하고 결재하세요.
            </div>
          )}
        </div>

        <div className="mb-4">
          <div className="text-xs font-bold mb-1">단계별 산출물 ({artifacts.length})</div>
          <ul className="text-xs space-y-1">
            {artifacts.map((a) => (
              <li key={a.artifactId} className="flex justify-between bg-white border border-[#e4d3bf] rounded-lg px-2.5 py-1.5">
                <span>
                  [{a.kind}] {a.label ?? a.artifactId}
                </span>
                {a.availability === "AVAILABLE" ? (
                  <a className="text-[#2f7fd6] underline" href={a.url} target="_blank" rel="noreferrer">
                    열기
                  </a>
                ) : (
                  <span className="text-[#8a7560]">미디어 만료(EXPIRED)</span>
                )}
              </li>
            ))}
          </ul>
        </div>

        {order.status === "REVIEW_READY" && (
          <div className="flex justify-end gap-2">
            <button className="px-3 py-1.5 rounded-lg bg-[#d64545] text-white text-xs" onClick={onReject}>
              🚫 반려 및 폐기
            </button>
            <button className="px-3 py-1.5 rounded-lg bg-[#8b5cf6] text-white text-xs" onClick={onOpenRevision}>
              ✏️ 부분 수정 요청
            </button>
            <button className="px-3 py-1.5 rounded-lg bg-[#2e9d62] text-white text-xs font-bold" onClick={onApproveMerge}>
              ✅ Approve &amp; Merge
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
