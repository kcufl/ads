import { useEffect, useState } from "react";
import type { ArtifactRecord, OrderEventRecord, OrderFlowNode, OrderRecord } from "@ads/shared-types";
import { bridgeApi } from "../api/client";
import { getOrderStatusVisual } from "../utils/orderStatusStyle";

export interface LiveLogEntry {
  at: string;
  orderId: string;
  roleTitle: string;
  line: string;
}

interface Props {
  workspaceId: string;
  order: OrderRecord;
  selectedNode: OrderFlowNode | null;
  artifacts: ArtifactRecord[];
  liveLogs: LiveLogEntry[];
}

export function OrderResultSummaryCard({
  workspaceId,
  order,
  selectedNode,
  artifacts,
  liveLogs
}: Props) {
  const [tab, setTab] = useState<"logs" | "timeline" | "artifact">("logs");
  const [previewText, setPreviewText] = useState<string>("");
  const [previewLabel, setPreviewLabel] = useState<string>("");
  const [events, setEvents] = useState<OrderEventRecord[]>([]);
  const [logFiles, setLogFiles] = useState<{ name: string; content: string }[]>([]);

  const loadLogs = () => {
    void bridgeApi
      .getOrderLogs(workspaceId, order.id)
      .then((res) => {
        setEvents(res.events);
        setLogFiles(res.files);
      })
      .catch(() => undefined);
  };

  useEffect(() => {
    loadLogs();
  }, [workspaceId, order.id, order.status, order.statusRevision]);

  const nodeArtifacts = selectedNode
    ? artifacts.filter((a) => a.roleId === selectedNode.roleId && Number(a.attemptId) === selectedNode.attempt)
    : artifacts;

  useEffect(() => {
    const firstText = nodeArtifacts.find(
      (a) => a.availability === "AVAILABLE" && (a.kind === "ROLE_REPORT_MD" || a.kind === "UNITY_LOG")
    );
    if (!firstText) {
      setPreviewText("");
      setPreviewLabel("");
      return;
    }
    setPreviewLabel(firstText.label ?? firstText.kind);
    fetch(firstText.url, { credentials: "include" })
      .then((r) => (r.ok ? r.text() : ""))
      .then((txt) => setPreviewText(txt.slice(0, 3000)))
      .catch(() => setPreviewText(""));
  }, [selectedNode?.nodeId, artifacts.length]);

  const orderLiveLogs = liveLogs.filter((l) => l.orderId === order.id);

  return (
    <div className="mt-3 bg-white border-2 border-[#b7d3e6] rounded-xl p-3 text-xs space-y-2">
      <div className="flex flex-wrap justify-between items-center gap-2">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setTab("logs")}
            className={`px-2.5 py-1 rounded-lg font-bold border ${
              tab === "logs" ? "bg-[#1f2a37] text-[#45d9b8] border-[#1f2a37]" : "bg-white border-[#c7dfee]"
            }`}
          >
            📟 실시간 로그 ({orderLiveLogs.length + logFiles.length})
          </button>
          <button
            type="button"
            onClick={() => setTab("timeline")}
            className={`px-2.5 py-1 rounded-lg font-bold border ${
              tab === "timeline" ? "bg-[#1d5f94] text-white border-[#1d5f94]" : "bg-white border-[#c7dfee]"
            }`}
          >
            🕒 처리 이력 ({events.length})
          </button>
          <button
            type="button"
            onClick={() => setTab("artifact")}
            className={`px-2.5 py-1 rounded-lg font-bold border ${
              tab === "artifact" ? "bg-[#1d5f94] text-white border-[#1d5f94]" : "bg-white border-[#c7dfee]"
            }`}
          >
            📄 산출물 ({artifacts.length})
          </button>
        </div>

        <button
          type="button"
          onClick={loadLogs}
          className="px-2 py-1 rounded-lg border border-[#c7dfee] bg-[#f4f9fc] text-[11px] font-semibold"
        >
          🔄 로그 갱신
        </button>
      </div>

      {tab === "logs" && (
        <div className="space-y-2">
          {orderLiveLogs.length > 0 && (
            <pre className="bg-[#111827] text-[#a7f3d0] rounded-lg p-2.5 overflow-auto max-h-48 whitespace-pre-wrap font-mono text-[11px]">
              {orderLiveLogs
                .slice(-60)
                .map((l) => `[${l.at.slice(11, 19)}] [${l.roleTitle}] ${l.line}`)
                .join("\n")}
            </pre>
          )}
          {logFiles.length > 0 ? (
            logFiles.map((f) => (
              <div key={f.name}>
                <div className="text-[11px] font-bold text-[#334e68] mb-1">📁 {f.name}</div>
                <pre className="bg-[#1f2a37] text-[#e6fff0] rounded-lg p-2.5 overflow-auto max-h-48 whitespace-pre-wrap font-mono text-[11px]">
                  {f.content || "(출력 없음)"}
                </pre>
              </div>
            ))
          ) : orderLiveLogs.length === 0 ? (
            <div className="text-[#546e84] py-2">
              아직 기록된 CLI 로그가 없습니다. 오더가 실행되면 여기에 실시간 출력이 표시됩니다.
            </div>
          ) : null}
        </div>
      )}

      {tab === "timeline" && (
        <div className="max-h-60 overflow-auto space-y-1.5">
          {events.length === 0 ? (
            <div className="text-[#546e84]">기록된 상태 이력이 없습니다.</div>
          ) : (
            events.map((ev) => {
              const vis = getOrderStatusVisual(ev.toStatus ?? ev.type);
              return (
                <div
                  key={ev.id}
                  className={`border rounded-lg p-2 space-y-1 ${vis.cardClass}`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5">
                      <span className="font-mono text-[11px] text-[#546e84]">
                        {ev.at.slice(11, 19)}
                      </span>
                      {ev.fromStatus && (
                        <>
                          <span className="px-1.5 py-0.5 rounded bg-white/80 border border-black/10 text-[10px] font-bold text-[#334e68]">
                            {ev.fromStatus}
                          </span>
                          <span className="text-[#546e84] font-bold">➔</span>
                        </>
                      )}
                      <span className={`px-2 py-0.5 rounded-full text-[10px] font-extrabold ${vis.badgeClass}`}>
                        {vis.icon} {vis.label} ({ev.toStatus ?? ev.type})
                      </span>
                    </div>
                    <span className="text-[10px] font-mono text-[#64829c]">{ev.type}</span>
                  </div>
                  {ev.message && (
                    <div className="bg-white/80 rounded px-2 py-1 text-[11px] text-[#1e2d3b] whitespace-pre-wrap break-words leading-relaxed">
                      {ev.message}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      )}

      {tab === "artifact" && (
        <div className="space-y-2">
          {order.summary && (
            <div className="flex flex-wrap gap-2 text-[11px] bg-[#fbf7f0] border border-[#e4d3bf] rounded-lg p-2">
              <span>상태: <b>{order.summary.finalStatus}</b></span>
              {order.summary.candidateSha && <span>후보 SHA: <b>{order.summary.candidateSha.slice(0, 7)}</b></span>}
              {order.summary.mergedSha && <span>병합 SHA: <b>{order.summary.mergedSha.slice(0, 7)}</b></span>}
              <span>수정 이력: <b>{order.summary.revisions.length}회</b></span>
            </div>
          )}
          {previewText ? (
            <div>
              <div className="text-[11px] font-semibold text-[#6f5d4d] mb-1">📄 {previewLabel}</div>
              <pre className="bg-[#1f2a37] text-[#e6fff0] rounded-lg p-2.5 overflow-auto max-h-48 whitespace-pre-wrap font-mono text-[11px]">
                {previewText}
              </pre>
            </div>
          ) : (
            <div className="text-[#546e84]">
              {selectedNode
                ? `${selectedNode.roleId} 단계의 텍스트 산출물이 없습니다.`
                : "플로우 노드를 클릭하거나 완료 후 산출물을 확인하세요."}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
