import { useState } from "react";
import type { OrderRecord } from "@ads/shared-types";
import { getOrderStatusVisual } from "../utils/orderStatusStyle";

interface Props {
  orders: OrderRecord[];
  onClose: () => void;
  onSelectOrder: (orderId: string) => void;
  onCloneOrder: (orderId: string) => void;
  onRetryOrder: (order: OrderRecord) => void;
  onCancelOrder: (order: OrderRecord) => void;
}

export function OrderHistoryDrawer({
  orders,
  onClose,
  onSelectOrder,
  onCloneOrder,
  onRetryOrder,
  onCancelOrder
}: Props) {
  const [statusFilter, setStatusFilter] = useState<string>("ALL");
  const [query, setQuery] = useState("");

  const filtered = orders.filter((o) => {
    if (statusFilter === "ACTIVE" && !["QUEUED", "PLANNING", "PRODUCING", "VERIFYING", "REVISING"].includes(o.status)) {
      return false;
    }
    if (statusFilter === "REVIEW" && !["PLAN_REVIEW", "REVIEW_READY", "ON_HOLD"].includes(o.status)) {
      return false;
    }
    if (statusFilter === "DONE" && o.status !== "DONE") return false;
    if (statusFilter === "ERR" && !["FAILED", "REJECTED", "CANCELLED"].includes(o.status)) return false;
    if (query.trim()) {
      const q = query.toLowerCase();
      return (
        o.id.toLowerCase().includes(q) ||
        o.title.toLowerCase().includes(q) ||
        o.instruction.toLowerCase().includes(q)
      );
    }
    return true;
  });

  return (
    <div className="fixed inset-0 bg-black/45 flex justify-end z-[100]" role="dialog" aria-label="오더 이력">
      <div className="bg-[#f8fcff] border-l-2 border-[#2b587a] w-full max-w-xl h-full p-5 flex flex-col shadow-xl">
        <div className="flex justify-between items-center mb-3">
          <h3 className="font-extrabold text-base text-[#16324a]">📜 오더 이력 ({filtered.length}건)</h3>
          <button className="kairo-btn px-3 py-1 text-xs" onClick={onClose}>
            닫기
          </button>
        </div>

        <input
          aria-label="오더 검색"
          className="border-2 border-[#b7d3e6] rounded-xl px-3 py-1.5 text-xs bg-white mb-2"
          placeholder="오더 ID, 제목 또는 지시 내용 검색..."
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />

        <div className="flex flex-wrap gap-1.5 mb-3 text-xs">
          {[
            ["ALL", "전체"],
            ["ACTIVE", "대기·진행중"],
            ["REVIEW", "결재대기·보류"],
            ["DONE", "완료"],
            ["ERR", "오류·반려·취소"]
          ].map(([k, label]) => (
            <button
              key={k}
              onClick={() => setStatusFilter(k)}
              className={`px-2.5 py-1 rounded-full border-2 font-bold ${
                statusFilter === k
                  ? "bg-[#1d5f94] text-white border-[#1d5f94]"
                  : "bg-white border-[#c7dfee] text-[#28445c]"
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="flex-1 overflow-auto space-y-2.5 pr-1">
          {filtered.length === 0 ? (
            <div className="text-xs text-[#546e84] py-8 text-center">조건에 맞는 오더 이력이 없습니다.</div>
          ) : (
            filtered.map((o) => {
              const vis = getOrderStatusVisual(o.status);
              return (
                <div
                  key={o.id}
                  className={`border-2 rounded-xl p-3 text-xs shadow-sm ${vis.cardClass}`}
                >
                  {/* 상단: 오더 ID + 트랙 + 상태 배지 명확 분리 */}
                  <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-black/10">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-mono font-extrabold text-[#16324a]">{o.id}</span>
                      <span className="px-2 py-0.5 rounded-md bg-white/90 border border-[#b7d3e6] text-[10px] font-bold text-[#1d4f7a]">
                        {o.track}
                      </span>
                      {o.executionPlan.nodes
                        .filter((n) => n.included && n.staffName)
                        .map((n) => (
                          <span
                            key={n.nodeId}
                            className="px-2 py-0.5 rounded-md bg-[#eef6ff] border border-[#bfdbfe] text-[10px] font-semibold text-[#1e40af]"
                          >
                            👤 {n.staffName}
                          </span>
                        ))}
                      <span className="text-[11px] text-[#546e84]">Attempt #{o.attempt}</span>
                    </div>
                    <span className={`px-2 py-0.5 rounded-full text-[11px] font-extrabold ${vis.badgeClass}`}>
                      {vis.icon} {vis.label} ({o.status})
                    </span>
                  </div>

                  {/* 본문: 전체 지시 내용 (잘림 없이 표시) */}
                  <div className="mt-2 bg-white/85 border border-black/10 rounded-lg p-2.5">
                    <div className="font-extrabold text-[#16324a] mb-1">{o.title}</div>
                    <div className="text-[#2c465c] whitespace-pre-wrap break-words leading-relaxed">
                      {o.instruction}
                    </div>
                  </div>

                  {/* 메타 정보 */}
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-[#546e84] mt-2">
                    <span>🕒 생성: {o.createdAt.slice(0, 19).replace("T", " ")}</span>
                    {o.finishedAt && <span>🏁 종료: {o.finishedAt.slice(0, 19).replace("T", " ")}</span>}
                    {o.mergedSha && (
                      <span className="font-mono text-emerald-700 font-bold">
                        🔀 병합 SHA: {o.mergedSha.slice(0, 7)}
                      </span>
                    )}
                    {o.errorCode && (
                      <span className="font-mono text-red-700 font-bold">
                        ⚠️ 오류: {o.errorCode}
                      </span>
                    )}
                  </div>

                  {/* 액션 버튼 */}
                  <div className="flex flex-wrap gap-1.5 mt-2.5">
                    <button
                      className="px-2.5 py-1 rounded-lg border border-[#b7d3e6] bg-white font-semibold hover:bg-[#eef6ff]"
                      onClick={() => {
                        onSelectOrder(o.id);
                        onClose();
                      }}
                    >
                      🔍 플로우·로그 보기
                    </button>
                    <button
                      className="px-2.5 py-1 rounded-lg border border-[#93c5fd] bg-[#eff6ff] text-[#1d4ed8] font-semibold"
                      onClick={() => onCloneOrder(o.id)}
                    >
                      📋 복제 실행
                    </button>
                    {o.status === "FAILED" && (
                      <button
                        className="px-2.5 py-1 rounded-lg border border-[#ef4444] bg-[#fef2f2] text-[#b91c1c] font-bold"
                        onClick={() => onRetryOrder(o)}
                      >
                        🔁 재시도
                      </button>
                    )}
                    {!["DONE", "REJECTED", "CANCELLED"].includes(o.status) && (
                      <button
                        className="px-2.5 py-1 rounded-lg border border-[#dc2626] bg-[#dc2626] text-white font-bold"
                        onClick={() => onCancelOrder(o)}
                      >
                        🚫 취소
                      </button>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
